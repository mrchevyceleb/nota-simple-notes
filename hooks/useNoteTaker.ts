import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Folder, Note, PaperStyle, CanvasTextBlock } from '../types';
import { supabase } from '../supabaseClient';
import { Session, User, RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import {
  EMPTY_NOTE_STORE,
  FolderRecord,
  NormalizedNoteStore,
  compareNoteRevision,
  hydrateStore,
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
  error?: string;
  committed?: Note;
};

type BufferedRemoteNote = {
  note: Note;
  contentOmitted: boolean;
};

type NoteWriteState = {
  inFlight: boolean;
  queuedPatch: NotePatch | null;
  deleted: boolean;
  serverUpdatedAt: string;
  baseRow: Note | null;
  bufferedRemote: BufferedRemoteNote | null;
  needsMetadataReconcile: boolean;
  hasFailedEditorDraft: boolean;
  reconcileSeq: number;
  waiters: Array<(res: NoteWriteResult) => void>;
};

const EDITOR_NOTE_FIELDS: ReadonlyArray<EditableNoteField> = [
  'title',
  'content',
  'paper_style',
  'paper_color',
  'font_size',
];

const METADATA_NOTE_FIELDS: ReadonlyArray<EditableNoteField> = ['folder_id', 'is_pinned'];

const hasAnyField = (patch: NotePatch, fields: ReadonlyArray<EditableNoteField>): boolean =>
  fields.some(field => Object.prototype.hasOwnProperty.call(patch, field));

export interface MoveNoteResult {
  moved: boolean;
  error: string | null;
}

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

const fetchNormalizedStore = async (user: User): Promise<NormalizedNoteStore> => {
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
  const [store, setStore] = useState<NormalizedNoteStore>(EMPTY_NOTE_STORE);
  const storeRef = useRef<NormalizedNoteStore>(store);
  storeRef.current = store;

  const hasHydratedOrderRef = useRef(false);
  const sessionGenRef = useRef(0);
  const folderWrites = useRef(new Map<string, FolderWrites>());
  const noteWrites = useRef(new Map<string, NoteWriteState>());
  const hydratingNotesRef = useRef(new Set<string>());
  const hydratingFoldersRef = useRef(new Set<string>());
  const deletedFoldersRef = useRef(new Set<string>());
  const folderEventSeqRef = useRef(new Map<string, number>());

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const folders: Folder[] = useMemo(() => selectFoldersWithNotes(store), [store]);

  const user = session?.user;
  const userId = user?.id;

  const getNoteWrite = useCallback((noteId: string): NoteWriteState => {
    let state = noteWrites.current.get(noteId);
    if (!state) {
      state = {
        inFlight: false,
        queuedPatch: null,
        deleted: false,
        serverUpdatedAt: '',
        baseRow: null,
        bufferedRemote: null,
        needsMetadataReconcile: false,
        hasFailedEditorDraft: false,
        reconcileSeq: 0,
        waiters: [],
      };
      noteWrites.current.set(noteId, state);
    }
    return state;
  }, []);

  // Persist folder order cleanly outside React state updaters so storage errors can never crash render.
  useEffect(() => {
    if (!userId || !hasHydratedOrderRef.current) return;
    writeSavedFolderOrder(store.folderOrder);
  }, [userId, store.folderOrder]);

  const applyServerNote = useCallback(
    (serverNote: Note, opts?: { allowInsert?: boolean; enforceRevision?: boolean }) => {
      setStore(curr =>
        upsertNoteInStore(curr, serverNote, {
          allowInsert: opts?.allowInsert ?? false,
          enforceRevision: opts?.enforceRevision ?? true,
        })
      );
    },
    []
  );

  const hydrateFolderFromServer = useCallback(async (folderId: string) => {
    if (!folderId || hydratingFoldersRef.current.has(folderId) || deletedFoldersRef.current.has(folderId)) return;
    const gen = sessionGenRef.current;
    const startSeq = folderEventSeqRef.current.get(folderId) ?? 0;
    hydratingFoldersRef.current.add(folderId);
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
      setStore(curr => upsertFolderInStore(curr, normalized.folder, { prependIfNew: true }));
    } catch (err) {
      if (sessionGenRef.current === gen) {
        console.error('Failed to hydrate folder from server:', err);
      }
    } finally {
      if (sessionGenRef.current === gen) {
        hydratingFoldersRef.current.delete(folderId);
      }
    }
  }, []);

  const hydrateNoteFromServer = useCallback(async (noteId: string) => {
    if (!noteId || hydratingNotesRef.current.has(noteId)) return;
    const gen = sessionGenRef.current;
    hydratingNotesRef.current.add(noteId);
    try {
      const { data, error: fetchError } = await supabase
        .from('notes')
        .select('*')
        .eq('id', noteId)
        .maybeSingle();
      if (sessionGenRef.current !== gen || fetchError || !data) return;
      const w = getNoteWrite(noteId);
      if (w.deleted) return;
      const existing = w.baseRow ?? undefined;
      const normalized = normalizeNoteRow(data, existing);
      if (!normalized || normalized.contentOmitted) return;

      if (w.inFlight || w.queuedPatch) {
        if (
          !w.bufferedRemote ||
          compareNoteRevision(normalized.note.updated_at, w.bufferedRemote.note.updated_at) >= 0
        ) {
          w.bufferedRemote = { note: normalized.note, contentOmitted: false };
        }
        return;
      }

      if (!w.serverUpdatedAt || compareNoteRevision(normalized.note.updated_at, w.serverUpdatedAt) >= 0) {
        w.serverUpdatedAt = normalized.note.updated_at;
        w.baseRow = normalized.note;
        if (w.hasFailedEditorDraft) {
          setStore(curr =>
            patchNoteInStore(curr, noteId, {
              folder_id: normalized.note.folder_id,
              is_pinned: normalized.note.is_pinned,
            })
          );
        } else {
          applyServerNote(normalized.note, { allowInsert: true, enforceRevision: false });
        }
      }
      if (!storeRef.current.foldersById[normalized.note.folder_id]) {
        void hydrateFolderFromServer(normalized.note.folder_id);
      }
    } catch (err) {
      if (sessionGenRef.current === gen) {
        console.error('Failed to hydrate note from server:', err);
      }
    } finally {
      if (sessionGenRef.current === gen) {
        hydratingNotesRef.current.delete(noteId);
      }
    }
  }, [applyServerNote, getNoteWrite, hydrateFolderFromServer]);

  const reconcileNoteMetadataFromServer = useCallback(
    async (noteId: string, gen: number, reconcileSeq: number) => {
      const w = getNoteWrite(noteId);
      const canApply = () =>
        sessionGenRef.current === gen &&
        !w.deleted &&
        !w.inFlight &&
        !w.queuedPatch &&
        w.reconcileSeq === reconcileSeq;

      const fallbackRestoreFromBase = () => {
        if (!canApply() || !w.baseRow) return;
        setStore(curr =>
          patchNoteInStore(curr, noteId, {
            folder_id: w.baseRow!.folder_id,
            is_pinned: w.baseRow!.is_pinned,
            ...(w.hasFailedEditorDraft ? {} : { updated_at: w.baseRow!.updated_at }),
          })
        );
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
          w.deleted = true;
          setStore(curr => removeNoteFromStore(curr, noteId));
          return;
        }

        const normalized = normalizeNoteRow(data, w.baseRow ?? undefined);
        if (!normalized || normalized.contentOmitted) {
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

        if (w.hasFailedEditorDraft) {
          setStore(curr =>
            patchNoteInStore(curr, noteId, {
              folder_id: serverRow.folder_id,
              is_pinned: serverRow.is_pinned,
            })
          );
        } else {
          setStore(curr => upsertNoteInStore(curr, serverRow, { allowInsert: false, enforceRevision: false }));
        }

        if (!storeRef.current.foldersById[serverRow.folder_id]) {
          void hydrateFolderFromServer(serverRow.folder_id);
        }
      } catch {
        fallbackRestoreFromBase();
      }
    },
    [getNoteWrite, hydrateFolderFromServer]
  );

  const enqueueNotePatch = useCallback(
    (noteId: string, patch: NotePatch): Promise<NoteWriteResult> => {
      const gen = sessionGenRef.current;
      const w = getNoteWrite(noteId);
      if (w.deleted) {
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
        w.queuedPatch = { ...(w.queuedPatch ?? {}), ...patch };
        w.waiters.push(resolve);
        if (w.inFlight) return;

        const drain = async () => {
          w.inFlight = true;
          let lastCommittedRow: Note | null = null;
          let lastBatchSucceeded = false;

          try {
            while (w.queuedPatch && !w.deleted && sessionGenRef.current === gen) {
              const patchToWrite = w.queuedPatch;
              w.queuedPatch = null;
              const batchWaiters = w.waiters.splice(0);
              const touchedEditor = hasAnyField(patchToWrite, EDITOR_NOTE_FIELDS);
              const touchedMetadata = hasAnyField(patchToWrite, METADATA_NOTE_FIELDS);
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

                let { data, error: writeError } = await attemptWrite(patchToWrite, w.serverUpdatedAt);
                if (sessionGenRef.current !== gen) {
                  settled = true;
                  batchWaiters.forEach(fn => fn({ ok: false, error: 'Session changed.' }));
                  break;
                }

                // If 0 rows matched our base revision, check whether the note was deleted or edited remotely.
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
                    w.deleted = true;
                    w.queuedPatch = null;
                    w.bufferedRemote = null;
                    w.needsMetadataReconcile = false;
                    w.hasFailedEditorDraft = false;
                    setStore(curr => removeNoteFromStore(curr, noteId));
                    settled = true;
                    batchWaiters.forEach(fn => fn({ ok: false, error: 'This note was deleted.' }));
                    continue;
                  } else {
                    const normalizedRemote = normalizeNoteRow(freshRow, w.baseRow ?? undefined);
                    if (!normalizedRemote || normalizedRemote.contentOmitted) {
                      if (touchedEditor) w.hasFailedEditorDraft = true;
                      if (touchedMetadata) w.needsMetadataReconcile = true;
                      settled = true;
                      batchWaiters.forEach(fn => fn({ ok: false, error: 'Received invalid note data from server.' }));
                      continue;
                    }
                    const remoteNote = normalizedRemote.note;
                    const mergedPatch = buildConflictMergedPatch(w.baseRow, patchToWrite, remoteNote);
                    w.baseRow = remoteNote;
                    w.serverUpdatedAt = remoteNote.updated_at;

                    if (Object.keys(mergedPatch).length === 0) {
                      lastCommittedRow = remoteNote;
                      lastBatchSucceeded = true;
                      if (touchedEditor) w.hasFailedEditorDraft = false;
                      if (touchedMetadata) w.needsMetadataReconcile = false;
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
                  if (touchedEditor) w.hasFailedEditorDraft = true;
                  if (touchedMetadata) w.needsMetadataReconcile = true;
                  settled = true;
                  batchWaiters.forEach(fn => fn({ ok: false, error: msg }));
                } else {
                  const normalizedCommitted = normalizeNoteRow(data[0], w.baseRow ?? undefined);
                  if (!normalizedCommitted || normalizedCommitted.contentOmitted) {
                    if (touchedEditor) w.hasFailedEditorDraft = true;
                    if (touchedMetadata) w.needsMetadataReconcile = true;
                    settled = true;
                    batchWaiters.forEach(fn => fn({ ok: false, error: 'Received invalid note data from server.' }));
                  } else {
                    const committed = normalizedCommitted.note;
                    lastCommittedRow = committed;
                    lastBatchSucceeded = true;
                    w.serverUpdatedAt = committed.updated_at;
                    w.baseRow = committed;
                    w.needsMetadataReconcile = false;
                    if (touchedEditor) w.hasFailedEditorDraft = false;
                    settled = true;
                    batchWaiters.forEach(fn => fn({ ok: true, committed }));
                  }
                }
              } catch (err) {
                if (sessionGenRef.current === gen) {
                  console.error('Unexpected error updating note:', err);
                }
                if (touchedEditor) w.hasFailedEditorDraft = true;
                if (touchedMetadata) w.needsMetadataReconcile = true;
                if (!settled) {
                  batchWaiters.forEach(fn => fn({ ok: false, error: getErrorMessage(err, 'Could not save changes.') }));
                }
              }
            }
          } finally {
            w.inFlight = false;
            if (sessionGenRef.current !== gen) {
              w.queuedPatch = null;
              w.bufferedRemote = null;
              w.needsMetadataReconcile = false;
              w.hasFailedEditorDraft = false;
              w.waiters.splice(0).forEach(fn => fn({ ok: false, error: 'Session changed.' }));
            } else {
              if (!w.deleted) {
                const buffered = w.bufferedRemote;
                w.bufferedRemote = null;
                if (lastBatchSucceeded) {
                  const refRev = lastCommittedRow ? lastCommittedRow.updated_at : w.serverUpdatedAt;
                  if (buffered && (!refRev || compareNoteRevision(buffered.note.updated_at, refRev) > 0)) {
                    // If the buffered Realtime UPDATE omitted unchanged TOASTed content, preserve our committed content.
                    const mergedBuffered: Note =
                      buffered.contentOmitted && lastCommittedRow
                        ? { ...buffered.note, content: lastCommittedRow.content }
                        : buffered.note;
                    w.serverUpdatedAt = mergedBuffered.updated_at;
                    w.baseRow = mergedBuffered;
                    if (!w.queuedPatch) {
                      if (w.hasFailedEditorDraft) {
                        setStore(curr =>
                          patchNoteInStore(curr, noteId, {
                            folder_id: mergedBuffered.folder_id,
                            is_pinned: mergedBuffered.is_pinned,
                          })
                        );
                      } else {
                        applyServerNote(mergedBuffered, { allowInsert: true, enforceRevision: false });
                      }
                    }
                    if (!storeRef.current.foldersById[mergedBuffered.folder_id]) {
                      void hydrateFolderFromServer(mergedBuffered.folder_id);
                    }
                  } else if (lastCommittedRow && !w.queuedPatch) {
                    if (w.hasFailedEditorDraft) {
                      setStore(curr =>
                        patchNoteInStore(curr, noteId, {
                          folder_id: lastCommittedRow!.folder_id,
                          is_pinned: lastCommittedRow!.is_pinned,
                        })
                      );
                    } else {
                      applyServerNote(lastCommittedRow, { allowInsert: true, enforceRevision: false });
                    }
                  }
                } else if (
                  buffered &&
                  (!w.serverUpdatedAt || compareNoteRevision(buffered.note.updated_at, w.serverUpdatedAt) > 0)
                ) {
                  const mergedBuffered: Note =
                    buffered.contentOmitted && w.baseRow
                      ? { ...buffered.note, content: w.baseRow.content }
                      : buffered.note;
                  w.serverUpdatedAt = mergedBuffered.updated_at;
                  w.baseRow = mergedBuffered;
                }

                // If any move/pin failed and no newer write is queued, reconcile authoritative metadata cleanly.
                if (w.needsMetadataReconcile && !w.queuedPatch) {
                  w.needsMetadataReconcile = false;
                  const reconcileSeq = ++w.reconcileSeq;
                  void reconcileNoteMetadataFromServer(noteId, gen, reconcileSeq);
                }
              }
              if (w.deleted && w.waiters.length > 0) {
                w.waiters.splice(0).forEach(fn => fn({ ok: false, error: 'This note was deleted.' }));
              }
            }
          }
        };

        void drain();
      });
    },
    [applyServerNote, getNoteWrite, hydrateFolderFromServer, reconcileNoteMetadataFromServer]
  );

  // Initial fetch + reset on account change
  useEffect(() => {
    const gen = ++sessionGenRef.current;
    hasHydratedOrderRef.current = false;
    folderWrites.current.clear();
    noteWrites.current.clear();
    hydratingNotesRef.current.clear();
    hydratingFoldersRef.current.clear();
    deletedFoldersRef.current.clear();
    folderEventSeqRef.current.clear();

    if (!user) {
      setStore(EMPTY_NOTE_STORE);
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

        const seedNoteState = (nextStore: NormalizedNoteStore) => {
          for (const n of Object.values(nextStore.notesById)) {
            const w = getNoteWrite(n.id);
            if (!w.serverUpdatedAt || compareNoteRevision(n.updated_at, w.serverUpdatedAt) >= 0) {
              w.serverUpdatedAt = n.updated_at;
              w.baseRow = n;
            }
          }
        };

        if (loaded.folderOrder.length === 0) {
          await createQuickNotesFolder(user.id);
          if (cancelled || sessionGenRef.current !== gen) return;
          const reloaded = await fetchNormalizedStore(user);
          if (!cancelled && sessionGenRef.current === gen) {
            seedNoteState(reloaded);
            hasHydratedOrderRef.current = true;
            setStore(reloaded);
          }
        } else {
          seedNoteState(loaded);
          hasHydratedOrderRef.current = true;
          setStore(loaded);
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
  }, [userId, getNoteWrite]);

  const accessToken = session?.access_token ?? null;
  const accessTokenRef = useRef<string | null>(accessToken);
  accessTokenRef.current = accessToken;

  useEffect(() => {
    if (accessToken) {
      supabase.realtime.setAuth(accessToken);
    }
  }, [accessToken]);

  // Realtime subscription
  useEffect(() => {
    if (!userId) return;
    let active = true;
    if (accessTokenRef.current) {
      supabase.realtime.setAuth(accessTokenRef.current);
    }

    const applyNoteDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      const w = getNoteWrite(deletedId);
      w.deleted = true;
      w.queuedPatch = null;
      w.bufferedRemote = null;
      w.waiters.splice(0).forEach(fn => fn({ ok: false, error: 'This note was deleted.' }));
      setStore(curr => removeNoteFromStore(curr, deletedId));
    };

    const applyFolderDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      deletedFoldersRef.current.add(deletedId);
      folderEventSeqRef.current.set(deletedId, (folderEventSeqRef.current.get(deletedId) ?? 0) + 1);

      // Do NOT tombstone notes solely from stale UI folder_id: a note with an in-flight save or
      // buffered move to another folder may have survived on the server. Postgres emits individual
      // `delete_events` rows (`entity_type: 'note'`) for every cascaded note deletion, and any
      // in-flight write resolves its own survival/deletion authoritatively against the server.
      setStore(curr => removeFolderFromStore(curr, deletedId));
    };

    const handleDbChange = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
      if (!active) return;
      try {
        const { eventType, table } = payload;
        const newRecord = 'new' in payload ? (payload.new as Record<string, unknown> | undefined) : undefined;
        const oldRecord = 'old' in payload ? (payload.old as Record<string, unknown> | undefined) : undefined;

        // RLS-enforced delete notifications delivered through public.delete_events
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
            if (w.deleted) return;

            // Normalize strictly against authoritative server rows ONLY (w.bufferedRemote / w.baseRow),
            // never against optimistic store state, so an unsaved failed draft can never contaminate w.baseRow.
            const authoritativeBase: Note | undefined =
              (w.inFlight || w.queuedPatch
                ? (w.bufferedRemote?.note ?? w.baseRow)
                : w.baseRow) ?? undefined;

            const normalized = normalizeNoteRow(newRecord, authoritativeBase);
            if (!normalized) return;

            const { note: incomingNote, contentOmitted, needsHydration } = normalized;

            // Never insert an unhydrated empty-content shell for a note without an authoritative server baseline:
            // fetch the complete row from Supabase first so editing can never overwrite server content.
            if (!authoritativeBase && (contentOmitted || needsHydration)) {
              void hydrateNoteFromServer(noteId);
              if (!storeRef.current.foldersById[incomingNote.folder_id]) {
                void hydrateFolderFromServer(incomingNote.folder_id);
              }
              return;
            }

            if (eventType === 'INSERT') {
              if (!w.inFlight && !w.queuedPatch) {
                if (!w.serverUpdatedAt || compareNoteRevision(incomingNote.updated_at, w.serverUpdatedAt) >= 0) {
                  w.serverUpdatedAt = incomingNote.updated_at;
                  w.baseRow = incomingNote;
                }
                if (w.hasFailedEditorDraft) {
                  setStore(curr =>
                    patchNoteInStore(curr, noteId, {
                      folder_id: incomingNote.folder_id,
                      is_pinned: incomingNote.is_pinned,
                    })
                  );
                } else {
                  applyServerNote(incomingNote, { allowInsert: true, enforceRevision: true });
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
              if (w.inFlight || w.queuedPatch) {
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
                setStore(curr =>
                  patchNoteInStore(curr, noteId, {
                    folder_id: incomingNote.folder_id,
                    is_pinned: incomingNote.is_pinned,
                  })
                );
              } else {
                applyServerNote(incomingNote, { allowInsert: true, enforceRevision: true });
              }
            }

            if (!storeRef.current.foldersById[incomingNote.folder_id]) {
              void hydrateFolderFromServer(incomingNote.folder_id);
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
            if (!folderId) return;

            if (eventType === 'UPDATE') {
              const writes = folderWrites.current.get(folderId);
              if (writes) writes.remoteSeq += 1;
            }

            const existingFolder = storeRef.current.foldersById[folderId];
            const normalized = normalizeFolderRow(newRecord, existingFolder);
            if (!normalized) return;

            if (normalized.needsHydration) {
              void hydrateFolderFromServer(folderId);
              return;
            }

            setStore(curr => upsertFolderInStore(curr, normalized.folder, { prependIfNew: true }));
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
      .subscribe();

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [userId, getNoteWrite, applyServerNote, hydrateFolderFromServer, hydrateNoteFromServer]);

  const addFolder = useCallback(async (name: string): Promise<string | null> => {
    if (!user) return 'You must be signed in to create a notebook.';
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
        if (normalized) {
          setStore(curr => upsertFolderInStore(curr, normalized.folder, { prependIfNew: true }));
        }
      }
      return null;
    } catch (err) {
      if (sessionGenRef.current !== gen) return null;
      console.error('Unexpected error adding folder:', err);
      return `Could not create notebook: ${getErrorMessage(err, 'Please try again.')}`;
    }
  }, [user]);

  const deleteFolder = useCallback(async (folderId: string): Promise<string | null> => {
    const gen = sessionGenRef.current;
    const originalFolder = storeRef.current.foldersById[folderId];
    const originalNotes = Object.values(storeRef.current.notesById).filter(n => n.folder_id === folderId);
    const affectedNoteIds = originalNotes.map(n => n.id);
    const tombstonedIds: string[] = [];

    deletedFoldersRef.current.add(folderId);
    folderEventSeqRef.current.set(folderId, (folderEventSeqRef.current.get(folderId) ?? 0) + 1);

    affectedNoteIds.forEach(id => {
      const w = getNoteWrite(id);
      // Do not tombstone notes actively moving to or buffered in another folder — let the server decide survival.
      const movedElsewhere =
        (w.bufferedRemote && w.bufferedRemote.note.folder_id !== folderId) ||
        (w.queuedPatch?.folder_id && w.queuedPatch.folder_id !== folderId);
      if (movedElsewhere) return;
      w.deleted = true;
      w.queuedPatch = null;
      w.bufferedRemote = null;
      w.waiters.splice(0).forEach(fn => fn({ ok: false, error: 'This notebook was deleted.' }));
      tombstonedIds.push(id);
    });

    setStore(curr => removeFolderFromStore(curr, folderId));

    try {
      // public.notes.folder_id has ON DELETE CASCADE, so deleting the folder removes both atomically.
      const { error: folderError } = await supabase.from('folders').delete().eq('id', folderId);
      if (sessionGenRef.current !== gen) return null;
      if (!folderError) return null;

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
              .map(raw => normalizeNoteRow(raw)?.note)
              .filter((n): n is Note => Boolean(n));
            const liveIds = new Set(liveNotes.map(n => n.id));
            tombstonedIds.forEach(id => {
              if (liveIds.has(id)) getNoteWrite(id).deleted = false;
            });
            if (normalizedFolder) {
              setStore(curr => {
                let next = upsertFolderInStore(curr, normalizedFolder.folder, { prependIfNew: true });
                for (const note of liveNotes) {
                  next = upsertNoteInStore(next, note, { allowInsert: true, enforceRevision: false });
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
        tombstonedIds.forEach(id => {
          getNoteWrite(id).deleted = false;
        });
        setStore(curr => {
          let next = upsertFolderInStore(curr, originalFolder, { prependIfNew: true });
          for (const note of originalNotes) {
            next = upsertNoteInStore(next, note, { allowInsert: true, enforceRevision: false });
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
        tombstonedIds.forEach(id => {
          getNoteWrite(id).deleted = false;
        });
        setStore(curr => {
          let next = upsertFolderInStore(curr, originalFolder, { prependIfNew: true });
          for (const note of originalNotes) {
            next = upsertNoteInStore(next, note, { allowInsert: true, enforceRevision: false });
          }
          return next;
        });
      }
      return `Could not delete notebook: ${getErrorMessage(err, 'Please try again.')}`;
    }
  }, [getNoteWrite]);

  const updateFolder = useCallback(
    async (folderId: string, updates: Partial<Pick<Folder, 'name' | 'color_index'>>): Promise<string | null> => {
      const gen = sessionGenRef.current;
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

      setStore(curr => patchFolderInStore(curr, folderId, sanitizedUpdates));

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
            setStore(curr => patchFolderInStore(curr, folderId, fresh));
          }
        } catch (reconcileErr) {
          if (sessionGenRef.current !== gen) return null;
          console.error('Failed to reconcile updated folder:', reconcileErr);
          if (writes.baseline && writes.seq === seq && writes.remoteSeq === remoteSeq) {
            setStore(curr => patchFolderInStore(curr, folderId, writes.baseline!));
          }
        }
      }

      if (!updateError) return null;
      return updateError.code === UNIQUE_VIOLATION && sanitizedUpdates.name
        ? `You already have a notebook named "${sanitizedUpdates.name}".`
        : `Could not update notebook: ${updateError.message}`;
    },
    []
  );

  const reorderFolders = useCallback((reorderedFolders: Folder[]) => {
    const orderedIds = reorderedFolders.map(f => f.id);
    setStore(curr => reorderFoldersInStore(curr, orderedIds));
  }, []);

  const addNote = useCallback(async (folderId?: string): Promise<{ note: Note; folderId: string } | null> => {
    if (!user) return null;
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
      if (!normalized) return null;
      const newNote = normalized.note;

      const w = getNoteWrite(newNote.id);
      w.serverUpdatedAt = newNote.updated_at;
      w.baseRow = newNote;

      setStore(curr => upsertNoteInStore(curr, newNote, { allowInsert: true, enforceRevision: false }));
      return { note: newNote, folderId: targetFolderId };
    } catch (err) {
      if (sessionGenRef.current === gen) {
        console.error('Unexpected error adding note:', err);
      }
      return null;
    }
  }, [user, getNoteWrite]);

  const deleteNote = useCallback(async (_folderId: string, noteId: string): Promise<string | null> => {
    const gen = sessionGenRef.current;
    const originalNote = storeRef.current.notesById[noteId];
    const w = getNoteWrite(noteId);
    w.deleted = true;
    w.queuedPatch = null;
    w.bufferedRemote = null;
    w.waiters.splice(0).forEach(fn => fn({ ok: false, error: 'This note was deleted.' }));

    setStore(curr => removeNoteFromStore(curr, noteId));

    try {
      const { error: deleteError } = await supabase.from('notes').delete().eq('id', noteId);
      if (sessionGenRef.current !== gen) return null;
      if (!deleteError) return null;

      console.error('Error deleting note:', deleteError.message);
      w.deleted = false;
      if (originalNote) {
        setStore(curr => upsertNoteInStore(curr, originalNote, { allowInsert: true, enforceRevision: false }));
      }
      return `Could not delete note: ${deleteError.message}`;
    } catch (err) {
      if (sessionGenRef.current !== gen) return null;
      console.error('Unexpected error deleting note:', err);
      w.deleted = false;
      if (originalNote) {
        setStore(curr => upsertNoteInStore(curr, originalNote, { allowInsert: true, enforceRevision: false }));
      }
      return `Could not delete note: ${getErrorMessage(err, 'Please try again.')}`;
    }
  }, [getNoteWrite]);

  const updateNote = useCallback(async (_folderId: string, updatedNote: Note): Promise<boolean> => {
    const noteId = updatedNote.id;
    const w = getNoteWrite(noteId);
    const existingLocal = storeRef.current.notesById[noteId];
    if (w.deleted || !existingLocal) {
      return false;
    }

    // Editor saves ONLY editor-owned fields so concurrent moves/pins can never be reverted by stale editor state.
    const editorPatch: NotePatch = {
      title: updatedNote.title,
      content: Array.isArray(updatedNote.content) ? updatedNote.content : existingLocal.content,
      paper_style: updatedNote.paper_style,
      paper_color: updatedNote.paper_color,
      font_size: updatedNote.font_size,
    };

    setStore(curr =>
      patchNoteInStore(curr, noteId, {
        ...editorPatch,
        updated_at: new Date().toISOString(),
      })
    );

    const result = await enqueueNotePatch(noteId, editorPatch);
    return result.ok;
  }, [enqueueNotePatch, getNoteWrite]);

  const togglePinNote = useCallback(async (_folderId: string, noteId: string): Promise<string | null> => {
    const gen = sessionGenRef.current;
    const existing = storeRef.current.notesById[noteId];
    const w = getNoteWrite(noteId);
    if (!existing || w.deleted) return null;

    const nextPinned = !Boolean(existing.is_pinned);
    setStore(curr => patchNoteInStore(curr, noteId, { is_pinned: nextPinned }));

    const result = await enqueueNotePatch(noteId, { is_pinned: nextPinned });
    if (sessionGenRef.current !== gen) return null;
    if (result.ok) return null;

    return result.error || 'Could not update pin status.';
  }, [enqueueNotePatch, getNoteWrite]);

  const moveNote = useCallback(
    async (noteId: string, _sourceFolderId: string | null, destinationFolderId: string): Promise<MoveNoteResult> => {
      const gen = sessionGenRef.current;
      const existing = storeRef.current.notesById[noteId];
      if (!existing) {
        return { moved: false, error: null };
      }

      const w = getNoteWrite(noteId);
      if (w.deleted) {
        return { moved: false, error: 'This note was deleted.' };
      }

      if (!storeRef.current.foldersById[destinationFolderId]) {
        return { moved: false, error: 'That notebook is no longer available.' };
      }

      if (existing.folder_id === destinationFolderId) {
        return { moved: false, error: null };
      }

      // Instant optimistic move — touches only folder_id + updated_at, preserving full content.
      setStore(curr =>
        patchNoteInStore(curr, noteId, {
          folder_id: destinationFolderId,
          updated_at: new Date().toISOString(),
        })
      );

      const result = await enqueueNotePatch(noteId, { folder_id: destinationFolderId });
      if (sessionGenRef.current !== gen) {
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
    [enqueueNotePatch, getNoteWrite]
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
