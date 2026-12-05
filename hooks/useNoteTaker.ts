import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Folder, Note, PaperStyle, CanvasTextBlock } from '../types';
import { supabase } from '../supabaseClient';
import { Session, User, RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import {
  EMPTY_NOTE_STORE,
  FolderRecord,
  HydratedStoreResult,
  NormalizedNoteStore,
  compareNoteRevision,
  hydrateStore,
  mergeSnapshotIntoStore,
  normalizeFolderRow,
  normalizeNoteRow,
  patchFolderInStore,
  patchNoteInStore,
  removeFolderFromStore,
  removeNoteFromStore,
  reorderFoldersInStore,
  selectFoldersWithNotes,
  upsertFolderInStore,
  upsertNoteInStore,
} from '../services/noteStore';

const FOLDER_ORDER_KEY = 'nota-folder-order';
const UNIQUE_VIOLATION = '23505';
const MAX_HYDRATION_FOLLOWUPS = 3;

type FolderValues = Pick<FolderRecord, 'name' | 'color_index'>;
type FolderWrites = {
  pending: number;
  failed: boolean;
  seq: number;
  remoteSeq: number;
  batchRemoteSeq: number;
  baseline: FolderValues | null;
};

type EditableNoteField =
  | 'folder_id'
  | 'title'
  | 'content'
  | 'paper_style'
  | 'paper_color'
  | 'font_size'
  | 'is_pinned';

type NotePatch = Partial<Pick<Note, EditableNoteField>>;

type NoteWriteResult = {
  ok: boolean;
  superseded?: boolean;
  error?: string;
  committed?: Note;
};

type BufferedRemoteNote = {
  note: Note;
  contentOmitted: boolean;
};

type PendingNoteOp =
  | {
      kind: 'editor';
      patch: NotePatch;
      baseRow: Note | null;
      expectedUpdatedAt: string;
      waiters: Array<(res: NoteWriteResult) => void>;
    }
  | {
      kind: 'move';
      folderId: string;
      waiters: Array<(res: NoteWriteResult) => void>;
    }
  | {
      kind: 'pin';
      isPinned: boolean;
      waiters: Array<(res: NoteWriteResult) => void>;
    };

type NoteWriteState = {
  inFlight: boolean;
  pendingOps: PendingNoteOp[];
  confirmedDeleted: boolean;
  optimisticDeleted: boolean;
  serverUpdatedAt: string;
  baseRow: Note | null;
  bufferedRemote: BufferedRemoteNote | null;
  needsMetadataReconcile: boolean;
  reconcileInFlight: boolean;
  hasFailedEditorDraft: boolean;
  contentUnverified: boolean;
  contentInvalid: boolean;
  reconcileSeq: number;
};

export interface MoveNoteResult {
  moved: boolean;
  error: string | null;
}

const EDITOR_NOTE_FIELDS: ReadonlyArray<EditableNoteField> = [
  'title',
  'content',
  'paper_style',
  'paper_color',
  'font_size',
];

const isNoteDeleted = (w: NoteWriteState): boolean =>
  w.confirmedDeleted || w.optimisticDeleted;

const rejectPendingOps = (w: NoteWriteState, error: string): void => {
  const ops = w.pendingOps.splice(0);
  for (const op of ops) {
    op.waiters.forEach(fn => fn({ ok: false, error }));
  }
};

const getErrorMessage = (err: unknown, fallback: string): string => {
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') {
    const msg = (err as { message: string }).message.trim();
    if (msg) return msg;
  }
  return fallback;
};

