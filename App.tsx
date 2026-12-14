import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Note, Folder, TextBlock, CanvasTextBlock } from './types';
import { useNoteTaker } from './hooks/useNoteTaker';
import Sidebar from './components/Sidebar';
import NoteStream from './components/NoteStream';
import NoteEditor from './components/NoteEditor';
import ErrorBoundary from './components/ErrorBoundary';
import { supabase, supabaseInitError, setRealtimeAuthIfFresh, passwordSetupSession } from './supabaseClient';
import { Session } from '@supabase/supabase-js';
import Auth from './components/Auth';
import MfaChallenge from './components/MfaChallenge';
import SecurityModal from './components/SecurityModal';
import PasswordForm from './components/PasswordForm';
import Logo from './components/Logo';
import { useTheme } from './hooks/useTheme';
import { ThemeStudioProvider, useThemeStudio } from './hooks/useThemeStudio';
import ThemeBackdrop from './components/ThemeBackdrop';
import ThemeStudioSheet from './components/theme-studio/ThemeStudioSheet';
import { useViewMode } from './hooks/useViewMode';
import { FOLDER_COLOR_VALUES } from './constants';
import { useNoteColorLabels } from './hooks/useNoteColorLabels';

interface Toast {
  id: number;
  message: string;
  type: 'error' | 'success' | 'info';
}

let toastId = 0;

const ToastContainer: React.FC<{ toasts: Toast[]; onDismiss: (id: number) => void }> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] md:bottom-5 left-4 right-4 md:left-auto md:right-5 z-[100] flex flex-col gap-2 md:max-w-sm">
      {toasts.map(toast => (
        <div
          key={toast.id}
          className={`px-4 py-3 rounded-2xl shadow-xl text-sm font-semibold animate-slide-in-right flex items-center gap-3 border ${
            toast.type === 'error' ? 'bg-coral text-white border-white/15' :
            toast.type === 'success' ? 'bg-[#1F8A5B] text-white border-white/15' :
            'bg-charcoal text-paper-sheet dark:bg-charcoal-dark dark:text-text-dark border-white/10'
          }`}
        >
          <span className="flex-1">{toast.message}</span>
          <button onClick={() => onDismiss(toast.id)} className="opacity-75 hover:opacity-100 transition-opacity text-lg leading-none cursor-pointer" aria-label="Dismiss notification">&times;</button>
        </div>
      ))}
    </div>
  );
};

export interface NoteWithFolder extends Note {
  folderId: string;
  folderName: string;
  folderColorIndex?: number;
}

const getPlainText = (html: string | undefined): string => {
    if (!html) return '';
    try {
        return html
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;|&#160;/gi, ' ')
            .replace(/&amp;/gi, '&')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;|&#x27;|&apos;/gi, "'");
    } catch (e) {
        console.error("Error parsing HTML for plain text", e);
        return '';
    }
};

const ActiveThemeBackdrop: React.FC = () => {
  const { resolved, config } = useThemeStudio();
  return (
    <ThemeBackdrop
      background={resolved.background}
      mode={resolved.mode}
      animationsEnabled={config.animationsEnabled}
    />
  );
};

interface MfaGateState {
  status: 'checking' | 'clear' | 'required' | 'error';
  accessToken: string | null;
  sessionId: string | null;
  aal: string | null;
  mfaEnabled: boolean;
}

function readJwtClaims(token: string | null | undefined): { sessionId: string | null; aal: string | null } {
  if (!token) return { sessionId: null, aal: null };
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return { sessionId: null, aal: null };
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const parsed = JSON.parse(atob(padded)) as { session_id?: unknown; aal?: unknown };
    return {
      sessionId: typeof parsed.session_id === 'string' ? parsed.session_id : null,
      aal: typeof parsed.aal === 'string' ? parsed.aal : null,
    };
  } catch {
    return { sessionId: null, aal: null };
  }
}

