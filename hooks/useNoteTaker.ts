import { useState, useEffect, useCallback, useRef } from 'react';
import { Folder, Note, PaperStyle, CanvasTextBlock } from '../types';
import { supabase, readJwtTiming, isJwtValidFor, setRealtimeAuthIfFresh } from '../supabaseClient';
import { Session, User, RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js';

const FOLDER_ORDER_KEY = 'nota-folder-order';
const PROACTIVE_REFRESH_SEC = 180;
const MIN_TOKEN_VALID_SEC = 2;
const HIDDEN_RECONNECT_MS = 5_000;
const SLEEP_JUMP_MS = 90_000;
const RECONNECT_BACKOFF_MS = [1_000, 3_000, 6_000, 15_000];
const REFRESH_BACKOFF_MS = [2_000, 5_000, 10_000, 30_000, 60_000];
const CATCHUP_BACKOFF_MS = [2_000, 5_000, 10_000, 30_000];
const PAGE_SIZE = 1_000;

const refreshMarginSec = (token: string | null | undefined, baseSec = PROACTIVE_REFRESH_SEC): number => {
  const { iat, exp } = readJwtTiming(token);
  if (iat !== null && exp !== null && exp > iat) {
    return Math.min(baseSec, Math.max(3, Math.floor((exp - iat) * 0.25)));
  }
  return baseSec;
};

type FolderRow = Omit<Folder, 'notes'>;
type FolderValues = Pick<FolderRow, 'name' | 'color_index'>;
type FolderWrites = { pending: number; failed: boolean; seq: number; remoteSeq: number; batchRemoteSeq: number; baseline: FolderValues | null };
type NoteWriteState = {
  inFlight: boolean;
  queued: Note | null;
  dirtyLocal: boolean;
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

const fetchAllById = async <T extends { id: string }>(
    fetchPage: (afterId: string | null) => PromiseLike<{ data: unknown[] | null; error: unknown }>
): Promise<T[]> => {
    const rows: T[] = [];
    let afterId: string | null = null;
    for (;;) {
        const { data, error } = await fetchPage(afterId);
        if (error) throw error;
        const page = (data ?? []) as T[];
        rows.push(...page);
        if (page.length < PAGE_SIZE) break;
        const nextAfterId = page[page.length - 1]?.id;
        if (!nextAfterId || nextAfterId === afterId) break;
        afterId = nextAfterId;
    }
    return rows;
};

const getFoldersWithNotes = async (user: User): Promise<Folder[]> => {
    // Parallelize fetching; keyset-paginate on immutable `id ASC` so live edits never shift rows across pages.
    const [foldersList, rawNotes] = await Promise.all([
        fetchAllById<FolderRow>(afterId => {
            let query = supabase
                .from('folders')
                .select('*')
                .eq('user_id', user.id)
                .order('id', { ascending: true })
                .limit(PAGE_SIZE);
            if (afterId) query = query.gt('id', afterId);
            return query;
        }),
        fetchAllById<Note>(afterId => {
            let query = supabase
                .from('notes')
                .select('*')
                .eq('user_id', user.id)
                .order('id', { ascending: true })
                .limit(PAGE_SIZE);
            if (afterId) query = query.gt('id', afterId);
            return query;
        }),
    ]);

    const foldersById = new Map<string, FolderRow>();
    for (const f of foldersList) foldersById.set(f.id, f);
    const notesById = new Map<string, Note>();
    for (const n of rawNotes) {
        const existing = notesById.get(n.id);
        if (!existing || compareNoteRevision(n.updated_at, existing.updated_at) >= 0) {
            notesById.set(n.id, n);
        }
    }
    const notes = Array.from(notesById.values()).sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
    const folders: Folder[] = Array.from(foldersById.values()).map(f => ({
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
      state = { inFlight: false, queued: null, dirtyLocal: false, deleted: false, serverUpdatedAt: '', baseRow: null, bufferedRemote: null, waiters: [] };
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
  const applyDirtyNoteMetadata = useCallback((remoteNote: Note) => {
    setFolders(currentFolders => {
      if (!currentFolders.some(f => f.id === remoteNote.folder_id)) return currentFolders;
      const existing = currentFolders.flatMap(f => f.notes).find(n => n.id === remoteNote.id);
      if (!existing || (existing.folder_id === remoteNote.folder_id && existing.is_pinned === remoteNote.is_pinned)) {
        return currentFolders;
      }
      const updatedMeta: Note = {
        ...existing,
        folder_id: remoteNote.folder_id,
        is_pinned: remoteNote.is_pinned,
      };
      const without = currentFolders.map(f => ({
        ...f,
        notes: f.notes.filter(n => n.id !== remoteNote.id),
      }));
      return without.map(f =>
        f.id === remoteNote.folder_id
          ? { ...f, notes: [updatedMeta, ...f.notes].sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at)) }
          : f
      );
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
      if (w.inFlight || w.queued || w.dirtyLocal) {
        const isNewerBuffered =
          (!w.serverUpdatedAt || compareNoteRevision(parkedNote.updated_at, w.serverUpdatedAt) >= 0) &&
          (!w.bufferedRemote || compareNoteRevision(parkedNote.updated_at, w.bufferedRemote.updated_at) >= 0);
        if (isNewerBuffered) {
          w.bufferedRemote = parkedNote;
          if (w.dirtyLocal && !w.inFlight && !w.queued) {
            applyDirtyNoteMetadata(parkedNote);
          }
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
  }, [folders, getNoteWrite, applyServerNote, applyDirtyNoteMetadata]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const user = session?.user;
  const userId = user?.id;
  const accessToken = session?.access_token ?? null;
  const authSessionKey = userId ? `${userId}:${readJwtTiming(accessToken).sessionId ?? ''}` : undefined;
  const userRef = useRef<User | undefined>(user);
  userRef.current = user;
  const accessTokenRef = useRef<string | null>(accessToken);
  accessTokenRef.current = accessToken;
  const initialLoadDoneRef = useRef(false);
  const initialLoadFailedRef = useRef(false);
  const initialLoadPromiseRef = useRef<Promise<void> | null>(null);
  const tokenNotifyRef = useRef<((token: string) => void) | null>(null);

  useEffect(() => {
    initialLoadDoneRef.current = false;
    initialLoadFailedRef.current = false;
    initialLoadPromiseRef.current = null;
    folderWrites.current.clear();
    noteWrites.current.clear();
    pendingFolderNotesRef.current.clear();
    const currentUser = userRef.current;
    if (!authSessionKey || !currentUser) {
      setFolders([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const fetchData = async () => {
      try {
        setError(null);
        setLoading(true);
        const data = await getFoldersWithNotes(currentUser);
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
          await createQuickNotesFolder(currentUser.id);
          if (cancelled) return;
          const reloaded = await getFoldersWithNotes(currentUser);
          if (!cancelled) {
            seedNoteState(reloaded);
            setFolders(reloaded);
          }
        } else {
          seedNoteState(data);
          setFolders(data);
        }
        initialLoadDoneRef.current = true;
        initialLoadFailedRef.current = false;
      } catch (error) {
        if (cancelled) return;
        initialLoadFailedRef.current = true;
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

    const loadPromise = fetchData();
    initialLoadPromiseRef.current = loadPromise;
    return () => {
      cancelled = true;
      if (initialLoadPromiseRef.current === loadPromise) {
        initialLoadPromiseRef.current = null;
      }
    };
  }, [authSessionKey]);

  useEffect(() => {
    if (!accessToken) return;
    setRealtimeAuthIfFresh(accessToken);
    tokenNotifyRef.current?.(accessToken);
  }, [accessToken]);

  useEffect(() => {
    if (!userId || !authSessionKey) return;
    setRealtimeAuthIfFresh(accessTokenRef.current);

    let disposed = false;
    let channelGen = 0;
    let activeChannel: RealtimeChannel | null = null;
    let subscribed = false;
    let offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    let hiddenAt: number | null = document.visibilityState === 'hidden' ? Date.now() : null;
    let reconnectAttempt = 0;
    let reconnectTimer: number | null = null;
    let refreshTimer: number | null = null;
    let refreshFailures = 0;
    let nextRefreshRetryAt = 0;
    let lastKnownExp = readJwtTiming(accessTokenRef.current).exp;
    let refreshInFlight: Promise<string | null> | null = null;
    let realtimeEventSeq = 0;
    let fetchEpoch = 0;
    let lastAppliedCatchUpEpoch = 0;
    let catchUpInFlight = false;
    let catchUpQueued = false;
    let catchUpRequestedSeq = 0;
    let catchUpCompletedSeq = 0;
    let catchUpFailures = 0;
    let catchUpRetryTimer: number | null = null;
    let catchUpStaleRetries = 0;
    let lastCatchUpAt = 0;
    const realtimeInsertedFolderIds = new Set<string>();
    const realtimeInsertedNoteIds = new Set<string>();
    const needsCatchUp = () => catchUpCompletedSeq < catchUpRequestedSeq;

    const pendingFetches = new Map<string, boolean>();
    const failedFetchIds = new Set<string>();
    const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const RETRY_DELAYS_MS = [1000, 3000, 10000, 15000];

    const isOnline = () => !offline && (typeof navigator === 'undefined' || navigator.onLine !== false);
    const clearWinTimer = (id: number | null): null => {
      if (id !== null) window.clearTimeout(id);
      return null;
    };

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
      if (w.inFlight || w.queued || w.dirtyLocal) {
        const isNewerBuffered =
          (!w.serverUpdatedAt || compareNoteRevision(incomingNote.updated_at, w.serverUpdatedAt) >= 0) &&
          (!w.bufferedRemote || compareNoteRevision(incomingNote.updated_at, w.bufferedRemote.updated_at) >= 0);
        if (isNewerBuffered) {
          w.bufferedRemote = incomingNote;
        }
        // When a failed draft sits idle (not inFlight/queued), still apply non-editor metadata (pin/move) live
        // without advancing serverUpdatedAt/baseRow so 3-way conflict merge stays intact on retry.
        if (isNewerBuffered && w.dirtyLocal && !w.inFlight && !w.queued) {
          if (!foldersRef.current.some(f => f.id === incomingNote.folder_id)) {
            parkNoteForUnseenFolder(incomingNote);
          } else {
            applyDirtyNoteMetadata(incomingNote);
          }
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
      const startedEpoch = fetchEpoch;
      let shouldRetry = false;
      try {
        const { data, error: fetchError } = await supabase
          .from('notes')
          .select('*')
          .eq('id', noteId)
          .maybeSingle();
        if (disposed || startedEpoch < lastAppliedCatchUpEpoch) return;
        if (fetchError) {
          failedFetchIds.add(noteId);
          shouldRetry = true;
          return;
        }
        failedFetchIds.delete(noteId);
        if (!data) return;
        applyIncomingNote(data as unknown as Note);
      } catch (err) {
        if (disposed || startedEpoch < lastAppliedCatchUpEpoch) return;
        console.error('Error fetching full note for realtime update:', err);
        failedFetchIds.add(noteId);
        shouldRetry = true;
      } finally {
        const needsRefetch = pendingFetches.get(noteId) === true;
        pendingFetches.delete(noteId);
        if (!disposed && !getNoteWrite(noteId).deleted) {
          if (needsRefetch) {
            void fetchFullNote(noteId, 0);
          } else if (shouldRetry && failedFetchIds.has(noteId) && startedEpoch >= lastAppliedCatchUpEpoch) {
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
      if (disposed || !isOnline() || failedFetchIds.size === 0) return;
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

    // Keep JWTs fresh even while hidden/backgrounded (GoTrue pauses its ticker when hidden).
    const scheduleProactiveRefresh = (token: string | null | undefined, delayOverrideMs?: number) => {
      refreshTimer = clearWinTimer(refreshTimer);
      if (disposed || !isOnline()) return;
      let delayMs = delayOverrideMs;
      if (delayMs === undefined) {
        const { exp } = readJwtTiming(token);
        if (exp === null) return;
        delayMs = Math.min(2_147_483_000, Math.max(1_000, (exp - refreshMarginSec(token)) * 1000 - Date.now()));
      }
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (!disposed && isOnline()) void ensureFreshToken();
      }, delayMs);
    };

    const recordRefreshFailure = () => {
      refreshFailures += 1;
      const delayMs = REFRESH_BACKOFF_MS[Math.min(refreshFailures - 1, REFRESH_BACKOFF_MS.length - 1)];
      nextRefreshRetryAt = Date.now() + delayMs;
      scheduleProactiveRefresh(null, delayMs);
    };

    const acceptToken = (token: string) => {
      const { exp } = readJwtTiming(token);
      if (exp !== null && (lastKnownExp === null || exp > lastKnownExp)) {
        lastKnownExp = exp;
        refreshFailures = 0;
        nextRefreshRetryAt = 0;
      }
      accessTokenRef.current = token;
      setRealtimeAuthIfFresh(token);
      if (Date.now() >= nextRefreshRetryAt) scheduleProactiveRefresh(token);
    };

    const ensureFreshToken = async (): Promise<string | null> => {
      if (disposed) return null;
      if (refreshInFlight) return refreshInFlight;

      const cached = accessTokenRef.current;
      if (cached && isJwtValidFor(cached, refreshMarginSec(cached))) {
        acceptToken(cached);
        return cached;
      }
      if (!isOnline()) {
        return isJwtValidFor(cached, MIN_TOKEN_VALID_SEC) ? cached : null;
      }
      if (Date.now() < nextRefreshRetryAt) {
        if (refreshTimer === null) scheduleProactiveRefresh(null, Math.max(250, nextRefreshRetryAt - Date.now()));
        return isJwtValidFor(cached, MIN_TOKEN_VALID_SEC) ? cached : null;
      }

      const run = (async (): Promise<string | null> => {
        try {
          const { data: sessData, error: sessErr } = await supabase.auth.getSession();
          if (disposed) return null;
          if (sessErr) {
            recordRefreshFailure();
            return isJwtValidFor(accessTokenRef.current, MIN_TOKEN_VALID_SEC) ? accessTokenRef.current : null;
          }
          const cur = sessData.session;
          if (!cur?.access_token) {
            recordRefreshFailure();
            return null;
          }
          if (cur.user.id !== userId) return null;
          if (isJwtValidFor(cur.access_token, refreshMarginSec(cur.access_token))) {
            acceptToken(cur.access_token);
            return cur.access_token;
          }

          const prevToken = cur.access_token;
          const prevExp = readJwtTiming(prevToken).exp;
          const { data: refreshed, error: refreshErr } = await supabase.auth.refreshSession();
          if (disposed) return null;

          const nextSess = !refreshErr ? refreshed.session : null;
          if (nextSess?.access_token && nextSess.user.id === userId && isJwtValidFor(nextSess.access_token, MIN_TOKEN_VALID_SEC)) {
            const nextExp = readJwtTiming(nextSess.access_token).exp;
            const advanced = nextSess.access_token !== prevToken && (prevExp === null || nextExp === null || nextExp > prevExp);
            accessTokenRef.current = nextSess.access_token;
            setRealtimeAuthIfFresh(nextSess.access_token);
            if (advanced) {
              lastKnownExp = nextExp;
              refreshFailures = 0;
              nextRefreshRetryAt = 0;
              scheduleProactiveRefresh(nextSess.access_token);
            } else {
              recordRefreshFailure();
            }
            return nextSess.access_token;
          }

          // Another tab may have already rotated and pushed a strictly newer session via onAuthStateChange.
          const latestCached = accessTokenRef.current;
          const latestExp = readJwtTiming(latestCached).exp;
          if (
            latestCached &&
            latestCached !== prevToken &&
            latestExp !== null &&
            (prevExp === null || latestExp > prevExp) &&
            isJwtValidFor(latestCached, MIN_TOKEN_VALID_SEC)
          ) {
            acceptToken(latestCached);
            return latestCached;
          }

          recordRefreshFailure();
          return isJwtValidFor(prevToken, MIN_TOKEN_VALID_SEC) ? prevToken : null;
        } catch (err) {
          console.warn('[nota-realtime] token refresh failed:', err);
          recordRefreshFailure();
          return isJwtValidFor(accessTokenRef.current, MIN_TOKEN_VALID_SEC) ? accessTokenRef.current : null;
        }
      })();

      refreshInFlight = run;
      try {
        return await run;
      } finally {
        if (refreshInFlight === run) refreshInFlight = null;
      }
    };

    const scheduleCatchUpRetry = () => {
      if (disposed || !isOnline() || catchUpRetryTimer !== null) return;
      const delay = CATCHUP_BACKOFF_MS[Math.min(catchUpFailures, CATCHUP_BACKOFF_MS.length - 1)];
      catchUpFailures += 1;
      catchUpRetryTimer = window.setTimeout(() => {
        catchUpRetryTimer = null;
        if (!disposed && isOnline() && (needsCatchUp() || initialLoadFailedRef.current)) {
          void catchUpRefetch(true);
        }
      }, delay);
    };

    // Simple catch-up refetch when reconnecting, returning online, or returning into view.
    const catchUpRefetch = async (force = false) => {
      if (disposed) return;
      const hadPending = needsCatchUp();
      const reqSeq = ++catchUpRequestedSeq;
      if (!isOnline()) return;
      const now = Date.now();
      if (!force && !catchUpInFlight && !hadPending && now - lastCatchUpAt < 1_500) {
        catchUpCompletedSeq = Math.max(catchUpCompletedSeq, reqSeq);
        return;
      }
      if (catchUpInFlight) {
        catchUpQueued = true;
        return;
      }
      const currentUser = userRef.current;
      if (!currentUser || currentUser.id !== userId) return;

      catchUpInFlight = true;
      catchUpRetryTimer = clearWinTimer(catchUpRetryTimer);
      lastCatchUpAt = now;
      try {
        if (!initialLoadDoneRef.current && initialLoadPromiseRef.current) {
          await initialLoadPromiseRef.current;
          if (disposed) return;
        }
        if (!initialLoadDoneRef.current && !initialLoadFailedRef.current) return;
        if (!isJwtValidFor(accessTokenRef.current, MIN_TOKEN_VALID_SEC)) {
          const fresh = await ensureFreshToken();
          if (disposed) return;
          if (!fresh) {
            scheduleCatchUpRetry();
            return;
          }
        }

        const seqBefore = realtimeEventSeq;
        const readEpoch = ++fetchEpoch;
        realtimeInsertedFolderIds.clear();
        realtimeInsertedNoteIds.clear();
        let freshFolders = await getFoldersWithNotes(currentUser);
        if (disposed) return;
        if (initialLoadFailedRef.current && freshFolders.length === 0) {
          await createQuickNotesFolder(currentUser.id);
          if (disposed) return;
          freshFolders = await getFoldersWithNotes(currentUser);
          if (disposed) return;
        }

        // If a realtime event arrived mid-read, retry up to twice before applying without looping forever.
        const cleanRead = realtimeEventSeq === seqBefore;
        if (!cleanRead && catchUpStaleRetries < 2) {
          catchUpStaleRetries += 1;
          catchUpQueued = true;
          return;
        }
        catchUpStaleRetries = 0;

        const serverNoteIds = new Set<string>();
        for (const sf of freshFolders) {
          for (const sn of sf.notes) {
            serverNoteIds.add(sn.id);
            const w = getNoteWrite(sn.id);
            if (w.deleted) continue;
            if (cleanRead) {
              failedFetchIds.delete(sn.id);
              clearRetryTimer(sn.id);
            }
            const parked = pendingFolderNotesRef.current.get(sn.id);
            if (parked && compareNoteRevision(sn.updated_at, parked.updated_at) >= 0) {
              pendingFolderNotesRef.current.delete(sn.id);
            }
            if (w.inFlight || w.queued || w.dirtyLocal) {
              if (
                Array.isArray(sn.content) &&
                (!w.serverUpdatedAt || compareNoteRevision(sn.updated_at, w.serverUpdatedAt) > 0) &&
                (!w.bufferedRemote || compareNoteRevision(sn.updated_at, w.bufferedRemote.updated_at) >= 0)
              ) {
                w.bufferedRemote = sn;
              }
            } else if (!w.serverUpdatedAt || compareNoteRevision(sn.updated_at, w.serverUpdatedAt) >= 0) {
              w.serverUpdatedAt = sn.updated_at;
              w.baseRow = sn;
            }
          }
        }
        if (cleanRead) {
          // Bump fetchEpoch past any retry fetch started mid-read when no realtime event arrived during the read.
          lastAppliedCatchUpEpoch = Math.max(lastAppliedCatchUpEpoch, ++fetchEpoch);
          for (const id of Array.from(failedFetchIds)) {
            if (!serverNoteIds.has(id)) {
              failedFetchIds.delete(id);
              clearRetryTimer(id);
            }
          }
          for (const [parkedId] of Array.from(pendingFolderNotesRef.current.entries())) {
            const pw = noteWrites.current.get(parkedId);
            if (!serverNoteIds.has(parkedId) && !pw?.inFlight && !pw?.queued && !pw?.dirtyLocal) {
              pendingFolderNotesRef.current.delete(parkedId);
            }
          }
        } else {
          lastAppliedCatchUpEpoch = Math.max(lastAppliedCatchUpEpoch, readEpoch);
        }

        if (initialLoadFailedRef.current) {
          initialLoadDoneRef.current = true;
          initialLoadFailedRef.current = false;
          setError(null);
          setLoading(false);
        }

        const midReadAddedFolders = cleanRead ? null : new Set(realtimeInsertedFolderIds);
        const midReadAddedNotes = cleanRead ? null : new Set(realtimeInsertedNoteIds);
        setFolders(currentFolders => {
          if (disposed) return currentFolders;
          const existingFolders = new Map(currentFolders.map(f => [f.id, f]));
          const existingNotes = new Map<string, Note>();
          for (const f of currentFolders) {
            for (const n of f.notes) existingNotes.set(n.id, n);
          }

          const freshFolderIds = new Set(freshFolders.map(f => f.id));
          const nextFolders = freshFolders.map(sf => {
            const ef = existingFolders.get(sf.id);
            const fw = folderWrites.current.get(sf.id);
            const meta = ef && fw && fw.pending > 0
              ? { id: sf.id, name: ef.name, created_at: ef.created_at, color_index: ef.color_index }
              : { id: sf.id, name: sf.name, created_at: sf.created_at, color_index: sf.color_index };

            const notes: Note[] = [];
            for (const sn of sf.notes) {
              const w = noteWrites.current.get(sn.id);
              if (w?.deleted) continue;
              const existing = existingNotes.get(sn.id);
              let chosen: Note;
              if (existing && (w?.inFlight || w?.queued || w?.dirtyLocal)) {
                chosen =
                  existing.folder_id === sn.folder_id && existing.is_pinned === sn.is_pinned
                    ? existing
                    : { ...existing, folder_id: sn.folder_id, is_pinned: sn.is_pinned };
              } else if (existing && compareNoteRevision(sn.updated_at, existing.updated_at) < 0) {
                chosen = existing;
              } else if (
                existing &&
                existing.updated_at === sn.updated_at &&
                existing.folder_id === sn.folder_id &&
                existing.title === sn.title &&
                existing.is_pinned === sn.is_pinned &&
                existing.paper_style === sn.paper_style &&
                existing.paper_color === sn.paper_color &&
                existing.font_size === sn.font_size &&
                JSON.stringify(existing.content) === JSON.stringify(sn.content)
              ) {
                chosen = existing;
              } else {
                chosen = sn;
              }
              notes.push(chosen);
            }
            if (ef) {
              for (const localNote of ef.notes) {
                const w = noteWrites.current.get(localNote.id);
                if (
                  !serverNoteIds.has(localNote.id) &&
                  !w?.deleted &&
                  (w?.inFlight || w?.queued || w?.dirtyLocal || midReadAddedNotes?.has(localNote.id))
                ) {
                  notes.push(localNote);
                }
              }
            }
            notes.sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
            const unchanged =
              ef &&
              ef.name === meta.name &&
              ef.color_index === meta.color_index &&
              ef.notes.length === notes.length &&
              ef.notes.every((n, i) => n === notes[i]);
            return unchanged ? ef : { ...meta, notes };
          });

          if (midReadAddedFolders && midReadAddedFolders.size > 0) {
            for (const ef of currentFolders) {
              if (midReadAddedFolders.has(ef.id) && !freshFolderIds.has(ef.id)) {
                nextFolders.unshift(ef);
              }
            }
          }

          if (
            nextFolders.length === currentFolders.length &&
            nextFolders.every((f, i) => f === currentFolders[i])
          ) {
            return currentFolders;
          }
          return nextFolders;
        });

        if (cleanRead) {
          catchUpCompletedSeq = Math.max(catchUpCompletedSeq, reqSeq);
        }
        catchUpFailures = 0;
      } catch (err) {
        console.warn('[nota-realtime] catch-up refetch failed:', err);
        catchUpStaleRetries = 0;
        scheduleCatchUpRetry();
      } finally {
        catchUpInFlight = false;
        if (!disposed && catchUpQueued) {
          catchUpQueued = false;
          void catchUpRefetch(true);
        }
      }
    };

    const applyNoteDeletion = (deletedId: string | undefined) => {
      if (!deletedId) return;
      realtimeInsertedNoteIds.delete(deletedId);
      failedFetchIds.delete(deletedId);
      clearRetryTimer(deletedId);
      pendingFolderNotesRef.current.delete(deletedId);
      const w = getNoteWrite(deletedId);
      w.deleted = true;
      w.dirtyLocal = false;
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
      realtimeEventSeq += 1;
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

      if (table === 'folders' && eventType === 'INSERT' && newRecord && typeof newRecord.id === 'string') {
        realtimeInsertedFolderIds.add(newRecord.id);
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
          if (eventType === 'INSERT') realtimeInsertedNoteIds.add(noteId);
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

    const resetRealtimeSocket = () => {
      const conn = supabase.realtime.conn;
      if (conn) {
        // @supabase/realtime-js 2.10.2 clears onclose in disconnect() but leaves onerror/onmessage/onopen attached.
        conn.onopen = null;
        conn.onmessage = null;
        conn.onerror = null;
        conn.onclose = null;
      }
      supabase.realtime.disconnect();
      // @supabase/realtime-js 2.10.2 leaves pendingHeartbeatRef/sendBuffer populated on disconnect().
      supabase.realtime.pendingHeartbeatRef = null;
      supabase.realtime.sendBuffer = [];
    };

    const detachChannel = async (ch: RealtimeChannel, disconnectFirst: boolean) => {
      if (disconnectFirst || (supabase.realtime.conn !== null && !supabase.realtime.isConnected())) {
        resetRealtimeSocket();
      }
      await Promise.race([
        supabase.removeChannel(ch).catch(() => {}),
        new Promise<void>(resolve => window.setTimeout(resolve, 400)),
      ]);
      if (disconnectFirst || !supabase.realtime.isConnected()) {
        // Drop stale heartbeat state and any phx_leave queued by unsubscribe() on a closed socket.
        supabase.realtime.pendingHeartbeatRef = null;
        supabase.realtime.sendBuffer = [];
      }
    };

    const scheduleReconnect = (forceFreshSocket = false) => {
      if (disposed || reconnectTimer !== null || !isOnline()) return;
      const delay = RECONNECT_BACKOFF_MS[Math.min(reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)];
      const attemptIdx = reconnectAttempt;
      reconnectAttempt += 1;
      const refreshWait =
        nextRefreshRetryAt > Date.now() && !isJwtValidFor(accessTokenRef.current, MIN_TOKEN_VALID_SEC)
          ? nextRefreshRetryAt - Date.now()
          : 0;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        if (!disposed) void subscribeChannel(forceFreshSocket || attemptIdx >= 2);
      }, Math.max(delay, refreshWait));
    };

    const subscribeChannel = async (forceFreshSocket = false) => {
      if (disposed) return;
      const myGen = ++channelGen;
      reconnectTimer = clearWinTimer(reconnectTimer);
      subscribed = false;

      const prev = activeChannel;
      activeChannel = null;
      if (prev) {
        await detachChannel(prev, forceFreshSocket);
        if (disposed || myGen !== channelGen) return;
      } else if (forceFreshSocket || (supabase.realtime.conn !== null && !supabase.realtime.isConnected())) {
        resetRealtimeSocket();
      }
      if (!isOnline()) return;

      let token = accessTokenRef.current;
      if (!token || !isJwtValidFor(token, MIN_TOKEN_VALID_SEC)) {
        token = await ensureFreshToken();
        if (disposed || myGen !== channelGen) return;
      } else if (!isJwtValidFor(token, refreshMarginSec(token))) {
        void ensureFreshToken();
      }
      if (!token) {
        scheduleReconnect(false);
        return;
      }

      setRealtimeAuthIfFresh(token);
      const dispatch = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
        if (!disposed && myGen === channelGen) handleDbChange(payload);
      };

      const userFilter = `user_id=eq.${userId}`;
      const ch = supabase
        .channel(`public-changes-${userId}-${myGen}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notes', filter: userFilter }, dispatch)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notes', filter: userFilter }, dispatch)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'folders', filter: userFilter }, dispatch)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'folders', filter: userFilter }, dispatch)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'delete_events', filter: userFilter }, dispatch);

      activeChannel = ch;
      ch.subscribe((status, err) => {
        if (disposed || myGen !== channelGen) return;
        if (status === 'SUBSCRIBED') {
          subscribed = true;
          reconnectAttempt = 0;
          retryFailedFetches();
          void catchUpRefetch(true);
          return;
        }
        if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn(`[nota-realtime] channel ${status}`, err?.message ?? '');
          const faultGen = ++channelGen;
          subscribed = false;
          if (activeChannel === ch) activeChannel = null;
          if (needsCatchUp() && isOnline()) {
            void catchUpRefetch(false);
          }
          void detachChannel(ch, status === 'TIMED_OUT').finally(() => {
            if (!disposed && channelGen === faultGen) scheduleReconnect(status === 'TIMED_OUT');
          });
        }
      });
    };

    const isHealthy = () =>
      activeChannel !== null &&
      subscribed &&
      supabase.realtime.isConnected() &&
      supabase.realtime.getChannels().includes(activeChannel);

    tokenNotifyRef.current = (token: string) => {
      if (disposed || !isJwtValidFor(token, MIN_TOKEN_VALID_SEC)) return;
      const { exp } = readJwtTiming(token);
      const advanced = exp !== null && (lastKnownExp === null || exp > lastKnownExp);
      acceptToken(token);
      if (advanced && !isHealthy() && isOnline()) {
        reconnectAttempt = 0;
        reconnectTimer = clearWinTimer(reconnectTimer);
        void subscribeChannel(!supabase.realtime.isConnected());
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const hiddenMs = hiddenAt !== null ? Date.now() - hiddenAt : 0;
      hiddenAt = null;
      if (!isOnline()) return;
      retryFailedFetches();
      if (hiddenMs >= HIDDEN_RECONNECT_MS || !isHealthy()) {
        catchUpRequestedSeq += 1;
        reconnectAttempt = 0;
        void subscribeChannel(true);
      } else {
        void catchUpRefetch(hiddenMs >= 1_000);
        if (!isJwtValidFor(accessTokenRef.current, refreshMarginSec(accessTokenRef.current))) {
          void ensureFreshToken();
        }
      }
    };

    const handleOnline = () => {
      offline = false;
      reconnectAttempt = 0;
      refreshFailures = 0;
      nextRefreshRetryAt = 0;
      catchUpFailures = 0;
      catchUpRequestedSeq += 1;
      retryFailedFetches();
      void subscribeChannel(true);
    };

    const handleOffline = () => {
      offline = true;
      reconnectTimer = clearWinTimer(reconnectTimer);
      refreshTimer = clearWinTimer(refreshTimer);
      catchUpRetryTimer = clearWinTimer(catchUpRetryTimer);
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (!isOnline()) return;
      reconnectAttempt = 0;
      refreshFailures = 0;
      nextRefreshRetryAt = 0;
      catchUpFailures = 0;
      catchUpRequestedSeq += 1;
      retryFailedFetches();
      void subscribeChannel(true);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Lightweight 30s check for OS sleep-while-visible, background token expiry, or stalled channels.
    let lastTickAt = Date.now();
    const healthTimer = window.setInterval(() => {
      if (disposed || !isOnline()) return;
      const now = Date.now();
      const slept = now - lastTickAt > SLEEP_JUMP_MS;
      lastTickAt = now;
      if (slept) {
        catchUpRequestedSeq += 1;
        reconnectAttempt = 0;
        void subscribeChannel(true);
        return;
      }
      if (needsCatchUp() || initialLoadFailedRef.current) {
        void catchUpRefetch(true);
      }
      if (!isJwtValidFor(accessTokenRef.current, refreshMarginSec(accessTokenRef.current))) {
        void ensureFreshToken();
      }
      if (!isHealthy() && reconnectTimer === null) {
        void subscribeChannel(!supabase.realtime.isConnected());
      }
    }, 30_000);

    scheduleProactiveRefresh(accessTokenRef.current);
    void subscribeChannel(false);

    return () => {
      disposed = true;
      channelGen += 1;
      tokenNotifyRef.current = null;
      retryFailedNoteRef.current = null;
      reconnectTimer = clearWinTimer(reconnectTimer);
      refreshTimer = clearWinTimer(refreshTimer);
      catchUpRetryTimer = clearWinTimer(catchUpRetryTimer);
      window.clearInterval(healthTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      retryTimers.forEach(clearTimeout);
      retryTimers.clear();
      failedFetchIds.clear();
      if (activeChannel) {
        const ch = activeChannel;
        activeChannel = null;
        void supabase.removeChannel(ch).catch(() => {});
      }
    };
  }, [userId, authSessionKey, getNoteWrite, applyServerNote, applyDirtyNoteMetadata, parkNoteForUnseenFolder]); 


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
                  w.dirtyLocal = false;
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
                  const retryRes = await attemptWrite(merged, remoteNote.updated_at);
                  data = retryRes.data;
                  error = retryRes.error;
                }
              }

              if (error || !data || data.length === 0) {
                if (error) console.error('Error updating note:', error.message);
                w.dirtyLocal = true;
                settled = true;
                batchWaiters.forEach(fn => fn(false));
              } else {
                const committed = data[0] as unknown as Note;
                lastCommittedRow = committed;
                lastBatchSucceeded = true;
                w.dirtyLocal = false;
                w.serverUpdatedAt = committed.updated_at;
                w.baseRow = committed;
                settled = true;
                batchWaiters.forEach(fn => fn(true));
              }
            } catch (err) {
              console.error('Unexpected error updating note:', err);
              w.dirtyLocal = true;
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
              w.dirtyLocal = false;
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
            } else {
              // Keep baseRow/serverUpdatedAt anchored at the last committed server revision so retry merges conflicts cleanly.
              w.dirtyLocal = true;
              if (buffered && !foldersRef.current.some(f => f.id === buffered.folder_id)) {
                parkNoteForUnseenFolder(buffered);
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