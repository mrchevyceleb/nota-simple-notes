import { useState, useEffect, useCallback, useRef } from 'react';
import { Folder, Note, PaperStyle, CanvasTextBlock } from '../types';
import { supabase } from '../supabaseClient';
import { Session, User, RealtimePostgresChangesPayload } from '@supabase/supabase-js';

const FOLDER_ORDER_KEY = 'nota-folder-order';

type FolderRow = Omit<Folder, 'notes'>;
type FolderValues = Pick<FolderRow, 'name' | 'color_index'>;
type FolderWrites = { pending: number; failed: boolean; seq: number; remoteSeq: number; batchRemoteSeq: number; baseline: FolderValues | null };
type NotePatch = Partial<Note> & { id: string };
type PendingMetaOp = {
  updates: Partial<Pick<Note, 'folder_id' | 'is_pinned'>>;
  resolve: (errorMessage: string | null) => void;
  errorMessage: string;
};
type InFlightCommitRecord = {
  effectiveBase: Note | null;
  localSent: Note;
  committed: Note;
};
type NoteWriteState = {
  inFlight: boolean;
  queued: Note | null;
  queuedMeta: PendingMetaOp[];
  deleted: boolean;
  confirmedDeleted: boolean;
  pendingDeleteReconcile: boolean;
  opGen: number;
  lastInFlightCommit: InFlightCommitRecord | null;
  serverUpdatedAt: string;
  baseRow: Note | null;
  draftBaseRow: Note | null;
  bufferedPatches: NotePatch[];
  overflowMaxRev: string;
  hydrationSeq: number;
  waiters: Array<(ok: boolean) => void>;
};

const VALID_PAPER_STYLES = new Set<string>(Object.values(PaperStyle));
const MAX_BUFFERED_PATCHES = 64;
const MAX_HYDRATION_RETRIES = 3;
const MAX_REVISION_SENTINEL = '9999-12-31T23:59:59.999999Z';

// Only content/editor fields belong to updateNote; folder_id and is_pinned are owned solely by moveNote/togglePinNote.
const EDITOR_NOTE_FIELDS = [
  'title',
  'content',
  'paper_style',
  'paper_color',
  'font_size',
] as const;

// Preserve raw block arrays (including any future/opaque block types) without stripping or rewriting stored fields.
const normalizeNote = (note: Note): Note => ({
  ...note,
  title: typeof note.title === 'string' ? note.title : '',
  content: Array.isArray(note.content) ? note.content : [],
});

const extractNotePatch = (raw: Record<string, unknown> | undefined): NotePatch | null => {
  if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
  const patch: NotePatch = { id: raw.id };
  if (typeof raw.folder_id === 'string' && raw.folder_id) patch.folder_id = raw.folder_id;
  if (typeof raw.title === 'string') patch.title = raw.title;
  if (Array.isArray(raw.content)) patch.content = raw.content as Note['content'];
  if (typeof raw.paper_style === 'string' && VALID_PAPER_STYLES.has(raw.paper_style)) {
    patch.paper_style = raw.paper_style as PaperStyle;
  }
  if (raw.paper_color === 'white' || raw.paper_color === 'yellow') {
    patch.paper_color = raw.paper_color;
  }
  if (raw.font_size === 'small' || raw.font_size === 'medium' || raw.font_size === 'large') {
    patch.font_size = raw.font_size;
  }
  if (typeof raw.is_pinned === 'boolean') patch.is_pinned = raw.is_pinned;
  if (typeof raw.created_at === 'string' && raw.created_at) patch.created_at = raw.created_at;
  if (typeof raw.updated_at === 'string' && raw.updated_at) patch.updated_at = raw.updated_at;
  if (typeof raw.user_id === 'string' && raw.user_id) patch.user_id = raw.user_id;
  return patch;
};

const isCompleteNote = (note: Partial<Note>): note is Note =>
  typeof note.id === 'string' &&
  note.id.length > 0 &&
  typeof note.folder_id === 'string' &&
  note.folder_id.length > 0 &&
  typeof note.title === 'string' &&
  Array.isArray(note.content) &&
  typeof note.paper_style === 'string' &&
  (note.paper_color === 'white' || note.paper_color === 'yellow') &&
  (note.font_size === 'small' || note.font_size === 'medium' || note.font_size === 'large') &&
  typeof note.created_at === 'string' &&
  typeof note.updated_at === 'string';

const extractFolderPatch = (raw: Record<string, unknown> | undefined): Partial<FolderRow> => {
  if (!raw) return {};
  const patch: Partial<FolderRow> = {};
  if (typeof raw.name === 'string') patch.name = raw.name;
  if (typeof raw.color_index === 'number' || raw.color_index === null) {
    patch.color_index = raw.color_index as number | undefined;
  }
  if (typeof raw.created_at === 'string' && raw.created_at) patch.created_at = raw.created_at;
  return patch;
};

const mergeEditorConflicts = (base: Note | null, local: Note, remote: Note): Note => {
  if (!base) {
    return {
      ...remote,
      title: local.title,
      content: local.content,
      paper_style: local.paper_style,
      paper_color: local.paper_color,
      font_size: local.font_size,
    };
  }
  const merged: Record<string, unknown> = { ...remote };
  for (const field of EDITOR_NOTE_FIELDS) {
    const localChanged = JSON.stringify(local[field]) !== JSON.stringify(base[field]);
    if (localChanged) {
      merged[field] = local[field];
    }
  }
  return merged as unknown as Note;
};

/**
 * Advances draftBaseRow ONLY for fields that the just-committed local save actually modified,
 * so intentional reverts (A -> B -> A) are detected as dirty while unedited fields that received
 * concurrent remote edits remain anchored to the pre-edit base and are never clobbered by queued keystrokes.
 */
const advanceDraftBaseAfterCommit = (effectiveBase: Note | null, localSent: Note, committed: Note): Note => {
  if (!effectiveBase) return committed;
  const next: Record<string, unknown> = { ...effectiveBase, updated_at: committed.updated_at };
  for (const field of EDITOR_NOTE_FIELDS) {
    const localChanged = JSON.stringify(localSent[field]) !== JSON.stringify(effectiveBase[field]);
    if (localChanged) {
      next[field] = committed[field];
    }
  }
  return next as unknown as Note;
};