const App: React.FC = () => {
  const [session, setSession] = useState<Session | null>(null);
  const [setupSession, setSetupSession] = useState(passwordSetupSession);
  const [authLoading, setAuthLoading] = useState(true);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [mfaGate, setMfaGate] = useState<MfaGateState>({
    status: 'checking',
    accessToken: null,
    sessionId: null,
    aal: null,
    mfaEnabled: false,
  });
  const [recoveredFromMfa, setRecoveredFromMfa] = useState(false);
  const mfaCheckSeqRef = useRef(0);
  const sessionRef = useRef<Session | null>(null);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const addToast = useCallback((message: string, type: Toast['type'] = 'error') => {
    const id = ++toastId;
    setToasts(prev => {
      const deduped = prev.filter(t => t.message !== message);
      return [...deduped.slice(-1), { id, message, type }];
    });
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 4500);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const setRecoveredState = useCallback((userId: string | null, value: boolean) => {
    setRecoveredFromMfa(value);
    if (!userId) return;
    try {
      const key = `nota_mfa_recovered_${userId}`;
      if (value) sessionStorage.setItem(key, '1');
      else sessionStorage.removeItem(key);
    } catch {}
  }, []);

  const checkMfaAssurance = useCallback(async (activeSession: Session | null) => {
    const checkSeq = ++mfaCheckSeqRef.current;

    if (!activeSession) {
      setMfaGate({ status: 'clear', accessToken: null, sessionId: null, aal: null, mfaEnabled: false });
      setRecoveredFromMfa(false);
      return;
    }

    const token = activeSession.access_token;
    const claims = readJwtClaims(token);
    setRealtimeAuthIfFresh(token);

    try {
      // Check BOTH current JWT AAL AND live GoTrue factors (never trust stale cached factors).
      const [aalResult, factorsResult] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
      ]);

      // Discard stale responses if another session/check superseded this one.
      if (checkSeq !== mfaCheckSeqRef.current || sessionRef.current?.access_token !== token) {
        return;
      }

      if (aalResult.error || !aalResult.data || factorsResult.error) {
        setMfaGate({ status: 'error', accessToken: token, sessionId: claims.sessionId, aal: claims.aal, mfaEnabled: false });
        return;
      }

      const liveVerifiedFactors = (factorsResult.data?.all || []).filter(f => f.status === 'verified');
      const hasLiveMfa = liveVerifiedFactors.length > 0 || aalResult.data.nextLevel === 'aal2';
      const needsMfa = hasLiveMfa && aalResult.data.currentLevel !== 'aal2';

      if (hasLiveMfa) {
        setRecoveredState(activeSession.user.id, false);
      } else {
        try {
          const remembered = sessionStorage.getItem(`nota_mfa_recovered_${activeSession.user.id}`) === '1';
          if (remembered) setRecoveredFromMfa(true);
        } catch {}
      }

      setMfaGate({
        status: needsMfa ? 'required' : 'clear',
        accessToken: token,
        sessionId: claims.sessionId,
        aal: aalResult.data.currentLevel || claims.aal,
        mfaEnabled: hasLiveMfa,
      });
    } catch {
      if (checkSeq !== mfaCheckSeqRef.current || sessionRef.current?.access_token !== token) {
        return;
      }
      setMfaGate({ status: 'error', accessToken: token, sessionId: claims.sessionId, aal: claims.aal, mfaEnabled: false });
    }
  }, [setRecoveredState]);

  useEffect(() => {
    if (supabaseInitError) {
      console.error('Supabase initialization failed:', supabaseInitError);
      setNetworkError('Could not initialize the database client. Please verify your Supabase configuration and try again.');
      setAuthLoading(false);
      return;
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session && new URLSearchParams(location.hash.slice(1)).get('error_code') === 'otp_expired') {
        history.replaceState(history.state, '', location.pathname + location.search);
        addToast('This link has expired or was already used. Ask for a fresh link or sign in.');
      }
      if (session?.access_token) {
        setRealtimeAuthIfFresh(session.access_token);
      }
      setSession(session);
      setAuthLoading(false);
    }).catch(error => {
      const errorMessage = error && typeof error === 'object' && 'message' in error
        ? (error as { message: string }).message
        : String(error);

      console.error('Failed to connect to Supabase:', errorMessage);
      console.error('Full connection error details:', error);
      
      setNetworkError('Could not connect to the database. This might be a temporary issue. Please check your internet connection and try refreshing the page.');
      setAuthLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.access_token) {
        setRealtimeAuthIfFresh(session.access_token);
      }
      setSession(session);
      if (session) setNetworkError(null);
    });

    return () => subscription.unsubscribe();
  }, [addToast]);

  useEffect(() => {
    if (authLoading) return;
    void checkMfaAssurance(session);
  }, [authLoading, session, checkMfaAssurance]);

  // Revalidate live MFA status whenever the tab returns to foreground (e.g. if 2FA was turned on from another device).
  useEffect(() => {
    if (authLoading || !session) return;
    const revalidate = () => {
      if (document.visibilityState === 'visible' && sessionRef.current && navigator.onLine !== false) {
        void checkMfaAssurance(sessionRef.current);
      }
    };
    document.addEventListener('visibilitychange', revalidate);
    window.addEventListener('focus', revalidate);
    window.addEventListener('online', revalidate);
    window.addEventListener('pageshow', revalidate);
    return () => {
      document.removeEventListener('visibilitychange', revalidate);
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('online', revalidate);
      window.removeEventListener('pageshow', revalidate);
    };
  }, [authLoading, session, checkMfaAssurance]);

  const handleMfaVerified = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    const nextSession = data.session || session;
    if (nextSession?.access_token) {
      setRealtimeAuthIfFresh(nextSession.access_token);
    }
    setSession(nextSession);
    await checkMfaAssurance(nextSession);
  }, [session, checkMfaAssurance]);

  const handleMfaRecovered = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    const nextSession = data.session || session;
    if (nextSession?.access_token) {
      setRealtimeAuthIfFresh(nextSession.access_token);
    }
    setSession(nextSession);
    setRecoveredState(nextSession?.user?.id ?? null, true);
    await checkMfaAssurance(nextSession);
  }, [session, checkMfaAssurance, setRecoveredState]);

  const handleMfaChanged = useCallback((enabled: boolean) => {
    setMfaGate(prev => ({ ...prev, mfaEnabled: enabled }));
    if (enabled) {
      setRecoveredState(sessionRef.current?.user?.id ?? null, false);
    }
  }, [setRecoveredState]);

  const currentClaims = readJwtClaims(session?.access_token);
  // Allow seamless UI continuity ONLY across in-place non-downgrading refreshes of the exact same verified session_id
  // (e.g. aal1->aal2 during 2FA enrollment or routine aal2->aal2 token refresh). Any different session or AAL downgrade
  // immediately blocks behind the security gate until live verification completes for that exact token.
  const canContinuouslyKeepClear =
    Boolean(session)
    && mfaGate.status === 'clear'
    && Boolean(mfaGate.sessionId)
    && mfaGate.sessionId === currentClaims.sessionId
    && !(mfaGate.aal === 'aal2' && currentClaims.aal !== 'aal2');

  let content: React.ReactNode = null;

  if (authLoading) {
    content = (
      <div className="flex flex-col items-center justify-center h-[100dvh] w-full nota-ambient-bg gap-3">
        <div className="animate-pulse-slow"><Logo size="lg" /></div>
        <div className="text-sm font-medium text-charcoal/60 dark:text-text-dark/60">Opening your desk…</div>
      </div>
    );
  } else if (networkError && !session) {
    content = (
      <div className="flex items-center justify-center h-[100dvh] w-full px-4 nota-ambient-bg">
        <div className="max-w-md p-8 nota-sheet-surface rounded-3xl text-center">
            <h1 className="font-display text-2xl font-bold text-coral mb-3">Connection Error</h1>
            <p className="text-sm text-charcoal/75 dark:text-text-dark/75 leading-relaxed">{networkError}</p>
            <button onClick={() => window.location.reload()} className="mt-6 nota-keycap-primary min-h-[46px] px-6 py-2.5 font-semibold rounded-xl cursor-pointer">
                Refresh Page
            </button>
        </div>
      </div>
    );
  } else if (!session) {
    content = <Auth />;
  } else if ((mfaGate.accessToken !== session.access_token && !canContinuouslyKeepClear) || mfaGate.status === 'checking') {
    content = (
      <div className="flex flex-col items-center justify-center h-[100dvh] w-full nota-ambient-bg text-center">
        <div className="animate-pulse-slow"><Logo size="lg" /></div>
        <p className="text-sm font-medium text-charcoal/65 dark:text-text-dark/65 mt-3">Checking account security…</p>
      </div>
    );
  } else if (mfaGate.status === 'required') {
    content = (
      <MfaChallenge
        userEmail={session.user.email}
        onVerified={handleMfaVerified}
        onRecovered={handleMfaRecovered}
      />
    );
  } else if (mfaGate.status === 'error') {
    content = (
      <div className="flex items-center justify-center h-[100dvh] w-full px-4 nota-ambient-bg">
        <div className="max-w-sm w-full p-7 nota-sheet-surface rounded-3xl text-center space-y-4">
          <h1 className="font-display text-xl font-bold text-coral">Could not verify 2FA status</h1>
          <p className="text-sm text-charcoal/75 dark:text-text-dark/75 leading-relaxed">
            For your security, Nota blocked access until two-factor status can be confirmed.
          </p>
          <div className="flex flex-col gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => void checkMfaAssurance(session)}
              className="w-full min-h-[46px] px-4 py-2.5 nota-keycap-primary font-semibold rounded-xl cursor-pointer"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => void supabase.auth.signOut()}
              className="w-full min-h-[44px] px-4 py-2 text-sm font-semibold text-charcoal/70 dark:text-text-dark/70 hover:bg-charcoal/6 dark:hover:bg-white/6 rounded-xl transition-colors cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  } else if (setupSession && setupSession === currentClaims.sessionId) {
    content = (
      <main className="flex items-center justify-center min-h-[100dvh] px-4 py-8 nota-ambient-bg">
        <div className="w-full max-w-sm p-7 sm:p-8 space-y-6 nota-sheet-surface rounded-3xl animate-pop-in">
          <div className="text-center">
            <Logo size="lg" />
            <h1 className="mt-5 font-display text-2xl font-bold tracking-tight">Set your password</h1>
            <p className="mt-2 text-sm text-charcoal/70 dark:text-text-dark/70 break-words">
              Use it next time you sign in as {session.user.email}.
            </p>
          </div>
          <PasswordForm email={session.user.email} submitLabel="Save and open notebook" onSaved={() => {
            try { sessionStorage.removeItem('nota_password_setup'); } catch {}
            setSetupSession(null);
            addToast('Password saved. Your notebook is ready.', 'success');
          }} />
          <button type="button" onClick={() => void supabase.auth.signOut({ scope: 'local' })}
            className="block mx-auto text-sm font-semibold text-charcoal/70 dark:text-text-dark/70 hover:underline cursor-pointer">
            Sign out
          </button>
        </div>
      </main>
    );
  } else {
    content = (
      <NotaApp
        session={session}
        onToast={addToast}
        mfaEnabled={mfaGate.mfaEnabled}
        recoveredFromMfa={recoveredFromMfa}
        onDismissRecoveredBanner={() => setRecoveredState(session.user.id, false)}
        onMfaChanged={handleMfaChanged}
      />
    );
  }

  const canSyncThemeCloud = Boolean(session) && mfaGate.status === 'clear';

  return (
    <ThemeStudioProvider userId={session?.user?.id ?? null} canSyncCloud={canSyncThemeCloud}>
      <ActiveThemeBackdrop />
      <div data-nota-app-shell="true" className="relative z-10 min-h-[100dvh]">
        {content}
      </div>
      {session && mfaGate.status === 'clear' && <ThemeStudioSheet />}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </ThemeStudioProvider>
  );
};