const readSavedFolderOrder = (): string[] | null => {
  try {
    const raw = localStorage.getItem(FOLDER_ORDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch (e) {
    console.error('Failed to read folder order from localStorage', e);
    return null;
  }
};

const writeSavedFolderOrder = (order: string[]): void => {
  try {
    localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(order));
  } catch (e) {
    console.error('Failed to save folder order to localStorage', e);
  }
};

const buildConflictMergedPatch = (
  base: Note | null,
  patch: NotePatch,
  remote: Note
): NotePatch => {
  if (!base) return patch;
  const merged: NotePatch = {};
  const keys = Object.keys(patch) as EditableNoteField[];
  for (const field of keys) {
    const isExplicitMetadataCommand = field === 'folder_id' || field === 'is_pinned';
    const shouldApply =
      isExplicitMetadataCommand ||
      JSON.stringify(patch[field]) !== JSON.stringify(base[field]);
    if (shouldApply && JSON.stringify(patch[field]) !== JSON.stringify(remote[field])) {
      (merged as Record<string, unknown>)[field] = patch[field];
    }
  }
  return merged;
};

const createQuickNotesFolder = async (userId: string) => {
  const { error } = await supabase.from('folders').insert({ name: 'Quick Notes', user_id: userId });
  if (error && error.code !== UNIQUE_VIOLATION) throw error;
};

const fetchNormalizedStore = async (user: User): Promise<HydratedStoreResult> => {
  const [foldersResult, notesResult] = await Promise.all([
    supabase.from('folders').select('*').eq('user_id', user.id),
    supabase.from('notes').select('*').eq('user_id', user.id).order('updated_at', { ascending: false }),
  ]);

  if (foldersResult.error) throw foldersResult.error;
  if (notesResult.error) throw notesResult.error;

  const rawFolders = Array.isArray(foldersResult.data) ? foldersResult.data : [];
  const rawNotes = Array.isArray(notesResult.data) ? notesResult.data : [];
  return hydrateStore(rawFolders, rawNotes, readSavedFolderOrder());
};

export const useNoteTaker = (session: Session | null) => {
  const user = session?.user;
  const userId = user?.id ?? null;

  // Associate store with its ownerId so an account switch immediately exposes an empty store on the very first render.
  const [storeState, setStoreState] = useState<{ ownerId: string | null; store: NormalizedNoteStore }>({
    ownerId: userId,
    store: EMPTY_NOTE_STORE,
  });

  const activeStore = storeState.ownerId === userId ? storeState.store : EMPTY_NOTE_STORE;
  const storeRef = useRef<NormalizedNoteStore>(activeStore);
  storeRef.current = activeStore;

  const hasHydratedOrderRef = useRef(false);
  const sessionGenRef = useRef(0);
  const folderWrites = useRef(new Map<string, FolderWrites>());
  const noteWrites = useRef(new Map<string, NoteWriteState>());
  const hydratingNotesRef = useRef(new Set<string>());
  const pendingHydrationMaxRevRef = useRef(new Map<string, string>());
  const hydratingFoldersRef = useRef(new Set<string>());
  const pendingFolderRehydrateRef = useRef(new Set<string>());
  const deletedFoldersRef = useRef(new Set<string>());
  const folderEventSeqRef = useRef(new Map<string, number>());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const folders: Folder[] = useMemo(() => selectFoldersWithNotes(activeStore), [activeStore]);

  const updateStoreForOwner = useCallback(
    (expectedOwnerId: string | null, updater: (curr: NormalizedNoteStore) => NormalizedNoteStore) => {
      setStoreState(prev => {
        if (prev.ownerId !== expectedOwnerId) return prev;
        const nextStore = updater(prev.store);
        return nextStore === prev.store ? prev : { ownerId: prev.ownerId, store: nextStore };
      });
    },
    []
  );

  const getNoteWrite = useCallback((noteId: string): NoteWriteState => {
    let state = noteWrites.current.get(noteId);
    if (!state) {
      state = {
        inFlight: false,
        pendingOps: [],
        confirmedDeleted: false,
        optimisticDeleted: false,
        serverUpdatedAt: '',
        baseRow: null,
        bufferedRemote: null,
        needsMetadataReconcile: false,
        reconcileInFlight: false,
        hasFailedEditorDraft: false,
        contentUnverified: false,
        contentInvalid: false,
        reconcileSeq: 0,
      };
      noteWrites.current.set(noteId, state);
    }
    return state;
  }, []);

  // Persist folder order cleanly outside React state updaters so storage errors can never crash render.
  useEffect(() => {
    if (!userId || !hasHydratedOrderRef.current || storeState.ownerId !== userId) return;
    writeSavedFolderOrder(activeStore.folderOrder);
  }, [userId, storeState.ownerId, activeStore.folderOrder]);

  const applyServerNote = useCallback(
    (expectedOwnerId: string | null, serverNote: Note, opts?: { allowInsert?: boolean; enforceRevision?: boolean }) => {
      updateStoreForOwner(expectedOwnerId, curr =>
        upsertNoteInStore(curr, serverNote, {
          allowInsert: opts?.allowInsert ?? false,
          enforceRevision: opts?.enforceRevision ?? true,
        })
      );
    },
    [updateStoreForOwner]
  );

  const hydrateFolderFromServer = useCallback(
    async (folderId: string, expectedOwnerId: string | null, attempt = 0) => {
      if (!folderId || deletedFoldersRef.current.has(folderId)) return;
      if (hydratingFoldersRef.current.has(folderId)) {
        pendingFolderRehydrateRef.current.add(folderId);
        return;
      }
      const gen = sessionGenRef.current;
      const startSeq = folderEventSeqRef.current.get(folderId) ?? 0;
      hydratingFoldersRef.current.add(folderId);
      pendingFolderRehydrateRef.current.delete(folderId);

      let shouldFollowUp = false;
      try {
        const { data, error: fetchError } = await supabase
          .from('folders')
          .select('*')
          .eq('id', folderId)
          .maybeSingle();
        if (
          sessionGenRef.current !== gen ||
          deletedFoldersRef.current.has(folderId) ||
          (folderEventSeqRef.current.get(folderId) ?? 0) !== startSeq ||
          fetchError ||
          !data
        ) {
          return;
        }
        const existing = storeRef.current.foldersById[folderId];
        const normalized = normalizeFolderRow(data, existing);
        if (!normalized || normalized.needsHydration) return;
        updateStoreForOwner(expectedOwnerId, curr =>
          upsertFolderInStore(curr, normalized.folder, { prependIfNew: true })
        );
      } catch (err) {
        if (sessionGenRef.current === gen) {
          console.error('Failed to hydrate folder from server:', err);
        }
      } finally {
        if (sessionGenRef.current === gen) {
          hydratingFoldersRef.current.delete(folderId);
          if (
            pendingFolderRehydrateRef.current.has(folderId) &&
            !deletedFoldersRef.current.has(folderId) &&
            attempt < MAX_HYDRATION_FOLLOWUPS
          ) {
            pendingFolderRehydrateRef.current.delete(folderId);
            shouldFollowUp = true;
          }
        }
      }

      if (shouldFollowUp) {
        void hydrateFolderFromServer(folderId, expectedOwnerId, attempt + 1);
      }
    },
    [updateStoreForOwner]
  );

  const hydrateNoteFromServer = useCallback(
    async (noteId: string, expectedOwnerId: string | null, minRequiredRev?: string, attempt = 0) => {
      if (!noteId) return;
      if (minRequiredRev) {
        const prevMax = pendingHydrationMaxRevRef.current.get(noteId);
        if (!prevMax || compareNoteRevision(minRequiredRev, prevMax) > 0) {
          pendingHydrationMaxRevRef.current.set(noteId, minRequiredRev);
        }
      }
      if (hydratingNotesRef.current.has(noteId)) return;

      const gen = sessionGenRef.current;
      hydratingNotesRef.current.add(noteId);
      let fetchedRev: string | null = null;
      let shouldFollowUp = false;

      try {
        const { data, error: fetchError } = await supabase
          .from('notes')
          .select('*')
          .eq('id', noteId)
          .maybeSingle();
        if (sessionGenRef.current !== gen || fetchError || !data) return;

        const w = getNoteWrite(noteId);
        if (isNoteDeleted(w)) return;

        const normalized = normalizeNoteRow(data, w.baseRow ?? undefined);
        if (!normalized) return;
        if (normalized.contentStatus !== 'valid') {
          if (normalized.contentStatus === 'invalid') {
            w.contentInvalid = true;
          }
          return;
        }

        const fullNote = normalized.note;
        fetchedRev = fullNote.updated_at;
        w.contentUnverified = false;
        w.contentInvalid = false;

        if (w.inFlight || w.pendingOps.length > 0) {
          if (
            !w.bufferedRemote ||
            compareNoteRevision(fullNote.updated_at, w.bufferedRemote.note.updated_at) >= 0
          ) {
            w.bufferedRemote = { note: fullNote, contentOmitted: false };
          }
          return;
        }

        if (!w.serverUpdatedAt || compareNoteRevision(fullNote.updated_at, w.serverUpdatedAt) >= 0) {
          w.serverUpdatedAt = fullNote.updated_at;
          w.baseRow = fullNote;
          if (w.hasFailedEditorDraft) {
            updateStoreForOwner(expectedOwnerId, curr =>
              patchNoteInStore(curr, noteId, {
                folder_id: fullNote.folder_id,
                is_pinned: fullNote.is_pinned,
              })
            );
          } else {
            applyServerNote(expectedOwnerId, fullNote, { allowInsert: true, enforceRevision: false });
          }
        }
        if (!storeRef.current.foldersById[fullNote.folder_id] && !deletedFoldersRef.current.has(fullNote.folder_id)) {
          void hydrateFolderFromServer(fullNote.folder_id, expectedOwnerId);
        }
      } catch (err) {
        if (sessionGenRef.current === gen) {
          console.error('Failed to hydrate note from server:', err);
        }
      } finally {
        if (sessionGenRef.current === gen) {
          hydratingNotesRef.current.delete(noteId);
          const requiredRev = pendingHydrationMaxRevRef.current.get(noteId);
          if (
            requiredRev &&
            fetchedRev &&
            compareNoteRevision(fetchedRev, requiredRev) < 0 &&
            attempt < MAX_HYDRATION_FOLLOWUPS
          ) {
            shouldFollowUp = true;
          } else {
            pendingHydrationMaxRevRef.current.delete(noteId);
          }
        }
      }

      if (shouldFollowUp) {
        void hydrateNoteFromServer(noteId, expectedOwnerId, undefined, attempt + 1);
      }
    },
    [applyServerNote, getNoteWrite, hydrateFolderFromServer, updateStoreForOwner]
  );

  const reconcileNoteMetadataFromServer = useCallback(
    async (noteId: string, expectedOwnerId: string | null, gen: number, reconcileSeq: number) => {
      const w = getNoteWrite(noteId);
      const canApply = () =>
        sessionGenRef.current === gen &&
        !w.confirmedDeleted &&
        !w.inFlight &&
        w.pendingOps.length === 0 &&
        w.reconcileSeq === reconcileSeq;

      const fallbackRestoreFromBase = () => {
        if (!canApply() || !w.baseRow) return;
        w.needsMetadataReconcile = false;
        w.optimisticDeleted = false;
        updateStoreForOwner(expectedOwnerId, curr => {
          if (curr.notesById[noteId]) {
            return patchNoteInStore(curr, noteId, {
              folder_id: w.baseRow!.folder_id,
              is_pinned: w.baseRow!.is_pinned,
              ...(w.hasFailedEditorDraft ? {} : { updated_at: w.baseRow!.updated_at }),
            });
          }
          // Reinsert surviving note if a failed move's destination folder was deleted.
          return upsertNoteInStore(curr, w.baseRow!, { allowInsert: true, enforceRevision: false });
        });
      };

      try {
        const { data, error: fetchError } = await supabase
          .from('notes')
          .select('*')
          .eq('id', noteId)
          .maybeSingle();

        if (!canApply()) return;

        if (fetchError) {
          fallbackRestoreFromBase();
          return;
        }

        if (!data) {
          w.confirmedDeleted = true;
          w.optimisticDeleted = false;
          w.needsMetadataReconcile = false;
          updateStoreForOwner(expectedOwnerId, curr => removeNoteFromStore(curr, noteId));
          return;
        }

        const normalized = normalizeNoteRow(data, w.baseRow ?? undefined);
        if (!normalized || normalized.contentStatus !== 'valid') {
          if (normalized?.contentStatus === 'invalid') {
            w.contentInvalid = true;
          }
          fallbackRestoreFromBase();
          return;
        }

        const serverRow = normalized.note;
        if (w.serverUpdatedAt && compareNoteRevision(serverRow.updated_at, w.serverUpdatedAt) < 0) {
          fallbackRestoreFromBase();
          return;
        }

        w.serverUpdatedAt = serverRow.updated_at;
        w.baseRow = serverRow;
        w.optimisticDeleted = false;
        w.needsMetadataReconcile = false;
        w.contentUnverified = false;
        w.contentInvalid = false;

        if (w.hasFailedEditorDraft) {
          updateStoreForOwner(expectedOwnerId, curr =>
            curr.notesById[noteId]
              ? patchNoteInStore(curr, noteId, {
                  folder_id: serverRow.folder_id,
                  is_pinned: serverRow.is_pinned,
                })
              : upsertNoteInStore(curr, serverRow, { allowInsert: true, enforceRevision: false })
          );
        } else {
          updateStoreForOwner(expectedOwnerId, curr =>
            upsertNoteInStore(curr, serverRow, { allowInsert: true, enforceRevision: false })
          );
        }

        if (!storeRef.current.foldersById[serverRow.folder_id] && !deletedFoldersRef.current.has(serverRow.folder_id)) {
          void hydrateFolderFromServer(serverRow.folder_id, expectedOwnerId);
        }
      } catch {
        fallbackRestoreFromBase();
      } finally {
        if (sessionGenRef.current === gen) {
          w.reconcileInFlight = false;
          // If invalidated before completing and no write is running, retry reconciliation when still needed.
          if (w.needsMetadataReconcile && !w.confirmedDeleted && !w.inFlight && w.pendingOps.length === 0) {
            const nextSeq = ++w.reconcileSeq;
            w.reconcileInFlight = true;
            void reconcileNoteMetadataFromServer(noteId, expectedOwnerId, gen, nextSeq);
          }
        }
      }
    },
    [getNoteWrite, hydrateFolderFromServer, updateStoreForOwner]
  );

  const enqueueNoteOp = useCallback(
    (noteId: string, expectedOwnerId: string | null, incoming: PendingNoteOp): Promise<NoteWriteResult> => {
      const gen = sessionGenRef.current;
      const w = getNoteWrite(noteId);
      if (isNoteDeleted(w)) {
        return Promise.resolve({ ok: false, error: 'This note was deleted.' });
      }
      // Invalidate any in-flight reconciliation from an earlier failure before starting new work.
      w.reconcileSeq += 1;
      const existingLocal = storeRef.current.notesById[noteId];
      if (!w.baseRow && existingLocal) {
        w.baseRow = existingLocal;
        w.serverUpdatedAt = existingLocal.updated_at;
      }

      return new Promise<NoteWriteResult>(resolve => {
        if (incoming.kind === 'editor') {
          const existingEditor = w.pendingOps.find(
            (op): op is Extract<PendingNoteOp, { kind: 'editor' }> => op.kind === 'editor'
          );
          if (existingEditor) {
            existingEditor.patch = { ...existingEditor.patch, ...incoming.patch };
            existingEditor.waiters.push(resolve);
          } else {
            w.pendingOps.push({
              kind: 'editor',
              patch: { ...incoming.patch },
              baseRow: incoming.baseRow,
              expectedUpdatedAt: incoming.expectedUpdatedAt,
              waiters: [resolve],
            });
          }
        } else if (incoming.kind === 'move') {
          // Supersede any queued earlier move so only the final committed move resolves `{ ok: true }`.
          const existingIdx = w.pendingOps.findIndex(op => op.kind === 'move');
          if (existingIdx !== -1) {
            const [superseded] = w.pendingOps.splice(existingIdx, 1);
            superseded.waiters.forEach(fn => fn({ ok: false, superseded: true }));
          }
          w.pendingOps.push({
            kind: 'move',
            folderId: incoming.folderId,
            waiters: [resolve],
          });
        } else {
          const existingIdx = w.pendingOps.findIndex(op => op.kind === 'pin');
          if (existingIdx !== -1) {
            const [superseded] = w.pendingOps.splice(existingIdx, 1);
            superseded.waiters.forEach(fn => fn({ ok: false, superseded: true }));
          }
          w.pendingOps.push({
            kind: 'pin',
            isPinned: incoming.isPinned,
            waiters: [resolve],
          });
        }

        if (w.inFlight) return;

        const drain = async () => {
          w.inFlight = true;
          let lastCommittedRow: Note | null = null;
          let lastBatchSucceeded = false;

          try {
            while (w.pendingOps.length > 0 && !isNoteDeleted(w) && sessionGenRef.current === gen) {
              const op = w.pendingOps.shift()!;
              const batchWaiters = op.waiters;
              const patchToWrite: NotePatch =
                op.kind === 'editor'
                  ? op.patch
                  : op.kind === 'move'
                    ? { folder_id: op.folderId }
                    : { is_pinned: op.isPinned };
              const opBaseRow = op.kind === 'editor' ? op.baseRow : w.baseRow;
              const opExpectedUpdatedAt = op.kind === 'editor' ? op.expectedUpdatedAt : w.serverUpdatedAt;
              lastBatchSucceeded = false;

              let settled = false;
              try {
                const attemptWrite = async (candidatePatch: NotePatch, expectedUpdatedAt: string) => {
                  let query = supabase
                    .from('notes')
                    .update(candidatePatch)
                    .eq('id', noteId);
                  if (expectedUpdatedAt) {
                    query = query.eq('updated_at', expectedUpdatedAt);
                  }
                  return query.select('*');
                };

                // If content is unverified after a Realtime disconnect, force a server read + 3-way merge
                // before writing editor fields so we never overwrite remote edits made during the gap.
                const forceConflictCheck = op.kind === 'editor' && w.contentUnverified;
                let data: unknown[] | null = null;
                let writeError: { message: string } | null = null;

                if (!forceConflictCheck) {
                  const res = await attemptWrite(patchToWrite, opExpectedUpdatedAt);
                  data = res.data;
                  writeError = res.error;
                }

                if (sessionGenRef.current !== gen) {
                  settled = true;
                  batchWaiters.forEach(fn => fn({ ok: false, error: 'Session changed.' }));
                  break;
                }

                // If 0 rows matched our expected revision (or forced post-reconnect check), reconcile against server.
                if (!writeError && (!data || data.length === 0)) {
                  const { data: freshRow, error: fetchError } = await supabase
                    .from('notes')
                    .select('*')
                    .eq('id', noteId)
                    .maybeSingle();
                  if (sessionGenRef.current !== gen) {
                    settled = true;
                    batchWaiters.forEach(fn => fn({ ok: false, error: 'Session changed.' }));
                    break;
                  }

                  if (fetchError) {
                    writeError = fetchError;
                  } else if (!freshRow) {
                    w.confirmedDeleted = true;
                    w.optimisticDeleted = false;
                    w.bufferedRemote = null;
                    w.needsMetadataReconcile = false;
                    w.hasFailedEditorDraft = false;
                    updateStoreForOwner(expectedOwnerId, curr => removeNoteFromStore(curr, noteId));
                    settled = true;
                    batchWaiters.forEach(fn => fn({ ok: false, error: 'This note was deleted.' }));
                    continue;
                  } else {
                    const normalizedRemote = normalizeNoteRow(freshRow, w.baseRow ?? undefined);
                    if (!normalizedRemote || normalizedRemote.contentStatus !== 'valid') {
                      if (normalizedRemote?.contentStatus === 'invalid') {
                        w.contentInvalid = true;
                      }
                      if (op.kind === 'editor') w.hasFailedEditorDraft = true;
                      else w.needsMetadataReconcile = true;
                      settled = true;
                      batchWaiters.forEach(fn => fn({ ok: false, error: 'Received invalid note data from server.' }));
                      continue;
                    }
                    const remoteNote = normalizedRemote.note;
                    const mergedPatch = buildConflictMergedPatch(opBaseRow, patchToWrite, remoteNote);
                    w.baseRow = remoteNote;
                    w.serverUpdatedAt = remoteNote.updated_at;
                    w.contentUnverified = false;
                    w.contentInvalid = false;

                    if (Object.keys(mergedPatch).length === 0) {
                      lastCommittedRow = remoteNote;
                      lastBatchSucceeded = true;
                      w.needsMetadataReconcile = false;
                      if (op.kind === 'editor') w.hasFailedEditorDraft = false;
                      settled = true;
                      batchWaiters.forEach(fn => fn({ ok: true, committed: remoteNote }));
                      continue;
                    }

                    const retryRes = await attemptWrite(mergedPatch, remoteNote.updated_at);
                    if (sessionGenRef.current !== gen) {
                      settled = true;
                      batchWaiters.forEach(fn => fn({ ok: false, error: 'Session changed.' }));
                      break;
                    }
                    data = retryRes.data;
                    writeError = retryRes.error;
                  }
                }

                if (writeError || !data || data.length === 0) {
                  const msg = writeError
                    ? getErrorMessage(writeError, 'Could not save changes.')
                    : 'Could not save changes because the note was updated elsewhere.';
                  if (writeError) console.error('Error updating note:', writeError.message);
                  if (op.kind === 'editor') w.hasFailedEditorDraft = true;
                  else w.needsMetadataReconcile = true;
                  settled = true;
                  batchWaiters.forEach(fn => fn({ ok: false, error: msg }));
                } else {
                  const normalizedCommitted = normalizeNoteRow(data[0], w.baseRow ?? undefined);
                  if (!normalizedCommitted || normalizedCommitted.contentStatus !== 'valid') {
                    if (normalizedCommitted?.contentStatus === 'invalid') {
                      w.contentInvalid = true;
                    }
                    if (op.kind === 'editor') w.hasFailedEditorDraft = true;
                    else w.needsMetadataReconcile = true;
                    settled = true;
                    batchWaiters.forEach(fn => fn({ ok: false, error: 'Received invalid note data from server.' }));
                  } else {
                    const committed = normalizedCommitted.note;
                    lastCommittedRow = committed;
                    lastBatchSucceeded = true;
                    w.serverUpdatedAt = committed.updated_at;
                    w.baseRow = committed;
                    w.needsMetadataReconcile = false;
                    w.contentUnverified = false;
                    w.contentInvalid = false;
                    if (op.kind === 'editor') w.hasFailedEditorDraft = false;
                    settled = true;
                    batchWaiters.forEach(fn => fn({ ok: true, committed }));
                  }
                }
              } catch (err) {
                if (sessionGenRef.current === gen) {
                  console.error('Unexpected error updating note:', err);
                }
                if (op.kind === 'editor') w.hasFailedEditorDraft = true;
                else w.needsMetadataReconcile = true;
                if (!settled) {
                  batchWaiters.forEach(fn => fn({ ok: false, error: getErrorMessage(err, 'Could not save changes.') }));
                }
              }
            }
          } finally {
            w.inFlight = false;
            if (sessionGenRef.current !== gen) {
              w.bufferedRemote = null;
              w.needsMetadataReconcile = false;
              w.hasFailedEditorDraft = false;
              rejectPendingOps(w, 'Session changed.');
            } else {
              if (!isNoteDeleted(w)) {
                const buffered = w.bufferedRemote;
                w.bufferedRemote = null;
                if (lastBatchSucceeded) {
                  const refRev = lastCommittedRow ? lastCommittedRow.updated_at : w.serverUpdatedAt;
                  if (buffered && (!refRev || compareNoteRevision(buffered.note.updated_at, refRev) > 0)) {
                    const mergedBuffered: Note =
                      buffered.contentOmitted && lastCommittedRow
                        ? { ...buffered.note, content: lastCommittedRow.content }
                        : buffered.note;
                    w.serverUpdatedAt = mergedBuffered.updated_at;
                    w.baseRow = mergedBuffered;
                    if (w.pendingOps.length === 0) {
                      if (w.hasFailedEditorDraft) {
                        updateStoreForOwner(expectedOwnerId, curr =>
                          curr.notesById[noteId]
                            ? patchNoteInStore(curr, noteId, {
                                folder_id: mergedBuffered.folder_id,
                                is_pinned: mergedBuffered.is_pinned,
                              })
                            : upsertNoteInStore(curr, mergedBuffered, { allowInsert: true, enforceRevision: false })
                        );
                      } else {
                        applyServerNote(expectedOwnerId, mergedBuffered, { allowInsert: true, enforceRevision: false });
                      }
                    }
                    if (!storeRef.current.foldersById[mergedBuffered.folder_id] && !deletedFoldersRef.current.has(mergedBuffered.folder_id)) {
                      void hydrateFolderFromServer(mergedBuffered.folder_id, expectedOwnerId);
                    }
                  } else if (lastCommittedRow && w.pendingOps.length === 0) {
                    if (w.hasFailedEditorDraft) {
                      updateStoreForOwner(expectedOwnerId, curr =>
                        curr.notesById[noteId]
                          ? patchNoteInStore(curr, noteId, {
                              folder_id: lastCommittedRow!.folder_id,
                              is_pinned: lastCommittedRow!.is_pinned,
                            })
                          : upsertNoteInStore(curr, lastCommittedRow!, { allowInsert: true, enforceRevision: false })
                      );
                    } else {
                      applyServerNote(expectedOwnerId, lastCommittedRow, { allowInsert: true, enforceRevision: false });
                    }
                  }
                } else if (
                  buffered &&
                  (!w.serverUpdatedAt || compareNoteRevision(buffered.note.updated_at, w.serverUpdatedAt) > 0)
                ) {
                  if (buffered.contentOmitted && w.contentUnverified) {
                    void hydrateNoteFromServer(noteId, expectedOwnerId, buffered.note.updated_at);
                  } else {
                    const mergedBuffered: Note =
                      buffered.contentOmitted && w.baseRow
                        ? { ...buffered.note, content: w.baseRow.content }
                        : buffered.note;
                    w.serverUpdatedAt = mergedBuffered.updated_at;
                    w.baseRow = mergedBuffered;
                  }
                }

                // Keep `needsMetadataReconcile` set until reconciliation actually applies an authoritative result.
                if (w.needsMetadataReconcile && w.pendingOps.length === 0 && !w.reconcileInFlight) {
                  w.reconcileInFlight = true;
                  const reconcileSeq = ++w.reconcileSeq;
                  void reconcileNoteMetadataFromServer(noteId, expectedOwnerId, gen, reconcileSeq);
                }
              }
              if (isNoteDeleted(w) && w.pendingOps.length > 0) {
                rejectPendingOps(w, 'This note was deleted.');
              }
            }
          }
        };

        void drain();
      });
    },
    [
      applyServerNote,
      getNoteWrite,
      hydrateFolderFromServer,
      hydrateNoteFromServer,
      reconcileNoteMetadataFromServer,
      updateStoreForOwner,
    ]
  );

  const applyHydratedSnapshot = useCallback(
    (
      expectedOwnerId: string,
      hydrated: HydratedStoreResult,
      opts: { pruneMissing: boolean }
    ) => {
      const invalidSet = new Set(hydrated.invalidContentNoteIds);
      for (const n of Object.values(hydrated.store.notesById)) {
        const w = getNoteWrite(n.id);
        if (isNoteDeleted(w) || deletedFoldersRef.current.has(n.folder_id)) continue;

        if (invalidSet.has(n.id)) {
          w.contentInvalid = true;
        } else {
          w.contentInvalid = false;
          w.contentUnverified = false;
        }

        if (!w.serverUpdatedAt || compareNoteRevision(n.updated_at, w.serverUpdatedAt) >= 0) {
          w.serverUpdatedAt = n.updated_at;
          w.baseRow = n;
        }
      }

      if (opts.pruneMissing) {
        for (const [id, w] of noteWrites.current.entries()) {
          if (!Object.prototype.hasOwnProperty.call(hydrated.store.notesById, id)) {
            if (!w.inFlight && w.pendingOps.length === 0) {
              w.confirmedDeleted = true;
              w.optimisticDeleted = false;
            }
          }
        }
      }

      updateStoreForOwner(expectedOwnerId, curr =>
        mergeSnapshotIntoStore(curr, hydrated.store, {
          deletedFolderIds: deletedFoldersRef.current,
          isNoteDeleted: noteId => {
            const w = noteWrites.current.get(noteId);
            return Boolean(w && isNoteDeleted(w));
          },
          isNoteLocallyDirty: noteId => {
            const w = noteWrites.current.get(noteId);
            return Boolean(w && (w.inFlight || w.pendingOps.length > 0));
          },
          hasFailedEditorDraft: noteId => {
            const w = noteWrites.current.get(noteId);
            return Boolean(w && w.hasFailedEditorDraft);
          },
          pruneMissing: opts.pruneMissing,
          isNoteAuthoritativelyNewer: (noteId, snapUpdatedAt) => {
            const w = noteWrites.current.get(noteId);
            return Boolean(w?.serverUpdatedAt && compareNoteRevision(w.serverUpdatedAt, snapUpdatedAt) > 0);
          },
        })
      );
    },
    [getNoteWrite, updateStoreForOwner]
  );

  // Initial fetch + synchronous account reset
  useEffect(() => {
    const gen = ++sessionGenRef.current;
    hasHydratedOrderRef.current = false;
    folderWrites.current.clear();
    noteWrites.current.clear();
    hydratingNotesRef.current.clear();
    pendingHydrationMaxRevRef.current.clear();
    hydratingFoldersRef.current.clear();
    pendingFolderRehydrateRef.current.clear();
    deletedFoldersRef.current.clear();
    folderEventSeqRef.current.clear();

    // Immediately bind store state to the current owner with an empty snapshot so previous-account
    // data can never stay visible or merge with the new account even if the fetch fails.
    setStoreState({ ownerId: userId, store: EMPTY_NOTE_STORE });

    if (!user || !userId) {
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const fetchData = async () => {
      try {
        setError(null);
        setLoading(true);
        const loaded = await fetchNormalizedStore(user);
        if (cancelled || sessionGenRef.current !== gen) return;

        if (loaded.store.folderOrder.length === 0 && storeRef.current.folderOrder.length === 0) {
          await createQuickNotesFolder(user.id);
          if (cancelled || sessionGenRef.current !== gen) return;
          const reloaded = await fetchNormalizedStore(user);
          if (!cancelled && sessionGenRef.current === gen) {
            applyHydratedSnapshot(userId, reloaded, { pruneMissing: false });
            hasHydratedOrderRef.current = true;
          }
        } else {
          applyHydratedSnapshot(userId, loaded, { pruneMissing: false });
          hasHydratedOrderRef.current = true;
        }
      } catch (err) {
        if (cancelled || sessionGenRef.current !== gen) return;
        const errorMessage = getErrorMessage(err, 'An unexpected error occurred while loading your notes.');
        console.error('Error fetching data:', errorMessage);
        console.error('Full error details:', err);

        if (errorMessage.toLowerCase().includes('fetch')) {
          setError('Could not fetch your notes. The server may be unavailable or there might be a network issue.');
        } else {
          setError('An unexpected error occurred while loading your notes.');
        }
      } finally {
        if (!cancelled && sessionGenRef.current === gen) setLoading(false);
      }
    };

    void fetchData();
    return () => {
      cancelled = true;
      sessionGenRef.current += 1;
    };
  }, [userId, applyHydratedSnapshot]);

  const accessToken = session?.access_token ?? null;
  const accessTokenRef = useRef<string | null>(accessToken);
  accessTokenRef.current = accessToken;

  useEffect(() => {
    if (accessToken) {
      supabase.realtime.setAuth(accessToken);
    }
  }, [accessToken]);

  // Realtime subscription with reconnect reconciliation
  useEffect(() => {
    if (!userId || !user) return;
    let active = true;
    const gen = sessionGenRef.current;
    let hasSubscribedOnce = false;
    let needsReconnectRefresh = false;

    if (accessTokenRef.current) {
      supabase.realtime.setAuth(accessTokenRef.current);
    }

    const applyNoteDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      const w = getNoteWrite(deletedId);
      w.confirmedDeleted = true;
      w.optimisticDeleted = false;
      w.bufferedRemote = null;
      w.needsMetadataReconcile = false;
      w.hasFailedEditorDraft = false;
      pendingHydrationMaxRevRef.current.delete(deletedId);
      rejectPendingOps(w, 'This note was deleted.');
      updateStoreForOwner(userId, curr => removeNoteFromStore(curr, deletedId));
    };

    const applyFolderDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      deletedFoldersRef.current.add(deletedId);
      pendingFolderRehydrateRef.current.delete(deletedId);
      folderEventSeqRef.current.set(deletedId, (folderEventSeqRef.current.get(deletedId) ?? 0) + 1);

      // Do NOT tombstone notes solely from stale UI folder_id: Postgres emits individual
      // `delete_events` rows (`entity_type: 'note'`) for cascaded note deletions, while surviving
      // notes moved elsewhere reconcile authoritatively on their own write/hydration lifecycle.
      updateStoreForOwner(userId, curr => removeFolderFromStore(curr, deletedId));
    };

    const handleDbChange = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
      if (!active || sessionGenRef.current !== gen) return;
      try {
        const { eventType, table } = payload;
        const newRecord = 'new' in payload ? (payload.new as Record<string, unknown> | undefined) : undefined;
        const oldRecord = 'old' in payload ? (payload.old as Record<string, unknown> | undefined) : undefined;

        if (table === 'delete_events' && eventType === 'INSERT' && newRecord) {
          const entityType = newRecord.entity_type;
          const entityId = typeof newRecord.entity_id === 'string' ? newRecord.entity_id : undefined;
          if (entityType === 'note') {
            applyNoteDeletion(entityId);
          } else if (entityType === 'folder') {
            applyFolderDeletion(entityId);
          }
          return;
        }

        if (table === 'notes') {
          if ((eventType === 'INSERT' || eventType === 'UPDATE') && newRecord) {
            const noteId = typeof newRecord.id === 'string' ? newRecord.id : '';
            if (!noteId) return;

            const w = getNoteWrite(noteId);
            if (isNoteDeleted(w)) return;

            // Normalize strictly against authoritative server rows ONLY (w.bufferedRemote / w.baseRow),
            // never against optimistic store state, so an unsaved failed draft can never contaminate w.baseRow.
            const authoritativeBase: Note | undefined =
              (w.inFlight || w.pendingOps.length > 0
                ? (w.bufferedRemote?.note ?? w.baseRow)
                : w.baseRow) ?? undefined;

            const normalized = normalizeNoteRow(newRecord, authoritativeBase);
            if (!normalized) return;

            const { note: incomingNote, contentStatus, contentOmitted, needsHydration } = normalized;

            // Never insert an unhydrated empty-content shell or advance revision over unverified post-disconnect
            // content: fetch the complete authoritative row from Supabase first.
            if (
              (!authoritativeBase && (contentOmitted || needsHydration)) ||
              contentStatus === 'invalid' ||
              (contentOmitted && w.contentUnverified)
            ) {
              void hydrateNoteFromServer(noteId, userId, incomingNote.updated_at);
              if (!storeRef.current.foldersById[incomingNote.folder_id] && !deletedFoldersRef.current.has(incomingNote.folder_id)) {
                void hydrateFolderFromServer(incomingNote.folder_id, userId);
              }
              return;
            }

            if (contentStatus === 'valid') {
              w.contentUnverified = false;
              w.contentInvalid = false;
            }

            if (eventType === 'INSERT') {
              if (!w.inFlight && w.pendingOps.length === 0) {
                if (!w.serverUpdatedAt || compareNoteRevision(incomingNote.updated_at, w.serverUpdatedAt) >= 0) {
                  w.serverUpdatedAt = incomingNote.updated_at;
                  w.baseRow = incomingNote;
                }
                if (w.hasFailedEditorDraft) {
                  updateStoreForOwner(userId, curr =>
                    patchNoteInStore(curr, noteId, {
                      folder_id: incomingNote.folder_id,
                      is_pinned: incomingNote.is_pinned,
                    })
                  );
                } else {
                  applyServerNote(userId, incomingNote, { allowInsert: true, enforceRevision: true });
                }
              } else if (
                !w.bufferedRemote ||
                compareNoteRevision(incomingNote.updated_at, w.bufferedRemote.note.updated_at) >= 0
              ) {
                const nextContentOmitted =
                  contentOmitted && (w.bufferedRemote ? w.bufferedRemote.contentOmitted : true);
                w.bufferedRemote = { note: incomingNote, contentOmitted: nextContentOmitted };
              }
            } else {
              // UPDATE
              if (w.inFlight || w.pendingOps.length > 0) {
                if (
                  !w.bufferedRemote ||
                  compareNoteRevision(incomingNote.updated_at, w.bufferedRemote.note.updated_at) >= 0
                ) {
                  const nextContentOmitted =
                    contentOmitted && (w.bufferedRemote ? w.bufferedRemote.contentOmitted : true);
                  w.bufferedRemote = { note: incomingNote, contentOmitted: nextContentOmitted };
                }
                return;
              }
              if (w.serverUpdatedAt && compareNoteRevision(incomingNote.updated_at, w.serverUpdatedAt) < 0) {
                return;
              }
              w.serverUpdatedAt = incomingNote.updated_at;
              w.baseRow = incomingNote;
              if (w.hasFailedEditorDraft) {
                updateStoreForOwner(userId, curr =>
                  patchNoteInStore(curr, noteId, {
                    folder_id: incomingNote.folder_id,
                    is_pinned: incomingNote.is_pinned,
                  })
                );
              } else {
                applyServerNote(userId, incomingNote, { allowInsert: true, enforceRevision: true });
              }
            }

            if (!storeRef.current.foldersById[incomingNote.folder_id] && !deletedFoldersRef.current.has(incomingNote.folder_id)) {
              void hydrateFolderFromServer(incomingNote.folder_id, userId);
            }
            return;
          }

          if (eventType === 'DELETE' && oldRecord) {
            const deletedId = typeof oldRecord.id === 'string' ? oldRecord.id : undefined;
            applyNoteDeletion(deletedId);
            return;
          }
          return;
        }

        if (table === 'folders') {
          if ((eventType === 'INSERT' || eventType === 'UPDATE') && newRecord) {
            const folderId = typeof newRecord.id === 'string' ? newRecord.id : '';
            if (!folderId || deletedFoldersRef.current.has(folderId)) return;

            if (eventType === 'UPDATE') {
              const writes = folderWrites.current.get(folderId);
              if (writes) writes.remoteSeq += 1;
            }

            const existingFolder = storeRef.current.foldersById[folderId];
            const normalized = normalizeFolderRow(newRecord, existingFolder);
            if (!normalized) return;

            if (normalized.needsHydration) {
              void hydrateFolderFromServer(folderId, userId);
              return;
            }

            updateStoreForOwner(userId, curr =>
              upsertFolderInStore(curr, normalized.folder, { prependIfNew: true })
            );
            return;
          }

          if (eventType === 'DELETE' && oldRecord) {
            const deletedId = typeof oldRecord.id === 'string' ? oldRecord.id : undefined;
            applyFolderDeletion(deletedId);
          }
        }
      } catch (err) {
        console.error('Failed to process Realtime payload:', err);
      }
    };

    const userFilter = `user_id=eq.${userId}`;
    const channel = supabase
      .channel(`public-changes-${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notes', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notes', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'folders', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'folders', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'delete_events', filter: userFilter }, handleDbChange)
      .subscribe(status => {
        if (!active || sessionGenRef.current !== gen) return;
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          needsReconnectRefresh = true;
          for (const w of noteWrites.current.values()) {
            w.contentUnverified = true;
          }
        } else if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnce || needsReconnectRefresh) {
            needsReconnectRefresh = false;
            void fetchNormalizedStore(user)
              .then(reloaded => {
                if (!active || sessionGenRef.current !== gen) return;
                applyHydratedSnapshot(userId, reloaded, { pruneMissing: true });
              })
              .catch(err => {
                if (active && sessionGenRef.current === gen) {
                  console.error('Failed to refresh notes after Realtime reconnect:', err);
                }
              });
          }
          hasSubscribedOnce = true;
        }
      });

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [
    userId,
    user,
    applyHydratedSnapshot,
    applyServerNote,
    getNoteWrite,
    hydrateFolderFromServer,
    hydrateNoteFromServer,
    updateStoreForOwner,
  ]);

  const addFolder = useCallback(async (name: string): Promise<string | null> => {
    if (!user || !userId) return 'You must be signed in to create a notebook.';
    const trimmed = name.trim();
    if (!trimmed) return 'Notebook name cannot be empty.';
    const gen = sessionGenRef.current;

    try {
      const { data, error: insertError } = await supabase
        .from('folders')
        .insert({ name: trimmed, user_id: user.id })
        .select()
        .single();
      if (sessionGenRef.current !== gen) return null;

      if (insertError) {
        console.error('Error adding folder:', insertError.message);
        return insertError.code === UNIQUE_VIOLATION
          ? `You already have a notebook named "${trimmed}".`
          : `Could not create notebook: ${insertError.message}`;
      }

      if (data) {
        const normalized = normalizeFolderRow(data);
        if (normalized && !normalized.needsHydration) {
          updateStoreForOwner(userId, curr =>
            upsertFolderInStore(curr, normalized.folder, { prependIfNew: true })
          );
        }
      }
      return null;
    } catch (err) {
      if (sessionGenRef.current !== gen) return null;
      console.error('Unexpected error adding folder:', err);
      return `Could not create notebook: ${getErrorMessage(err, 'Please try again.')}`;
    }
  }, [user, userId, updateStoreForOwner]);

  const deleteFolder = useCallback(async (folderId: string): Promise<string | null> => {
    const gen = sessionGenRef.current;
    const owner = userId;
    const originalFolder = storeRef.current.foldersById[folderId];
    const originalNotes = Object.values(storeRef.current.notesById).filter(n => n.folder_id === folderId);
    const optimisticTombstonedIds: string[] = [];

    deletedFoldersRef.current.add(folderId);
    pendingFolderRehydrateRef.current.delete(folderId);
    folderEventSeqRef.current.set(folderId, (folderEventSeqRef.current.get(folderId) ?? 0) + 1);

    for (const note of originalNotes) {
      const w = getNoteWrite(note.id);
      // Only optimistically tombstone notes that were authoritatively in this folder on the server
      // and have NO active/pending write or buffered move elsewhere; otherwise let the server decide survival.
      const hasActiveOrMovedElsewhere =
        w.inFlight ||
        w.pendingOps.length > 0 ||
        (w.baseRow && w.baseRow.folder_id !== folderId) ||
        (w.bufferedRemote && w.bufferedRemote.note.folder_id !== folderId);
      if (hasActiveOrMovedElsewhere) continue;
      w.optimisticDeleted = true;
      w.bufferedRemote = null;
      optimisticTombstonedIds.push(note.id);
    }

    updateStoreForOwner(owner, curr => removeFolderFromStore(curr, folderId));

    try {
      // public.notes.folder_id has ON DELETE CASCADE, so deleting the folder removes both atomically.
      const { error: folderError } = await supabase.from('folders').delete().eq('id', folderId);
      if (sessionGenRef.current !== gen) return null;
      if (!folderError) {
        optimisticTombstonedIds.forEach(id => {
          const w = getNoteWrite(id);
          w.confirmedDeleted = true;
          w.optimisticDeleted = false;
        });
        return null;
      }

      console.error('Error deleting folder:', folderError.message);
      try {
        const [folderRes, notesRes] = await Promise.all([
          supabase.from('folders').select('*').eq('id', folderId).maybeSingle(),
          supabase.from('notes').select('*').eq('folder_id', folderId).order('updated_at', { ascending: false }),
        ]);
        if (sessionGenRef.current !== gen) return null;
        if (!folderRes.error && !notesRes.error) {
          if (folderRes.data) {
            deletedFoldersRef.current.delete(folderId);
            const normalizedFolder = normalizeFolderRow(folderRes.data, originalFolder);
            const liveNotes = (Array.isArray(notesRes.data) ? notesRes.data : [])
              .map(raw => normalizeNoteRow(raw))
              .filter((r): r is NonNullable<typeof r> => Boolean(r && r.contentStatus === 'valid'))
              .map(r => r.note);
            const liveIds = new Set(liveNotes.map(n => n.id));
            optimisticTombstonedIds.forEach(id => {
              const w = getNoteWrite(id);
              if (liveIds.has(id) && !w.confirmedDeleted) {
                w.optimisticDeleted = false;
              }
            });
            if (normalizedFolder && !normalizedFolder.needsHydration) {
              updateStoreForOwner(owner, curr => {
                let next = upsertFolderInStore(curr, normalizedFolder.folder, { prependIfNew: true });
                for (const note of liveNotes) {
                  if (!getNoteWrite(note.id).confirmedDeleted) {
                    next = upsertNoteInStore(next, note, { allowInsert: true, enforceRevision: false });
                  }
                }
                return next;
              });
            }
          }
          return `Could not delete notebook: ${folderError.message}`;
        }
      } catch (reconcileErr) {
        if (sessionGenRef.current !== gen) return null;
        console.error('Failed to reconcile deleted folder:', reconcileErr);
      }

      if (sessionGenRef.current !== gen) return null;
      if (originalFolder) {
        deletedFoldersRef.current.delete(folderId);
        optimisticTombstonedIds.forEach(id => {
          const w = getNoteWrite(id);
          if (!w.confirmedDeleted) w.optimisticDeleted = false;
        });
        updateStoreForOwner(owner, curr => {
          let next = upsertFolderInStore(curr, originalFolder, { prependIfNew: true });
          for (const note of originalNotes) {
            if (!getNoteWrite(note.id).confirmedDeleted) {
              next = upsertNoteInStore(next, note, { allowInsert: true, enforceRevision: false });
            }
          }
          return next;
        });
      }
      return `Could not delete notebook: ${folderError.message}`;
    } catch (err) {
      if (sessionGenRef.current !== gen) return null;
      console.error('Unexpected error deleting folder:', err);
      if (originalFolder) {
        deletedFoldersRef.current.delete(folderId);
        optimisticTombstonedIds.forEach(id => {
          const w = getNoteWrite(id);
          if (!w.confirmedDeleted) w.optimisticDeleted = false;
        });
        updateStoreForOwner(owner, curr => {
          let next = upsertFolderInStore(curr, originalFolder, { prependIfNew: true });
          for (const note of originalNotes) {
            if (!getNoteWrite(note.id).confirmedDeleted) {
              next = upsertNoteInStore(next, note, { allowInsert: true, enforceRevision: false });
            }
          }
          return next;
        });
      }
      return `Could not delete notebook: ${getErrorMessage(err, 'Please try again.')}`;
    }
  }, [userId, getNoteWrite, updateStoreForOwner]);

  const updateFolder = useCallback(
    async (folderId: string, updates: Partial<Pick<Folder, 'name' | 'color_index'>>): Promise<string | null> => {
      const gen = sessionGenRef.current;
      const owner = userId;
      const sanitizedUpdates: Partial<Pick<FolderRecord, 'name' | 'color_index'>> = {};
      if (typeof updates.name === 'string') {
        const trimmed = updates.name.trim();
        if (!trimmed) return 'Notebook name cannot be empty.';
        sanitizedUpdates.name = trimmed;
      }
      if ('color_index' in updates && typeof updates.color_index === 'number' && Number.isFinite(updates.color_index)) {
        sanitizedUpdates.color_index = updates.color_index;
      }
      if (Object.keys(sanitizedUpdates).length === 0) return null;

      const writes = folderWrites.current.get(folderId) ?? {
        pending: 0,
        failed: false,
        seq: 0,
        remoteSeq: 0,
        batchRemoteSeq: 0,
        baseline: null,
      };
      folderWrites.current.set(folderId, writes);

      if (writes.pending === 0) {
        const current = storeRef.current.foldersById[folderId];
        writes.baseline = current ? { name: current.name, color_index: current.color_index } : null;
        writes.batchRemoteSeq = writes.remoteSeq;
      }
      writes.pending += 1;
      writes.seq += 1;

      updateStoreForOwner(owner, curr => patchFolderInStore(curr, folderId, sanitizedUpdates));

      let updateError: { code?: string; message: string } | null = null;
      try {
        const res = await supabase.from('folders').update(sanitizedUpdates).eq('id', folderId);
        if (res.error) updateError = res.error;
      } catch (err) {
        updateError = { message: getErrorMessage(err, 'Please try again.') };
      }

      if (sessionGenRef.current !== gen) return null;

      writes.pending -= 1;
      if (updateError) {
        console.error('Error updating folder:', updateError.message);
        writes.failed = true;
      } else if (writes.baseline) {
        writes.baseline = {
          name: sanitizedUpdates.name ?? writes.baseline.name,
          color_index: 'color_index' in sanitizedUpdates ? sanitizedUpdates.color_index : writes.baseline.color_index,
        };
      }

      if (writes.pending === 0 && writes.failed) {
        writes.failed = false;
        const seq = writes.seq;
        const remoteSeq = writes.remoteSeq;
        try {
          const { data, error: readError } = await supabase
            .from('folders')
            .select('name, color_index')
            .eq('id', folderId)
            .maybeSingle();
          if (sessionGenRef.current !== gen) return null;
          const fresh: FolderValues | null =
            !readError && data
              ? {
                  name: typeof data.name === 'string' ? data.name : (writes.baseline?.name ?? 'Untitled Notebook'),
                  color_index: typeof data.color_index === 'number' ? data.color_index : undefined,
                }
              : writes.remoteSeq === writes.batchRemoteSeq
                ? writes.baseline
                : null;
          if (fresh && writes.seq === seq && writes.remoteSeq === remoteSeq) {
            updateStoreForOwner(owner, curr => patchFolderInStore(curr, folderId, fresh));
          }
        } catch (reconcileErr) {
          if (sessionGenRef.current !== gen) return null;
          console.error('Failed to reconcile updated folder:', reconcileErr);
          if (writes.baseline && writes.seq === seq && writes.remoteSeq === remoteSeq) {
            updateStoreForOwner(owner, curr => patchFolderInStore(curr, folderId, writes.baseline!));
          }
        }
      }

      if (!updateError) return null;
      return updateError.code === UNIQUE_VIOLATION && sanitizedUpdates.name
        ? `You already have a notebook named "${sanitizedUpdates.name}".`
        : `Could not update notebook: ${updateError.message}`;
    },
    [userId, updateStoreForOwner]
  );

  const reorderFolders = useCallback(
    (reorderedFolders: Folder[]) => {
      const orderedIds = reorderedFolders.map(f => f.id);
      updateStoreForOwner(userId, curr => reorderFoldersInStore(curr, orderedIds));
    },
    [userId, updateStoreForOwner]
  );

  const addNote = useCallback(async (folderId?: string): Promise<{ note: Note; folderId: string } | null> => {
    if (!user || !userId) return null;
    const gen = sessionGenRef.current;
    const currentOrder = storeRef.current.folderOrder;
    const targetFolderId =
      folderId && storeRef.current.foldersById[folderId]
        ? folderId
        : (currentOrder.length > 0 ? currentOrder[0] : null);

    if (!targetFolderId) {
      console.error('No folder available to add a note to.');
      return null;
    }

    const defaultWidth = typeof window !== 'undefined' ? Math.min(window.innerWidth * 1.5, 1600) : 1600;
    const newNotePartial = {
      folder_id: targetFolderId,
      user_id: user.id,
      title: 'Untitled Note',
      content: [
        {
          id: `text-${Date.now()}`,
          type: 'canvas-text',
          x: 0,
          y: 0,
          width: defaultWidth,
          height: 800,
          zIndex: 10,
          content: '',
          style: { bold: false, italic: false },
        } as CanvasTextBlock,
      ],
      paper_style: PaperStyle.Blank,
      paper_color: 'white' as const,
      font_size: 'medium' as const,
      is_pinned: false,
    };

    try {
      const { data, error: insertError } = await supabase
        .from('notes')
        .insert(newNotePartial)
        .select()
        .single();
      if (sessionGenRef.current !== gen) return null;
      if (insertError || !data) {
        if (insertError) console.error('Error adding note:', insertError.message);
        return null;
      }

      const normalized = normalizeNoteRow(data);
      if (!normalized || normalized.contentStatus !== 'valid') return null;
      const newNote = normalized.note;

      const w = getNoteWrite(newNote.id);
      w.serverUpdatedAt = newNote.updated_at;
      w.baseRow = newNote;
      w.contentUnverified = false;
      w.contentInvalid = false;

      updateStoreForOwner(userId, curr =>
        upsertNoteInStore(curr, newNote, { allowInsert: true, enforceRevision: false })
      );
      return { note: newNote, folderId: targetFolderId };
    } catch (err) {
      if (sessionGenRef.current === gen) {
        console.error('Unexpected error adding note:', err);
      }
      return null;
    }
  }, [user, userId, getNoteWrite, updateStoreForOwner]);

  const deleteNote = useCallback(async (_folderId: string, noteId: string): Promise<string | null> => {
    const gen = sessionGenRef.current;
    const owner = userId;
    const originalNote = storeRef.current.notesById[noteId];
    const w = getNoteWrite(noteId);
    w.optimisticDeleted = true;
    w.bufferedRemote = null;
    w.needsMetadataReconcile = false;
    pendingHydrationMaxRevRef.current.delete(noteId);
    rejectPendingOps(w, 'This note was deleted.');

    updateStoreForOwner(owner, curr => removeNoteFromStore(curr, noteId));

    const reconcileFailedDelete = async (failureMessage: string): Promise<string | null> => {
      if (sessionGenRef.current !== gen) return null;
      // If Realtime already confirmed the server deleted this note, do NOT resurrect it.
      if (w.confirmedDeleted) return null;

      try {
        const { data, error: fetchError } = await supabase
          .from('notes')
          .select('*')
          .eq('id', noteId)
          .maybeSingle();
        if (sessionGenRef.current !== gen) return null;
        if (w.confirmedDeleted) return null;

        if (!fetchError) {
          if (!data) {
            w.confirmedDeleted = true;
            w.optimisticDeleted = false;
            return null;
          }
          const normalized = normalizeNoteRow(data, w.baseRow ?? originalNote);
          w.optimisticDeleted = false;
          if (normalized && normalized.contentStatus === 'valid') {
            w.serverUpdatedAt = normalized.note.updated_at;
            w.baseRow = normalized.note;
            updateStoreForOwner(owner, curr =>
              upsertNoteInStore(curr, normalized.note, { allowInsert: true, enforceRevision: false })
            );
          } else if (originalNote) {
            updateStoreForOwner(owner, curr =>
              upsertNoteInStore(curr, originalNote, { allowInsert: true, enforceRevision: false })
            );
          }
          return failureMessage;
        }
      } catch {
        if (sessionGenRef.current !== gen) return null;
      }

      if (!w.confirmedDeleted) {
        w.optimisticDeleted = false;
        if (originalNote) {
          updateStoreForOwner(owner, curr =>
            upsertNoteInStore(curr, originalNote, { allowInsert: true, enforceRevision: false })
          );
        }
      }
      return failureMessage;
    };

    try {
      const { error: deleteError } = await supabase.from('notes').delete().eq('id', noteId);
      if (sessionGenRef.current !== gen) return null;
      if (!deleteError) {
        w.confirmedDeleted = true;
        w.optimisticDeleted = false;
        return null;
      }

      console.error('Error deleting note:', deleteError.message);
      return await reconcileFailedDelete(`Could not delete note: ${deleteError.message}`);
    } catch (err) {
      if (sessionGenRef.current !== gen) return null;
      console.error('Unexpected error deleting note:', err);
      return await reconcileFailedDelete(`Could not delete note: ${getErrorMessage(err, 'Please try again.')}`);
    }
  }, [userId, getNoteWrite, updateStoreForOwner]);

  const updateNote = useCallback(async (_folderId: string, updatedNote: Note): Promise<boolean> => {
    const noteId = updatedNote.id;
    const owner = userId;
    const w = getNoteWrite(noteId);
    const existingLocal = storeRef.current.notesById[noteId];
    if (isNoteDeleted(w) || !existingLocal) {
      return false;
    }

    const existingEditorOp = w.pendingOps.find(
      (op): op is Extract<PendingNoteOp, { kind: 'editor' }> => op.kind === 'editor'
    );
    const baseForDiff = existingEditorOp?.baseRow ?? w.baseRow ?? existingLocal;

    const candidateFields: NotePatch = {
      title: updatedNote.title,
      content: Array.isArray(updatedNote.content) ? updatedNote.content : existingLocal.content,
      paper_style: updatedNote.paper_style,
      paper_color: updatedNote.paper_color,
      font_size: updatedNote.font_size,
    };

    // Never allow fallback content from a malformed REST row to be persisted over server data.
    if (w.contentInvalid) {
      void hydrateNoteFromServer(noteId, owner);
      return false;
    }

    // Only queue editor fields that actually changed vs the editor's baseline (or current in-flight optimistic value)
    // so a queued title/style edit can never overwrite another device's newer body content after a concurrent move.
    const dirtyPatch: NotePatch = {};
    for (const field of EDITOR_NOTE_FIELDS) {
      const differsFromBase = JSON.stringify(candidateFields[field]) !== JSON.stringify(baseForDiff[field]);
      const differsFromLocal =
        (w.inFlight || Boolean(existingEditorOp)) &&
        JSON.stringify(candidateFields[field]) !== JSON.stringify(existingLocal[field]);
      if (differsFromBase || differsFromLocal) {
        (dirtyPatch as Record<string, unknown>)[field] = candidateFields[field];
      }
    }

    if (Object.keys(dirtyPatch).length === 0) {
      return true;
    }

    updateStoreForOwner(owner, curr =>
      patchNoteInStore(curr, noteId, {
        ...dirtyPatch,
        updated_at: new Date().toISOString(),
      })
    );

    const result = await enqueueNoteOp(noteId, owner, {
      kind: 'editor',
      patch: dirtyPatch,
      baseRow: baseForDiff,
      expectedUpdatedAt: existingEditorOp?.expectedUpdatedAt ?? w.serverUpdatedAt,
      waiters: [],
    });
    return result.ok;
  }, [userId, enqueueNoteOp, getNoteWrite, hydrateNoteFromServer, updateStoreForOwner]);

  const togglePinNote = useCallback(async (_folderId: string, noteId: string): Promise<string | null> => {
    const gen = sessionGenRef.current;
    const owner = userId;
    const existing = storeRef.current.notesById[noteId];
    const w = getNoteWrite(noteId);
    if (!existing || isNoteDeleted(w)) return null;

    const nextPinned = !Boolean(existing.is_pinned);
    updateStoreForOwner(owner, curr => patchNoteInStore(curr, noteId, { is_pinned: nextPinned }));

    const result = await enqueueNoteOp(noteId, owner, {
      kind: 'pin',
      isPinned: nextPinned,
      waiters: [],
    });
    if (sessionGenRef.current !== gen || result.ok || result.superseded) return null;

    return result.error || 'Could not update pin status.';
  }, [userId, enqueueNoteOp, getNoteWrite, updateStoreForOwner]);

  const moveNote = useCallback(
    async (noteId: string, _sourceFolderId: string | null, destinationFolderId: string): Promise<MoveNoteResult> => {
      const gen = sessionGenRef.current;
      const owner = userId;
      const existing = storeRef.current.notesById[noteId];
      if (!existing) {
        return { moved: false, error: null };
      }

      const w = getNoteWrite(noteId);
      if (isNoteDeleted(w)) {
        return { moved: false, error: 'This note was deleted.' };
      }

      if (!storeRef.current.foldersById[destinationFolderId]) {
        return { moved: false, error: 'That notebook is no longer available.' };
      }

      if (existing.folder_id === destinationFolderId) {
        return { moved: false, error: null };
      }

      // Instant optimistic move — touches only folder_id + updated_at, preserving full content.
      updateStoreForOwner(owner, curr =>
        patchNoteInStore(curr, noteId, {
          folder_id: destinationFolderId,
          updated_at: new Date().toISOString(),
        })
      );

      const result = await enqueueNoteOp(noteId, owner, {
        kind: 'move',
        folderId: destinationFolderId,
        waiters: [],
      });
      if (sessionGenRef.current !== gen || result.superseded) {
        return { moved: false, error: null };
      }
      if (result.ok) {
        return { moved: true, error: null };
      }

      return {
        moved: false,
        error: result.error ? `Could not move note: ${result.error}` : 'Could not move note. Please try again.',
      };
    },
    [userId, enqueueNoteOp, getNoteWrite, updateStoreForOwner]
  );

  return {
    folders,
    loading,
    error,
    addFolder,
    deleteFolder,
    updateFolder,
    reorderFolders,
    addNote,
    deleteNote,
    updateNote,
    togglePinNote,
    moveNote,
  };
};
