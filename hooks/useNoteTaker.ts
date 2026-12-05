import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Folder, Note, PaperStyle, CanvasTextBlock } from '../types';
import { supabase } from '../supabaseClient';
import { Session, RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import type { NoteEditMeta } from '../components/NoteEditor';
import {
  EMPTY_NOTE_STORE,
  FolderRecord,
  HydratedStoreResult,
  NormalizedNoteStore,
  compareNoteRevision,
  hydrateStore,
  mergeContentBlocks,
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
const REST_PAGE_SIZE = 1000;
const ID_LOOKUP_CHUNK_SIZE = 200;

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
  maxObservedRev: string;
  baseRow: Note | null;
  bufferedRemote: BufferedRemoteNote | null;
  needsMetadataReconcile: boolean;
  reconcileInFlight: boolean;
  hasFailedEditorDraft: boolean;
  contentUnverified: boolean;
  contentInvalid: boolean;
  reconcileSeq: number;
  lastTouchedSeq: number;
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

const extractRawErrorMessage = (err: unknown): string => {
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') {
    return (err as { message: string }).message.trim();
  }
  return '';
};

const isNetworkLikeError = (rawMessage: string): boolean =>
  /failed to fetch|networkerror|load failed|network request failed|err_failed|fetch failed|abort/i.test(rawMessage);

const toFriendlyActionError = (err: unknown, actionVerb: string): string => {
  const raw = extractRawErrorMessage(err);
  if (!raw || isNetworkLikeError(raw)) {
    return `Couldn't ${actionVerb} right now. Check your connection and try again.`;
  }
  if (/row-level security|permission denied|42501|jwt|expired/i.test(raw)) {
    return `Couldn't ${actionVerb}. Your session may have expired — try refreshing or signing in again.`;
  }
  return `Couldn't ${actionVerb}. Please try again.`;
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

type ConflictMergeResult =
  | { ok: true; patch: NotePatch }
  | { ok: false; error: string };

const buildConflictMergedPatch = (
  base: Note | null,
  patch: NotePatch,
  remote: Note
): ConflictMergeResult => {
  if (!base) return { ok: true, patch };
  const merged: NotePatch = {};
  const keys = Object.keys(patch) as EditableNoteField[];
  for (const field of keys) {
    if (field === 'content' && patch.content !== undefined) {
      const localJson = JSON.stringify(patch.content);
      const baseJson = JSON.stringify(base.content);
      const remoteJson = JSON.stringify(remote.content);
      if (localJson === baseJson || localJson === remoteJson) {
        continue;
      }
      if (remoteJson === baseJson) {
        merged.content = patch.content;
        continue;
      }
      const blockMerge = mergeContentBlocks(base.content, patch.content, remote.content);
      if (!blockMerge.ok) {
        return {
          ok: false,
          error: 'This note was also edited on another device. Review or retry saving to avoid losing changes.',
        };
      }
      if (JSON.stringify(blockMerge.merged) !== remoteJson) {
        merged.content = blockMerge.merged;
      }
      continue;
    }

    const isExplicitMetadataCommand = field === 'folder_id' || field === 'is_pinned';
    const shouldApply =
      isExplicitMetadataCommand ||
      JSON.stringify(patch[field]) !== JSON.stringify(base[field]);
    if (shouldApply && JSON.stringify(patch[field]) !== JSON.stringify(remote[field])) {
      (merged as Record<string, unknown>)[field] = patch[field];
    }
  }
  return { ok: true, patch: merged };
};

const checkMfaReauthRequired = async (): Promise<boolean> => {
  try {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error || !data) return false;
    return data.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
  } catch {
    return false;
  }
};

const createQuickNotesFolder = async (userId: string) => {
  const { error } = await supabase.from('folders').insert({ name: 'Quick Notes', user_id: userId });
  if (error && error.code !== UNIQUE_VIOLATION) throw error;
};

/**
 * Keyset-paginated full scan ordered by immutable primary key `id` so concurrent
 * deletes or updates on earlier pages can never shift untouched rows behind the cursor.
 */
const fetchAllUserRows = async (
  table: 'folders' | 'notes',
  userId: string
): Promise<{ rows: unknown[]; complete: boolean }> => {
  const allRows: unknown[] = [];
  let lastId: string | null = null;

  while (true) {
    let query = supabase
      .from(table)
      .select('*')
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .limit(REST_PAGE_SIZE);

    if (lastId !== null) {
      query = query.gt('id', lastId);
    }

    const { data, error } = await query;
    if (error) throw error;
    const page = Array.isArray(data) ? data : [];
    if (page.length === 0) break;
    allRows.push(...page);
    const tail = page[page.length - 1] as { id?: unknown } | undefined;
    const tailId = typeof tail?.id === 'string' ? tail.id : null;
    if (page.length < REST_PAGE_SIZE || !tailId || tailId === lastId) {
      break;
    }
    lastId = tailId;
  }

  return { rows: allRows, complete: true };
};

type FetchedSnapshot = HydratedStoreResult & { complete: boolean };

const fetchExistingIdsByIds = async (
  table: 'folders' | 'notes',
  ids: string[]
): Promise<Set<string> | null> => {
  const existing = new Set<string>();
  for (let i = 0; i < ids.length; i += ID_LOOKUP_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + ID_LOOKUP_CHUNK_SIZE);
    const { data, error } = await supabase.from(table).select('id').in('id', chunk);
    if (error) return null;
    for (const row of Array.isArray(data) ? data : []) {
      if (row && typeof (row as { id?: unknown }).id === 'string') {
        existing.add((row as { id: string }).id);
      }
    }
  }
  return existing;
};

