import { useState, useEffect, useCallback, useRef } from 'react';
import { Folder, Note, PaperStyle, CanvasTextBlock } from '../types';
import { supabase } from '../supabaseClient';
import { Session, User, RealtimePostgresChangesPayload } from '@supabase/supabase-js';

const FOLDER_ORDER_KEY = 'nota-folder-order';

type FolderRow = Omit<Folder, 'notes'>;
type FolderValues = Pick<FolderRow, 'name' | 'color_index'>;
type FolderWrites = { pending: number; failed: boolean; seq: number; remoteSeq: number; batchRemoteSeq: number; baseline: FolderValues | null };
type NotePatch = Partial<Note> & { id: string };
type NoteWriteState = {
  inFlight: boolean;
  queued: Note | null;
  deleted: boolean;
  serverUpdatedAt: string;
  baseRow: Note | null;
  bufferedPatches: NotePatch[];
  bufferedOverflow: boolean;
  pendingMetaOps: number;
  metaFailed: boolean;
  metaBaseline: Note | null;
  hasUnappliedCommit: boolean;
  hasFailedDraft: boolean;
  hydrating: boolean;
  hydrationSeq: number;
  waiters: Array<(ok: boolean) => void>;
};

const VALID_PAPER_STYLES = new Set<string>(Object.values(PaperStyle));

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

const EDITABLE_NOTE_FIELDS = [
  'folder_id',
  'title',
  'content',
  'paper_style',
  'paper_color',
  'font_size',
  'is_pinned',
] as const;

