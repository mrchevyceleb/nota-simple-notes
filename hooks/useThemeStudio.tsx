import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../supabaseClient';
import {
  applyResolvedThemeToDocument,
  buildShuffledThemeConfig,
  createDefaultThemeConfig,
  getSystemColorMode,
  loadLocalThemeConfig,
  persistAnonymousThemeConfig,
  persistBootSnapshot,
  resolveTheme,
  sanitizeThemeConfig,
  THEME_CONFIG_STORAGE_KEY,
  LEGACY_THEME_STORAGE_KEY,
} from '../themes/engine';
import { getLookById } from '../themes/looks';
import { ColorMode, ResolvedTheme, SurfaceStyle, ThemeConfig } from '../themes/types';
import { fetchRemoteThemeConfig, saveRemoteThemeConfig } from '../services/themeSync';
import { MotionPauseReason, useMotionGuard } from './useMotionGuard';

export type ThemeSyncStatus = 'idle' | 'saving' | 'synced' | 'offline';

export interface ThemeStudioContextValue {
  resolved: ResolvedTheme;
  config: ThemeConfig;
  mode: ColorMode;
  syncStatus: ThemeSyncStatus;
  canUndo: boolean;
  isStudioOpen: boolean;
  motionPauseReason: MotionPauseReason;
  openStudio: () => void;
  closeStudio: () => void;
  toggleStudio: () => void;
  toggleMode: () => void;
  setMode: (mode: ColorMode) => void;
  selectLook: (lookId: string) => void;
  setTitleFont: (fontId: string | null) => void;
  setBodyFont: (fontId: string | null) => void;
  setBackground: (backgroundId: string | null) => void;
  setAccent: (accentId: string | null) => void;
  setSurfaceOverride: (surface: SurfaceStyle | null) => void;
  setAnimationsEnabled: (enabled: boolean) => void;
  shuffleLook: () => ResolvedTheme;
  undoChange: () => void;
  resetLookTweaks: () => void;
  resetToDefault: () => void;
  flushSync: () => void;
}

const ThemeStudioContext = createContext<ThemeStudioContextValue | null>(null);

const MAX_UNDO_HISTORY = 15;
const SYNC_DEBOUNCE_MS = 400;
const USER_PREF_META_PREFIX = 'nota_theme_user_v2_';

interface UserLocalMeta {
  config: ThemeConfig;
  editSeq: number;
  ackedSeq: number;
  serverUpdatedAt: string;
  explicitMode: boolean;
}