const EditorErrorFallback: React.FC<{
  title: string;
  onBack: () => void;
  onRetry: () => void;
}> = ({ title, onBack, onRetry }) => {
  const backBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    backBtnRef.current?.focus();
  }, []);

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="flex items-center justify-center h-[100dvh] w-full nota-ambient-bg px-6"
    >
      <div className="max-w-md w-full nota-sheet-surface rounded-3xl p-8 space-y-4 text-center">
        <h1 className="font-display text-2xl font-bold text-red-700 dark:text-red-300">Couldn&apos;t display this note</h1>
        <p className="text-sm text-charcoal/80 dark:text-text-dark/80 leading-relaxed">
          Something went wrong while opening &ldquo;{title || 'Untitled Note'}&rdquo;. Your other notes are safe.
        </p>
        <div className="flex gap-3 pt-2">
          <button
            ref={backBtnRef}
            type="button"
            onClick={onBack}
            className="flex-1 nota-keycap-secondary min-h-[46px] px-4 py-2.5 font-semibold rounded-xl cursor-pointer"
          >
            Back to Notes
          </button>
          <button
            type="button"
            onClick={onRetry}
            className="flex-1 nota-keycap-primary min-h-[46px] px-4 py-2.5 font-semibold rounded-xl cursor-pointer"
          >
            Try Again
          </button>
        </div>
      </div>
    </div>
  );
};

