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
  persistLocalThemeConfig,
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
  dirtyLocal: boolean;
  serverUpdatedAt: string;
  explicitMode: boolean;
}

function readUserLocalMeta(userId: string): UserLocalMeta | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    const raw = window.localStorage.getItem(`${USER_PREF_META_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserLocalMeta>;
    const config = sanitizeThemeConfig(parsed.config);
    if (!config) return null;
    return {
      config,
      dirtyLocal: Boolean(parsed.dirtyLocal),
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

  const userIdRef = useRef<string | null>(userId);
  const canSyncRef = useRef<boolean>(canSyncCloud);
  canSyncRef.current = canSyncCloud;

  const explicitModeRef = useRef<boolean>(hasExplicitAnonymousChoice());
  const dirtyLocalRef = useRef<boolean>(false);
  const serverUpdatedAtRef = useRef<string>('');
  const syncTimerRef = useRef<number | null>(null);
  const saveInFlightRef = useRef<boolean>(false);
  const queuedSaveRef = useRef<{ userId: string; config: ThemeConfig } | null>(null);

  // Clear inline boot background styles once React's ThemeBackdrop takes over
  useEffect(() => {
    const root = document.documentElement;
    root.style.backgroundImage = '';
    root.style.backgroundSize = '';
    root.style.backgroundPosition = '';
    root.style.backgroundAttachment = '';
    root.style.backgroundColor = '';
  }, []);

  // Synchronously apply CSS variables, dark class, meta theme-color, and font loads on every change
  useEffect(() => {
    applyResolvedThemeToDocument(resolved);
    persistLocalThemeConfig(resolved);
  }, [resolved]);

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

  const persistUserSnapshot = useCallback(
    (uid: string | null, cfg: ThemeConfig, dirty: boolean, serverTs: string, explicit: boolean) => {
      if (!uid) return;
      writeUserLocalMeta(uid, {
        config: cfg,
        dirtyLocal: dirty,
        serverUpdatedAt: serverTs,
        explicitMode: explicit,
      });
    },
    []
  );

  // Strictly serialized save loop: guarantees newer edits are never overwritten by an older in-flight write
  const drainSaveQueue = useCallback(async () => {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;

    try {
      while (queuedSaveRef.current) {
        const job = queuedSaveRef.current;
        queuedSaveRef.current = null;

        // Abort stale job if account changed or sync disabled while waiting
        if (job.userId !== userIdRef.current || !canSyncRef.current) {
          continue;
        }

        setSyncStatus('saving');
        const res = await saveRemoteThemeConfig(job.userId, job.config);

        if (job.userId !== userIdRef.current) {
          continue;
        }

        if (res.ok) {
          if (res.updatedAt) {
            serverUpdatedAtRef.current = res.updatedAt;
          }
          // Only clear dirtyLocal if no newer edit arrived while this request was in flight
          if (!queuedSaveRef.current) {
            dirtyLocalRef.current = false;
            persistUserSnapshot(
              job.userId,
              configRef.current,
              false,
              serverUpdatedAtRef.current,
              explicitModeRef.current
            );
            setSyncStatus('synced');
          }
        } else {
          // Retain unsaved edit so reconnect/online/visibilitychange retries automatically
          dirtyLocalRef.current = true;
          persistUserSnapshot(
            job.userId,
            configRef.current,
            true,
            serverUpdatedAtRef.current,
            explicitModeRef.current
          );
          setSyncStatus('offline');
          break;
        }
      }
    } finally {
      saveInFlightRef.current = false;
    }
  }, [persistUserSnapshot]);

  const enqueueCloudSave = useCallback(
    (uid: string, cfg: ThemeConfig) => {
      if (!uid || !canSyncRef.current) return;
      queuedSaveRef.current = { userId: uid, config: cfg };
      void drainSaveQueue();
    },
    [drainSaveQueue]
  );

  const scheduleCloudSave = useCallback(
    (nextConfig: ThemeConfig) => {
      const uid = userIdRef.current;
      if (!uid || !canSyncRef.current) return;
      dirtyLocalRef.current = true;
      persistUserSnapshot(uid, nextConfig, true, serverUpdatedAtRef.current, explicitModeRef.current);
      setSyncStatus('saving');

      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
      }
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        if (userIdRef.current === uid && dirtyLocalRef.current) {
          enqueueCloudSave(uid, configRef.current);
        }
      }, SYNC_DEBOUNCE_MS);
    },
    [enqueueCloudSave, persistUserSnapshot]
  );

  const flushSync = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    const uid = userIdRef.current;
    if (uid && canSyncRef.current && dirtyLocalRef.current) {
      enqueueCloudSave(uid, configRef.current);
    }
  }, [enqueueCloudSave]);

  // Flush pending saves on hide/pagehide and retry offline unsaved edits when coming back online/visible
  useEffect(() => {
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') {
        flushSync();
      } else if (document.visibilityState === 'visible' && dirtyLocalRef.current) {
        flushSync();
      }
    };
    const onOnline = () => {
      if (dirtyLocalRef.current) {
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

  // Sync across tabs ONLY for the exact same active account key (never leaks across accounts)
  useEffect(() => {
    const expectedKey = userId ? `${USER_PREF_META_PREFIX}${userId}` : THEME_CONFIG_STORAGE_KEY;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== expectedKey || !e.newValue) return;
      try {
        if (userId) {
          const parsed = JSON.parse(e.newValue) as Partial<UserLocalMeta>;
          const incoming = sanitizeThemeConfig(parsed.config);
          if (incoming && !configsVisuallyEqual(incoming, configRef.current)) {
            configRef.current = incoming;
            dirtyLocalRef.current = Boolean(parsed.dirtyLocal);
            serverUpdatedAtRef.current =
              typeof parsed.serverUpdatedAt === 'string' ? parsed.serverUpdatedAt : '';
            explicitModeRef.current = Boolean(parsed.explicitMode);
            setConfig(incoming);
          }
        } else {
          const incoming = sanitizeThemeConfig(JSON.parse(e.newValue));
          if (incoming && !configsVisuallyEqual(incoming, configRef.current)) {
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

  // Account switch reset + subscribe-first cloud reconciliation with reconnect catch-up
  useEffect(() => {
    // Always reset account-scoped volatile state on user change so previous user's undo/pending edits never leak
    if (userIdRef.current !== userId) {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      queuedSaveRef.current = null;
      dirtyLocalRef.current = false;
      serverUpdatedAtRef.current = '';
      setUndoStack([]);
      setIsStudioOpen(false);
    }
    userIdRef.current = userId;

    if (!userId || !canSyncCloud) {
      setSyncStatus('idle');
      return;
    }

    // Hydrate this specific user's local snapshot immediately if present, else start clean
    const storedUserMeta = readUserLocalMeta(userId);
    if (storedUserMeta) {
      dirtyLocalRef.current = storedUserMeta.dirtyLocal;
      serverUpdatedAtRef.current = storedUserMeta.serverUpdatedAt;
      explicitModeRef.current = storedUserMeta.explicitMode;
      if (!configsVisuallyEqual(storedUserMeta.config, configRef.current)) {
        configRef.current = storedUserMeta.config;
        setConfig(storedUserMeta.config);
      }
    } else {
      dirtyLocalRef.current = false;
      serverUpdatedAtRef.current = '';
      explicitModeRef.current = false;
      const freshDefault = createDefaultThemeConfig(getSystemColorMode());
      if (!configsVisuallyEqual(freshDefault, configRef.current)) {
        configRef.current = freshDefault;
        setConfig(freshDefault);
      }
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
        // Clock-skew-proof: only keep local over remote when this exact user has an unsaved local edit
        if (dirtyLocalRef.current) {
          enqueueCloudSave(userId, configRef.current);
          return;
        }
        serverUpdatedAtRef.current = remote.updatedAt;
        explicitModeRef.current = true;
        if (!configsVisuallyEqual(remote.config, configRef.current)) {
          configRef.current = remote.config;
          setConfig(remote.config);
        }
        persistUserSnapshot(userId, remote.config, false, remote.updatedAt, true);
        setSyncStatus('synced');
        return;
      }

      // Remote row does not exist yet
      if (dirtyLocalRef.current) {
        enqueueCloudSave(userId, configRef.current);
      } else {
        setSyncStatus('synced');
      }
    };

    // Subscribe FIRST, and reconcile whenever the channel reaches SUBSCRIBED (initial + every reconnect)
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

            // Ignore echoes of our own in-flight/pending edits or already-applied server revision
            if (
              dirtyLocalRef.current ||
              saveInFlightRef.current ||
              (serverUpdatedAtRef.current && incomingTs === serverUpdatedAtRef.current)
            ) {
              return;
            }

            serverUpdatedAtRef.current = incomingTs;
            explicitModeRef.current = true;
            const next = { ...incoming, updatedAt: incomingTs };
            if (!configsVisuallyEqual(next, configRef.current)) {
              configRef.current = next;
              setConfig(next);
            }
            persistUserSnapshot(userId, next, false, incomingTs, true);
            setSyncStatus('synced');
          }
        )
        .subscribe((status) => {
          if (!active) return;
          if (status === 'SUBSCRIBED') {
            void reconcileFromCloud();
          }
        });
    } else {
      void reconcileFromCloud();
    }

    return () => {
      active = false;
      if (channel && supabase) {
        void supabase.removeChannel(channel);
      }
    };
  }, [userId, canSyncCloud, enqueueCloudSave, persistUserSnapshot]);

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
      configRef.current = next;
      setConfig(next);
      scheduleCloudSave(next);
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
      configRef.current = next;
      setConfig(next);
      scheduleCloudSave(next);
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