function compareServerTs(a?: string, b?: string): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const parseMicros = (ts: string): bigint | null => {
    const m = ts.match(/^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/);
    if (!m) {
      const ms = Date.parse(ts);
      return Number.isNaN(ms) ? null : BigInt(ms) * 1000n;
    }
    const [, base, frac = '', tz = 'Z'] = m;
    const normTz =
      tz === 'Z' || tz.includes(':')
        ? tz
        : tz.length === 3
          ? `${tz}:00`
          : `${tz.slice(0, 3)}:${tz.slice(3)}`;
    const ms = Date.parse(`${base.replace(' ', 'T')}${normTz}`);
    if (Number.isNaN(ms)) return null;
    return BigInt(ms) * 1000n + BigInt(frac.padEnd(6, '0').slice(0, 6));
  };
  const ma = parseMicros(a);
  const mb = parseMicros(b);
  if (ma !== null && mb !== null && ma !== mb) return ma > mb ? 1 : -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function readUserLocalMeta(userId: string): UserLocalMeta | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    const raw = window.localStorage.getItem(`${USER_PREF_META_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserLocalMeta & { dirtyLocal?: boolean }>;
    const config = sanitizeThemeConfig(parsed.config);
    if (!config) return null;
    const editSeq =
      typeof parsed.editSeq === 'number' && Number.isFinite(parsed.editSeq)
        ? parsed.editSeq
        : parsed.dirtyLocal
          ? 1
          : 0;
    const ackedSeq =
      typeof parsed.ackedSeq === 'number' && Number.isFinite(parsed.ackedSeq)
        ? parsed.ackedSeq
        : parsed.dirtyLocal
          ? 0
          : editSeq;
    return {
      config,
      editSeq,
      ackedSeq,
      serverUpdatedAt: typeof parsed.serverUpdatedAt === 'string' ? parsed.serverUpdatedAt : '',
      explicitMode: Boolean(parsed.explicitMode),
    };
  } catch {
    return null;
  }
}

function writeUserLocalMeta(userId: string, meta: UserLocalMeta): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(`${USER_PREF_META_PREFIX}${userId}`, JSON.stringify(meta));
  } catch {
    // Ignore storage quota errors
  }
}

function hasAnyUserLocalMeta(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(USER_PREF_META_PREFIX)) return true;
    }
  } catch {
    // Ignore storage errors
  }
  return false;
}

function hasExplicitAnonymousChoice(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(THEME_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = sanitizeThemeConfig(JSON.parse(raw));
      return Boolean(parsed && parsed.updatedAt);
    }
    const legacy = window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    return legacy === 'light' || legacy === 'dark';
  } catch {
    return false;
  }
}

function configsVisuallyEqual(a: ThemeConfig, b: ThemeConfig): boolean {
  return (
    a.lookId === b.lookId &&
    a.mode === b.mode &&
    a.titleFontId === b.titleFontId &&
    a.bodyFontId === b.bodyFontId &&
    a.backgroundId === b.backgroundId &&
    a.accentId === b.accentId &&
    a.surfaceOverride === b.surfaceOverride &&
    a.animationsEnabled === b.animationsEnabled
  );
}

interface ThemeStudioProviderProps {
  userId: string | null;
  canSyncCloud: boolean;
  children: React.ReactNode;
}

export const ThemeStudioProvider: React.FC<ThemeStudioProviderProps> = ({
  userId,
  canSyncCloud,
  children,
}) => {
  const [config, setConfig] = useState<ThemeConfig>(() => loadLocalThemeConfig());
  const [undoStack, setUndoStack] = useState<ThemeConfig[]>([]);
  const [isStudioOpen, setIsStudioOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<ThemeSyncStatus>('idle');

  const resolved = useMemo(() => resolveTheme(config), [config]);
  const { pauseReason: motionPauseReason } = useMotionGuard(config.animationsEnabled);

  const configRef = useRef<ThemeConfig>(config);
  configRef.current = config;

  const userIdRef = useRef<string | null>(null);
  const canSyncRef = useRef<boolean>(canSyncCloud);
  canSyncRef.current = canSyncCloud;

  const explicitModeRef = useRef<boolean>(hasExplicitAnonymousChoice());
  // Monotonic edit sequence guarantees an older in-flight save never marks a newer debouncing edit clean
  const editSeqRef = useRef<number>(0);
  const ackedSeqRef = useRef<number>(0);
  const serverUpdatedAtRef = useRef<string>('');
  const syncTimerRef = useRef<number | null>(null);
  const saveInFlightRef = useRef<boolean>(false);
  const queuedSaveRef = useRef<{ userId: string; seq: number; config: ThemeConfig } | null>(null);
  const deferredRemoteRef = useRef<{ config: ThemeConfig; updatedAt: string } | null>(null);

  const isDirty = () => editSeqRef.current > ackedSeqRef.current;

  // Clear inline boot background styles once React's ThemeBackdrop takes over
  useEffect(() => {
    const root = document.documentElement;
    root.style.backgroundImage = '';
    root.style.backgroundSize = '';
    root.style.backgroundPosition = '';
    root.style.backgroundAttachment = '';
    root.style.backgroundColor = '';
  }, []);

  // Apply CSS variables, dark class, meta theme-color, font loads, and boot snapshot once config matches current owner
  useEffect(() => {
    if (userIdRef.current !== userId) return;
    applyResolvedThemeToDocument(resolved);
    persistBootSnapshot(resolved, userId);
  }, [resolved, userId]);

  // Follow live OS dark/light mode changes automatically until the user explicitly chooses a theme or mode
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = (e: MediaQueryListEvent) => {
      if (explicitModeRef.current) return;
      const nextMode: ColorMode = e.matches ? 'dark' : 'light';
      setConfig((prev) => (prev.mode === nextMode ? prev : { ...prev, mode: nextMode }));
    };
    mq.addEventListener('change', onSystemChange);
    return () => mq.removeEventListener('change', onSystemChange);
  }, []);

  const persistActiveUserMeta = useCallback((uid: string | null) => {
    if (!uid) return;
    writeUserLocalMeta(uid, {
      config: configRef.current,
      editSeq: editSeqRef.current,
      ackedSeq: ackedSeqRef.current,
      serverUpdatedAt: serverUpdatedAtRef.current,
      explicitMode: explicitModeRef.current,
    });
  }, []);

  // Single strictly monotonic remote-revision applier used by both HTTP catch-up and Realtime
  const applyRemoteRevisionIfNewer = useCallback(
    (uid: string, incomingConfig: ThemeConfig, incomingTs: string): boolean => {
      if (uid !== userIdRef.current) return false;
      if (
        serverUpdatedAtRef.current &&
        incomingTs &&
        compareServerTs(incomingTs, serverUpdatedAtRef.current) <= 0
      ) {
        return false;
      }
      serverUpdatedAtRef.current = incomingTs;
      explicitModeRef.current = true;
      const next = { ...incomingConfig, updatedAt: incomingTs };
      if (!configsVisuallyEqual(next, configRef.current)) {
        configRef.current = next;
        setConfig(next);
      }
      persistActiveUserMeta(uid);
      setSyncStatus('synced');
      return true;
    },
    [persistActiveUserMeta]
  );

  // Strictly serialized save loop: coalesces edits, checks exact seq on ack, and replays deferred remote updates
  const drainSaveQueue = useCallback(async () => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;

    try {
      while (queuedSaveRef.current) {
        const job = queuedSaveRef.current;
        queuedSaveRef.current = null;

        if (job.userId !== userIdRef.current || !canSyncRef.current) {
          continue;
        }

        setSyncStatus('saving');
        const res = await saveRemoteThemeConfig(job.userId, job.config);

        if (job.userId !== userIdRef.current) {
          continue;
        }

        if (res.ok) {
          if (res.updatedAt && compareServerTs(res.updatedAt, serverUpdatedAtRef.current) > 0) {
            serverUpdatedAtRef.current = res.updatedAt;
          }
          ackedSeqRef.current = Math.max(ackedSeqRef.current, job.seq);
          persistActiveUserMeta(job.userId);

          if (!isDirty() && !queuedSaveRef.current) {
            setSyncStatus('synced');
          }
        } else {
          // Leave editSeq > ackedSeq dirty for reconnect retries, but still attempt any newer queued job
          persistActiveUserMeta(job.userId);
          if (!queuedSaveRef.current) {
            setSyncStatus('offline');
          }
        }
      }

      // Once queue is empty and all local edits are acknowledged, apply any newer Realtime update received mid-save
      const uid = userIdRef.current;
      const deferred = deferredRemoteRef.current;
      if (uid && deferred && !isDirty()) {
        deferredRemoteRef.current = null;
        applyRemoteRevisionIfNewer(uid, deferred.config, deferred.updatedAt);
      }
    } finally {
      saveInFlightRef.current = false;
    }
  }, [applyRemoteRevisionIfNewer, persistActiveUserMeta]);

  const enqueueCloudSave = useCallback(
    (uid: string, seq: number, cfg: ThemeConfig) => {
      if (!uid || !canSyncRef.current) return;
      queuedSaveRef.current = { userId: uid, seq, config: cfg };
      void drainSaveQueue();
    },
    [drainSaveQueue]
  );

  const scheduleCloudSave = useCallback(
    (nextConfig: ThemeConfig, seq: number) => {
      const uid = userIdRef.current;
      if (!uid || !canSyncRef.current) return;
      persistActiveUserMeta(uid);
      setSyncStatus('saving');

      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
      }
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        if (userIdRef.current === uid && isDirty()) {
          enqueueCloudSave(uid, editSeqRef.current, configRef.current);
        }
      }, SYNC_DEBOUNCE_MS);
    },
    [enqueueCloudSave, persistActiveUserMeta]
  );

  const flushSync = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    const uid = userIdRef.current;
    if (uid && canSyncRef.current && isDirty()) {
      enqueueCloudSave(uid, editSeqRef.current, configRef.current);
    }
  }, [enqueueCloudSave]);

  // Flush pending saves on hide/pagehide and retry offline edits on online/visible
  useEffect(() => {
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') {
        flushSync();
      } else if (document.visibilityState === 'visible' && isDirty()) {
        flushSync();
      }
    };
    const onOnline = () => {
      if (isDirty()) {
        flushSync();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', flushSync);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', flushSync);
      window.removeEventListener('online', onOnline);
      flushSync();
    };
  }, [flushSync]);

  // Cross-tab storage sync strictly isolated to either active userId or anonymous key
  useEffect(() => {
    const expectedKey = userId ? `${USER_PREF_META_PREFIX}${userId}` : THEME_CONFIG_STORAGE_KEY;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== expectedKey || !e.newValue) return;
      try {
        if (userId) {
          const parsed = JSON.parse(e.newValue) as Partial<UserLocalMeta>;
          const incoming = sanitizeThemeConfig(parsed.config);
          if (!incoming) return;
          // Always apply newer edit/ack/server metadata even when visual config already matches
          if (typeof parsed.editSeq === 'number' && parsed.editSeq >= editSeqRef.current) {
            editSeqRef.current = parsed.editSeq;
          }
          if (typeof parsed.ackedSeq === 'number' && parsed.ackedSeq > ackedSeqRef.current) {
            ackedSeqRef.current = parsed.ackedSeq;
          }
          if (
            typeof parsed.serverUpdatedAt === 'string' &&
            compareServerTs(parsed.serverUpdatedAt, serverUpdatedAtRef.current) > 0
          ) {
            serverUpdatedAtRef.current = parsed.serverUpdatedAt;
          }
          explicitModeRef.current = Boolean(parsed.explicitMode);
          if (!configsVisuallyEqual(incoming, configRef.current)) {
            configRef.current = incoming;
            setConfig(incoming);
          }
          if (!isDirty()) {
            setSyncStatus('synced');
          }
        } else {
          const incoming = sanitizeThemeConfig(JSON.parse(e.newValue));
          if (incoming && !configsVisuallyEqual(incoming, configRef.current)) {
            explicitModeRef.current = Boolean(incoming.updatedAt);
            configRef.current = incoming;
            setConfig(incoming);
          }
        }
      } catch {
        // Ignore malformed storage values
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [userId]);

  // Account lifecycle: strict isolation on switch/sign-out + immediate & SUBSCRIBED cloud reconciliation
  useEffect(() => {
    const prevUid = userIdRef.current;
    const accountChanged = prevUid !== userId;

    if (accountChanged) {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      queuedSaveRef.current = null;
      deferredRemoteRef.current = null;
      editSeqRef.current = 0;
      ackedSeqRef.current = 0;
      serverUpdatedAtRef.current = '';
      setUndoStack([]);
      setIsStudioOpen(false);
    }
    userIdRef.current = userId;

    // Signed out: restore anonymous local theme cleanly instead of leaving prior account's look behind
    if (!userId) {
      const anonConfig = loadLocalThemeConfig();
      explicitModeRef.current = hasExplicitAnonymousChoice();
      if (!configsVisuallyEqual(anonConfig, configRef.current)) {
        configRef.current = anonConfig;
        setConfig(anonConfig);
      }
      const resolvedAnon = resolveTheme(anonConfig);
      applyResolvedThemeToDocument(resolvedAnon);
      persistBootSnapshot(resolvedAnon, null);
      setSyncStatus('idle');
      return;
    }

    // Hydrate this exact user's per-account local cache if present (even before MFA/cloud completes)
    const storedUserMeta = readUserLocalMeta(userId);
    const eligibleLegacyUpgrade = !storedUserMeta && !hasAnyUserLocalMeta() && hasExplicitAnonymousChoice();
    const upgradeCandidate = eligibleLegacyUpgrade ? loadLocalThemeConfig() : null;

    if (storedUserMeta) {
      editSeqRef.current = storedUserMeta.editSeq;
      ackedSeqRef.current = storedUserMeta.ackedSeq;
      serverUpdatedAtRef.current = storedUserMeta.serverUpdatedAt;
      explicitModeRef.current = storedUserMeta.explicitMode;
      if (!configsVisuallyEqual(storedUserMeta.config, configRef.current)) {
        configRef.current = storedUserMeta.config;
        setConfig(storedUserMeta.config);
      }
    } else if (upgradeCandidate) {
      editSeqRef.current = 0;
      ackedSeqRef.current = 0;
      serverUpdatedAtRef.current = '';
      explicitModeRef.current = true;
      if (!configsVisuallyEqual(upgradeCandidate, configRef.current)) {
        configRef.current = upgradeCandidate;
        setConfig(upgradeCandidate);
      }
    } else {
      editSeqRef.current = 0;
      ackedSeqRef.current = 0;
      serverUpdatedAtRef.current = '';
      explicitModeRef.current = false;
      const freshDefault = createDefaultThemeConfig(getSystemColorMode());
      if (!configsVisuallyEqual(freshDefault, configRef.current)) {
        configRef.current = freshDefault;
        setConfig(freshDefault);
      }
    }

    const resolvedForUser = resolveTheme(configRef.current);
    applyResolvedThemeToDocument(resolvedForUser);
    persistBootSnapshot(resolvedForUser, userId);

    if (!canSyncCloud) {
      setSyncStatus('idle');
      return;
    }

    let active = true;
    let channel: RealtimeChannel | null = null;

    const reconcileFromCloud = async () => {
      const result = await fetchRemoteThemeConfig(userId);
      if (!active || userIdRef.current !== userId) return;

      if (result.status === 'error') {
        setSyncStatus('offline');
        return;
      }

      if (result.status === 'ok') {
        const remote = result.pref;
        if (isDirty()) {
          enqueueCloudSave(userId, editSeqRef.current, configRef.current);
          return;
        }
        applyRemoteRevisionIfNewer(userId, remote.config, remote.updatedAt);
        // Ensure status clears to synced even when local already matched remote revision
        if (!isDirty()) setSyncStatus('synced');
        return;
      }

      // Confirmed missing row on server: push unsaved local edits or one-time legacy upgrade
      if (isDirty()) {
        enqueueCloudSave(userId, editSeqRef.current, configRef.current);
      } else if (upgradeCandidate && !serverUpdatedAtRef.current) {
        editSeqRef.current += 1;
        enqueueCloudSave(userId, editSeqRef.current, upgradeCandidate);
      } else {
        setSyncStatus('synced');
      }
    };

    if (supabase) {
      channel = supabase
        .channel(`nota-prefs-${userId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'user_preferences',
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            if (!active || userIdRef.current !== userId) return;
            const row = payload.new as { theme_config?: unknown; updated_at?: string } | null;
            if (!row || !row.theme_config) return;
            const incoming = sanitizeThemeConfig(row.theme_config);
            if (!incoming) return;
            const incomingTs =
              typeof row.updated_at === 'string' ? row.updated_at : incoming.updatedAt;

            // Retain newest Realtime event if a local save is pending/in-flight so it is never dropped
            if (isDirty() || saveInFlightRef.current) {
              if (
                !deferredRemoteRef.current ||
                compareServerTs(incomingTs, deferredRemoteRef.current.updatedAt) > 0
              ) {
                deferredRemoteRef.current = { config: incoming, updatedAt: incomingTs };
              }
              return;
            }

            applyRemoteRevisionIfNewer(userId, incoming, incomingTs);
          }
        )
        .subscribe((status) => {
          if (!active) return;
          if (status === 'SUBSCRIBED') {
            void reconcileFromCloud();
          }
        });
    }

    // Also start immediate HTTP fetch so themes load even if WebSocket is slow or blocked
    void reconcileFromCloud();

    return () => {
      active = false;
      if (channel && supabase) {
        void supabase.removeChannel(channel);
      }
    };
  }, [userId, canSyncCloud, applyRemoteRevisionIfNewer, enqueueCloudSave]);

  const commitChange = useCallback(
    (updater: (prev: ThemeConfig) => ThemeConfig, pushUndo = true): ThemeConfig => {
      const prev = configRef.current;
      const updated = updater(prev);
      const next: ThemeConfig = {
        ...updated,
        updatedAt: new Date().toISOString(),
      };
      explicitModeRef.current = true;
      if (pushUndo && !configsVisuallyEqual(prev, next)) {
        setUndoStack((stack) => [...stack.slice(-(MAX_UNDO_HISTORY - 1)), prev]);
      }
      editSeqRef.current += 1;
      const seq = editSeqRef.current;
      configRef.current = next;
      setConfig(next);
      if (userIdRef.current) {
        scheduleCloudSave(next, seq);
      } else {
        persistAnonymousThemeConfig(resolveTheme(next));
      }
      return next;
    },
    [scheduleCloudSave]
  );

  const openStudio = useCallback(() => setIsStudioOpen(true), []);
  const closeStudio = useCallback(() => {
    setIsStudioOpen(false);
    flushSync();
  }, [flushSync]);
  const toggleStudio = useCallback(() => {
    setIsStudioOpen((open) => {
      if (open) flushSync();
      return !open;
    });
  }, [flushSync]);

  const setMode = useCallback(
    (mode: ColorMode) => {
      commitChange((prev) => ({ ...prev, mode }));
    },
    [commitChange]
  );

  const toggleMode = useCallback(() => {
    commitChange((prev) => ({
      ...prev,
      mode: prev.mode === 'light' ? 'dark' : 'light',
    }));
  }, [commitChange]);

  const selectLook = useCallback(
    (lookId: string) => {
      const look = getLookById(lookId);
      commitChange((prev) => ({
        version: 1,
        lookId: look.id,
        mode: look.defaultMode,
        titleFontId: null,
        bodyFontId: null,
        backgroundId: null,
        accentId: null,
        surfaceOverride: null,
        animationsEnabled: prev.animationsEnabled,
        updatedAt: '',
      }));
    },
    [commitChange]
  );

  const setTitleFont = useCallback(
    (fontId: string | null) => {
      commitChange((prev) => {
        const look = getLookById(prev.lookId);
        return {
          ...prev,
          titleFontId: fontId === look.titleFontId ? null : fontId,
        };
      });
    },
    [commitChange]
  );

  const setBodyFont = useCallback(
    (fontId: string | null) => {
      commitChange((prev) => {
        const look = getLookById(prev.lookId);
        return {
          ...prev,
          bodyFontId: fontId === look.bodyFontId ? null : fontId,
        };
      });
    },
    [commitChange]
  );

  const setBackground = useCallback(
    (backgroundId: string | null) => {
      commitChange((prev) => {
        const look = getLookById(prev.lookId);
        return {
          ...prev,
          backgroundId: backgroundId === look.backgroundId ? null : backgroundId,
        };
      });
    },
    [commitChange]
  );

  const setAccent = useCallback(
    (accentId: string | null) => {
      commitChange((prev) => ({ ...prev, accentId }));
    },
    [commitChange]
  );

  const setSurfaceOverride = useCallback(
    (surfaceOverride: SurfaceStyle | null) => {
      commitChange((prev) => {
        const look = getLookById(prev.lookId);
        return {
          ...prev,
          surfaceOverride: surfaceOverride === look.surface ? null : surfaceOverride,
        };
      });
    },
    [commitChange]
  );

  const setAnimationsEnabled = useCallback(
    (animationsEnabled: boolean) => {
      commitChange((prev) => ({ ...prev, animationsEnabled }));
    },
    [commitChange]
  );

  const shuffleLook = useCallback((): ResolvedTheme => {
    const next = commitChange((prev) => buildShuffledThemeConfig(prev));
    return resolveTheme(next);
  }, [commitChange]);

  const undoChange = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const previous = stack[stack.length - 1];
      const next: ThemeConfig = {
        ...previous,
        updatedAt: new Date().toISOString(),
      };
      explicitModeRef.current = true;
      editSeqRef.current += 1;
      const seq = editSeqRef.current;
      configRef.current = next;
      setConfig(next);
      if (userIdRef.current) {
        scheduleCloudSave(next, seq);
      } else {
        persistAnonymousThemeConfig(resolveTheme(next));
      }
      return stack.slice(0, -1);
    });
  }, [scheduleCloudSave]);

  const resetLookTweaks = useCallback(() => {
    commitChange((prev) => ({
      ...prev,
      titleFontId: null,
      bodyFontId: null,
      backgroundId: null,
      accentId: null,
      surfaceOverride: null,
    }));
  }, [commitChange]);

  const resetToDefault = useCallback(() => {
    commitChange((prev) => ({
      ...createDefaultThemeConfig('light'),
      animationsEnabled: prev.animationsEnabled,
    }));
  }, [commitChange]);

  const value = useMemo<ThemeStudioContextValue>(
    () => ({
      resolved,
      config,
      mode: resolved.mode,
      syncStatus,
      canUndo: undoStack.length > 0,
      isStudioOpen,
      motionPauseReason,
      openStudio,
      closeStudio,
      toggleStudio,
      toggleMode,
      setMode,
      selectLook,
      setTitleFont,
      setBodyFont,
      setBackground,
      setAccent,
      setSurfaceOverride,
      setAnimationsEnabled,
      shuffleLook,
      undoChange,
      resetLookTweaks,
      resetToDefault,
      flushSync,
    }),
    [
      resolved,
      config,
      syncStatus,
      undoStack.length,
      isStudioOpen,
      motionPauseReason,
      openStudio,
      closeStudio,
      toggleStudio,
      toggleMode,
      setMode,
      selectLook,
      setTitleFont,
      setBodyFont,
      setBackground,
      setAccent,
      setSurfaceOverride,
      setAnimationsEnabled,
      shuffleLook,
      undoChange,
      resetLookTweaks,
      resetToDefault,
      flushSync,
    ]
  );

  return (
    <ThemeStudioContext.Provider value={value}>
      {children}
    </ThemeStudioContext.Provider>
  );
};

export function useThemeStudio(): ThemeStudioContextValue {
  const ctx = useContext(ThemeStudioContext);
  if (!ctx) {
    throw new Error('useThemeStudio must be used inside ThemeStudioProvider');
  }
  return ctx;
}

export function useOptionalThemeStudio(): ThemeStudioContextValue | null {
  return useContext(ThemeStudioContext);
}