const parseTimestampMicros = (ts: string | undefined): bigint => {
  if (!ts) return 0n;
  const match = ts.match(/^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!match) {
    const ms = Date.parse(ts);
    return Number.isNaN(ms) ? 0n : BigInt(ms) * 1000n;
  }
  const [, base, frac = '', tz = 'Z'] = match;
  const normalizedTz = tz === 'Z' || tz.includes(':') ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`;
  const baseMs = Date.parse(`${base.replace(' ', 'T')}${normalizedTz}`);
  if (Number.isNaN(baseMs)) return 0n;
  const micros = BigInt(frac.padEnd(6, '0').slice(0, 6));
  return BigInt(baseMs) * 1000n + micros;
};

const compareNoteRevision = (a: string | undefined, b: string | undefined): number => {
  const ma = parseTimestampMicros(a);
  const mb = parseTimestampMicros(b);
  if (ma !== mb) return ma > mb ? 1 : -1;
  return 0;
};

const maxRevision = (a: string | undefined, b: string | undefined): string => {
  if (!a) return b ?? '';
  if (!b) return a;
  return compareNoteRevision(a, b) >= 0 ? a : b;
};

const bufferNotePatch = (w: NoteWriteState, incoming: NotePatch): void => {
  if (w.bufferedPatches.length >= MAX_BUFFERED_PATCHES) {
    const droppedRev = incoming.updated_at || MAX_REVISION_SENTINEL;
    w.overflowMaxRev = maxRevision(w.overflowMaxRev, droppedRev);
    return;
  }
  w.bufferedPatches.push(incoming);
};

const maybeClearOverflow = (w: NoteWriteState, fullRowRev: string): void => {
  if (!w.overflowMaxRev) return;
  if (w.overflowMaxRev === MAX_REVISION_SENTINEL) {
    return;
  }
  if (compareNoteRevision(fullRowRev, w.overflowMaxRev) >= 0) {
    w.overflowMaxRev = '';
  }
};

const applyPatchesAfterRevision = (
  base: Note | null,
  patches: NotePatch[],
  minExclusiveRev: string
): Partial<Note> | null => {
  const newer = patches
    .filter(p => !minExclusiveRev || (p.updated_at && compareNoteRevision(p.updated_at, minExclusiveRev) > 0))
    .sort((a, b) => compareNoteRevision(a.updated_at, b.updated_at));
  if (newer.length === 0) return null;
  let acc: Partial<Note> = base ? { ...base } : {};
  for (const p of newer) {
    acc = { ...acc, ...p };
  }
  return acc;
};

const UNIQUE_VIOLATION = '23505';

const createQuickNotesFolder = async (userId: string) => {
  const { error } = await supabase.from('folders').insert({ name: 'Quick Notes', user_id: userId });
  if (error && error.code !== UNIQUE_VIOLATION) throw error;
};

const getFoldersWithNotes = async (user: User): Promise<Folder[]> => {
  const [foldersResult, notesResult] = await Promise.all([
    supabase.from('folders').select('*').eq('user_id', user.id),
    supabase.from('notes').select('*').eq('user_id', user.id).order('updated_at', { ascending: false }),
  ]);

  const { data: foldersData, error: foldersError } = foldersResult;
  const { data: notesData, error: notesError } = notesResult;

  if (foldersError) throw foldersError;
  if (notesError) throw notesError;

  const notes = (notesData as unknown as Note[]).map(normalizeNote);
  const folders: Folder[] = (foldersData as unknown as FolderRow[]).map(f => ({
    ...f,
    notes: notes.filter(n => n.folder_id === f.id),
  }));

  try {
    const savedOrder = localStorage.getItem(FOLDER_ORDER_KEY);
    if (savedOrder) {
      const orderedIds = JSON.parse(savedOrder) as string[];
      return folders.sort((a, b) => {
        const indexA = orderedIds.indexOf(a.id);
        const indexB = orderedIds.indexOf(b.id);
        if (indexA === -1) return 1;
        if (indexB === -1) return -1;
        return indexA - indexB;
      });
    }
  } catch (e) {
    console.error('Failed to parse folder order from localStorage', e);
  }

  return folders.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
};

export const useNoteTaker = (session: Session | null) => {
  const [folders, setFolders] = useState<Folder[]>([]);
  const folderWrites = useRef(new Map<string, FolderWrites>());
  const noteWrites = useRef(new Map<string, NoteWriteState>());
  const inFlightFolderHydrations = useRef(new Set<string>());
  const deletedFolderIds = useRef(new Set<string>());
  const deleteReconcileCleanups = useRef(new Set<() => void>());
  const foldersRef = useRef(folders);
  useEffect(() => {
    foldersRef.current = folders;
  }, [folders]);

  const user = session?.user;
  const userId = user?.id;
  const activeUserIdRef = useRef<string | null>(userId ?? null);
  activeUserIdRef.current = userId ?? null;

  const getNoteWrite = useCallback((noteId: string): NoteWriteState => {
    let state = noteWrites.current.get(noteId);
    if (!state) {
      state = {
        inFlight: false,
        queued: null,
        queuedMeta: [],
        deleted: false,
        confirmedDeleted: false,
        pendingDeleteReconcile: false,
        opGen: 0,
        lastInFlightCommit: null,
        serverUpdatedAt: '',
        baseRow: null,
        draftBaseRow: null,
        bufferedPatches: [],
        overflowMaxRev: '',
        hydrationSeq: 0,
        waiters: [],
      };
      noteWrites.current.set(noteId, state);
    }
    return state;
  }, []);

  const applyServerNote = useCallback((serverNote: Note, opts?: { allowInsert?: boolean; force?: boolean }) => {
    const safeNote = normalizeNote(serverNote);
    setFolders(currentFolders => {
      const existing = currentFolders.flatMap(f => f.notes).find(n => n.id === safeNote.id);
      if (!existing && !opts?.allowInsert) return currentFolders;
      if (!opts?.force && existing && compareNoteRevision(safeNote.updated_at, existing.updated_at) < 0) {
        return currentFolders;
      }
      const withoutNote = currentFolders.map(f => ({
        ...f,
        notes: f.notes.filter(n => n.id !== safeNote.id),
      }));
      return withoutNote.map(f => {
        if (f.id === safeNote.folder_id) {
          const newNotes = [safeNote, ...f.notes]
            .sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
          return { ...f, notes: newNotes };
        }
        return f;
      });
    });
  }, []);

  const restoreConfirmedMetadata = useCallback((noteId: string, confirmed: Note) => {
    setFolders(currentFolders => {
      let targetNote: Note | undefined;
      const withoutNote = currentFolders.map(f => {
        const found = f.notes.find(n => n.id === noteId);
        if (found) {
          targetNote = {
            ...found,
            folder_id: confirmed.folder_id,
            is_pinned: confirmed.is_pinned,
          };
          return { ...f, notes: f.notes.filter(n => n.id !== noteId) };
        }
        return f;
      });
      if (!targetNote) return currentFolders;
      if (!withoutNote.some(f => f.id === confirmed.folder_id)) return currentFolders;
      return withoutNote.map(f => {
        if (f.id === confirmed.folder_id) {
          return {
            ...f,
            notes: [targetNote!, ...f.notes].sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at)),
          };
        }
        return f;
      });
    });
  }, []);

  const insertFolderWithPendingNotes = useCallback((folderRow: FolderRow, currentFolders: Folder[]): Folder[] => {
    if (deletedFolderIds.current.has(folderRow.id) || currentFolders.some(f => f.id === folderRow.id)) {
      return currentFolders;
    }

    const relocatingIds = new Set<string>();
    const folderNotes: Note[] = [];

    const existingById = new Map<string, Note>();
    for (const f of currentFolders) {
      for (const n of f.notes) {
        existingById.set(n.id, n);
      }
    }

    for (const w of noteWrites.current.values()) {
      if (w.deleted || !w.baseRow || w.baseRow.folder_id !== folderRow.id || !isCompleteNote(w.baseRow)) {
        continue;
      }
      if (w.inFlight || w.queued || w.queuedMeta.length > 0) {
        continue;
      }
      const existing = existingById.get(w.baseRow.id);
      if (existing) {
        relocatingIds.add(existing.id);
        folderNotes.push(
          w.draftBaseRow !== null
            ? { ...existing, folder_id: folderRow.id, is_pinned: w.baseRow.is_pinned }
            : normalizeNote(w.baseRow)
        );
      } else {
        folderNotes.push(normalizeNote(w.baseRow));
      }
    }

    folderNotes.sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));

    const cleanedFolders = relocatingIds.size > 0
      ? currentFolders.map(f => ({
          ...f,
          notes: f.notes.filter(n => !relocatingIds.has(n.id)),
        }))
      : currentFolders;

    const newFolder: Folder = { ...folderRow, notes: folderNotes };
    const updatedFolders = [newFolder, ...cleanedFolders];
    try {
      localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
    } catch {}
    return updatedFolders;
  }, []);

  const hydrateFolderFromServer = useCallback(async (folderId: string, expectedUserId: string) => {
    if (!folderId || deletedFolderIds.current.has(folderId) || inFlightFolderHydrations.current.has(folderId)) return;
    inFlightFolderHydrations.current.add(folderId);
    try {
      const { data, error } = await supabase
        .from('folders')
        .select('*')
        .eq('id', folderId)
        .maybeSingle();
      if (error || !data || activeUserIdRef.current !== expectedUserId || deletedFolderIds.current.has(folderId)) return;
      const folderRow = data as unknown as FolderRow;
      setFolders(currentFolders => insertFolderWithPendingNotes(folderRow, currentFolders));
    } catch (err) {
      console.error('Failed to hydrate folder:', err);
    } finally {
      inFlightFolderHydrations.current.delete(folderId);
    }
  }, [insertFolderWithPendingNotes]);

  const hydrateNoteFromServer = useCallback(async (noteId: string, expectedUserId: string, retryCount = 0) => {
    const w = getNoteWrite(noteId);
    if (w.deleted) return;
    const seq = ++w.hydrationSeq;
    try {
      const { data, error } = await supabase
        .from('notes')
        .select('*')
        .eq('id', noteId)
        .maybeSingle();
      if (error || activeUserIdRef.current !== expectedUserId) return;
      if (w.deleted || w.hydrationSeq !== seq) return;
      if (!data) {
        if (!w.inFlight && !w.queued && w.queuedMeta.length === 0) {
          w.opGen += 1;
          w.deleted = true;
          w.confirmedDeleted = true;
          w.draftBaseRow = null;
          w.bufferedPatches = [];
          w.overflowMaxRev = '';
          setFolders(curr => curr.map(f => ({
            ...f,
            notes: f.notes.filter(n => n.id !== noteId),
          })));
        }
        return;
      }
      const fetched = normalizeNote(data as unknown as Note);
      if (w.inFlight || w.queued || w.queuedMeta.length > 0) {
        bufferNotePatch(w, fetched);
        return;
      }
      const effectiveRev = maxRevision(w.serverUpdatedAt, w.baseRow?.updated_at);
      if (!w.overflowMaxRev && effectiveRev && compareNoteRevision(fetched.updated_at, effectiveRev) < 0) {
        return;
      }
      if (
        w.overflowMaxRev &&
        w.overflowMaxRev !== MAX_REVISION_SENTINEL &&
        compareNoteRevision(fetched.updated_at, w.overflowMaxRev) < 0 &&
        retryCount < MAX_HYDRATION_RETRIES
      ) {
        // Bounded backoff retry when the fetched snapshot predates a dropped overflow watermark.
        const delayMs = 250 * (2 ** retryCount);
        let cancelled = false;
        const timerId = typeof window !== 'undefined'
          ? window.setTimeout(() => {
              deleteReconcileCleanups.current.delete(cleanup);
              if (cancelled || activeUserIdRef.current !== expectedUserId || w.deleted || w.hydrationSeq !== seq) return;
              void hydrateNoteFromServer(noteId, expectedUserId, retryCount + 1);
            }, delayMs)
          : null;
        const cleanup = () => {
          cancelled = true;
          if (timerId !== null && typeof window !== 'undefined') window.clearTimeout(timerId);
          deleteReconcileCleanups.current.delete(cleanup);
        };
        deleteReconcileCleanups.current.add(cleanup);
        return;
      }
      // Authoritative full SELECT * row clears overflow (including after bounded retries if watermark cannot be satisfied).
      w.overflowMaxRev = '';
      w.serverUpdatedAt = fetched.updated_at;
      w.baseRow = fetched;
      if (w.draftBaseRow !== null) {
        restoreConfirmedMetadata(noteId, fetched);
      } else {
        applyServerNote(fetched, { allowInsert: true, force: true });
      }
      if (!foldersRef.current.some(f => f.id === fetched.folder_id)) {
        void hydrateFolderFromServer(fetched.folder_id, expectedUserId);
      }
    } catch (err) {
      console.error('Failed to hydrate note:', err);
    }
  }, [getNoteWrite, applyServerNote, restoreConfirmedMetadata, hydrateFolderFromServer]);

  const applyIncomingNotePatch = useCallback((patch: NotePatch, expectedUserId: string) => {
    const w = getNoteWrite(patch.id);
    if (w.deleted) return;
    if (w.inFlight || w.queued || w.queuedMeta.length > 0) {
      bufferNotePatch(w, patch);
      return;
    }

    const existingInState = foldersRef.current.flatMap(f => f.notes).find(n => n.id === patch.id) ?? null;
    const knownBase = (w.baseRow && isCompleteNote(w.baseRow))
      ? w.baseRow
      : (existingInState && isCompleteNote(existingInState) ? existingInState : null);
    const effectiveRev = maxRevision(w.serverUpdatedAt, knownBase?.updated_at);

    if (patch.updated_at && effectiveRev && compareNoteRevision(patch.updated_at, effectiveRev) < 0) {
      return;
    }

    if (w.overflowMaxRev) {
      if (!isCompleteNote(patch)) {
        void hydrateNoteFromServer(patch.id, expectedUserId);
        return;
      }
      maybeClearOverflow(w, patch.updated_at);
      if (w.overflowMaxRev) {
        void hydrateNoteFromServer(patch.id, expectedUserId);
        return;
      }
    }

    const merged: Partial<Note> = knownBase ? { ...knownBase, ...patch } : patch;
    if (!isCompleteNote(merged)) {
      void hydrateNoteFromServer(patch.id, expectedUserId);
      return;
    }

    const completeNote = normalizeNote(merged);
    w.serverUpdatedAt = completeNote.updated_at;
    w.baseRow = completeNote;
    if (w.draftBaseRow !== null) {
      restoreConfirmedMetadata(patch.id, completeNote);
    } else {
      applyServerNote(completeNote, { allowInsert: true });
    }
    if (!foldersRef.current.some(f => f.id === completeNote.folder_id)) {
      void hydrateFolderFromServer(completeNote.folder_id, expectedUserId);
    }
  }, [getNoteWrite, applyServerNote, restoreConfirmedMetadata, hydrateNoteFromServer, hydrateFolderFromServer]);

  const drainNoteWrites = useCallback((noteId: string, expectedUserId: string) => {
    const w = getNoteWrite(noteId);
    if (w.inFlight) return;

    // Editor saves NEVER write folder_id or is_pinned — those belong exclusively to moveNote / togglePinNote.
    const buildEditorUpdates = (n: Note) => ({
      title: n.title,
      content: n.content,
      paper_style: n.paper_style,
      paper_color: n.paper_color,
      font_size: n.font_size,
    });

    const run = async () => {
      w.inFlight = true;
      let hadMetaFailure = false;
      try {
        while (!w.deleted && activeUserIdRef.current === expectedUserId && (w.queuedMeta.length > 0 || w.queued)) {
          if (w.queuedMeta.length > 0) {
            const metaOp = w.queuedMeta.shift()!;
            try {
              const { data, error } = await supabase
                .from('notes')
                .update(metaOp.updates)
                .eq('id', noteId)
                .select('*')
                .maybeSingle();

              if (error) {
                console.error('Error updating note metadata:', error.message);
                hadMetaFailure = true;
                metaOp.resolve(metaOp.errorMessage);
              } else if (!data) {
                w.deleted = true;
                w.confirmedDeleted = true;
                w.queued = null;
                w.draftBaseRow = null;
                w.bufferedPatches = [];
                w.overflowMaxRev = '';
                setFolders(curr => curr.map(f => ({
                  ...f,
                  notes: f.notes.filter(n => n.id !== noteId),
                })));
                metaOp.resolve(metaOp.errorMessage);
              } else {
                const committed = normalizeNote(data as unknown as Note);
                if (!w.serverUpdatedAt || compareNoteRevision(committed.updated_at, w.serverUpdatedAt) >= 0) {
                  w.serverUpdatedAt = committed.updated_at;
                  w.baseRow = committed;
                }
                maybeClearOverflow(w, committed.updated_at);
                w.hydrationSeq += 1;
                metaOp.resolve(null);
              }
            } catch (err) {
              console.error('Error updating note metadata:', err);
              hadMetaFailure = true;
              metaOp.resolve(metaOp.errorMessage);
            }
            continue;
          }

          if (!w.queued) break;

          const noteToWrite = w.queued;
          w.queued = null;
          const batchWaiters = w.waiters.splice(0);
          let settled = false;

          try {
            const effectiveBase = w.draftBaseRow ?? w.baseRow;
            // Always rebase queued editor fields against the confirmed row (even when revisions match
            // after advanceDraftBaseAfterCommit preserved an unedited field that received a remote edit).
            const preparedCandidate =
              w.baseRow && effectiveBase
                ? mergeEditorConflicts(effectiveBase, noteToWrite, w.baseRow)
                : noteToWrite;

            const attemptWrite = async (candidate: Note, expectedUpdatedAt: string) => {
              let query = supabase
                .from('notes')
                .update(buildEditorUpdates(candidate))
                .eq('id', candidate.id);
              if (expectedUpdatedAt) {
                query = query.eq('updated_at', expectedUpdatedAt);
              }
              return query.select('*');
            };

            let { data, error } = await attemptWrite(preparedCandidate, w.serverUpdatedAt);

            // If 0 rows matched our base revision, check whether the note was deleted or edited remotely.
            if (!error && (!data || data.length === 0)) {
              const { data: freshRow, error: fetchError } = await supabase
                .from('notes')
                .select('*')
                .eq('id', noteToWrite.id)
                .maybeSingle();

              if (fetchError) {
                error = fetchError;
              } else if (!freshRow) {
                w.deleted = true;
                w.confirmedDeleted = true;
                w.queued = null;
                w.draftBaseRow = null;
                w.bufferedPatches = [];
                w.overflowMaxRev = '';
                setFolders(curr => curr.map(f => ({
                  ...f,
                  notes: f.notes.filter(n => n.id !== noteToWrite.id),
                })));
                settled = true;
                batchWaiters.forEach(fn => fn(false));
                continue;
              } else {
                const remoteNote = normalizeNote(freshRow as unknown as Note);
                const merged = mergeEditorConflicts(effectiveBase, noteToWrite, remoteNote);
                w.baseRow = remoteNote;
                w.serverUpdatedAt = remoteNote.updated_at;
                maybeClearOverflow(w, remoteNote.updated_at);
                const retryRes = await attemptWrite(merged, remoteNote.updated_at);
                data = retryRes.data;
                error = retryRes.error;
              }
            }

            if (error || !data || data.length === 0) {
              if (error) console.error('Error updating note:', error.message);
              if (!w.draftBaseRow && effectiveBase) {
                w.draftBaseRow = effectiveBase;
              }
              settled = true;
              batchWaiters.forEach(fn => fn(false));
            } else {
              const committed = normalizeNote(data[0] as unknown as Note);
              w.serverUpdatedAt = committed.updated_at;
              w.baseRow = committed;
              maybeClearOverflow(w, committed.updated_at);
              w.hydrationSeq += 1;
              if (w.deleted && !w.confirmedDeleted) {
                // Record commit lineage so a failed concurrent delete can advance the restored draft base accurately.
                w.lastInFlightCommit = { effectiveBase, localSent: noteToWrite, committed };
              } else if (w.queued) {
                // Advance draftBaseRow ONLY for fields this save changed so intentional reverts (A -> B -> A) stay dirty.
                w.draftBaseRow = advanceDraftBaseAfterCommit(effectiveBase, noteToWrite, committed);
              } else {
                w.draftBaseRow = null;
              }
              settled = true;
              batchWaiters.forEach(fn => fn(true));
            }
          } catch (err) {
            console.error('Unexpected error updating note:', err);
            if (!w.draftBaseRow && w.baseRow) {
              w.draftBaseRow = w.baseRow;
            }
            if (!settled) {
              batchWaiters.forEach(fn => fn(false));
            }
          }
        }
      } finally {
        w.inFlight = false;
        const stillCurrentUser = activeUserIdRef.current === expectedUserId;
        if (!w.deleted && stillCurrentUser && (w.queued || w.queuedMeta.length > 0)) {
          drainNoteWrites(noteId, expectedUserId);
          return;
        }
        if (w.deleted || !stillCurrentUser) {
          if (w.waiters.length > 0) {
            w.waiters.splice(0).forEach(fn => fn(false));
          }
          if (w.queuedMeta.length > 0) {
            w.queuedMeta.splice(0).forEach(op => op.resolve(null));
          }
        } else {
          const patches = w.bufferedPatches;
          w.bufferedPatches = [];

          // Apply usable buffered patches newer than serverUpdatedAt, but NEVER clear overflowMaxRev
          // unless an authoritative full patch itself covers the dropped watermark.
          const merged = applyPatchesAfterRevision(w.baseRow, patches, w.serverUpdatedAt);
          let needsMissingBaseHydration = false;
          if (merged) {
            if (isCompleteNote(merged)) {
              const complete = normalizeNote(merged);
              w.serverUpdatedAt = complete.updated_at;
              w.baseRow = complete;
              for (const p of patches) {
                if (isCompleteNote(p)) {
                  maybeClearOverflow(w, p.updated_at);
                }
              }
            } else {
              needsMissingBaseHydration = true;
            }
          }

          if (w.baseRow && isCompleteNote(w.baseRow)) {
            if (w.draftBaseRow !== null) {
              restoreConfirmedMetadata(noteId, w.baseRow);
            } else {
              applyServerNote(w.baseRow, { allowInsert: true, force: true });
            }
            if (!foldersRef.current.some(f => f.id === w.baseRow!.folder_id)) {
              void hydrateFolderFromServer(w.baseRow.folder_id, expectedUserId);
            }
          }

          if (w.overflowMaxRev || needsMissingBaseHydration || hadMetaFailure) {
            void hydrateNoteFromServer(noteId, expectedUserId);
          }
        }
      }
    };

    void run();
  }, [getNoteWrite, applyServerNote, restoreConfirmedMetadata, hydrateNoteFromServer, hydrateFolderFromServer]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    deleteReconcileCleanups.current.forEach(fn => fn());
    deleteReconcileCleanups.current.clear();
    noteWrites.current.clear();
    folderWrites.current.clear();
    inFlightFolderHydrations.current.clear();
    deletedFolderIds.current.clear();

    if (!user) {
      setFolders([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const fetchData = async () => {
      try {
        setError(null);
        setLoading(true);
        const data = await getFoldersWithNotes(user);
        if (cancelled) return;
        const seedNoteState = (loaded: Folder[]) => {
          for (const f of loaded) {
            for (const n of f.notes) {
              const w = getNoteWrite(n.id);
              if (!w.serverUpdatedAt || compareNoteRevision(n.updated_at, w.serverUpdatedAt) >= 0) {
                w.serverUpdatedAt = n.updated_at;
                w.baseRow = n;
              }
            }
          }
        };
        if (data.length === 0) {
          await createQuickNotesFolder(user.id);
          if (cancelled) return;
          const reloaded = await getFoldersWithNotes(user);
          if (!cancelled) {
            seedNoteState(reloaded);
            setFolders(reloaded);
          }
        } else {
          seedNoteState(data);
          setFolders(data);
        }
      } catch (err) {
        if (cancelled) return;
        const errorMessage = err && typeof err === 'object' && 'message' in err
          ? (err as { message: string }).message
          : String(err);

        console.error('Error fetching data:', errorMessage);
        console.error('Full error details:', err);

        if (errorMessage.toLowerCase().includes('fetch')) {
          setError('Could not fetch your notes. The server may be unavailable or there might be a network issue.');
        } else {
          setError('An unexpected error occurred while loading your notes.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchData();
    return () => {
      cancelled = true;
      deleteReconcileCleanups.current.forEach(fn => fn());
      deleteReconcileCleanups.current.clear();
    };
  }, [userId]);

  const accessToken = session?.access_token ?? null;
  const accessTokenRef = useRef<string | null>(accessToken);
  accessTokenRef.current = accessToken;

  useEffect(() => {
    if (accessToken) {
      supabase.realtime.setAuth(accessToken);
    }
  }, [accessToken]);

  useEffect(() => {
    if (!userId) return;
    if (accessTokenRef.current) {
      supabase.realtime.setAuth(accessTokenRef.current);
    }

    const applyNoteDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      const w = getNoteWrite(deletedId);
      w.opGen += 1;
      w.deleted = true;
      w.confirmedDeleted = true;
      w.pendingDeleteReconcile = false;
      w.lastInFlightCommit = null;
      w.queued = null;
      w.draftBaseRow = null;
      w.bufferedPatches = [];
      w.overflowMaxRev = '';
      w.waiters.splice(0).forEach(fn => fn(false));
      w.queuedMeta.splice(0).forEach(op => op.resolve(null));
      setFolders(currentFolders =>
        currentFolders.map(folder => ({
          ...folder,
          notes: folder.notes.filter(n => n.id !== deletedId),
        }))
      );
    };

    const applyFolderDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      deletedFolderIds.current.add(deletedId);
      setFolders(currentFolders => {
        const updatedFolders = currentFolders.filter(f => f.id !== deletedId);
        try {
          localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
        } catch {}
        return updatedFolders;
      });
    };

    const handleDbChange = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
      try {
        const { eventType, table } = payload;
        const newRecord = 'new' in payload ? payload.new as unknown as Record<string, unknown> : undefined;
        const oldRecord = 'old' in payload ? payload.old as unknown as Record<string, unknown> : undefined;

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

        if (table === 'folders' && eventType === 'UPDATE' && newRecord && typeof newRecord.id === 'string') {
          const writes = folderWrites.current.get(newRecord.id);
          if (writes) writes.remoteSeq += 1;
        }

        // Handle note realtime mutations OUTSIDE setFolders so React state updaters stay pure.
        if (table === 'notes') {
          if ((eventType === 'INSERT' || eventType === 'UPDATE') && newRecord) {
            const patch = extractNotePatch(newRecord);
            if (!patch) return;
            applyIncomingNotePatch(patch, userId);
            return;
          }
          if (eventType === 'DELETE' && oldRecord) {
            const oldId = typeof oldRecord.id === 'string' ? oldRecord.id : undefined;
            applyNoteDeletion(oldId);
            return;
          }
          return;
        }

        setFolders(currentFolders => {
          if (table === 'folders') {
            if (eventType === 'INSERT' && newRecord && typeof newRecord.id === 'string') {
              const folderRow: FolderRow = {
                id: newRecord.id,
                name: typeof newRecord.name === 'string' ? newRecord.name : 'Notebook',
                created_at: typeof newRecord.created_at === 'string' ? newRecord.created_at : new Date().toISOString(),
                ...(typeof newRecord.color_index === 'number' || newRecord.color_index === null
                  ? { color_index: newRecord.color_index as number | undefined }
                  : {}),
              };
              return insertFolderWithPendingNotes(folderRow, currentFolders);
            }
            if (eventType === 'UPDATE' && newRecord && typeof newRecord.id === 'string') {
              const folderId = newRecord.id;
              const folderPatch = extractFolderPatch(newRecord);
              if (Object.keys(folderPatch).length === 0) return currentFolders;
              return currentFolders.map(f => f.id === folderId ? { ...f, ...folderPatch } : f);
            }
            if (eventType === 'DELETE' && oldRecord && typeof oldRecord.id === 'string') {
              deletedFolderIds.current.add(oldRecord.id);
              const updatedFolders = currentFolders.filter(f => f.id !== oldRecord.id);
              try {
                localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
              } catch {}
              return updatedFolders;
            }
          }

          return currentFolders;
        });
      } catch (err) {
        console.error('Error handling realtime update:', err);
      }
    };

    const userFilter = `user_id=eq.${userId}`;
    const channel = supabase.channel(`public-changes-${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notes', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notes', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'folders', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'folders', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'delete_events', filter: userFilter }, handleDbChange)
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [userId, getNoteWrite, applyIncomingNotePatch, insertFolderWithPendingNotes]);

  const addFolder = useCallback(async (name: string): Promise<string | null> => {
    if (!user) return null;

    const { data, error } = await supabase
      .from('folders')
      .insert({ name, user_id: user.id })
      .select()
      .single();

    if (error) {
      console.error('Error adding folder:', error.message);
      return error.code === UNIQUE_VIOLATION
        ? `You already have a folder named "${name}".`
        : `Could not create folder: ${error.message}`;
    }

    if (data) {
      const folderRow = data as unknown as FolderRow;
      setFolders(currentFolders => insertFolderWithPendingNotes(folderRow, currentFolders));
    }
    return null;
  }, [user, insertFolderWithPendingNotes]);

  const deleteFolder = useCallback(async (folderId: string): Promise<string | null> => {
    const expectedUserId = activeUserIdRef.current;
    deletedFolderIds.current.add(folderId);
    const originalFolders = foldersRef.current;
    const displayedNotes = originalFolders.find(f => f.id === folderId)?.notes ?? [];

    const cascadedNoteIds: string[] = [];
    const relocatedBackNotes: Array<{ note: Note; targetFolderId: string }> = [];
    const ambiguousSnapshots: Array<{
      id: string;
      gen: number;
      savedDraft: Note;
      savedDraftBase: Note | null;
      savedQueued: Note | null;
      hadUnsyncedDraft: boolean;
    }> = [];

    for (const note of displayedNotes) {
      const w = getNoteWrite(note.id);
      const confirmedFolderId = w.baseRow?.folder_id ?? note.folder_id;

      // Cancel any queued moves into the folder being deleted without dropping unrelated writes.
      if (w.queuedMeta.length > 0) {
        const remaining: PendingMetaOp[] = [];
        for (const op of w.queuedMeta) {
          if (op.updates.folder_id === folderId) {
            op.resolve(null);
          } else {
            remaining.push(op);
          }
        }
        w.queuedMeta = remaining;
      }

      const hasPendingWork = Boolean(w.inFlight || w.queued || w.queuedMeta.length > 0 || w.draftBaseRow !== null);

      if (confirmedFolderId !== folderId) {
        // Optimistically shown in this folder, but its confirmed server folder is elsewhere — never tombstone it!
        relocatedBackNotes.push({ note: { ...note, folder_id: confirmedFolderId }, targetFolderId: confirmedFolderId });
        if (hasPendingWork) {
          ambiguousSnapshots.push({
            id: note.id,
            gen: w.opGen,
            savedDraft: normalizeNote(note),
            savedDraftBase: w.draftBaseRow,
            savedQueued: w.queued,
            hadUnsyncedDraft: Boolean(w.draftBaseRow !== null || w.queued !== null),
          });
        }
      } else if (hasPendingWork) {
        // Pending move out or active draft makes cascade outcome ambiguous until Postgres confirms; retain draft state.
        w.opGen += 1;
        const snapGen = w.opGen;
        ambiguousSnapshots.push({
          id: note.id,
          gen: snapGen,
          savedDraft: normalizeNote(note),
          savedDraftBase: w.draftBaseRow,
          savedQueued: w.queued,
          hadUnsyncedDraft: Boolean(w.draftBaseRow !== null || w.queued !== null),
        });
        cascadedNoteIds.push(note.id);
        w.deleted = true;
        w.queued = null;
        w.bufferedPatches = [];
        w.overflowMaxRev = '';
        w.waiters.splice(0).forEach(fn => fn(false));
        w.queuedMeta.splice(0).forEach(op => op.resolve(null));
      } else {
        cascadedNoteIds.push(note.id);
        w.opGen += 1;
        w.deleted = true;
        w.queued = null;
        w.draftBaseRow = null;
        w.bufferedPatches = [];
        w.overflowMaxRev = '';
        w.waiters.splice(0).forEach(fn => fn(false));
        w.queuedMeta.splice(0).forEach(op => op.resolve(null));
      }
    }

    setFolders(currentFolders => {
      let updatedFolders = currentFolders.filter(f => f.id !== folderId);
      if (relocatedBackNotes.length > 0) {
        updatedFolders = updatedFolders.map(f => {
          const returning = relocatedBackNotes
            .filter(r => r.targetFolderId === f.id && !f.notes.some(n => n.id === r.note.id))
            .map(r => r.note);
          if (returning.length === 0) return f;
          return {
            ...f,
            notes: [...returning, ...f.notes].sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at)),
          };
        });
      }
      try {
        localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
      } catch {}
      return updatedFolders;
    });

    // public.notes.folder_id has ON DELETE CASCADE, so deleting the folder removes both atomically.
    let folderError: { message: string } | null = null;
    try {
      const res = await supabase.from('folders').delete().eq('id', folderId);
      folderError = res.error;
    } catch (err) {
      folderError = { message: err instanceof Error ? err.message : String(err) };
    }

    if (folderError) {
      console.error('Error deleting folder:', folderError.message);
      try {
        const [folderRes, notesRes] = await Promise.all([
          supabase.from('folders').select('*').eq('id', folderId).maybeSingle(),
          supabase.from('notes').select('*').eq('folder_id', folderId).order('updated_at', { ascending: false }),
        ]);
        if (!folderRes.error && !notesRes.error) {
          if (folderRes.data) {
            deletedFolderIds.current.delete(folderId);
            const liveNotes = ((notesRes.data ?? []) as unknown as Note[]).map(normalizeNote);
            const liveIds = new Set(liveNotes.map(n => n.id));
            cascadedNoteIds.forEach(id => {
              if (liveIds.has(id)) {
                const w = getNoteWrite(id);
                if (!w.confirmedDeleted) w.deleted = false;
              }
            });
            const restoredFolder: Folder = {
              ...(folderRes.data as unknown as FolderRow),
              notes: liveNotes,
            };
            setFolders(curr => {
              if (curr.some(f => f.id === folderId)) return curr;
              const next = [restoredFolder, ...curr];
              try {
                localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(next.map(f => f.id)));
              } catch {}
              return next;
            });
            return "Couldn't delete that notebook right now. Please try again.";
          }
          return null;
        }
      } catch (reconcileErr) {
        console.error('Failed to reconcile deleted folder:', reconcileErr);
      }
      const originalFolder = originalFolders.find(f => f.id === folderId);
      if (originalFolder) {
        deletedFolderIds.current.delete(folderId);
        cascadedNoteIds.forEach(id => {
          const w = getNoteWrite(id);
          if (!w.confirmedDeleted) w.deleted = false;
        });
        setFolders(curr => {
          if (curr.some(f => f.id === folderId)) return curr;
          const next = [originalFolder, ...curr];
          try {
            localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(next.map(f => f.id)));
          } catch {}
          return next;
        });
      }
      return "Couldn't delete that notebook right now. Please try again.";
    }

    // Reconcile any notes that had an in-flight write/move during folder deletion so survivors and drafts are never lost,
    // guarded by per-note opGen so a newer user delete after folder deletion can never be resurrected.
    if (ambiguousSnapshots.length > 0 && activeUserIdRef.current === expectedUserId) {
      const reconcileAmbiguous = async (attempt: number): Promise<void> => {
        if (activeUserIdRef.current !== expectedUserId) return;
        const activeSnaps = ambiguousSnapshots.filter(s => {
          const w = getNoteWrite(s.id);
          return w.opGen === s.gen && !w.confirmedDeleted;
        });
        if (activeSnaps.length === 0) return;

        try {
          const { data: survivors, error: survivorErr } = await supabase
            .from('notes')
            .select('*')
            .in('id', activeSnaps.map(s => s.id));
          if (survivorErr) {
            throw survivorErr;
          }
          if (activeUserIdRef.current !== expectedUserId) return;
          const survivorMap = new Map(
            ((survivors ?? []) as unknown as Note[]).map(n => {
              const norm = normalizeNote(n);
              return [norm.id, norm];
            })
          );
          for (const snap of activeSnaps) {
            const w = getNoteWrite(snap.id);
            if (w.opGen !== snap.gen || w.confirmedDeleted) continue;
            const live = survivorMap.get(snap.id);
            if (live) {
              w.opGen += 1;
              w.deleted = false;
              w.confirmedDeleted = false;
              w.serverUpdatedAt = live.updated_at;
              w.baseRow = live;
              const inFlightCommit = w.lastInFlightCommit;
              w.lastInFlightCommit = null;
              if (snap.hadUnsyncedDraft) {
                const baseAfterCommit = inFlightCommit
                  ? advanceDraftBaseAfterCommit(inFlightCommit.effectiveBase, inFlightCommit.localSent, inFlightCommit.committed)
                  : (snap.savedDraftBase ?? live);
                w.draftBaseRow = baseAfterCommit;
                applyServerNote(
                  { ...snap.savedDraft, folder_id: live.folder_id, is_pinned: live.is_pinned },
                  { allowInsert: true, force: true }
                );
                if (snap.savedQueued && expectedUserId) {
                  w.queued = snap.savedQueued;
                  drainNoteWrites(snap.id, expectedUserId);
                }
              } else {
                w.draftBaseRow = null;
                applyServerNote(live, { allowInsert: true, force: true });
              }
            } else {
              w.opGen += 1;
              w.deleted = true;
              w.confirmedDeleted = true;
              w.draftBaseRow = null;
              w.lastInFlightCommit = null;
              setFolders(curr => curr.map(f => ({ ...f, notes: f.notes.filter(n => n.id !== snap.id) })));
            }
          }
        } catch (err) {
          console.error('Failed to reconcile notes after folder deletion:', err);
          if (attempt < MAX_HYDRATION_RETRIES && typeof window !== 'undefined') {
            let cancelled = false;
            const timerId = window.setTimeout(() => {
              deleteReconcileCleanups.current.delete(cleanup);
              if (!cancelled) void reconcileAmbiguous(attempt + 1);
            }, 1500 * (attempt + 1));
            const cleanup = () => {
              cancelled = true;
              window.clearTimeout(timerId);
              deleteReconcileCleanups.current.delete(cleanup);
            };
            deleteReconcileCleanups.current.add(cleanup);
          }
        }
      };
      void reconcileAmbiguous(0);
    }

    return null;
  }, [getNoteWrite, applyServerNote, drainNoteWrites]);

  const updateFolder = useCallback(async (folderId: string, updates: Partial<Pick<Folder, 'name' | 'color_index'>>): Promise<string | null> => {
    const writes = folderWrites.current.get(folderId) ?? { pending: 0, failed: false, seq: 0, remoteSeq: 0, batchRemoteSeq: 0, baseline: null };
    folderWrites.current.set(folderId, writes);
    if (writes.pending === 0) {
      const current = foldersRef.current.find(f => f.id === folderId);
      writes.baseline = current ? { name: current.name, color_index: current.color_index } : null;
      writes.batchRemoteSeq = writes.remoteSeq;
    }
    writes.pending += 1;
    writes.seq += 1;

    setFolders(currentFolders =>
      currentFolders.map(f => (f.id === folderId ? { ...f, ...updates } : f))
    );
    const { error } = await supabase.from('folders').update(updates).eq('id', folderId);

    writes.pending -= 1;
    if (error) {
      console.error('Error updating folder:', error.message);
      writes.failed = true;
    } else if (writes.baseline) {
      writes.baseline = {
        name: updates.name ?? writes.baseline.name,
        color_index: updates.color_index ?? writes.baseline.color_index,
      };
    }
    if (writes.pending === 0 && writes.failed) {
      writes.failed = false;
      const seq = writes.seq;
      const remoteSeq = writes.remoteSeq;
      const { data, error: readError } = await supabase.from('folders').select('name, color_index').eq('id', folderId).maybeSingle();
      const fresh = !readError && data
        ? (data as unknown as FolderValues)
        : (writes.remoteSeq === writes.batchRemoteSeq ? writes.baseline : null);
      if (fresh && writes.seq === seq && writes.remoteSeq === remoteSeq) {
        setFolders(currentFolders =>
          currentFolders.map(f =>
            f.id === folderId ? { ...f, name: fresh.name, color_index: fresh.color_index } : f
          )
        );
      }
    }

    if (!error) return null;
    return error.code === UNIQUE_VIOLATION && updates.name
      ? `You already have a folder named "${updates.name}".`
      : `Could not update folder: ${error.message}`;
  }, []);

  const reorderFolders = useCallback((reorderedFolders: Folder[]) => {
    setFolders(reorderedFolders);
    const newOrder = reorderedFolders.map(f => f.id);
    try {
      localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(newOrder));
    } catch {}
  }, []);

  const addNote = useCallback(async (folderId?: string): Promise<{ note: Note; folderId: string } | null> => {
    if (!user) return null;
    const targetFolderId = folderId || (folders.length > 0 ? folders[0].id : null);

    if (!targetFolderId) {
      console.error('No folder available to add a note to.');
      return null;
    }

    const defaultWidth = typeof window !== 'undefined' ? Math.min(window.innerWidth * 1.5, 1600) : 1600;
    const newNotePartial = {
      folder_id: targetFolderId,
      user_id: user.id,
      title: 'Untitled Note',
      content: [{
        id: `text-${Date.now()}`,
        type: 'canvas-text',
        x: 0,
        y: 0,
        width: defaultWidth,
        height: 800,
        zIndex: 10,
        content: '',
        style: { bold: false, italic: false },
      } as CanvasTextBlock],
      paper_style: PaperStyle.Blank,
      paper_color: 'white' as const,
      font_size: 'medium' as const,
      is_pinned: false,
    };

    const { data, error } = await supabase.from('notes').insert(newNotePartial).select().single();
    if (error) {
      console.error('Error adding note:', error.message);
      return null;
    }

    const newNote = normalizeNote(data as unknown as Note);
    const w = getNoteWrite(newNote.id);
    w.serverUpdatedAt = newNote.updated_at;
    w.baseRow = newNote;

    setFolders(currentFolders =>
      currentFolders.map(folder => {
        if (folder.id === targetFolderId) {
          if (folder.notes.some(n => n.id === newNote.id)) return folder;
          const updatedNotes = [newNote, ...folder.notes]
            .sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
          return { ...folder, notes: updatedNotes };
        }
        return folder;
      })
    );

    return { note: newNote, folderId: targetFolderId };
  }, [user, folders, getNoteWrite]);

  const deleteNote = useCallback(async (_folderId: string, noteId: string): Promise<string | null> => {
    const expectedUserId = activeUserIdRef.current;
    const existingEntry = foldersRef.current
      .map(f => ({ folderId: f.id, note: f.notes.find(n => n.id === noteId) }))
      .find(entry => entry.note);
    const deletedNote = existingEntry?.note;

    const w = getNoteWrite(noteId);
    w.opGen += 1;
    const myDeleteGen = w.opGen;
    w.lastInFlightCommit = null;
    // Snapshot any unsynced draft/queued write before optimistic removal so a failed delete never drops edits.
    const savedDraft = deletedNote ? normalizeNote(deletedNote) : null;
    const savedDraftBase = w.draftBaseRow;
    const savedQueued = w.queued;
    const hasUnsyncedDraft = Boolean(savedDraftBase !== null || savedQueued !== null);

    w.deleted = true;
    w.queued = null;
    w.bufferedPatches = [];
    w.overflowMaxRev = '';
    w.waiters.splice(0).forEach(fn => fn(false));
    w.queuedMeta.splice(0).forEach(op => op.resolve(null));

    setFolders(currentFolders =>
      currentFolders.map(f => ({
        ...f,
        notes: f.notes.filter(n => n.id !== noteId),
      }))
    );

    const restoreSurvivingNote = (liveRow: Note) => {
      if (w.opGen !== myDeleteGen || w.confirmedDeleted || activeUserIdRef.current !== expectedUserId) return;
      w.opGen += 1;
      w.deleted = false;
      w.pendingDeleteReconcile = false;
      w.serverUpdatedAt = liveRow.updated_at;
      w.baseRow = liveRow;
      const inFlightCommit = w.lastInFlightCommit;
      w.lastInFlightCommit = null;

      if (hasUnsyncedDraft && savedDraft) {
        const draftToDisplay: Note = {
          ...savedDraft,
          folder_id: liveRow.folder_id,
          is_pinned: liveRow.is_pinned,
        };
        // Carry any in-flight save commit's field changes into the restored draft base so queued reverts (A -> B -> A) survive.
        w.draftBaseRow = inFlightCommit
          ? advanceDraftBaseAfterCommit(inFlightCommit.effectiveBase, inFlightCommit.localSent, inFlightCommit.committed)
          : (savedDraftBase ?? liveRow);
        applyServerNote(draftToDisplay, { allowInsert: true, force: true });
        if (savedQueued && expectedUserId) {
          w.queued = savedQueued;
          drainNoteWrites(noteId, expectedUserId);
        }
      } else {
        w.draftBaseRow = null;
        applyServerNote(liveRow, { allowInsert: true, force: true });
      }
      if (expectedUserId && !foldersRef.current.some(f => f.id === liveRow.folder_id)) {
        void hydrateFolderFromServer(liveRow.folder_id, expectedUserId);
      }
    };

    let reconcileInFlight = false;
    const reconcileDeleteOutcome = async (): Promise<'deleted' | 'alive' | 'unknown'> => {
      if (w.opGen !== myDeleteGen || w.confirmedDeleted || activeUserIdRef.current !== expectedUserId) return 'deleted';
      if (reconcileInFlight) return 'unknown';
      reconcileInFlight = true;
      try {
        const { data: liveRow, error: readErr } = await supabase
          .from('notes')
          .select('*')
          .eq('id', noteId)
          .maybeSingle();
        if (w.opGen !== myDeleteGen || w.confirmedDeleted || activeUserIdRef.current !== expectedUserId) return 'deleted';
        if (readErr) return 'unknown';
        if (!liveRow) {
          w.opGen += 1;
          w.confirmedDeleted = true;
          w.pendingDeleteReconcile = false;
          w.draftBaseRow = null;
          w.lastInFlightCommit = null;
          return 'deleted';
        }
        restoreSurvivingNote(normalizeNote(liveRow as unknown as Note));
        return 'alive';
      } catch {
        return 'unknown';
      } finally {
        reconcileInFlight = false;
      }
    };

    let deleteError: { message: string } | null = null;
    try {
      const res = await supabase.from('notes').delete().eq('id', noteId);
      deleteError = res.error;
    } catch (err) {
      deleteError = { message: err instanceof Error ? err.message : String(err) };
    }

    if (deleteError) {
      console.error('Error deleting note:', deleteError.message);
      const outcome = await reconcileDeleteOutcome();
      if (outcome === 'deleted') return null;
      if (outcome === 'alive') {
        return "Couldn't delete that note right now. Please try again.";
      }

      // Ambiguous transport failure (both DELETE and SELECT failed): keep tombstone pending and reconcile single-flight on reconnect.
      if (w.opGen !== myDeleteGen || w.confirmedDeleted || activeUserIdRef.current !== expectedUserId) return null;
      w.pendingDeleteReconcile = true;
      if (typeof window !== 'undefined') {
        let timerId: number | null = null;
        let finished = false;
        const cleanup = () => {
          if (finished) return;
          finished = true;
          window.removeEventListener('online', attemptReconcile);
          if (timerId !== null) window.clearTimeout(timerId);
          deleteReconcileCleanups.current.delete(cleanup);
        };
        const attemptReconcile = () => {
          if (finished || w.opGen !== myDeleteGen || !w.pendingDeleteReconcile || w.confirmedDeleted || activeUserIdRef.current !== expectedUserId) {
            cleanup();
            return;
          }
          if (reconcileInFlight) return;
          if (timerId !== null) {
            window.clearTimeout(timerId);
            timerId = null;
          }
          void reconcileDeleteOutcome().then(res => {
            if (res !== 'unknown' || w.opGen !== myDeleteGen) {
              cleanup();
            } else if (!finished) {
              timerId = window.setTimeout(attemptReconcile, 5000);
            }
          });
        };
        deleteReconcileCleanups.current.add(cleanup);
        window.addEventListener('online', attemptReconcile);
        timerId = window.setTimeout(attemptReconcile, 4000);
      }
      return "Couldn't confirm deleting that note. We'll sync as soon as you're back online.";
    }

    if (w.opGen === myDeleteGen) {
      w.opGen += 1;
      w.confirmedDeleted = true;
      w.pendingDeleteReconcile = false;
      w.draftBaseRow = null;
      w.lastInFlightCommit = null;
    }
    return null;
  }, [getNoteWrite, applyServerNote, drainNoteWrites, hydrateFolderFromServer]);

  const updateNote = useCallback(async (_folderId: string, updatedNote: Note): Promise<boolean> => {
    const currentUserId = activeUserIdRef.current;
    if (!currentUserId) return false;
    const noteId = updatedNote.id;
    const w = getNoteWrite(noteId);
    const existingLocal = foldersRef.current.flatMap(f => f.notes).find(n => n.id === noteId);
    if (w.deleted || !existingLocal) {
      return false;
    }
    w.opGen += 1;
    if (!w.baseRow) {
      w.baseRow = normalizeNote(existingLocal);
      w.serverUpdatedAt = existingLocal.updated_at;
    }
    if (!w.draftBaseRow) {
      w.draftBaseRow = (w.baseRow && isCompleteNote(w.baseRow)) ? w.baseRow : normalizeNote(existingLocal);
    }

    const sanitizedIncoming = normalizeNote(updatedNote);
    const optimisticTimestamp = new Date().toISOString();

    // Update ONLY editor-owned fields in-place so concurrent moves/pins are never reverted optimistically.
    setFolders(currentFolders =>
      currentFolders.map(f => {
        if (!f.notes.some(n => n.id === noteId)) return f;
        const updatedNotes = f.notes
          .map(n =>
            n.id === noteId
              ? {
                  ...n,
                  title: sanitizedIncoming.title,
                  content: sanitizedIncoming.content,
                  paper_style: sanitizedIncoming.paper_style,
                  paper_color: sanitizedIncoming.paper_color,
                  font_size: sanitizedIncoming.font_size,
                  updated_at: optimisticTimestamp,
                }
              : n
          )
          .sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
        return { ...f, notes: updatedNotes };
      })
    );

    const queuedDraft: Note = {
      ...sanitizedIncoming,
      updated_at: optimisticTimestamp,
    };

    return new Promise<boolean>((resolve) => {
      w.queued = queuedDraft;
      w.waiters.push(resolve);
      drainNoteWrites(noteId, currentUserId);
    });
  }, [getNoteWrite, drainNoteWrites]);

  const togglePinNote = useCallback(async (_folderId: string, noteId: string): Promise<string | null> => {
    const currentUserId = activeUserIdRef.current;
    if (!currentUserId) return null;
    const note = foldersRef.current.flatMap(f => f.notes).find(n => n.id === noteId);
    if (!note) return null;
    const w = getNoteWrite(noteId);
    if (w.deleted) return null;
    if (!w.baseRow) {
      w.baseRow = normalizeNote(note);
      w.serverUpdatedAt = note.updated_at;
    }

    const newPinStatus = !note.is_pinned;

    setFolders(currentFolders =>
      currentFolders.map(folder => ({
        ...folder,
        notes: folder.notes.map(n =>
          n.id === noteId ? { ...n, is_pinned: newPinStatus } : n
        ),
      }))
    );

    return new Promise<string | null>((resolve) => {
      w.queuedMeta.push({
        updates: { is_pinned: newPinStatus },
        resolve,
        errorMessage: "Couldn't update pin right now. Please try again.",
      });
      drainNoteWrites(noteId, currentUserId);
    });
  }, [getNoteWrite, drainNoteWrites]);

  const moveNote = useCallback(async (noteId: string, sourceFolderId: string | null, destinationFolderId: string): Promise<string | null> => {
    const currentUserId = activeUserIdRef.current;
    if (!currentUserId) return null;
    if (!foldersRef.current.some(f => f.id === destinationFolderId)) return null;

    let currentNote: Note | undefined;
    let actualSourceFolderId: string | null = null;
    for (const f of foldersRef.current) {
      const found = f.notes.find(n => n.id === noteId);
      if (found) {
        currentNote = found;
        actualSourceFolderId = f.id;
        break;
      }
    }

    const originFolderId = actualSourceFolderId ?? sourceFolderId;
    if (!currentNote || !originFolderId || originFolderId === destinationFolderId) return null;

    const w = getNoteWrite(noteId);
    if (w.deleted) return null;
    if (!w.baseRow) {
      w.baseRow = normalizeNote(currentNote);
      w.serverUpdatedAt = currentNote.updated_at;
    }

    setFolders(currentFolders => {
      let noteToMove: Note | undefined;

      const foldersWithoutNote = currentFolders.map(f => {
        const note = f.notes.find(n => n.id === noteId);
        if (note) {
          noteToMove = { ...note, folder_id: destinationFolderId };
          return { ...f, notes: f.notes.filter(n => n.id !== noteId) };
        }
        return f;
      });

      if (!noteToMove) return currentFolders;

      return foldersWithoutNote.map(f => {
        if (f.id === destinationFolderId) {
          return {
            ...f,
            notes: [noteToMove!, ...f.notes].sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at)),
          };
        }
        return f;
      });
    });

    return new Promise<string | null>((resolve) => {
      w.queuedMeta.push({
        updates: { folder_id: destinationFolderId },
        resolve,
        errorMessage: "Couldn't move that note right now. Please try again.",
      });
      drainNoteWrites(noteId, currentUserId);
    });
  }, [getNoteWrite, drainNoteWrites]);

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