const fetchNormalizedStore = async (userId: string): Promise<FetchedSnapshot> => {
  const [foldersRes, notesRes] = await Promise.all([
    fetchAllUserRows('folders', userId),
    fetchAllUserRows('notes', userId),
  ]);
  const hydrated = hydrateStore(foldersRes.rows, notesRes.rows, readSavedFolderOrder());
  return {
    ...hydrated,
    complete: foldersRes.complete && notesRes.complete,
  };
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
  const hasJoinedRealtimeRef = useRef(false);
  const sessionGenRef = useRef(0);
  const connectionGenRef = useRef(0);
  const mutationSeqRef = useRef(0);
  const folderWrites = useRef(new Map<string, FolderWrites>());
  const folderTouchedSeqRef = useRef(new Map<string, number>());
  const noteWrites = useRef(new Map<string, NoteWriteState>());
  const hydratingNotesRef = useRef(new Set<string>());
  const pendingHydrationMaxRevRef = useRef(new Map<string, string>());
  const hydratingFoldersRef = useRef(new Set<string>());
  const pendingFolderRehydrateRef = useRef(new Set<string>());
  const deletedFoldersRef = useRef(new Set<string>());
  const confirmedDeletedFoldersRef = useRef(new Set<string>());
  const folderEventSeqRef = useRef(new Map<string, number>());

  const [pendingDeletedFolderIds, setPendingDeletedFolderIds] = useState<Set<string>>(() => new Set());
  const [unavailableNoteIds, setUnavailableNoteIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const folders: Folder[] = useMemo(
    () => selectFoldersWithNotes(activeStore, pendingDeletedFolderIds),
    [activeStore, pendingDeletedFolderIds]
  );

  const markNoteUnavailable = useCallback((noteId: string) => {
    setUnavailableNoteIds(prev => (prev.includes(noteId) ? prev : [...prev, noteId]));
  }, []);

  const clearNoteUnavailable = useCallback((noteId: string) => {
    setUnavailableNoteIds(prev => (prev.includes(noteId) ? prev.filter(id => id !== noteId) : prev));
  }, []);

  const touchFolderSeq = useCallback((folderId: string) => {
    folderTouchedSeqRef.current.set(folderId, ++mutationSeqRef.current);
  }, []);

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
        maxObservedRev: '',
        baseRow: null,
        bufferedRemote: null,
        needsMetadataReconcile: false,
        reconcileInFlight: false,
        hasFailedEditorDraft: false,
        contentUnverified: false,
        contentInvalid: false,
        reconcileSeq: 0,
        lastTouchedSeq: 0,
      };
      noteWrites.current.set(noteId, state);
    }
    return state;
  }, []);

  const recordObservedRev = (w: NoteWriteState, rev: string | undefined) => {
    if (rev && (!w.maxObservedRev || compareNoteRevision(rev, w.maxObservedRev) > 0)) {
      w.maxObservedRev = rev;
    }
  };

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
      const startConnGen = connectionGenRef.current;
      const startSeq = folderEventSeqRef.current.get(folderId) ?? 0;
      hydratingFoldersRef.current.add(folderId);
      pendingFolderRehydrateRef.current.delete(folderId);

      let invalidatedByNewerEvent = false;
      try {
        const { data, error: fetchError } = await supabase
          .from('folders')
          .select('*')
          .eq('id', folderId)
          .maybeSingle();
        if (
          sessionGenRef.current !== gen ||
          connectionGenRef.current !== startConnGen ||
          deletedFoldersRef.current.has(folderId)
        ) {
          return;
        }
        if ((folderEventSeqRef.current.get(folderId) ?? 0) !== startSeq) {
          invalidatedByNewerEvent = true;
          return;
        }
        if (fetchError || !data) return;

        const existing = storeRef.current.foldersById[folderId];
        const normalized = normalizeFolderRow(data, existing);
        if (!normalized || normalized.needsHydration) return;
        touchFolderSeq(folderId);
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
          const needsFollowUp =
            connectionGenRef.current === startConnGen &&
            (pendingFolderRehydrateRef.current.has(folderId) || invalidatedByNewerEvent) &&
            !deletedFoldersRef.current.has(folderId) &&
            attempt < MAX_HYDRATION_FOLLOWUPS;
          if (needsFollowUp) {
            pendingFolderRehydrateRef.current.delete(folderId);
            queueMicrotask(() => {
              if (sessionGenRef.current === gen && !deletedFoldersRef.current.has(folderId)) {
                void hydrateFolderFromServer(folderId, expectedOwnerId, attempt + 1);
              }
            });
          }
        }
      }
    },
    [touchFolderSeq, updateStoreForOwner]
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
      const startConnGen = connectionGenRef.current;
      hydratingNotesRef.current.add(noteId);
      let fetchedRev: string | null = null;
      let fetchSucceeded = false;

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
            if (!w.baseRow) {
              w.contentInvalid = true;
              markNoteUnavailable(noteId);
            }
          }
          return;
        }

        const fullNote = normalized.note;
        fetchedRev = fullNote.updated_at;
        fetchSucceeded = true;
        w.lastTouchedSeq = ++mutationSeqRef.current;
        recordObservedRev(w, fullNote.updated_at);
        w.contentInvalid = false;
        clearNoteUnavailable(noteId);
        if (
          hasJoinedRealtimeRef.current &&
          connectionGenRef.current === startConnGen &&
          (!w.maxObservedRev || compareNoteRevision(fullNote.updated_at, w.maxObservedRev) >= 0)
        ) {
          w.contentUnverified = false;
        }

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
          const w = noteWrites.current.get(noteId);
          const satisfied =
            fetchSucceeded &&
            (!requiredRev || (fetchedRev !== null && compareNoteRevision(fetchedRev, requiredRev) >= 0));
          if (satisfied || (w && isNoteDeleted(w))) {
            pendingHydrationMaxRevRef.current.delete(noteId);
          } else if (requiredRev && attempt < MAX_HYDRATION_FOLLOWUPS) {
            if (fetchSucceeded) {
              // Schedule inside finally so early returns (e.g. buffered during write) still trigger follow-up.
              queueMicrotask(() => {
                if (sessionGenRef.current === gen) {
                  void hydrateNoteFromServer(noteId, expectedOwnerId, undefined, attempt + 1);
                }
              });
            } else {
              // Bounded backoff retry on transient REST failure or malformed payload while requiredRev is unsatisfied.
              window.setTimeout(() => {
                const latest = noteWrites.current.get(noteId);
                if (
                  sessionGenRef.current === gen &&
                  (!latest || !isNoteDeleted(latest)) &&
                  pendingHydrationMaxRevRef.current.has(noteId)
                ) {
                  void hydrateNoteFromServer(noteId, expectedOwnerId, undefined, attempt + 1);
                }
              }, 400 * (attempt + 1));
            }
          }
        }
      }
    },
    [applyServerNote, clearNoteUnavailable, getNoteWrite, hydrateFolderFromServer, markNoteUnavailable, updateStoreForOwner]
  );

  const reconcileNoteMetadataFromServer = useCallback(
    async (noteId: string, expectedOwnerId: string | null, gen: number, reconcileSeq: number) => {
      const w = getNoteWrite(noteId);
      const canApply = () =>
        sessionGenRef.current === gen &&
        !isNoteDeleted(w) &&
        !w.inFlight &&
        w.pendingOps.length === 0 &&
        w.reconcileSeq === reconcileSeq;

      const fallbackRestoreFromBase = () => {
        if (!canApply() || !w.baseRow) return;
        w.needsMetadataReconcile = false;
        updateStoreForOwner(expectedOwnerId, curr => {
          if (curr.notesById[noteId]) {
            return patchNoteInStore(curr, noteId, {
              folder_id: w.baseRow!.folder_id,
              is_pinned: w.baseRow!.is_pinned,
              ...(w.hasFailedEditorDraft ? {} : { updated_at: w.baseRow!.updated_at }),
            });
          }
          return upsertNoteInStore(curr, w.baseRow!, { allowInsert: true, enforceRevision: false });
        });
      };

      try {
        const startConnGen = connectionGenRef.current;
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

        w.lastTouchedSeq = ++mutationSeqRef.current;
        recordObservedRev(w, serverRow.updated_at);
        w.serverUpdatedAt = serverRow.updated_at;
        w.baseRow = serverRow;
        w.needsMetadataReconcile = false;
        w.contentInvalid = false;
        clearNoteUnavailable(noteId);
        if (
          hasJoinedRealtimeRef.current &&
          connectionGenRef.current === startConnGen &&
          (!w.maxObservedRev || compareNoteRevision(serverRow.updated_at, w.maxObservedRev) >= 0)
        ) {
          w.contentUnverified = false;
        }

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
          if (w.needsMetadataReconcile && !isNoteDeleted(w) && !w.inFlight && w.pendingOps.length === 0) {
            const nextSeq = ++w.reconcileSeq;
            w.reconcileInFlight = true;
            queueMicrotask(() => {
              if (sessionGenRef.current === gen) {
                void reconcileNoteMetadataFromServer(noteId, expectedOwnerId, gen, nextSeq);
              }
            });
          }
        }
      }
    },
    [clearNoteUnavailable, getNoteWrite, hydrateFolderFromServer, updateStoreForOwner]
  );

  const enqueueNoteOp = useCallback(
    (noteId: string, expectedOwnerId: string | null, incoming: PendingNoteOp): Promise<NoteWriteResult> => {
      const gen = sessionGenRef.current;
      const w = getNoteWrite(noteId);
      if (isNoteDeleted(w)) {
        return Promise.resolve({ ok: false, error: 'This note was deleted.' });
      }
      w.reconcileSeq += 1;
      w.lastTouchedSeq = ++mutationSeqRef.current;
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

                const forceConflictCheck = op.kind === 'editor' && w.contentUnverified;
                let data: unknown[] | null = null;
                let writeError: { message: string } | null = null;
                let opConnGen = connectionGenRef.current;
                let writtenPatch: NotePatch = patchToWrite;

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

                if (!writeError && (!data || data.length === 0)) {
                  const fetchConnGen = connectionGenRef.current;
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
                        if (!w.baseRow) {
                          w.contentInvalid = true;
                          markNoteUnavailable(noteId);
                        }
                      }
                      if (op.kind === 'editor') w.hasFailedEditorDraft = true;
                      else w.needsMetadataReconcile = true;
                      settled = true;
                      batchWaiters.forEach(fn => fn({ ok: false, error: 'Could not verify the latest note content.' }));
                      continue;
                    }
                    const remoteNote = normalizedRemote.note;
                    const mergeResult = buildConflictMergedPatch(opBaseRow, patchToWrite, remoteNote);
                    recordObservedRev(w, remoteNote.updated_at);
                    if (!w.serverUpdatedAt || compareNoteRevision(remoteNote.updated_at, w.serverUpdatedAt) >= 0) {
                      w.baseRow = remoteNote;
                      w.serverUpdatedAt = remoteNote.updated_at;
                    }
                    w.contentInvalid = false;
                    clearNoteUnavailable(noteId);
                    if (
                      hasJoinedRealtimeRef.current &&
                      connectionGenRef.current === fetchConnGen &&
                      (!w.maxObservedRev || compareNoteRevision(remoteNote.updated_at, w.maxObservedRev) >= 0)
                    ) {
                      w.contentUnverified = false;
                    }

                    if ('error' in mergeResult) {
                      const conflictErr = mergeResult.error;
                      w.hasFailedEditorDraft = true;
                      settled = true;
                      batchWaiters.forEach(fn => fn({ ok: false, error: conflictErr }));
                      continue;
                    }

                    const mergedPatch = mergeResult.patch;
                    if (Object.keys(mergedPatch).length === 0) {
                      if (!lastCommittedRow || compareNoteRevision(remoteNote.updated_at, lastCommittedRow.updated_at) >= 0) {
                        lastCommittedRow = remoteNote;
                      }
                      lastBatchSucceeded = true;
                      w.needsMetadataReconcile = false;
                      if (op.kind === 'editor') w.hasFailedEditorDraft = false;
                      settled = true;
                      batchWaiters.forEach(fn => fn({ ok: true, committed: remoteNote }));
                      continue;
                    }

                    writtenPatch = mergedPatch;
                    opConnGen = connectionGenRef.current;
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
                  const actionVerb =
                    op.kind === 'move' ? 'move that note' : op.kind === 'pin' ? 'update pin status' : 'save your changes';
                  const msg = writeError
                    ? toFriendlyActionError(writeError, actionVerb)
                    : 'Your note was updated elsewhere — please try again.';
                  if (writeError) console.error('Error updating note:', writeError.message);
                  if (op.kind === 'editor') w.hasFailedEditorDraft = true;
                  else w.needsMetadataReconcile = true;
                  settled = true;
                  batchWaiters.forEach(fn => fn({ ok: false, error: msg }));
                } else {
                  const normalizedCommitted = normalizeNoteRow(data[0], w.baseRow ?? undefined);
                  if (!normalizedCommitted || normalizedCommitted.contentStatus !== 'valid') {
                    if (normalizedCommitted?.contentStatus === 'invalid') {
                      if (!w.baseRow) {
                        w.contentInvalid = true;
                        markNoteUnavailable(noteId);
                      }
                    }
                    if (op.kind === 'editor') w.hasFailedEditorDraft = true;
                    else w.needsMetadataReconcile = true;
                    settled = true;
                    batchWaiters.forEach(fn => fn({ ok: false, error: 'Could not verify the saved note.' }));
                  } else {
                    const committed = normalizedCommitted.note;
                    w.lastTouchedSeq = ++mutationSeqRef.current;
                    recordObservedRev(w, committed.updated_at);
                    if (!w.serverUpdatedAt || compareNoteRevision(committed.updated_at, w.serverUpdatedAt) >= 0) {
                      w.serverUpdatedAt = committed.updated_at;
                      w.baseRow = committed;
                    }
                    if (!lastCommittedRow || compareNoteRevision(committed.updated_at, lastCommittedRow.updated_at) >= 0) {
                      lastCommittedRow = committed;
                    }
                    // Rebase any queued editor ops onto the fields this op just committed so a queued
                    // undo (A -> B -> A) sees baseline B instead of being skipped as unchanged.
                    const committedFields = Object.keys(writtenPatch) as EditableNoteField[];
                    for (const queuedOp of w.pendingOps) {
                      if (queuedOp.kind === 'editor') {
                        if (queuedOp.baseRow) {
                          const rebased: Record<string, unknown> = { ...queuedOp.baseRow };
                          for (const field of committedFields) {
                            rebased[field] = committed[field];
                          }
                          queuedOp.baseRow = rebased as unknown as Note;
                        }
                        if (queuedOp.expectedUpdatedAt && queuedOp.expectedUpdatedAt === opExpectedUpdatedAt) {
                          queuedOp.expectedUpdatedAt = committed.updated_at;
                        }
                      }
                    }
                    lastBatchSucceeded = true;
                    w.needsMetadataReconcile = false;
                    w.contentInvalid = false;
                    clearNoteUnavailable(noteId);
                    if (
                      hasJoinedRealtimeRef.current &&
                      connectionGenRef.current === opConnGen &&
                      (!w.maxObservedRev || compareNoteRevision(committed.updated_at, w.maxObservedRev) >= 0)
                    ) {
                      w.contentUnverified = false;
                    }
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
                  const actionVerb =
                    op.kind === 'move' ? 'move that note' : op.kind === 'pin' ? 'update pin status' : 'save your changes';
                  batchWaiters.forEach(fn => fn({ ok: false, error: toFriendlyActionError(err, actionVerb) }));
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
                    if (buffered.contentOmitted) {
                      // A concurrent remote update with omitted TOAST content arrived while our write was in flight;
                      // hydrate the exact server row rather than guessing which body belongs to that newer revision.
                      void hydrateNoteFromServer(noteId, expectedOwnerId, buffered.note.updated_at);
                    } else {
                      const mergedBuffered = buffered.note;
                      recordObservedRev(w, mergedBuffered.updated_at);
                      if (!w.serverUpdatedAt || compareNoteRevision(mergedBuffered.updated_at, w.serverUpdatedAt) >= 0) {
                        w.serverUpdatedAt = mergedBuffered.updated_at;
                        w.baseRow = mergedBuffered;
                      }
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
                    }
                  } else if (lastCommittedRow && w.pendingOps.length === 0) {
                    const rowToPublish =
                      w.baseRow && compareNoteRevision(w.baseRow.updated_at, lastCommittedRow.updated_at) > 0
                        ? w.baseRow
                        : lastCommittedRow;
                    if (w.hasFailedEditorDraft) {
                      updateStoreForOwner(expectedOwnerId, curr =>
                        curr.notesById[noteId]
                          ? patchNoteInStore(curr, noteId, {
                              folder_id: rowToPublish.folder_id,
                              is_pinned: rowToPublish.is_pinned,
                            })
                          : upsertNoteInStore(curr, rowToPublish, { allowInsert: true, enforceRevision: false })
                      );
                    } else {
                      applyServerNote(expectedOwnerId, rowToPublish, { allowInsert: true, enforceRevision: false });
                    }
                  }
                } else if (
                  buffered &&
                  (!w.serverUpdatedAt || compareNoteRevision(buffered.note.updated_at, w.serverUpdatedAt) > 0)
                ) {
                  if (buffered.contentOmitted) {
                    void hydrateNoteFromServer(noteId, expectedOwnerId, buffered.note.updated_at);
                  } else {
                    const mergedBuffered = buffered.note;
                    recordObservedRev(w, mergedBuffered.updated_at);
                    w.serverUpdatedAt = mergedBuffered.updated_at;
                    w.baseRow = mergedBuffered;
                    if (w.hasFailedEditorDraft && !w.needsMetadataReconcile && w.pendingOps.length === 0) {
                      updateStoreForOwner(expectedOwnerId, curr =>
                        curr.notesById[noteId]
                          ? patchNoteInStore(curr, noteId, {
                              folder_id: mergedBuffered.folder_id,
                              is_pinned: mergedBuffered.is_pinned,
                            })
                          : upsertNoteInStore(curr, mergedBuffered, { allowInsert: true, enforceRevision: false })
                      );
                    }
                  }
                }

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
      clearNoteUnavailable,
      getNoteWrite,
      hydrateFolderFromServer,
      hydrateNoteFromServer,
      markNoteUnavailable,
      reconcileNoteMetadataFromServer,
      updateStoreForOwner,
    ]
  );

  const applyHydratedSnapshot = useCallback(
    (
      expectedOwnerId: string,
      hydrated: FetchedSnapshot,
      opts: {
        snapshotStartSeq: number;
        snapshotConnGen: number;
        preferSnapshotFolders?: boolean;
        confirmedMissingFolderIds?: ReadonlySet<string>;
        confirmedMissingNoteIds?: ReadonlySet<string>;
      }
    ) => {
      const invalidIdSet = new Set(hydrated.invalidContentNoteIds);
      const connMatches = hasJoinedRealtimeRef.current && connectionGenRef.current === opts.snapshotConnGen;

      for (const invalidId of hydrated.invalidContentNoteIds) {
        const w = getNoteWrite(invalidId);
        // Preserve any valid baseline already loaded in memory; only flag contentInvalid when no valid copy exists.
        if (!w.baseRow) {
          w.contentInvalid = true;
          markNoteUnavailable(invalidId);
        }
      }

      for (const n of Object.values(hydrated.store.notesById)) {
        const w = getNoteWrite(n.id);
        if (isNoteDeleted(w) || deletedFoldersRef.current.has(n.folder_id)) continue;

        recordObservedRev(w, n.updated_at);
        w.contentInvalid = false;
        clearNoteUnavailable(n.id);
        if (
          connMatches &&
          (!w.maxObservedRev || compareNoteRevision(n.updated_at, w.maxObservedRev) >= 0)
        ) {
          w.contentUnverified = false;
        } else if (!hasJoinedRealtimeRef.current) {
          // Loaded before the first Realtime join; hydrate TOAST-omitted updates until post-join refresh verifies content.
          w.contentUnverified = true;
        }

        // If a local write is in flight or queued, buffer the snapshot row instead of mutating w.baseRow
        // out from under drain() so a delayed earlier write response can never publish over a newer snapshot row.
        if (w.inFlight || w.pendingOps.length > 0) {
          if (!w.bufferedRemote || compareNoteRevision(n.updated_at, w.bufferedRemote.note.updated_at) >= 0) {
            w.bufferedRemote = { note: n, contentOmitted: false };
          }
          continue;
        }

        if (!w.serverUpdatedAt || compareNoteRevision(n.updated_at, w.serverUpdatedAt) >= 0) {
          w.serverUpdatedAt = n.updated_at;
          w.baseRow = n;
        }
      }

      if (opts.confirmedMissingFolderIds && opts.confirmedMissingFolderIds.size > 0) {
        for (const folderId of opts.confirmedMissingFolderIds) {
          if (Object.prototype.hasOwnProperty.call(hydrated.store.foldersById, folderId)) continue;
          const fw = folderWrites.current.get(folderId);
          if (fw && fw.pending > 0) continue;
          if ((folderTouchedSeqRef.current.get(folderId) ?? 0) > opts.snapshotStartSeq) continue;
          deletedFoldersRef.current.add(folderId);
          confirmedDeletedFoldersRef.current.add(folderId);
          pendingFolderRehydrateRef.current.delete(folderId);
        }
      }

      if (opts.confirmedMissingNoteIds && opts.confirmedMissingNoteIds.size > 0) {
        for (const id of opts.confirmedMissingNoteIds) {
          if (Object.prototype.hasOwnProperty.call(hydrated.store.notesById, id)) continue;
          if (invalidIdSet.has(id)) continue;
          const w = noteWrites.current.get(id);
          if (!w) continue;
          if (w.lastTouchedSeq > opts.snapshotStartSeq) continue;
          if (!w.inFlight && w.pendingOps.length === 0) {
            w.confirmedDeleted = true;
            w.optimisticDeleted = false;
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
          preferSnapshotFolders: opts.preferSnapshotFolders,
          confirmedMissingFolderIds: opts.confirmedMissingFolderIds,
          confirmedMissingNoteIds: opts.confirmedMissingNoteIds,
          invalidContentNoteIds: invalidIdSet,
          isFolderTouchedAfterStart: folderId => {
            const fw = folderWrites.current.get(folderId);
            if (fw && fw.pending > 0) return true;
            return (folderTouchedSeqRef.current.get(folderId) ?? 0) > opts.snapshotStartSeq;
          },
          isNoteTouchedAfterStart: noteId => {
            const w = noteWrites.current.get(noteId);
            return Boolean(w && w.lastTouchedSeq > opts.snapshotStartSeq);
          },
          isNoteAuthoritativelyNewer: (noteId, snapUpdatedAt) => {
            const w = noteWrites.current.get(noteId);
            return Boolean(w?.serverUpdatedAt && compareNoteRevision(w.serverUpdatedAt, snapUpdatedAt) > 0);
          },
        })
      );
    },
    [clearNoteUnavailable, getNoteWrite, markNoteUnavailable, updateStoreForOwner]
  );

  // Initial fetch + synchronous account reset
  useEffect(() => {
    const gen = ++sessionGenRef.current;
    hasHydratedOrderRef.current = false;
    hasJoinedRealtimeRef.current = false;
    folderWrites.current.clear();
    folderTouchedSeqRef.current.clear();
    noteWrites.current.clear();
    hydratingNotesRef.current.clear();
    pendingHydrationMaxRevRef.current.clear();
    hydratingFoldersRef.current.clear();
    pendingFolderRehydrateRef.current.clear();
    deletedFoldersRef.current.clear();
    confirmedDeletedFoldersRef.current.clear();
    folderEventSeqRef.current.clear();

    setPendingDeletedFolderIds(new Set());
    setUnavailableNoteIds([]);
    setStoreState({ ownerId: userId, store: EMPTY_NOTE_STORE });

    if (!userId) {
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const fetchData = async () => {
      try {
        setError(null);
        setLoading(true);
        const startSeq = ++mutationSeqRef.current;
        const startConnGen = connectionGenRef.current;
        const loaded = await fetchNormalizedStore(userId);
        if (cancelled || sessionGenRef.current !== gen) return;

        if (loaded.store.folderOrder.length === 0 && storeRef.current.folderOrder.length === 0) {
          await createQuickNotesFolder(userId);
          if (cancelled || sessionGenRef.current !== gen) return;
          const reloadStartSeq = ++mutationSeqRef.current;
          const reloadConnGen = connectionGenRef.current;
          const reloaded = await fetchNormalizedStore(userId);
          if (!cancelled && sessionGenRef.current === gen) {
            applyHydratedSnapshot(userId, reloaded, {
              snapshotStartSeq: reloadStartSeq,
              snapshotConnGen: reloadConnGen,
            });
            hasHydratedOrderRef.current = true;
          }
        } else {
          applyHydratedSnapshot(userId, loaded, {
            snapshotStartSeq: startSeq,
            snapshotConnGen: startConnGen,
          });
          hasHydratedOrderRef.current = true;
        }
      } catch (err) {
        if (cancelled || sessionGenRef.current !== gen) return;
        const raw = extractRawErrorMessage(err);
        console.error('Error fetching data:', raw || err);

        if (isNetworkLikeError(raw)) {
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

  // Realtime subscription with connection-generation-guarded post-join & reconnect reconciliation
  useEffect(() => {
    if (!userId) return;
    let active = true;
    const gen = sessionGenRef.current;
    hasJoinedRealtimeRef.current = false;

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
      w.reconcileSeq += 1;
      w.lastTouchedSeq = ++mutationSeqRef.current;
      pendingHydrationMaxRevRef.current.delete(deletedId);
      rejectPendingOps(w, 'This note was deleted.');
      updateStoreForOwner(userId, curr => removeNoteFromStore(curr, deletedId));
    };

    const applyFolderDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      deletedFoldersRef.current.add(deletedId);
      confirmedDeletedFoldersRef.current.add(deletedId);
      pendingFolderRehydrateRef.current.delete(deletedId);
      folderEventSeqRef.current.set(deletedId, (folderEventSeqRef.current.get(deletedId) ?? 0) + 1);
      touchFolderSeq(deletedId);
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

            const authoritativeBase: Note | undefined =
              (w.inFlight || w.pendingOps.length > 0
                ? (w.bufferedRemote?.note ?? w.baseRow)
                : w.baseRow) ?? undefined;

            const normalized = normalizeNoteRow(newRecord, authoritativeBase);
            if (!normalized) return;

            const { note: incomingNote, contentStatus, contentOmitted, needsHydration } = normalized;
            w.lastTouchedSeq = ++mutationSeqRef.current;
            recordObservedRev(w, incomingNote.updated_at);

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
              w.contentInvalid = false;
              clearNoteUnavailable(noteId);
              if (!w.maxObservedRev || compareNoteRevision(incomingNote.updated_at, w.maxObservedRev) >= 0) {
                w.contentUnverified = false;
              }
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
                w.bufferedRemote = { note: incomingNote, contentOmitted };
              }
            } else {
              // UPDATE
              if (w.inFlight || w.pendingOps.length > 0) {
                if (
                  !w.bufferedRemote ||
                  compareNoteRevision(incomingNote.updated_at, w.bufferedRemote.note.updated_at) >= 0
                ) {
                  w.bufferedRemote = { note: incomingNote, contentOmitted };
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

            folderEventSeqRef.current.set(folderId, (folderEventSeqRef.current.get(folderId) ?? 0) + 1);
            touchFolderSeq(folderId);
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
          hasJoinedRealtimeRef.current = false;
          connectionGenRef.current += 1;
          for (const w of noteWrites.current.values()) {
            w.contentUnverified = true;
          }
        } else if (status === 'SUBSCRIBED') {
          // Run an authoritative snapshot refresh after BOTH the initial Realtime join (closing the
          // REST-to-WebSocket subscription gap) and every subsequent reconnect.
          hasJoinedRealtimeRef.current = true;
          const refreshConnGen = ++connectionGenRef.current;
          const snapshotStartSeq = ++mutationSeqRef.current;
          void (async () => {
            try {
              const reloaded = await fetchNormalizedStore(userId);
              if (!active || sessionGenRef.current !== gen || connectionGenRef.current !== refreshConnGen) return;

              // Directly verify any ID absent from the snapshot before pruning/tombstoning.
              const invalidSet = new Set(reloaded.invalidContentNoteIds);
              const candidateMissingNoteIds: string[] = [];
              const seenNoteIds = new Set<string>([
                ...Object.keys(storeRef.current.notesById),
                ...noteWrites.current.keys(),
              ]);
              for (const id of seenNoteIds) {
                if (Object.prototype.hasOwnProperty.call(reloaded.store.notesById, id)) continue;
                if (invalidSet.has(id)) continue;
                const w = noteWrites.current.get(id);
                if (w && (isNoteDeleted(w) || w.inFlight || w.pendingOps.length > 0 || w.lastTouchedSeq > snapshotStartSeq)) {
                  continue;
                }
                candidateMissingNoteIds.push(id);
              }

              const candidateMissingFolderIds: string[] = [];
              for (const id of Object.keys(storeRef.current.foldersById)) {
                if (Object.prototype.hasOwnProperty.call(reloaded.store.foldersById, id)) continue;
                if (deletedFoldersRef.current.has(id)) continue;
                const fw = folderWrites.current.get(id);
                if (fw && fw.pending > 0) continue;
                if ((folderTouchedSeqRef.current.get(id) ?? 0) > snapshotStartSeq) continue;
                candidateMissingFolderIds.push(id);
              }

              const [existingNoteIds, existingFolderIds] = await Promise.all([
                candidateMissingNoteIds.length > 0
                  ? fetchExistingIdsByIds('notes', candidateMissingNoteIds)
                  : Promise.resolve(new Set<string>()),
                candidateMissingFolderIds.length > 0
                  ? fetchExistingIdsByIds('folders', candidateMissingFolderIds)
                  : Promise.resolve(new Set<string>()),
              ]);
              if (!active || sessionGenRef.current !== gen || connectionGenRef.current !== refreshConnGen) return;

              const confirmedMissingNoteIds = new Set<string>();
              if (existingNoteIds !== null) {
                for (const id of candidateMissingNoteIds) {
                  if (!existingNoteIds.has(id)) {
                    confirmedMissingNoteIds.add(id);
                  } else {
                    void hydrateNoteFromServer(id, userId);
                  }
                }
              }

              const confirmedMissingFolderIds = new Set<string>();
              if (existingFolderIds !== null) {
                for (const id of candidateMissingFolderIds) {
                  if (!existingFolderIds.has(id)) {
                    confirmedMissingFolderIds.add(id);
                  } else {
                    void hydrateFolderFromServer(id, userId);
                  }
                }
              }

              applyHydratedSnapshot(userId, reloaded, {
                snapshotStartSeq,
                snapshotConnGen: refreshConnGen,
                preferSnapshotFolders: true,
                confirmedMissingFolderIds,
                confirmedMissingNoteIds,
              });
            } catch (err) {
              if (active && sessionGenRef.current === gen && connectionGenRef.current === refreshConnGen) {
                console.error('Failed to refresh notes after Realtime subscribe:', err);
              }
            }
          })();
        }
      });

    return () => {
      active = false;
      hasJoinedRealtimeRef.current = false;
      connectionGenRef.current += 1;
      supabase.removeChannel(channel);
    };
  }, [
    userId,
    applyHydratedSnapshot,
    applyServerNote,
    clearNoteUnavailable,
    getNoteWrite,
    hydrateFolderFromServer,
    hydrateNoteFromServer,
    touchFolderSeq,
    updateStoreForOwner,
  ]);

  const addFolder = useCallback(async (name: string): Promise<string | null> => {
    if (!user || !userId) return 'Please sign in to create a notebook.';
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
          : toFriendlyActionError(insertError, 'create that notebook');
      }

      if (data) {
        const normalized = normalizeFolderRow(data);
        if (normalized && !normalized.needsHydration) {
          touchFolderSeq(normalized.folder.id);
          updateStoreForOwner(userId, curr =>
            upsertFolderInStore(curr, normalized.folder, { prependIfNew: true })
          );
        }
      }
      return null;
    } catch (err) {
      if (sessionGenRef.current !== gen) return null;
      console.error('Unexpected error adding folder:', err);
      return toFriendlyActionError(err, 'create that notebook');
    }
  }, [user, userId, touchFolderSeq, updateStoreForOwner]);

  const deleteFolder = useCallback(async (folderId: string): Promise<string | null> => {
    const gen = sessionGenRef.current;
    const owner = userId;
    const originalNotes = Object.values(storeRef.current.notesById).filter(n => n.folder_id === folderId);
    const affectedNoteIds = originalNotes.map(n => n.id);

    deletedFoldersRef.current.add(folderId);
    pendingFolderRehydrateRef.current.delete(folderId);
    folderEventSeqRef.current.set(folderId, (folderEventSeqRef.current.get(folderId) ?? 0) + 1);
    touchFolderSeq(folderId);

    // Hide optimistically via projection while keeping child records intact in the store so
    // a failed delete restores 100% of notes (even >1000 notes or notes with pending writes).
    setPendingDeletedFolderIds(prev => {
      const next = new Set(prev);
      next.add(folderId);
      return next;
    });

    const clearPendingHide = () => {
      setPendingDeletedFolderIds(prev => {
        if (!prev.has(folderId)) return prev;
        const next = new Set(prev);
        next.delete(folderId);
        return next;
      });
    };

    const rollbackOptimisticDelete = () => {
      clearPendingHide();
      if (confirmedDeletedFoldersRef.current.has(folderId)) return;
      deletedFoldersRef.current.delete(folderId);
      touchFolderSeq(folderId);
    };

    const finalizeConfirmedDelete = async () => {
      confirmedDeletedFoldersRef.current.add(folderId);
      clearPendingHide();
      // Remove the folder record now (child note removal is handled selectively after survivor check).
      updateStoreForOwner(owner, curr => {
        if (!Object.prototype.hasOwnProperty.call(curr.foldersById, folderId)) return curr;
        const nextFoldersById = { ...curr.foldersById };
        delete nextFoldersById[folderId];
        const nextNotesById: Record<string, Note> = {};
        for (const [id, note] of Object.entries(curr.notesById)) {
          if (note.folder_id !== folderId) {
            nextNotesById[id] = note;
          }
        }
        return {
          foldersById: nextFoldersById,
          folderOrder: curr.folderOrder.filter(id => id !== folderId),
          notesById: nextNotesById,
        };
      });

      // Confirm exact cascade vs surviving moved notes via complete chunked server lookup by ID.
      if (affectedNoteIds.length === 0) return;
      try {
        const lookupConnGen = connectionGenRef.current;
        const existingSurvivorIds = new Set<string>();
        const validSurvivorsById = new Map<string, Note>();
        let lookupComplete = true;

        for (let i = 0; i < affectedNoteIds.length; i += ID_LOOKUP_CHUNK_SIZE) {
          const chunk = affectedNoteIds.slice(i, i + ID_LOOKUP_CHUNK_SIZE);
          const { data: survivorsData, error: survivorsErr } = await supabase
            .from('notes')
            .select('*')
            .in('id', chunk);
          if (sessionGenRef.current !== gen) return;
          if (survivorsErr) {
            lookupComplete = false;
            break;
          }
          for (const raw of Array.isArray(survivorsData) ? survivorsData : []) {
            if (raw && typeof (raw as { id?: unknown }).id === 'string') {
              existingSurvivorIds.add((raw as { id: string }).id);
            }
            const normalized = normalizeNoteRow(raw);
            if (normalized && normalized.contentStatus === 'valid') {
              validSurvivorsById.set(normalized.note.id, normalized.note);
            }
          }
        }

        if (lookupComplete && sessionGenRef.current === gen) {
          for (const noteId of affectedNoteIds) {
            const w = getNoteWrite(noteId);
            // Never resurrect a note that was deleted after the survivor lookup began.
            if (isNoteDeleted(w)) continue;

            if (existingSurvivorIds.has(noteId)) {
              const survivor = validSurvivorsById.get(noteId);
              if (!survivor) {
                if (!w.baseRow) {
                  w.contentInvalid = true;
                  markNoteUnavailable(noteId);
                }
                void hydrateNoteFromServer(noteId, owner);
                continue;
              }
              if (w.serverUpdatedAt && compareNoteRevision(survivor.updated_at, w.serverUpdatedAt) < 0) {
                continue;
              }
              w.lastTouchedSeq = ++mutationSeqRef.current;
              recordObservedRev(w, survivor.updated_at);
              w.contentInvalid = false;
              clearNoteUnavailable(noteId);
              if (
                hasJoinedRealtimeRef.current &&
                connectionGenRef.current === lookupConnGen &&
                (!w.maxObservedRev || compareNoteRevision(survivor.updated_at, w.maxObservedRev) >= 0)
              ) {
                w.contentUnverified = false;
              }
              if (!w.inFlight && w.pendingOps.length === 0) {
                const isNewerOrEqual =
                  !w.serverUpdatedAt || compareNoteRevision(survivor.updated_at, w.serverUpdatedAt) >= 0;
                if (isNewerOrEqual) {
                  w.serverUpdatedAt = survivor.updated_at;
                  w.baseRow = survivor;
                }
                updateStoreForOwner(owner, curr => {
                  if (w.hasFailedEditorDraft && curr.notesById[noteId]) {
                    return isNewerOrEqual
                      ? patchNoteInStore(curr, noteId, {
                          folder_id: survivor.folder_id,
                          is_pinned: survivor.is_pinned,
                        })
                      : curr;
                  }
                  return upsertNoteInStore(curr, survivor, { allowInsert: true, enforceRevision: true });
                });
              } else if (!w.bufferedRemote || compareNoteRevision(survivor.updated_at, w.bufferedRemote.note.updated_at) >= 0) {
                w.bufferedRemote = { note: survivor, contentOmitted: false };
              }
              if (!storeRef.current.foldersById[survivor.folder_id] && !deletedFoldersRef.current.has(survivor.folder_id)) {
                void hydrateFolderFromServer(survivor.folder_id, owner);
              }
            } else {
              w.confirmedDeleted = true;
              w.optimisticDeleted = false;
              w.bufferedRemote = null;
              w.needsMetadataReconcile = false;
              w.reconcileSeq += 1;
              rejectPendingOps(w, 'This notebook was deleted.');
              updateStoreForOwner(owner, curr => removeNoteFromStore(curr, noteId));
            }
          }
        }
      } catch (verifyErr) {
        console.error('Failed to verify surviving notes after folder deletion:', verifyErr);
      }
    };

    try {
      // public.notes.folder_id has ON DELETE CASCADE; .select('id') verifies a row was actually deleted under RLS.
      const { data: deletedRows, error: folderError } = await supabase
        .from('folders')
        .delete()
        .eq('id', folderId)
        .select('id');
      if (sessionGenRef.current !== gen) return null;

      if (!folderError) {
        if (Array.isArray(deletedRows) && deletedRows.length > 0) {
          await finalizeConfirmedDelete();
          return null;
        }
        if (confirmedDeletedFoldersRef.current.has(folderId)) {
          await finalizeConfirmedDelete();
          return null;
        }
        // Zero-row delete under RLS (e.g. MFA enabled on another device) must not silently tombstone a live folder.
        if (await checkMfaReauthRequired()) {
          if (sessionGenRef.current !== gen) return null;
          rollbackOptimisticDelete();
          return 'Please verify your two-factor authentication to delete that notebook.';
        }
        const { data: stillExists, error: checkErr } = await supabase
          .from('folders')
          .select('id')
          .eq('id', folderId)
          .maybeSingle();
        if (sessionGenRef.current !== gen) return null;
        if (!checkErr && !stillExists) {
          await finalizeConfirmedDelete();
          return null;
        }
        rollbackOptimisticDelete();
        return "Couldn't delete that notebook right now. Please try again.";
      }

      console.error('Error deleting folder:', folderError.message);
      rollbackOptimisticDelete();
      return toFriendlyActionError(folderError, 'delete that notebook');
    } catch (err) {
      if (sessionGenRef.current !== gen) return null;
      console.error('Unexpected error deleting folder:', err);
      rollbackOptimisticDelete();
      return toFriendlyActionError(err, 'delete that notebook');
    }
  }, [
    userId,
    clearNoteUnavailable,
    getNoteWrite,
    hydrateFolderFromServer,
    hydrateNoteFromServer,
    markNoteUnavailable,
    touchFolderSeq,
    updateStoreForOwner,
  ]);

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
      touchFolderSeq(folderId);

      updateStoreForOwner(owner, curr => patchFolderInStore(curr, folderId, sanitizedUpdates));

      let updateError: { code?: string; message: string } | null = null;
      try {
        const res = await supabase.from('folders').update(sanitizedUpdates).eq('id', folderId);
        if (res.error) updateError = res.error;
      } catch (err) {
        updateError = { message: extractRawErrorMessage(err) || 'Failed to fetch' };
      }

      if (sessionGenRef.current !== gen) return null;

      writes.pending -= 1;
      if (updateError) {
        console.error('Error updating folder:', updateError.message);
        writes.failed = true;
      } else if (writes.baseline) {
        touchFolderSeq(folderId);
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
        : toFriendlyActionError(updateError, 'update that notebook');
    },
    [userId, touchFolderSeq, updateStoreForOwner]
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
      const startConnGen = connectionGenRef.current;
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
      if (isNoteDeleted(w) || deletedFoldersRef.current.has(newNote.folder_id)) {
        return null;
      }
      w.lastTouchedSeq = ++mutationSeqRef.current;
      recordObservedRev(w, newNote.updated_at);
      w.contentInvalid = false;
      clearNoteUnavailable(newNote.id);
      if (
        hasJoinedRealtimeRef.current &&
        connectionGenRef.current === startConnGen &&
        (!w.maxObservedRev || compareNoteRevision(newNote.updated_at, w.maxObservedRev) >= 0)
      ) {
        w.contentUnverified = false;
      }
      if (!w.inFlight && w.pendingOps.length === 0) {
        if (!w.serverUpdatedAt || compareNoteRevision(newNote.updated_at, w.serverUpdatedAt) >= 0) {
          w.serverUpdatedAt = newNote.updated_at;
          w.baseRow = newNote;
        }
        updateStoreForOwner(userId, curr =>
          upsertNoteInStore(curr, newNote, { allowInsert: true, enforceRevision: true })
        );
      }
      return { note: storeRef.current.notesById[newNote.id] ?? newNote, folderId: targetFolderId };
    } catch (err) {
      if (sessionGenRef.current === gen) {
        console.error('Unexpected error adding note:', err);
      }
      return null;
    }
  }, [user, userId, clearNoteUnavailable, getNoteWrite, updateStoreForOwner]);

  const deleteNote = useCallback(async (_folderId: string, noteId: string): Promise<string | null> => {
    const gen = sessionGenRef.current;
    const owner = userId;
    const originalNote = storeRef.current.notesById[noteId];
    const w = getNoteWrite(noteId);
    w.optimisticDeleted = true;
    w.reconcileSeq += 1;
    w.lastTouchedSeq = ++mutationSeqRef.current;
    w.bufferedRemote = null;
    w.needsMetadataReconcile = false;
    pendingHydrationMaxRevRef.current.delete(noteId);
    rejectPendingOps(w, 'This note was deleted.');

    updateStoreForOwner(owner, curr => removeNoteFromStore(curr, noteId));

    const reconcileFailedDelete = async (failureMessage: string): Promise<string | null> => {
      if (sessionGenRef.current !== gen) return null;
      if (w.confirmedDeleted) {
        updateStoreForOwner(owner, curr => removeNoteFromStore(curr, noteId));
        return null;
      }

      try {
        const startConnGen = connectionGenRef.current;
        const { data, error: fetchError } = await supabase
          .from('notes')
          .select('*')
          .eq('id', noteId)
          .maybeSingle();
        if (sessionGenRef.current !== gen) return null;
        if (w.confirmedDeleted) {
          updateStoreForOwner(owner, curr => removeNoteFromStore(curr, noteId));
          return null;
        }

        if (!fetchError) {
          if (!data) {
            w.confirmedDeleted = true;
            w.optimisticDeleted = false;
            updateStoreForOwner(owner, curr => removeNoteFromStore(curr, noteId));
            return null;
          }
          const normalized = normalizeNoteRow(data, w.baseRow ?? originalNote);
          w.optimisticDeleted = false;
          if (normalized && normalized.contentStatus === 'valid') {
            const restored = normalized.note;
            if (!deletedFoldersRef.current.has(restored.folder_id)) {
              w.lastTouchedSeq = ++mutationSeqRef.current;
              recordObservedRev(w, restored.updated_at);
              w.contentInvalid = false;
              clearNoteUnavailable(noteId);
              if (
                hasJoinedRealtimeRef.current &&
                connectionGenRef.current === startConnGen &&
                (!w.maxObservedRev || compareNoteRevision(restored.updated_at, w.maxObservedRev) >= 0)
              ) {
                w.contentUnverified = false;
              }
              if (!w.serverUpdatedAt || compareNoteRevision(restored.updated_at, w.serverUpdatedAt) >= 0) {
                w.serverUpdatedAt = restored.updated_at;
                w.baseRow = restored;
              }
              updateStoreForOwner(owner, curr =>
                upsertNoteInStore(curr, restored, { allowInsert: true, enforceRevision: true })
              );
              if (!storeRef.current.foldersById[restored.folder_id]) {
                void hydrateFolderFromServer(restored.folder_id, owner);
              }
            }
          } else if (originalNote && !deletedFoldersRef.current.has(originalNote.folder_id)) {
            updateStoreForOwner(owner, curr =>
              upsertNoteInStore(curr, originalNote, { allowInsert: true, enforceRevision: true })
            );
          }
          return failureMessage;
        }
      } catch {
        if (sessionGenRef.current !== gen) return null;
      }

      if (!w.confirmedDeleted) {
        w.optimisticDeleted = false;
        if (originalNote && !deletedFoldersRef.current.has(originalNote.folder_id)) {
          updateStoreForOwner(owner, curr =>
            upsertNoteInStore(curr, originalNote, { allowInsert: true, enforceRevision: true })
          );
        }
      }
      return failureMessage;
    };

    try {
      // .select('id') confirms a row was actually deleted rather than hidden by RLS (e.g. MFA downgrade).
      const { data: deletedRows, error: deleteError } = await supabase
        .from('notes')
        .delete()
        .eq('id', noteId)
        .select('id');
      if (sessionGenRef.current !== gen) return null;
      if (!deleteError) {
        if ((Array.isArray(deletedRows) && deletedRows.length > 0) || w.confirmedDeleted) {
          w.confirmedDeleted = true;
          w.optimisticDeleted = false;
          clearNoteUnavailable(noteId);
          updateStoreForOwner(owner, curr => removeNoteFromStore(curr, noteId));
          return null;
        }
        if (await checkMfaReauthRequired()) {
          if (sessionGenRef.current !== gen) return null;
          w.optimisticDeleted = false;
          if (originalNote && !deletedFoldersRef.current.has(originalNote.folder_id)) {
            updateStoreForOwner(owner, curr =>
              upsertNoteInStore(curr, originalNote, { allowInsert: true, enforceRevision: true })
            );
          }
          return 'Please verify your two-factor authentication to delete that note.';
        }
        return await reconcileFailedDelete("Couldn't delete that note right now. Please try again.");
      }

      console.error('Error deleting note:', deleteError.message);
      return await reconcileFailedDelete(toFriendlyActionError(deleteError, 'delete that note'));
    } catch (err) {
      if (sessionGenRef.current !== gen) return null;
      console.error('Unexpected error deleting note:', err);
      return await reconcileFailedDelete(toFriendlyActionError(err, 'delete that note'));
    }
  }, [userId, clearNoteUnavailable, getNoteWrite, hydrateFolderFromServer, updateStoreForOwner]);

  const updateNote = useCallback(async (_folderId: string, updatedNote: Note, meta?: NoteEditMeta): Promise<boolean> => {
    const noteId = updatedNote.id;
    const owner = userId;
    const w = getNoteWrite(noteId);
    const existingLocal = storeRef.current.notesById[noteId];
    if (isNoteDeleted(w) || !existingLocal) {
      return false;
    }

    if (w.contentInvalid) {
      void hydrateNoteFromServer(noteId, owner);
      return false;
    }

    const existingEditorOp = w.pendingOps.find(
      (op): op is Extract<PendingNoteOp, { kind: 'editor' }> => op.kind === 'editor'
    );

    // Prefer the editor's own baseline & revision so a title edit on a draft opened at rev1
    // never treats rev1's unchanged body as an edit against another device's rev2 body.
    const baseForDiff = existingEditorOp?.baseRow ?? meta?.baseRow ?? w.baseRow ?? existingLocal;
    const expectedUpdatedAt = existingEditorOp?.expectedUpdatedAt ?? meta?.baseUpdatedAt ?? w.serverUpdatedAt;

    const candidateFields: NotePatch = {
      title: updatedNote.title,
      content: Array.isArray(updatedNote.content) ? updatedNote.content : existingLocal.content,
      paper_style: updatedNote.paper_style,
      paper_color: updatedNote.paper_color,
      font_size: updatedNote.font_size,
    };

    const dirtyPatch: NotePatch = {};
    if (meta) {
      for (const field of meta.dirtyFields) {
        (dirtyPatch as Record<string, unknown>)[field] = candidateFields[field];
      }
    } else {
      for (const field of EDITOR_NOTE_FIELDS) {
        const differsFromBase = JSON.stringify(candidateFields[field]) !== JSON.stringify(baseForDiff[field]);
        const differsFromLocal =
          (w.inFlight || Boolean(existingEditorOp)) &&
          JSON.stringify(candidateFields[field]) !== JSON.stringify(existingLocal[field]);
        if (differsFromBase || differsFromLocal) {
          (dirtyPatch as Record<string, unknown>)[field] = candidateFields[field];
        }
      }
    }

    if (Object.keys(dirtyPatch).length === 0) {
      return true;
    }

    // Keep note.updated_at strictly authoritative (server-stamped) so a fast device clock
    // can never poison NoteEditor's baseline revision check.
    updateStoreForOwner(owner, curr => patchNoteInStore(curr, noteId, dirtyPatch));

    const result = await enqueueNoteOp(noteId, owner, {
      kind: 'editor',
      patch: dirtyPatch,
      baseRow: baseForDiff,
      expectedUpdatedAt,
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

    return result.error || "Couldn't update pin status right now. Please try again.";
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

      // Keep note.updated_at strictly authoritative (server-stamped); do not stamp device clock.
      updateStoreForOwner(owner, curr =>
        patchNoteInStore(curr, noteId, {
          folder_id: destinationFolderId,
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
        error: result.error || "Couldn't move that note right now. Please try again.",
      };
    },
    [userId, enqueueNoteOp, getNoteWrite, updateStoreForOwner]
  );

  const retryUnavailableNotes = useCallback(() => {
    if (!userId) return;
    for (const noteId of unavailableNoteIds) {
      void hydrateNoteFromServer(noteId, userId);
    }
  }, [userId, unavailableNoteIds, hydrateNoteFromServer]);

  return {
    folders,
    loading,
    error,
    unavailableNoteCount: unavailableNoteIds.length,
    retryUnavailableNotes,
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