const mergeNoteConflicts = (base: Note | null, local: Note, remote: Note): Note => {
  if (!base) return local;
  const merged: Record<string, unknown> = { ...remote };
  for (const field of EDITABLE_NOTE_FIELDS) {
    const localChanged = JSON.stringify(local[field]) !== JSON.stringify(base[field]);
    if (localChanged) {
      merged[field] = local[field];
    }
  }
  return merged as unknown as Note;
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

const MAX_BUFFERED_PATCHES = 64;

const bufferNotePatch = (w: NoteWriteState, incoming: NotePatch): void => {
  if (w.bufferedPatches.length >= MAX_BUFFERED_PATCHES) {
    w.bufferedOverflow = true;
    return;
  }
  w.bufferedPatches.push(incoming);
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
    // Parallelize fetching for performance
    const [foldersResult, notesResult] = await Promise.all([
        supabase.from('folders').select('*').eq('user_id', user.id),
        supabase.from('notes').select('*').eq('user_id', user.id).order('updated_at', { ascending: false })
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
    
    // Apply local storage order if it exists
    try {
        const savedOrder = localStorage.getItem(FOLDER_ORDER_KEY);
        if (savedOrder) {
            const orderedIds = JSON.parse(savedOrder) as string[];
            return folders.sort((a, b) => {
                const indexA = orderedIds.indexOf(a.id);
                const indexB = orderedIds.indexOf(b.id);
                // If a folder isn't in the saved order, put it at the end
                if (indexA === -1) return 1;
                if (indexB === -1) return -1;
                return indexA - indexB;
            });
        }
    } catch (e) {
        console.error("Failed to parse folder order from localStorage", e);
    }
    
    return folders.sort((a,b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
};


export const useNoteTaker = (session: Session | null) => {
  const [folders, setFolders] = useState<Folder[]>([]);
  const folderWrites = useRef(new Map<string, FolderWrites>());
  const noteWrites = useRef(new Map<string, NoteWriteState>());
  const inFlightFolderHydrations = useRef(new Set<string>());
  const deletedFolderIds = useRef(new Set<string>());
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
        deleted: false,
        serverUpdatedAt: '',
        baseRow: null,
        bufferedPatches: [],
        bufferedOverflow: false,
        pendingMetaOps: 0,
        metaFailed: false,
        metaBaseline: null,
        hasUnappliedCommit: false,
        hasFailedDraft: false,
        hydrating: false,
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

  const collectPendingNotesForFolder = useCallback((folderId: string, currentFolders: Folder[]): Note[] => {
    const presentNoteIds = new Set(currentFolders.flatMap(f => f.notes).map(n => n.id));
    const pendingNotes: Note[] = [];
    for (const w of noteWrites.current.values()) {
      if (
        !w.deleted &&
        w.baseRow &&
        w.baseRow.folder_id === folderId &&
        isCompleteNote(w.baseRow) &&
        !presentNoteIds.has(w.baseRow.id)
      ) {
        pendingNotes.push(normalizeNote(w.baseRow));
      }
    }
    pendingNotes.sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
    return pendingNotes;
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
      setFolders(currentFolders => {
        if (deletedFolderIds.current.has(folderRow.id) || currentFolders.some(f => f.id === folderRow.id)) {
          return currentFolders;
        }
        const newFolder: Folder = { ...folderRow, notes: collectPendingNotesForFolder(folderRow.id, currentFolders) };
        const updatedFolders = [newFolder, ...currentFolders];
        try {
          localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
        } catch {}
        return updatedFolders;
      });
    } catch (err) {
      console.error('Failed to hydrate folder:', err);
    } finally {
      inFlightFolderHydrations.current.delete(folderId);
    }
  }, [collectPendingNotesForFolder]);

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

  const hydrateNoteFromServer = useCallback(async (noteId: string, expectedUserId: string) => {
    const w = getNoteWrite(noteId);
    if (w.deleted) return;
    const seq = ++w.hydrationSeq;
    w.hydrating = true;
    try {
      const { data, error } = await supabase
        .from('notes')
        .select('*')
        .eq('id', noteId)
        .maybeSingle();
      if (error || activeUserIdRef.current !== expectedUserId) return;
      if (w.deleted || w.hydrationSeq !== seq) return;
      if (!data) {
        if (!w.inFlight && !w.queued && w.pendingMetaOps === 0) {
          w.hasFailedDraft = false;
          w.bufferedPatches = [];
          w.bufferedOverflow = false;
          setFolders(curr => curr.map(f => ({
            ...f,
            notes: f.notes.filter(n => n.id !== noteId),
          })));
        }
        return;
      }
      const fetched = normalizeNote(data as unknown as Note);
      if (w.inFlight || w.queued || w.pendingMetaOps > 0) {
        bufferNotePatch(w, fetched);
        return;
      }
      const hadOverflow = w.bufferedOverflow;
      w.bufferedOverflow = false;
      const hadUnappliedCommit = w.hasUnappliedCommit;
      w.hasUnappliedCommit = false;
      const hadMetaFailure = w.metaFailed;
      w.metaFailed = false;
      w.metaBaseline = null;
      const pendingPatches = w.bufferedPatches;
      w.bufferedPatches = [];

      if (hadOverflow) {
        // Overflow occurred while hydrating; schedule one follow-up hydration to guarantee completeness.
        void hydrateNoteFromServer(noteId, expectedUserId);
        return;
      }

      const merged = applyPatchesAfterRevision(fetched, pendingPatches, fetched.updated_at);
      const resolved = merged && isCompleteNote(merged) ? normalizeNote(merged) : fetched;
      if (w.serverUpdatedAt && compareNoteRevision(resolved.updated_at, w.serverUpdatedAt) < 0) {
        if (hadUnappliedCommit && w.baseRow && isCompleteNote(w.baseRow)) {
          applyServerNote(w.baseRow, { allowInsert: true, force: true });
        }
        return;
      }
      w.serverUpdatedAt = resolved.updated_at;
      w.baseRow = resolved;
      if (w.hasFailedDraft) {
        restoreConfirmedMetadata(noteId, resolved);
      } else {
        applyServerNote(resolved, { allowInsert: true, force: hadUnappliedCommit || hadMetaFailure });
      }
      if (!foldersRef.current.some(f => f.id === resolved.folder_id)) {
        void hydrateFolderFromServer(resolved.folder_id, expectedUserId);
      }
    } catch (err) {
      console.error('Failed to hydrate note:', err);
    } finally {
      if (w.hydrationSeq === seq) {
        w.hydrating = false;
        if (!w.inFlight && !w.queued && w.pendingMetaOps === 0 && w.bufferedPatches.length > 0) {
          w.bufferedPatches = [];
          w.bufferedOverflow = false;
        }
      }
    }
  }, [getNoteWrite, applyServerNote, restoreConfirmedMetadata, hydrateFolderFromServer]);

  const applyIncomingNotePatch = useCallback((patch: NotePatch, expectedUserId: string) => {
    const w = getNoteWrite(patch.id);
    if (w.deleted) return;
    if (w.inFlight || w.queued || w.pendingMetaOps > 0 || w.hydrating) {
      bufferNotePatch(w, patch);
      return;
    }
    if (w.serverUpdatedAt && patch.updated_at && compareNoteRevision(patch.updated_at, w.serverUpdatedAt) < 0) {
      return;
    }
    const existingInState = foldersRef.current.flatMap(f => f.notes).find(n => n.id === patch.id) ?? null;
    const knownBase = (w.baseRow && isCompleteNote(w.baseRow))
      ? w.baseRow
      : (existingInState && isCompleteNote(existingInState) ? existingInState : null);

    const merged: Partial<Note> = knownBase ? { ...knownBase, ...patch } : patch;
    if (!isCompleteNote(merged)) {
      void hydrateNoteFromServer(patch.id, expectedUserId);
      return;
    }

    const completeNote = normalizeNote(merged);
    w.serverUpdatedAt = completeNote.updated_at;
    w.baseRow = completeNote;
    if (w.hasFailedDraft) {
      restoreConfirmedMetadata(patch.id, completeNote);
    } else {
      applyServerNote(completeNote, { allowInsert: true });
    }
    if (!foldersRef.current.some(f => f.id === completeNote.folder_id)) {
      void hydrateFolderFromServer(completeNote.folder_id, expectedUserId);
    }
  }, [getNoteWrite, applyServerNote, restoreConfirmedMetadata, hydrateNoteFromServer, hydrateFolderFromServer]);

  const finishMetaOp = useCallback((
    noteId: string,
    expectedUserId: string,
    committedNote: Note | null,
    failed: boolean
  ) => {
    const w = getNoteWrite(noteId);
    if (failed) {
      w.metaFailed = true;
    }
    if (committedNote) {
      bufferNotePatch(w, committedNote);
    }
    w.pendingMetaOps = Math.max(0, w.pendingMetaOps - 1);
    if (w.deleted || activeUserIdRef.current !== expectedUserId) return;
    if (w.pendingMetaOps > 0 || w.inFlight || w.queued || w.hydrating) return;

    const hadFailure = w.metaFailed;
    w.metaFailed = false;
    const hadOverflow = w.bufferedOverflow;
    w.bufferedOverflow = false;
    const hadUnappliedCommit = w.hasUnappliedCommit;
    w.hasUnappliedCommit = false;
    const baseline = w.metaBaseline;
    w.metaBaseline = null;
    const patches = w.bufferedPatches;
    w.bufferedPatches = [];

    if (hadOverflow) {
      void hydrateNoteFromServer(noteId, expectedUserId);
      return;
    }

    const base = (w.baseRow && isCompleteNote(w.baseRow)) ? w.baseRow : baseline;
    const merged = applyPatchesAfterRevision(base, patches, w.serverUpdatedAt);

    if (merged) {
      if (isCompleteNote(merged)) {
        const complete = normalizeNote(merged);
        w.serverUpdatedAt = complete.updated_at;
        w.baseRow = complete;
        if (w.hasFailedDraft) {
          restoreConfirmedMetadata(noteId, complete);
        } else {
          applyServerNote(complete, { allowInsert: true, force: hadUnappliedCommit });
        }
        if (!foldersRef.current.some(f => f.id === complete.folder_id)) {
          void hydrateFolderFromServer(complete.folder_id, expectedUserId);
        }
      } else {
        void hydrateNoteFromServer(noteId, expectedUserId);
      }
      if (hadFailure) {
        void hydrateNoteFromServer(noteId, expectedUserId);
      }
      return;
    }

    if (hadUnappliedCommit && w.baseRow && isCompleteNote(w.baseRow)) {
      applyServerNote(w.baseRow, { allowInsert: true, force: true });
      if (!foldersRef.current.some(f => f.id === w.baseRow!.folder_id)) {
        void hydrateFolderFromServer(w.baseRow.folder_id, expectedUserId);
      }
    }

    if (hadFailure) {
      const confirmed = (w.baseRow && isCompleteNote(w.baseRow)) ? w.baseRow : baseline;
      if (confirmed) {
        restoreConfirmedMetadata(noteId, confirmed);
      }
      void hydrateNoteFromServer(noteId, expectedUserId);
    }
  }, [getNoteWrite, applyServerNote, restoreConfirmedMetadata, hydrateNoteFromServer, hydrateFolderFromServer]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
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
      } catch (error) {
        if (cancelled) return;
        const errorMessage = error && typeof error === 'object' && 'message' in error
          ? (error as { message: string }).message
          : String(error);

        console.error('Error fetching data:', errorMessage);
        console.error('Full error details:', error);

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
      w.deleted = true;
      w.queued = null;
      w.bufferedPatches = [];
      w.bufferedOverflow = false;
      w.pendingMetaOps = 0;
      w.metaFailed = false;
      w.metaBaseline = null;
      w.hasUnappliedCommit = false;
      w.hasFailedDraft = false;
      w.hydrating = false;
      w.waiters.splice(0).forEach(fn => fn(false));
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
          // --- FOLDER CHANGES ---
          if (table === 'folders') {
            if (eventType === 'INSERT' && newRecord && typeof newRecord.id === 'string') {
              const folderId = newRecord.id;
              if (deletedFolderIds.current.has(folderId) || currentFolders.some(f => f.id === folderId)) {
                return currentFolders;
              }
              const newFolder: Folder = {
                id: folderId,
                name: typeof newRecord.name === 'string' ? newRecord.name : 'Notebook',
                created_at: typeof newRecord.created_at === 'string' ? newRecord.created_at : new Date().toISOString(),
                ...(typeof newRecord.color_index === 'number' || newRecord.color_index === null
                  ? { color_index: newRecord.color_index as number | undefined }
                  : {}),
                notes: collectPendingNotesForFolder(folderId, currentFolders),
              };
              const updatedFolders = [newFolder, ...currentFolders];
              try {
                localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
              } catch {}
              return updatedFolders;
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
  }, [userId, getNoteWrite, applyIncomingNotePatch, collectPendingNotesForFolder]); 


  const addFolder = useCallback(async (name: string): Promise<string | null> => {
    if (!user) return null;
    
    const { data, error } = await supabase
        .from('folders')
        .insert({ name, user_id: user.id })
        .select()
        .single();

    if (error) {
        console.error("Error adding folder:", error.message);
        console.error(`Failed to create folder: ${error.message}`);
        return error.code === UNIQUE_VIOLATION
            ? `You already have a folder named "${name}".`
            : `Could not create folder: ${error.message}`;
    }
    
    if (data) {
        const newFolder: Folder = { ...(data as unknown as FolderRow), notes: [] };
        setFolders(currentFolders => {
            if (currentFolders.some(f => f.id === newFolder.id)) {
                return currentFolders;
            }
            const updatedFolders = [newFolder, ...currentFolders];
            localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
            return updatedFolders;
        });
    }
    return null;
  }, [user]);
  
  const deleteFolder = useCallback(async (folderId: string): Promise<string | null> => {
    deletedFolderIds.current.add(folderId);
    const originalFolders = foldersRef.current;
    const folderNoteIds = (originalFolders.find(f => f.id === folderId)?.notes ?? []).map(n => n.id);
    folderNoteIds.forEach(id => {
      const w = getNoteWrite(id);
      w.deleted = true;
      w.queued = null;
      w.bufferedPatches = [];
      w.bufferedOverflow = false;
      w.pendingMetaOps = 0;
      w.metaFailed = false;
      w.metaBaseline = null;
      w.hasUnappliedCommit = false;
      w.hasFailedDraft = false;
      w.hydrating = false;
      w.waiters.splice(0).forEach(fn => fn(false));
    });
    
    setFolders(currentFolders => {
        const updatedFolders = currentFolders.filter(f => f.id !== folderId);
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
              folderNoteIds.forEach(id => {
                if (liveIds.has(id)) getNoteWrite(id).deleted = false;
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
          folderNoteIds.forEach(id => { getNoteWrite(id).deleted = false; });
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
    return null;
  }, [getNoteWrite]);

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
        currentFolders.map(f =>
            f.id === folderId ? { ...f, ...updates } : f
        )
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
      localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(newOrder));
  }, []);

  const addNote = useCallback(async (folderId?: string): Promise<{note: Note, folderId: string} | null> => {
    if (!user) return null;
    const targetFolderId = folderId || (folders.length > 0 ? folders[0].id : null);

    if (!targetFolderId) {
      console.error("No folder available to add a note to.");
      console.error("Could not find a folder to add the note to. Please create a folder first.");
      return null;
    }

    // Create new notes with canvas block format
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
        height: 800, // Increased initial height for visibility
        zIndex: 10,
        content: '',
        style: { bold: false, italic: false }
      } as CanvasTextBlock],
      paper_style: PaperStyle.Blank,
      paper_color: 'white' as const,
      font_size: 'medium' as const,
      is_pinned: false,
    };
    
    const { data, error } = await supabase.from('notes').insert(newNotePartial).select().single();
    if(error) {
        console.error("Error adding note:", error.message);
        console.error(`Failed to create note: ${error.message}`);
        return null;
    }

    const newNote = normalizeNote(data as unknown as Note);
    const w = getNoteWrite(newNote.id);
    w.serverUpdatedAt = newNote.updated_at;
    w.baseRow = newNote;
    
    setFolders(currentFolders => {
        return currentFolders.map(folder => {
            if (folder.id === targetFolderId) {
                if (folder.notes.some(n => n.id === newNote.id)) return folder;
                const updatedNotes = [newNote, ...folder.notes]
                  .sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
                return { ...folder, notes: updatedNotes };
            }
            return folder;
        });
    });
    
    return { note: newNote, folderId: targetFolderId };
  }, [user, folders, getNoteWrite]);

  const deleteNote = useCallback(async (folderId: string, noteId: string): Promise<string | null> => {
    const existingEntry = foldersRef.current
      .map(f => ({ folderId: f.id, note: f.notes.find(n => n.id === noteId) }))
      .find(entry => entry.note);
    const deletedNote = existingEntry?.note;
    const actualFolderId = existingEntry?.folderId ?? folderId;

    const w = getNoteWrite(noteId);
    w.deleted = true;
    w.queued = null;
    w.bufferedPatches = [];
    w.bufferedOverflow = false;
    w.pendingMetaOps = 0;
    w.metaFailed = false;
    w.metaBaseline = null;
    w.hasUnappliedCommit = false;
    w.waiters.splice(0).forEach(fn => fn(false));

    setFolders(currentFolders =>
      currentFolders.map(f => ({
        ...f,
        notes: f.notes.filter(n => n.id !== noteId),
      }))
    );

    let deleteError: { message: string } | null = null;
    try {
      const res = await supabase.from('notes').delete().eq('id', noteId);
      deleteError = res.error;
    } catch (err) {
      deleteError = { message: err instanceof Error ? err.message : String(err) };
    }

    if (deleteError) {
      console.error('Error deleting note:', deleteError.message);
      w.deleted = false;
      if (deletedNote) {
        setFolders(currentFolders =>
          currentFolders.map(f => {
            if (f.id !== actualFolderId) return f;
            if (f.notes.some(n => n.id === noteId)) return f;
            return {
              ...f,
              notes: [deletedNote, ...f.notes].sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at)),
            };
          })
        );
      }
      return "Couldn't delete that note right now. Please try again.";
    }
    return null;
  }, [getNoteWrite]);

  const updateNote = useCallback(async (_folderId: string, updatedNote: Note): Promise<boolean> => {
    const noteId = updatedNote.id;
    const w = getNoteWrite(noteId);
    const existingLocal = foldersRef.current.flatMap(f => f.notes).find(n => n.id === noteId);
    if (w.deleted || !existingLocal) {
      return false;
    }
    if (!w.baseRow) {
      w.baseRow = existingLocal;
      w.serverUpdatedAt = existingLocal.updated_at;
    }

    const optimisticNote: Note = {
      ...updatedNote,
      updated_at: new Date().toISOString(),
    };
    const noteFolderId = optimisticNote.folder_id;

    setFolders(currentFolders => {
      if (!currentFolders.some(f => f.notes.some(n => n.id === noteId))) {
        return currentFolders;
      }
      const foldersWithNoteRemoved = currentFolders.map(f => ({
        ...f,
        notes: f.notes.filter(n => n.id !== noteId),
      }));

      return foldersWithNoteRemoved.map(f => {
        if (f.id === noteFolderId) {
          const newNotes = [optimisticNote, ...f.notes]
            .sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
          return { ...f, notes: newNotes };
        }
        return f;
      });
    });

    const buildUpdates = (n: Note) => ({
      folder_id: n.folder_id,
      title: n.title,
      content: n.content,
      paper_style: n.paper_style,
      paper_color: n.paper_color,
      font_size: n.font_size,
      is_pinned: n.is_pinned,
    });

    return new Promise<boolean>((resolve) => {
      w.queued = optimisticNote;
      w.waiters.push(resolve);
      if (w.inFlight) return;

      const drain = async () => {
        w.inFlight = true;
        let lastCommittedRow: Note | null = null;
        let lastBatchSucceeded = false;
        try {
          while (w.queued && !w.deleted) {
            const noteToWrite = w.queued;
            w.queued = null;
            const batchWaiters = w.waiters.splice(0);
            lastBatchSucceeded = false;

            let settled = false;
            try {
              const attemptWrite = async (candidate: Note, expectedUpdatedAt: string) => {
                let query = supabase
                  .from('notes')
                  .update(buildUpdates(candidate))
                  .eq('id', candidate.id);
                if (expectedUpdatedAt) {
                  query = query.eq('updated_at', expectedUpdatedAt);
                }
                return query.select('*');
              };

              let { data, error } = await attemptWrite(noteToWrite, w.serverUpdatedAt);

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
                  w.queued = null;
                  w.bufferedPatches = [];
                  w.bufferedOverflow = false;
                  w.metaBaseline = null;
                  w.hasUnappliedCommit = false;
                  setFolders(curr => curr.map(f => ({
                    ...f,
                    notes: f.notes.filter(n => n.id !== noteToWrite.id),
                  })));
                  settled = true;
                  batchWaiters.forEach(fn => fn(false));
                  continue;
                } else {
                  const remoteNote = normalizeNote(freshRow as unknown as Note);
                  const merged = mergeNoteConflicts(w.baseRow, noteToWrite, remoteNote);
                  w.baseRow = remoteNote;
                  w.serverUpdatedAt = remoteNote.updated_at;
                  const retryRes = await attemptWrite(merged, remoteNote.updated_at);
                  data = retryRes.data;
                  error = retryRes.error;
                }
              }

              if (error || !data || data.length === 0) {
                if (error) console.error('Error updating note:', error.message);
                settled = true;
                batchWaiters.forEach(fn => fn(false));
              } else {
                const committed = normalizeNote(data[0] as unknown as Note);
                lastCommittedRow = committed;
                lastBatchSucceeded = true;
                w.serverUpdatedAt = committed.updated_at;
                w.baseRow = committed;
                settled = true;
                batchWaiters.forEach(fn => fn(true));
              }
            } catch (err) {
              console.error('Unexpected error updating note:', err);
              if (!settled) {
                batchWaiters.forEach(fn => fn(false));
              }
            }
          }
        } finally {
          w.inFlight = false;
          const expectedUserId = activeUserIdRef.current;
          if (!w.deleted && expectedUserId) {
            if (lastBatchSucceeded) {
              w.hasFailedDraft = false;
            } else {
              w.hasFailedDraft = true;
            }
            if (w.pendingMetaOps > 0) {
              // Keep optimistic move/pin UI visible until the metadata write settles,
              // and advance metaBaseline to our committed save so a failed move/pin won't revert saved edits.
              if (lastBatchSucceeded && lastCommittedRow) {
                if (!w.serverUpdatedAt || compareNoteRevision(lastCommittedRow.updated_at, w.serverUpdatedAt) >= 0) {
                  w.serverUpdatedAt = lastCommittedRow.updated_at;
                  w.baseRow = lastCommittedRow;
                  w.metaBaseline = lastCommittedRow;
                  w.hasUnappliedCommit = true;
                }
              }
            } else {
              if (lastBatchSucceeded && lastCommittedRow && w.hydrating) {
                w.hydrationSeq += 1;
                w.hydrating = false;
              }
              const hadMetaFailure = w.metaFailed;
              w.metaFailed = false;
              w.hasUnappliedCommit = false;
              const baseline = w.metaBaseline;
              w.metaBaseline = null;
              const hadOverflow = w.bufferedOverflow;
              w.bufferedOverflow = false;
              const patches = w.bufferedPatches;
              w.bufferedPatches = [];

              if (hadOverflow) {
                void hydrateNoteFromServer(noteId, expectedUserId);
              } else if (lastBatchSucceeded) {
                const refRev = lastCommittedRow ? lastCommittedRow.updated_at : w.serverUpdatedAt;
                const base = lastCommittedRow ?? w.baseRow ?? foldersRef.current.flatMap(f => f.notes).find(n => n.id === noteId) ?? null;
                const merged = applyPatchesAfterRevision(base, patches, refRev);
                if (merged) {
                  if (isCompleteNote(merged)) {
                    const complete = normalizeNote(merged);
                    w.serverUpdatedAt = complete.updated_at;
                    w.baseRow = complete;
                    applyServerNote(complete, { allowInsert: true, force: true });
                    if (!foldersRef.current.some(f => f.id === complete.folder_id)) {
                      void hydrateFolderFromServer(complete.folder_id, expectedUserId);
                    }
                  } else {
                    void hydrateNoteFromServer(noteId, expectedUserId);
                  }
                } else if (lastCommittedRow && !w.queued) {
                  applyServerNote(lastCommittedRow, { force: true });
                }
              } else {
                // Keep the failed local optimistic draft in UI for retry, while advancing server base revision.
                const base = w.baseRow ?? foldersRef.current.flatMap(f => f.notes).find(n => n.id === noteId) ?? null;
                const merged = applyPatchesAfterRevision(base, patches, w.serverUpdatedAt);
                if (merged && isCompleteNote(merged)) {
                  const complete = normalizeNote(merged);
                  w.serverUpdatedAt = complete.updated_at;
                  w.baseRow = complete;
                  if (hadMetaFailure) {
                    restoreConfirmedMetadata(noteId, complete);
                  }
                } else if (hadMetaFailure) {
                  const confirmed = (w.baseRow && isCompleteNote(w.baseRow)) ? w.baseRow : baseline;
                  if (confirmed) {
                    restoreConfirmedMetadata(noteId, confirmed);
                  }
                  void hydrateNoteFromServer(noteId, expectedUserId);
                }
              }
            }
          }
          if (w.deleted && w.waiters.length > 0) {
            w.waiters.splice(0).forEach(fn => fn(false));
          }
        }
      };

      void drain();
    });
  }, [getNoteWrite, applyServerNote, restoreConfirmedMetadata, hydrateNoteFromServer, hydrateFolderFromServer]);
  
  const togglePinNote = useCallback(async (_folderId: string, noteId: string): Promise<string | null> => {
    const currentUserId = activeUserIdRef.current;
    if (!currentUserId) return null;
    const note = foldersRef.current.flatMap(f => f.notes).find(n => n.id === noteId);
    if (!note) return null;
    const w = getNoteWrite(noteId);
    if (w.deleted) return null;

    if (w.pendingMetaOps === 0) {
      w.metaBaseline = (w.baseRow && isCompleteNote(w.baseRow)) ? w.baseRow : normalizeNote(note);
    }
    const newPinStatus = !note.is_pinned;
    w.pendingMetaOps += 1;
    if (w.queued) {
      w.queued = { ...w.queued, is_pinned: newPinStatus };
    }

    setFolders(currentFolders =>
      currentFolders.map(folder => ({
        ...folder,
        notes: folder.notes.map(n =>
          n.id === noteId ? { ...n, is_pinned: newPinStatus } : n
        ),
      }))
    );

    let committedNote: Note | null = null;
    let failed = false;
    try {
      const { data, error } = await supabase
        .from('notes')
        .update({ is_pinned: newPinStatus })
        .eq('id', noteId)
        .select('*')
        .maybeSingle();

      if (error || !data) {
        if (error) console.error('Error toggling pin status:', error.message);
        failed = true;
      } else {
        committedNote = normalizeNote(data as unknown as Note);
      }
    } catch (err) {
      console.error('Error toggling pin status:', err);
      failed = true;
    }

    finishMetaOp(noteId, currentUserId, committedNote, failed);

    return failed ? "Couldn't update pin right now. Please try again." : null;
  }, [getNoteWrite, finishMetaOp]);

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
    if (w.pendingMetaOps === 0) {
      w.metaBaseline = (w.baseRow && isCompleteNote(w.baseRow)) ? w.baseRow : normalizeNote(currentNote);
    }
    w.pendingMetaOps += 1;
    if (w.queued) {
      w.queued = { ...w.queued, folder_id: destinationFolderId };
    }

    // Optimistic update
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

    let committedNote: Note | null = null;
    let failed = false;
    try {
      const { data, error } = await supabase
        .from('notes')
        .update({ folder_id: destinationFolderId })
        .eq('id', noteId)
        .select('*')
        .maybeSingle();

      if (error || !data) {
        if (error) console.error('Error moving note:', error.message);
        failed = true;
      } else {
        committedNote = normalizeNote(data as unknown as Note);
      }
    } catch (err) {
      console.error('Error moving note:', err);
      failed = true;
    }

    finishMetaOp(noteId, currentUserId, committedNote, failed);

    return failed ? "Couldn't move that note right now. Please try again." : null;
  }, [getNoteWrite, finishMetaOp]);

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