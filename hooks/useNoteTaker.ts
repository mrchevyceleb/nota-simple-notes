import { useState, useEffect, useCallback, useRef } from 'react';
import { Folder, Note, PaperStyle, CanvasTextBlock } from '../types';
import { supabase } from '../supabaseClient';
import { Session, User, RealtimePostgresChangesPayload } from '@supabase/supabase-js';

const FOLDER_ORDER_KEY = 'nota-folder-order';

type FolderRow = Omit<Folder, 'notes'>;
type FolderValues = Pick<FolderRow, 'name' | 'color_index'>;
type FolderWrites = { pending: number; failed: boolean; seq: number; remoteSeq: number; batchRemoteSeq: number; baseline: FolderValues | null };
type NoteWriteState = {
  inFlight: boolean;
  queued: Note | null;
  deleted: boolean;
  serverUpdatedAt: string;
  baseRow: Note | null;
  bufferedRemote: Note | null;
  waiters: Array<(ok: boolean) => void>;
};

const EDITABLE_NOTE_FIELDS = [
  'title',
  'content',
  'paper_style',
  'paper_color',
  'font_size',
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

    const notes = notesData as unknown as Note[];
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
  const getNoteWrite = useCallback((noteId: string): NoteWriteState => {
    let state = noteWrites.current.get(noteId);
    if (!state) {
      state = { inFlight: false, queued: null, deleted: false, serverUpdatedAt: '', baseRow: null, bufferedRemote: null, waiters: [] };
      noteWrites.current.set(noteId, state);
    }
    return state;
  }, []);

  const applyServerNote = useCallback((serverNote: Note, opts?: { allowInsert?: boolean }) => {
    if (!Array.isArray(serverNote.content)) return;
    setFolders(currentFolders => {
      if (!currentFolders.some(f => f.id === serverNote.folder_id)) {
        return currentFolders;
      }
      const existing = currentFolders.flatMap(f => f.notes).find(n => n.id === serverNote.id);
      if (!existing && !opts?.allowInsert) return currentFolders;
      if (existing && compareNoteRevision(serverNote.updated_at, existing.updated_at) < 0) {
        return currentFolders;
      }
      const withoutNote = currentFolders.map(f => ({
        ...f,
        notes: f.notes.filter(n => n.id !== serverNote.id),
      }));
      return withoutNote.map(f => {
        if (f.id === serverNote.folder_id) {
          const newNotes = [serverNote, ...f.notes]
            .sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
          return { ...f, notes: newNotes };
        }
        return f;
      });
    });
  }, []);
  const foldersRef = useRef(folders);
  const pendingFolderNotesRef = useRef(new Map<string, Note>());
  const retryFailedNoteRef = useRef<((noteId: string) => void) | null>(null);
  const parkNoteForUnseenFolder = useCallback((incomingNote: Note) => {
    const existingPending = pendingFolderNotesRef.current.get(incomingNote.id);
    if (!existingPending || compareNoteRevision(incomingNote.updated_at, existingPending.updated_at) >= 0) {
      pendingFolderNotesRef.current.set(incomingNote.id, incomingNote);
    }
  }, []);
  useEffect(() => {
    foldersRef.current = folders;
    if (pendingFolderNotesRef.current.size === 0) return;
    const folderIds = new Set(folders.map(f => f.id));
    for (const [noteId, parkedNote] of Array.from(pendingFolderNotesRef.current.entries())) {
      if (!folderIds.has(parkedNote.folder_id)) continue;
      pendingFolderNotesRef.current.delete(noteId);
      const w = getNoteWrite(noteId);
      if (w.deleted) continue;
      if (w.inFlight || w.queued) {
        if (!w.bufferedRemote || compareNoteRevision(parkedNote.updated_at, w.bufferedRemote.updated_at) >= 0) {
          w.bufferedRemote = parkedNote;
        }
        continue;
      }
      if (w.serverUpdatedAt && compareNoteRevision(parkedNote.updated_at, w.serverUpdatedAt) < 0) {
        continue;
      }
      w.serverUpdatedAt = parkedNote.updated_at;
      w.baseRow = parkedNote;
      applyServerNote(parkedNote, { allowInsert: true });
    }
  }, [folders, getNoteWrite, applyServerNote]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const user = session?.user;
  const userId = user?.id;

  useEffect(() => {
    noteWrites.current.clear();
    pendingFolderNotesRef.current.clear();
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

    let disposed = false;
    const pendingFetches = new Map<string, boolean>();
    const failedFetchIds = new Set<string>();
    const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const RETRY_DELAYS_MS = [1000, 3000, 10000, 15000];

    const clearRetryTimer = (noteId: string) => {
      const existing = retryTimers.get(noteId);
      if (existing) {
        clearTimeout(existing);
        retryTimers.delete(noteId);
      }
    };

    const applyIncomingNote = (incomingNote: Note) => {
      if (!Array.isArray(incomingNote.content)) return;
      const w = getNoteWrite(incomingNote.id);
      if (w.deleted) return;
      if (w.inFlight || w.queued) {
        if (!w.bufferedRemote || compareNoteRevision(incomingNote.updated_at, w.bufferedRemote.updated_at) >= 0) {
          w.bufferedRemote = incomingNote;
        }
        return;
      }
      if (w.serverUpdatedAt && compareNoteRevision(incomingNote.updated_at, w.serverUpdatedAt) < 0) {
        return;
      }
      const existingPending = pendingFolderNotesRef.current.get(incomingNote.id);
      if (existingPending && compareNoteRevision(incomingNote.updated_at, existingPending.updated_at) < 0) {
        return;
      }
      if (!foldersRef.current.some(f => f.id === incomingNote.folder_id)) {
        parkNoteForUnseenFolder(incomingNote);
        return;
      }
      pendingFolderNotesRef.current.delete(incomingNote.id);
      w.serverUpdatedAt = incomingNote.updated_at;
      w.baseRow = incomingNote;
      applyServerNote(incomingNote, { allowInsert: true });
    };

    // Postgres omits unchanged TOASTed columns (such as large `content`) on Realtime UPDATEs,
    // and Realtime can omit oversized payloads. Fetch the complete row instead of applying a partial payload.
    const fetchFullNote = async (noteId: string, attempt = 0) => {
      clearRetryTimer(noteId);
      if (pendingFetches.has(noteId)) {
        pendingFetches.set(noteId, true);
        return;
      }
      pendingFetches.set(noteId, false);
      let shouldRetry = false;
      try {
        const { data, error: fetchError } = await supabase
          .from('notes')
          .select('*')
          .eq('id', noteId)
          .maybeSingle();
        if (disposed) return;
        if (fetchError) {
          failedFetchIds.add(noteId);
          shouldRetry = true;
          return;
        }
        failedFetchIds.delete(noteId);
        if (!data) return;
        applyIncomingNote(data as unknown as Note);
      } catch (err) {
        console.error('Error fetching full note for realtime update:', err);
        failedFetchIds.add(noteId);
        shouldRetry = true;
      } finally {
        const needsRefetch = pendingFetches.get(noteId) === true;
        pendingFetches.delete(noteId);
        if (!disposed && !getNoteWrite(noteId).deleted) {
          if (needsRefetch) {
            void fetchFullNote(noteId, 0);
          } else if (shouldRetry && failedFetchIds.has(noteId)) {
            const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
            clearRetryTimer(noteId);
            const timer = setTimeout(() => {
              retryTimers.delete(noteId);
              if (!disposed && failedFetchIds.has(noteId) && !getNoteWrite(noteId).deleted) {
                void fetchFullNote(noteId, attempt + 1);
              }
            }, delay);
            retryTimers.set(noteId, timer);
          }
        }
      }
    };

    const retryFailedFetches = () => {
      if (disposed || failedFetchIds.size === 0) return;
      for (const id of Array.from(failedFetchIds)) {
        if (getNoteWrite(id).deleted) {
          failedFetchIds.delete(id);
          clearRetryTimer(id);
        } else {
          void fetchFullNote(id, 0);
        }
      }
    };

    retryFailedNoteRef.current = (noteId: string) => {
      if (!disposed && failedFetchIds.has(noteId) && !getNoteWrite(noteId).deleted) {
        void fetchFullNote(noteId, 0);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        retryFailedFetches();
      }
    };

    const applyNoteDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      failedFetchIds.delete(deletedId);
      clearRetryTimer(deletedId);
      pendingFolderNotesRef.current.delete(deletedId);
      const w = getNoteWrite(deletedId);
      w.deleted = true;
      w.queued = null;
      w.bufferedRemote = null;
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
      for (const [noteId, pendingNote] of Array.from(pendingFolderNotesRef.current.entries())) {
        if (pendingNote.folder_id === deletedId) pendingFolderNotesRef.current.delete(noteId);
      }
      setFolders(currentFolders => {
        const updatedFolders = currentFolders.filter(f => f.id !== deletedId);
        localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
        return updatedFolders;
      });
    };

    const handleDbChange = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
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

      if (table === 'folders' && eventType === 'UPDATE' && newRecord) {
        const writes = folderWrites.current.get((newRecord as unknown as Folder).id);
        if (writes) writes.remoteSeq += 1;
      }

      // Handle note realtime mutations OUTSIDE setFolders so React state updaters stay pure.
      if (table === 'notes') {
        if ((eventType === 'INSERT' || eventType === 'UPDATE') && newRecord) {
          const noteId = typeof newRecord.id === 'string' ? newRecord.id : '';
          if (!noteId) return;
          if (
            typeof newRecord.folder_id === 'string' &&
            typeof newRecord.title === 'string' &&
            typeof newRecord.created_at === 'string' &&
            typeof newRecord.updated_at === 'string' &&
            Array.isArray(newRecord.content)
          ) {
            applyIncomingNote(newRecord as unknown as Note);
          } else {
            const w = getNoteWrite(noteId);
            if (w.deleted) return;
            const incomingRev = typeof newRecord.updated_at === 'string' ? newRecord.updated_at : undefined;
            if (incomingRev && w.serverUpdatedAt && compareNoteRevision(incomingRev, w.serverUpdatedAt) <= 0) {
              return;
            }
            void fetchFullNote(noteId);
          }
          return;
        }
        if (eventType === 'DELETE' && oldRecord) {
          applyNoteDeletion((oldRecord as unknown as Note).id);
          return;
        }
        return;
      }

      if (table === 'folders' && eventType === 'DELETE' && oldRecord && typeof oldRecord.id === 'string') {
        for (const [noteId, pendingNote] of Array.from(pendingFolderNotesRef.current.entries())) {
          if (pendingNote.folder_id === oldRecord.id) pendingFolderNotesRef.current.delete(noteId);
        }
      }

      setFolders(currentFolders => {
        // --- FOLDER CHANGES ---
        if (table === 'folders') {
          if (eventType === 'INSERT' && newRecord) {
            const newFolder = { ...(newRecord as unknown as Folder), notes: [] };
            if (currentFolders.some(f => f.id === newFolder.id)) return currentFolders;
            const updatedFolders = [newFolder, ...currentFolders];
            localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
            return updatedFolders;
          }
          if (eventType === 'UPDATE' && newRecord) {
            const folderId = (newRecord as unknown as Folder).id;
            return currentFolders.map(f => f.id === folderId ? { ...f, ...newRecord } : f);
          }
          if (eventType === 'DELETE' && oldRecord) {
             const updatedFolders = currentFolders.filter(f => f.id !== (oldRecord as unknown as Folder).id);
             localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
             return updatedFolders;
          }
        }

        return currentFolders;
      });
    };

    const userFilter = `user_id=eq.${userId}`;
    const channel = supabase.channel(`public-changes-${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notes', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notes', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'folders', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'folders', filter: userFilter }, handleDbChange)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'delete_events', filter: userFilter }, handleDbChange)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          retryFailedFetches();
        }
      });

    window.addEventListener('online', retryFailedFetches);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      disposed = true;
      retryFailedNoteRef.current = null;
      window.removeEventListener('online', retryFailedFetches);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      retryTimers.forEach(clearTimeout);
      retryTimers.clear();
      failedFetchIds.clear();
      supabase.removeChannel(channel);
    };
  }, [userId, getNoteWrite, applyServerNote, parkNoteForUnseenFolder]); 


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
  
  const deleteFolder = useCallback(async (folderId: string) => {
    const originalFolders = foldersRef.current;
    const folderNoteIds = (originalFolders.find(f => f.id === folderId)?.notes ?? []).map(n => n.id);
    folderNoteIds.forEach(id => {
      const w = getNoteWrite(id);
      w.deleted = true;
      w.queued = null;
      w.bufferedRemote = null;
      w.waiters.splice(0).forEach(fn => fn(false));
    });
    
    setFolders(currentFolders => {
        const updatedFolders = currentFolders.filter(f => f.id !== folderId);
        localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(updatedFolders.map(f => f.id)));
        return updatedFolders;
    });

    // public.notes.folder_id has ON DELETE CASCADE, so deleting the folder removes both atomically.
    const { error: folderError } = await supabase.from('folders').delete().eq('id', folderId);
    if (!folderError) {
      folderNoteIds.forEach(id => pendingFolderNotesRef.current.delete(id));
      for (const [pendingId, pendingNote] of Array.from(pendingFolderNotesRef.current.entries())) {
        if (pendingNote.folder_id === folderId) pendingFolderNotesRef.current.delete(pendingId);
      }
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
              const liveNotes = (notesRes.data ?? []) as unknown as Note[];
              const liveIds = new Set(liveNotes.map(n => n.id));
              folderNoteIds.forEach(id => {
                if (liveIds.has(id)) {
                  getNoteWrite(id).deleted = false;
                  retryFailedNoteRef.current?.(id);
                }
              });
              const restoredFolder: Folder = {
                ...(folderRes.data as unknown as FolderRow),
                notes: liveNotes,
              };
              setFolders(curr => {
                if (curr.some(f => f.id === folderId)) return curr;
                const next = [restoredFolder, ...curr];
                localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(next.map(f => f.id)));
                return next;
              });
            }
            return;
          }
        } catch (reconcileErr) {
          console.error('Failed to reconcile deleted folder:', reconcileErr);
        }
        const originalFolder = originalFolders.find(f => f.id === folderId);
        if (originalFolder) {
          folderNoteIds.forEach(id => {
            getNoteWrite(id).deleted = false;
            retryFailedNoteRef.current?.(id);
          });
          setFolders(curr => {
            if (curr.some(f => f.id === folderId)) return curr;
            const next = [originalFolder, ...curr];
            localStorage.setItem(FOLDER_ORDER_KEY, JSON.stringify(next.map(f => f.id)));
            return next;
          });
        }
    }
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

    const newNote = data as unknown as Note;
    const w = getNoteWrite(newNote.id);
    w.serverUpdatedAt = newNote.updated_at;
    w.baseRow = newNote;
    
    setFolders(currentFolders => {
        return currentFolders.map(folder => {
            if (folder.id === targetFolderId) {
                if (folder.notes.some(n => n.id === newNote.id)) return folder;
                const updatedNotes = [newNote, ...folder.notes]
                  .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
                return { ...folder, notes: updatedNotes };
            }
            return folder;
        });
    });
    
    return { note: newNote, folderId: targetFolderId };
  }, [user, folders]);

  const deleteNote = useCallback(async (folderId: string, noteId: string) => {
    const originalFolders = folders;
    const w = getNoteWrite(noteId);
    w.deleted = true;
    w.queued = null;
    w.waiters.splice(0).forEach(fn => fn(false));

    setFolders(currentFolders =>
      currentFolders.map(f => {
        if (f.id === folderId) {
          return { ...f, notes: f.notes.filter(n => n.id !== noteId) };
        }
        return f;
      })
    );
    
    const { error } = await supabase.from('notes').delete().eq('id', noteId);
    
    if (error) {
      console.error('Error deleting note:', error.message);
      console.error(`Failed to delete note: ${error.message}.`);
      w.deleted = false;
      setFolders(originalFolders);
      retryFailedNoteRef.current?.(noteId);
    } else {
      pendingFolderNotesRef.current.delete(noteId);
    }
  }, [folders, getNoteWrite]);

  const updateNote = useCallback(async (_folderId: string, updatedNote: Note): Promise<boolean> => {
    const noteId = updatedNote.id;
    const w = getNoteWrite(noteId);
    const existingLocal = foldersRef.current.flatMap(f => f.notes).find(n => n.id === noteId);
    if (w.deleted || !existingLocal || !Array.isArray(existingLocal.content) || !Array.isArray(updatedNote.content)) {
      return false;
    }
    if (!w.baseRow) {
      w.baseRow = existingLocal;
      w.serverUpdatedAt = existingLocal.updated_at;
    }

    const optimisticUpdatedAt = new Date().toISOString();
    const optimisticNote: Note = {
      ...updatedNote,
      folder_id: existingLocal.folder_id,
      is_pinned: existingLocal.is_pinned,
      updated_at: optimisticUpdatedAt,
    };

    // Update editor-owned fields in place so autosaves never undo concurrent moves or pins.
    setFolders(currentFolders =>
      currentFolders.map(f => {
        if (!f.notes.some(n => n.id === noteId)) return f;
        const newNotes = f.notes
          .map(n =>
            n.id === noteId
              ? {
                  ...n,
                  title: updatedNote.title,
                  content: updatedNote.content,
                  paper_style: updatedNote.paper_style,
                  paper_color: updatedNote.paper_color,
                  font_size: updatedNote.font_size,
                  updated_at: optimisticUpdatedAt,
                }
              : n
          )
          .sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
        return { ...f, notes: newNotes };
      })
    );

    const buildUpdates = (n: Note) => ({
      title: n.title,
      content: n.content,
      paper_style: n.paper_style,
      paper_color: n.paper_color,
      font_size: n.font_size,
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
                  w.bufferedRemote = null;
                  pendingFolderNotesRef.current.delete(noteToWrite.id);
                  setFolders(curr => curr.map(f => ({
                    ...f,
                    notes: f.notes.filter(n => n.id !== noteToWrite.id),
                  })));
                  settled = true;
                  batchWaiters.forEach(fn => fn(false));
                  continue;
                } else {
                  const remoteNote = freshRow as unknown as Note;
                  if (!foldersRef.current.some(f => f.id === remoteNote.folder_id)) {
                    parkNoteForUnseenFolder(remoteNote);
                  }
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
                const committed = data[0] as unknown as Note;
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
          if (!w.deleted) {
            const buffered = w.bufferedRemote;
            w.bufferedRemote = null;
            if (lastBatchSucceeded) {
              const refRev = lastCommittedRow ? lastCommittedRow.updated_at : w.serverUpdatedAt;
              if (buffered && (!refRev || compareNoteRevision(buffered.updated_at, refRev) > 0)) {
                if (!foldersRef.current.some(f => f.id === buffered.folder_id)) {
                  parkNoteForUnseenFolder(buffered);
                  if (lastCommittedRow && !w.queued) {
                    if (foldersRef.current.some(f => f.id === lastCommittedRow.folder_id)) {
                      applyServerNote(lastCommittedRow);
                    } else {
                      parkNoteForUnseenFolder(lastCommittedRow);
                    }
                  }
                } else {
                  pendingFolderNotesRef.current.delete(noteId);
                  w.serverUpdatedAt = buffered.updated_at;
                  w.baseRow = buffered;
                  applyServerNote(buffered);
                }
              } else if (lastCommittedRow && !w.queued) {
                if (foldersRef.current.some(f => f.id === lastCommittedRow.folder_id)) {
                  applyServerNote(lastCommittedRow);
                } else {
                  parkNoteForUnseenFolder(lastCommittedRow);
                }
              }
            } else if (buffered && (!w.serverUpdatedAt || compareNoteRevision(buffered.updated_at, w.serverUpdatedAt) >= 0)) {
              if (!foldersRef.current.some(f => f.id === buffered.folder_id)) {
                parkNoteForUnseenFolder(buffered);
              } else if (!w.serverUpdatedAt || compareNoteRevision(buffered.updated_at, w.serverUpdatedAt) > 0) {
                // Keep the failed local optimistic draft in UI for retry, while advancing server base revision.
                w.serverUpdatedAt = buffered.updated_at;
                w.baseRow = buffered;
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
  }, [getNoteWrite, applyServerNote, parkNoteForUnseenFolder]);
  
  const togglePinNote = useCallback(async (folderId: string, noteId: string) => {
    const note = folders.flatMap(f => f.notes).find(n => n.id === noteId);
    if (!note) return;

    const newPinStatus = !note.is_pinned;

    setFolders(currentFolders =>
      currentFolders.map(folder => {
        if (folder.id === folderId) {
          return {
            ...folder,
            notes: folder.notes.map(n =>
              n.id === noteId ? { ...n, is_pinned: newPinStatus } : n
            )
          };
        }
        return folder;
      })
    );

    const { error } = await supabase.from('notes').update({ is_pinned: newPinStatus }).eq('id', noteId);
    
    if (error) {
      console.error('Error toggling pin status:', error.message);
      setFolders(currentFolders =>
        currentFolders.map(folder => {
          if (folder.id === folderId) {
            return {
              ...folder,
              notes: folder.notes.map(n =>
                n.id === noteId ? { ...n, is_pinned: !newPinStatus } : n
              )
            };
          }
          return folder;
        })
      );
    }
  }, [folders]);

  const moveNote = useCallback(async (noteId: string, sourceFolderId: string | null, destinationFolderId: string) => {
      if (sourceFolderId === destinationFolderId) return;

      // Optimistic update
      setFolders(currentFolders => {
          let noteToMove: Note | undefined;
          
          // Remove from old folder
          const foldersWithoutNote = currentFolders.map(f => {
             const note = f.notes.find(n => n.id === noteId);
             if (note) {
                 noteToMove = { ...note, folder_id: destinationFolderId };
                 return { ...f, notes: f.notes.filter(n => n.id !== noteId) };
             }
             return f;
          });

          if (!noteToMove) return currentFolders;

          // Add to new folder
          return foldersWithoutNote.map(f => {
              if (f.id === destinationFolderId) {
                  return { ...f, notes: [noteToMove!, ...f.notes].sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()) };
              }
              return f;
          });
      });

      const { error } = await supabase.from('notes').update({ folder_id: destinationFolderId }).eq('id', noteId);
      if(error) {
          console.error("Error moving note:", error.message);
          // Revert the optimistic update
          setFolders(currentFolders => {
              let noteToRevert: Note | undefined;
              const foldersWithoutNote = currentFolders.map(f => {
                  const note = f.notes.find(n => n.id === noteId);
                  if (note) {
                      noteToRevert = { ...note, folder_id: sourceFolderId || f.id };
                      return { ...f, notes: f.notes.filter(n => n.id !== noteId) };
                  }
                  return f;
              });
              if (!noteToRevert) return currentFolders;
              return foldersWithoutNote.map(f => {
                  if (f.id === (sourceFolderId || noteToRevert!.folder_id)) {
                      return { ...f, notes: [noteToRevert!, ...f.notes].sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()) };
                  }
                  return f;
              });
          });
      }
  }, []);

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