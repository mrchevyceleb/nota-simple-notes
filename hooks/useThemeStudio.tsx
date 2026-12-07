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
  loadLocalThemeConfig,
  persistLocalThemeConfig,
  resolveTheme,
  sanitizeThemeConfig,
  THEME_CONFIG_STORAGE_KEY,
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
const SYNC_DEBOUNCE_MS = 450;
const THEME_OWNER_STORAGE_KEY = 'nota_theme_owner_v1';

function readThemeOwner(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(THEME_OWNER_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeThemeOwner(userId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_OWNER_STORAGE_KEY, userId);
  } catch {
    // Ignore storage errors
  }
}

function compareIso(a?: string, b?: string): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
    return ta - tb;
  }
  return a < b ? -1 : a > b ? 1 : 0;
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
  userIdRef.current = userId;

  const canSyncRef = useRef<boolean>(canSyncCloud);
  canSyncRef.current = canSyncCloud;

  const syncTimerRef = useRef<number | null>(null);
  const pendingCloudSaveRef = useRef<ThemeConfig | null>(null);
  const lastRemoteUpdatedAtRef = useRef<string>('');
  const syncSeqRef = useRef<number>(0);

  // Synchronously apply CSS variables, dark class, meta theme-color, and font loads on every change
  useEffect(() => {
    applyResolvedThemeToDocument(resolved);
    persistLocalThemeConfig(resolved);
  }, [resolved]);

  const executeRemoteSave = useCallback(async (toSave: ThemeConfig) => {
    const uid = userIdRef.current;
    if (!uid || !canSyncRef.current) return;

    const seq = ++syncSeqRef.current;
    pendingCloudSaveRef.current = null;
    setSyncStatus('saving');

    const res = await saveRemoteThemeConfig(uid, toSave);
    if (seq !== syncSeqRef.current) return;

    if (res.ok) {
      if (res.updatedAt) {
        lastRemoteUpdatedAtRef.current = res.updatedAt;
      }
      setSyncStatus('synced');
    } else {
      setSyncStatus('offline');
    }
  }, []);

  const scheduleCloudSave = useCallback(
    (nextConfig: ThemeConfig) => {
      if (!userIdRef.current || !canSyncRef.current) return;
      pendingCloudSaveRef.current = nextConfig;
      setSyncStatus('saving');
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
      }
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        if (pendingCloudSaveRef.current) {
          void executeRemoteSave(pendingCloudSaveRef.current);
        }
      }, SYNC_DEBOUNCE_MS);
    },
    [executeRemoteSave]
  );

  const flushSync = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (pendingCloudSaveRef.current) {
      void executeRemoteSave(pendingCloudSaveRef.current);
    }
  }, [executeRemoteSave]);

  // Flush any pending preference save when hiding tab or closing page
  useEffect(() => {
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') flushSync();
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', flushSync);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', flushSync);
      flushSync();
    };
  }, [flushSync]);

  // Listen to storage events across browser tabs on the same device
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== THEME_CONFIG_STORAGE_KEY || !e.newValue) return;
      try {
        const parsed = sanitizeThemeConfig(JSON.parse(e.newValue));
        if (parsed && !configsVisuallyEqual(parsed, configRef.current)) {
          setConfig(parsed);
        }
      } catch {
        // Ignore malformed storage values
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Load user's saved theme from notadb & subscribe to live cross-device updates via Realtime
  useEffect(() => {
    if (!userId || !canSyncCloud) {
      setSyncStatus('idle');
      return;
    }

    let active = true;
    let channel: RealtimeChannel | null = null;

    const initSync = async () => {
      const localOwner = readThemeOwner();
      const isDifferentAccount = Boolean(localOwner && localOwner !== userId);
      const remote = await fetchRemoteThemeConfig(userId);
      if (!active) return;

      writeThemeOwner(userId);

      if (remote) {
        lastRemoteUpdatedAtRef.current = remote.updatedAt;
        // Remote cloud choice is authoritative on a new device, different account, or when newer than local
        const local = configRef.current;
        const remoteIsNewer =
          isDifferentAccount ||
          !local.updatedAt ||
          compareIso(remote.updatedAt, local.updatedAt) >= 0;

        if (remoteIsNewer) {
          if (!configsVisuallyEqual(remote.config, local)) {
            setConfig(remote.config);
          }
          setSyncStatus('synced');
        } else {
          // Local edit for the same user happened offline more recently; push it up
          void executeRemoteSave(local);
        }
      } else if (isDifferentAccount) {
        // Fresh account on a shared browser starts on default Pocket Field Press
        const freshDefault = createDefaultThemeConfig();
        if (!configsVisuallyEqual(freshDefault, configRef.current)) {
          setConfig(freshDefault);
        }
        setSyncStatus('synced');
      } else {
        // First time this user has synced preferences: push local customization if present
        const local = configRef.current;
        if (local.updatedAt) {
          void executeRemoteSave(local);
        } else {
          setSyncStatus('synced');
        }
      }

      if (!active || !supabase) return;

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
            if (!active) return;
            const row = payload.new as { theme_config?: unknown; updated_at?: string } | null;
            if (!row || !row.theme_config) return;
            const incoming = sanitizeThemeConfig(row.theme_config);
            if (!incoming) return;
            const incomingTs = typeof row.updated_at === 'string' ? row.updated_at : incoming.updatedAt;

            // Ignore echoes of our own older or already-applied updates
            if (
              pendingCloudSaveRef.current ||
              (lastRemoteUpdatedAtRef.current &&
                incomingTs &&
                compareIso(incomingTs, lastRemoteUpdatedAtRef.current) <= 0)
            ) {
              return;
            }

            lastRemoteUpdatedAtRef.current = incomingTs;
            const next = { ...incoming, updatedAt: incomingTs };
            if (!configsVisuallyEqual(next, configRef.current)) {
              setConfig(next);
            }
            setSyncStatus('synced');
          }
        )
        .subscribe();
    };

    void initSync();

    return () => {
      active = false;
      if (channel && supabase) {
        void supabase.removeChannel(channel);
      }
    };
  }, [userId, canSyncCloud, executeRemoteSave]);

  const commitChange = useCallback(
    (updater: (prev: ThemeConfig) => ThemeConfig, pushUndo = true): ThemeConfig => {
      const prev = configRef.current;
      const updated = updater(prev);
      const next: ThemeConfig = {
        ...updated,
        updatedAt: new Date().toISOString(),
      };
      if (pushUndo && !configsVisuallyEqual(prev, next)) {
        setUndoStack((stack) => [...stack.slice(-(MAX_UNDO_HISTORY - 1)), prev]);
      }
      configRef.current = next;
      if (userIdRef.current) {
        writeThemeOwner(userIdRef.current);
      }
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
      configRef.current = next;
      if (userIdRef.current) {
        writeThemeOwner(userIdRef.current);
      }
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