interface NotaAppProps {
  session: Session;
  onToast: (message: string, type?: Toast['type']) => void;
  mfaEnabled: boolean;
  recoveredFromMfa: boolean;
  onDismissRecoveredBanner: () => void;
  onMfaChanged: (enabled: boolean) => void;
}

const NotaApp: React.FC<NotaAppProps> = ({
  session,
  onToast,
  mfaEnabled,
  recoveredFromMfa,
  onDismissRecoveredBanner,
  onMfaChanged,
}) => {
  const { folders, loading, error: noteTakerError, addFolder, deleteFolder, updateFolder, reorderFolders, addNote, deleteNote, updateNote, togglePinNote, moveNote } = useNoteTaker(session);
  const [theme, toggleTheme] = useTheme();
  const { resolved: activeTheme, openStudio } = useThemeStudio();
  const [viewMode, toggleViewMode] = useViewMode();
  const [showNoteColorLabels, toggleShowNoteColorLabels] = useNoteColorLabels();
  const [isSecurityOpen, setIsSecurityOpen] = useState(false);
  
  const [activeFolderId, setActiveFolderId] = useState<string>('all');
  const [activeNote, setActiveNote] = useState<NoteWithFolder | null>(null);
  const [justCreatedNoteId, setJustCreatedNoteId] = useState<string | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchQuery(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const initialUrlChecked = useRef(false);
  const initialActionChecked = useRef(false);
  const leaveEditorRef = useRef<(() => Promise<void>) | null>(null);
  const streamEdgeSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const [loadingMessageIndex, setLoadingMessageIndex] = useState(0);

  const LOADING_MESSAGES = [
    "Loading your notes...",
    "Waking up the database...",
    "Organizing your thoughts...",
    "Fetching your latest edits...",
    "This can take a moment if the server was sleeping.",
    "Almost there...",
  ];

  useEffect(() => {
    let interval: number;
    if (loading) {
      interval = window.setInterval(() => {
        setLoadingMessageIndex(prevIndex => (prevIndex + 1) % LOADING_MESSAGES.length);
      }, 3000);
    }
    return () => {
      if (interval) {
        window.clearInterval(interval);
      }
    };
  }, [loading]);

  const allNotes: NoteWithFolder[] = useMemo(() => {
    return folders
      .flatMap((f, folderIndex) =>
        f.notes.map((n) => ({
          ...n,
          folderId: f.id,
          folderName: f.name,
          folderColorIndex: f.color_index ?? folderIndex % FOLDER_COLOR_VALUES.length,
        }))
      )
      .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
  }, [folders]);

  const searchTextMap = useMemo(() => {
    const map = new Map<string, string>();
    allNotes.forEach(note => {
      const blocks = Array.isArray(note.content) ? note.content : [];
      const textContent = blocks
        .filter(block => block && (block.type === 'text' || block.type === 'canvas-text'))
        .map(textBlock => {
          if (textBlock.type === 'text') {
            return getPlainText((textBlock as TextBlock).content);
          } else if (textBlock.type === 'canvas-text') {
            return getPlainText((textBlock as CanvasTextBlock).content);
          }
          return '';
        })
        .join(' ');
      map.set(note.id, ((note.title || '') + ' ' + textContent).toLowerCase());
    });
    return map;
  }, [allNotes]);

  useEffect(() => {
    if (!loading && allNotes.length > 0 && !initialUrlChecked.current) {
        const params = new URLSearchParams(window.location.search);
        if (params.get('action') === 'new') {
            initialUrlChecked.current = true;
            return;
        }
        const hash = window.location.hash;
        const noteIdMatch = hash.match(/^#\/note\/(.+)$/);
        if (noteIdMatch) {
            const noteId = noteIdMatch[1];
            const noteToOpen = allNotes.find(n => n.id === noteId);
            if (noteToOpen) {
                setActiveNote(noteToOpen);
            }
        }
        initialUrlChecked.current = true;
    }
  }, [loading, allNotes]);

  useEffect(() => {
    setActiveNote(currentActiveNote => {
      if (!currentActiveNote) return null;
      const updatedNoteInList = allNotes.find(n => n.id === currentActiveNote.id);
      if (!updatedNoteInList) {
          return null; // Note was deleted
      }
      const nextLen = Array.isArray(updatedNoteInList.content) ? updatedNoteInList.content.length : 0;
      const prevLen = Array.isArray(currentActiveNote.content) ? currentActiveNote.content.length : 0;
      if (
        updatedNoteInList.id !== currentActiveNote.id ||
        updatedNoteInList.updated_at !== currentActiveNote.updated_at ||
        updatedNoteInList.title !== currentActiveNote.title ||
        updatedNoteInList.is_pinned !== currentActiveNote.is_pinned ||
        updatedNoteInList.paper_style !== currentActiveNote.paper_style ||
        updatedNoteInList.paper_color !== currentActiveNote.paper_color ||
        updatedNoteInList.font_size !== currentActiveNote.font_size ||
        nextLen !== prevLen ||
        updatedNoteInList.folderId !== currentActiveNote.folderId ||
        updatedNoteInList.folder_id !== currentActiveNote.folder_id ||
        updatedNoteInList.folderName !== currentActiveNote.folderName
      ) {
        return updatedNoteInList;
      }
      return currentActiveNote;
    });
  }, [allNotes]);


  const filteredNotes = useMemo(() => {
    let notesToFilter: NoteWithFolder[];

    if (activeFolderId === 'all') {
      notesToFilter = allNotes;
    } else {
      const folder = folders.find(f => f.id === activeFolderId);
      notesToFilter = folder ? folder.notes.map(n => {
        const folderIndex = folders.findIndex(fo => fo.id === folder.id);
        const nonNegativeFolderIndex = folderIndex < 0 ? 0 : folderIndex;
        return {
          ...n,
          folderId: folder.id,
          folderName: folder.name,
          folderColorIndex: folder.color_index ?? (nonNegativeFolderIndex % FOLDER_COLOR_VALUES.length)
        };
      }) : [];
    }

    if (!debouncedSearchQuery.trim()) {
      return notesToFilter;
    }

    const lowerCaseQuery = debouncedSearchQuery.toLowerCase();

    return notesToFilter.filter(note => {
      const searchText = searchTextMap.get(note.id) || '';
      return searchText.includes(lowerCaseQuery);
    });
  }, [allNotes, activeFolderId, folders, debouncedSearchQuery, searchTextMap]);

  const handleSelectNote = useCallback((note: NoteWithFolder) => {
    setJustCreatedNoteId(null);
    setActiveNote(note);
    window.location.hash = `#/note/${note.id}`;
  }, []);

  const handleAddNote = useCallback(async (): Promise<boolean> => {
    let targetFolderId = activeFolderId;
    if (activeFolderId === 'all') {
        const quickNotesFolder = folders.find(f => f.name === 'Quick Notes');
        targetFolderId = quickNotesFolder ? quickNotesFolder.id : (folders[0]?.id || null);
    }

    if (!targetFolderId) {
        onToast("Couldn't find a folder for your new note. Try creating a folder first.", 'error');
        return false;
    }

    const result = await addNote(targetFolderId);
    if (!result) {
        onToast("Couldn't create a new note right now. Please check your connection and try again.", 'error');
        return false;
    }

    const folder = folders.find(f => f.id === result.folderId);
    const folderIndex = folders.findIndex(f => f.id === result.folderId);
    const nonNegativeFolderIndex = folderIndex < 0 ? 0 : folderIndex;
    const newNoteWithFolder: NoteWithFolder = {
        ...result.note,
        folderId: result.folderId,
        folderName: folder?.name ?? 'Notes',
        folderColorIndex: folder?.color_index ?? (nonNegativeFolderIndex % FOLDER_COLOR_VALUES.length)
    };
    setJustCreatedNoteId(newNoteWithFolder.id);
    setActiveNote(newNoteWithFolder);

    // Consume any pending ?action=new query param so refreshing never duplicates notes,
    // and push a clean stream entry before the note URL so Android/browser Back returns to the list.
    const params = new URLSearchParams(window.location.search);
    if (params.has('action')) {
        params.delete('action');
        const nextSearch = params.toString();
        const streamUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`;
        window.history.replaceState(null, '', streamUrl);
        window.history.pushState(null, '', `${streamUrl}#/note/${newNoteWithFolder.id}`);
    } else {
        window.location.hash = `#/note/${newNoteWithFolder.id}`;
    }
    return true;
  }, [activeFolderId, folders, addNote, onToast]);

  // Sync browser/Android hardware Back navigation with activeNote
  useEffect(() => {
    const syncFromHash = () => {
      const hash = window.location.hash;
      const match = hash.match(/^#\/note\/(.+)$/);
      if (!match) {
        if (leaveEditorRef.current) {
          void leaveEditorRef.current();
          return;
        }
        setJustCreatedNoteId(null);
        setActiveNote(null);
        return;
      }
      const target = allNotes.find(n => n.id === match[1]);
      if (target) {
        setActiveNote(prev => (prev?.id === target.id ? prev : target));
      }
    };
    window.addEventListener('hashchange', syncFromHash);
    window.addEventListener('popstate', syncFromHash);
    return () => {
      window.removeEventListener('hashchange', syncFromHash);
      window.removeEventListener('popstate', syncFromHash);
    };
  }, [allNotes]);

  // Fast cold-open capture via PWA home-screen shortcut (/?action=new)
  useEffect(() => {
    if (loading || folders.length === 0 || initialActionChecked.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('action') === 'new') {
      initialActionChecked.current = true;
      initialUrlChecked.current = true;
      void handleAddNote();
    } else {
      initialActionChecked.current = true;
    }
  }, [loading, folders.length, handleAddNote]);

  const handleStreamTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (isSidebarOpen || e.touches.length !== 1) {
      streamEdgeSwipeRef.current = null;
      return;
    }
    const touch = e.touches[0];
    if (touch.clientX <= 32) {
      streamEdgeSwipeRef.current = { x: touch.clientX, y: touch.clientY };
    } else {
      streamEdgeSwipeRef.current = null;
    }
  };

  const handleStreamTouchEnd = (e: React.TouchEvent<HTMLElement>) => {
    const start = streamEdgeSwipeRef.current;
    streamEdgeSwipeRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (dx > 52 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      setIsSidebarOpen(true);
    }
  };

  const handleDeleteNote = (noteId: string, folderId: string) => {
    deleteNote(folderId, noteId);
  };

  const handleUpdateNote = useCallback((updatedNote: Note) => {
    return updateNote(updatedNote.folder_id, updatedNote);
  }, [updateNote]);
  
  const handleTogglePin = useCallback((noteId: string, folderId: string) => {
    togglePinNote(folderId, noteId);
  }, [togglePinNote]);

  const handleBackFromEditor = useCallback(() => {
    leaveEditorRef.current = null;
    setJustCreatedNoteId(null);
    setActiveNote(null);
    if (window.location.hash) window.location.hash = '';
  }, []);

  const registerBackHandler = useCallback((fn: (() => Promise<void>) | null) => {
    leaveEditorRef.current = fn;
  }, []);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-[100dvh] w-full nota-ambient-bg text-center">
          <div className="animate-pulse-slow">
              <Logo size="lg" />
          </div>
          <p className="text-base font-medium font-sans text-charcoal/70 dark:text-text-dark/70 mt-4 px-4 transition-opacity duration-500">
              {LOADING_MESSAGES[loadingMessageIndex]}
          </p>
      </div>
    );
  }

  if (noteTakerError) {
     return (
      <div className="flex items-center justify-center h-[100dvh] w-full px-4 nota-ambient-bg">
        <div className="max-w-md p-8 nota-sheet-surface rounded-3xl text-center">
            <h1 className="font-display text-2xl font-bold text-coral mb-3">Error Loading Notes</h1>
            <p className="text-sm text-charcoal/75 dark:text-text-dark/75">{noteTakerError}</p>
            <p className="text-xs text-charcoal/55 dark:text-text-dark/55 mt-3">Please try to refresh the page. If the problem persists, the service may be temporarily unavailable.</p>

            <button onClick={() => window.location.reload()} className="mt-6 nota-keycap-primary min-h-[46px] px-6 py-2.5 font-semibold rounded-xl cursor-pointer">
                Refresh Page
            </button>
        </div>
      </div>
    );
  }

  const activeFolderName = activeFolderId === 'all' ? 'All Notes' : folders.find(f => f.id === activeFolderId)?.name || 'Notes';

  const currentFolder = folders.find(f => f.id === activeNote?.folderId);
  const noteEditorFolderName = currentFolder ? currentFolder.name : (folders.length > 0 ? folders[0].name : 'Notes');
  
  return (
    <div className="h-[100dvh] w-full font-body text-charcoal dark:text-text-dark nota-desk-surface flex overflow-hidden">
      {activeNote && activeNote.id ? (
        <ErrorBoundary
          resetKey={activeNote.id}
          fallback={({ reset }) => (
            <EditorErrorFallback
              title={activeNote.title}
              onBack={handleBackFromEditor}
              onRetry={reset}
            />
          )}
        >
          <NoteEditor
              key={activeNote.id}
              note={activeNote}
              folderName={noteEditorFolderName}
              autoFocusOnMount={activeNote.id === justCreatedNoteId}
              onBack={handleBackFromEditor}
              onRegisterBack={registerBackHandler}
              onUpdateNote={handleUpdateNote}
              onOpenThemeStudio={openStudio}
          />
        </ErrorBoundary>
      ) : (
        <>
            <Sidebar 
                folders={folders}
                activeFolderId={activeFolderId}
                onSelectFolder={(folderId) => {
                    setActiveFolderId(folderId);
                    setIsSidebarOpen(false);
                }}
                onAddFolder={async (name) => {
                    const message = await addFolder(name);
                    if (message) onToast(message);
                }}
                onDeleteFolder={deleteFolder}
                onUpdateFolder={async (folderId, updates) => {
                    const message = await updateFolder(folderId, updates);
                    if (message) onToast(message);
                }}
                onReorderFolders={reorderFolders}
                isOpen={isSidebarOpen}
                onClose={() => setIsSidebarOpen(false)}
                userEmail={session.user.email}
                theme={theme}
                onToggleTheme={toggleTheme}
                activeLookName={activeTheme.look.name}
                onOpenThemeStudio={() => {
                    setIsSidebarOpen(false);
                    openStudio();
                }}
                showNoteColorLabels={showNoteColorLabels}
                onToggleNoteColorLabels={toggleShowNoteColorLabels}
                onMoveNote={moveNote}
                onToast={onToast}
                mfaEnabled={mfaEnabled}
                onOpenSecurity={() => {
                    setIsSidebarOpen(false);
                    setIsSecurityOpen(true);
                }}
            />
            <main
                onTouchStart={handleStreamTouchStart}
                onTouchEnd={handleStreamTouchEnd}
                onTouchCancel={() => { streamEdgeSwipeRef.current = null; }}
                className="flex-1 h-[100dvh] overflow-y-auto overflow-x-hidden overscroll-contain"
                style={{ WebkitOverflowScrolling: 'touch' }}
            >
                {recoveredFromMfa && (
                    <div
                        className="mx-4 mt-3 md:mx-8 md:mt-5 px-4 py-3 rounded-2xl bg-amber-500/12 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2.5"
                        role="status"
                    >
                        <p className="text-xs sm:text-sm font-medium text-amber-900 dark:text-amber-200 flex-1 min-w-[12rem]">
                            Signed in with a recovery code. Your previous authenticator and its recovery codes were cleared, and other sessions were signed out. Set up a new authenticator app now.
                        </p>
                        <div className="flex items-center gap-2 shrink-0">
                            <button
                                type="button"
                                onClick={() => setIsSecurityOpen(true)}
                                className="min-h-[44px] px-4 rounded-xl bg-[#B45309] hover:bg-[#92400E] text-white text-xs font-semibold transition-colors"
                            >
                                Set Up 2FA
                            </button>
                            <button
                                type="button"
                                onClick={onDismissRecoveredBanner}
                                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-amber-900/75 dark:text-amber-200/75 hover:bg-amber-500/15 text-lg"
                                aria-label="Dismiss notice"
                            >
                                &times;
                            </button>
                        </div>
                    </div>
                )}
                <NoteStream
                    title={activeFolderName}
                    showFolderPills={activeFolderId === 'all'}
                    folders={folders}
                    activeFolderId={activeFolderId}
                    onSelectFolder={(folderId) => {
                        setActiveFolderId(folderId);
                        setIsSidebarOpen(false);
                    }}
                    notes={filteredNotes}
                    onSelectNote={handleSelectNote}
                    onAddNote={handleAddNote}
                    onDeleteNote={handleDeleteNote}
                    onTogglePin={handleTogglePin}
                    onMenuClick={() => setIsSidebarOpen(true)}
                    viewMode={viewMode}
                    onToggleViewMode={toggleViewMode}
                    theme={theme}
                    onToggleTheme={toggleTheme}
                    activeLookName={activeTheme.look.name}
                    onOpenThemeStudio={openStudio}
                    showNoteColorLabels={showNoteColorLabels}
                    searchQuery={searchQuery}
                    onSearchChange={setSearchQuery}
                />
            </main>
        </>
      )}
      <SecurityModal
        isOpen={isSecurityOpen}
        onClose={() => setIsSecurityOpen(false)}
        userEmail={session.user.email}
        onMfaChanged={onMfaChanged}
        onToast={onToast}
      />
    </div>
  );
};

export default App;
