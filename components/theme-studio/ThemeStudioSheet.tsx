import React, { useEffect, useRef, useState } from 'react';
import { LOOKS } from '../../themes/looks';
import { useThemeStudio } from '../../hooks/useThemeStudio';
import { ICONS } from '../../constants';
import LookMiniCard from './LookMiniCard';
import FontsTab from './FontsTab';
import BackgroundsTab from './BackgroundsTab';
import TuneTab from './TuneTab';

type StudioTab = 'looks' | 'fonts' | 'backdrops' | 'tune';

const TABS: Array<{ id: StudioTab; label: string }> = [
  { id: 'looks', label: 'Looks' },
  { id: 'fonts', label: 'Fonts' },
  { id: 'backdrops', label: 'Backdrops' },
  { id: 'tune', label: 'Tune' },
];

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const ThemeStudioSheet: React.FC = () => {
  const {
    resolved,
    config,
    mode,
    syncStatus,
    canUndo,
    isStudioOpen,
    motionPauseReason,
    closeStudio,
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
  } = useThemeStudio();

  const [activeTab, setActiveTab] = useState<StudioTab>('looks');
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [diceSpinning, setDiceSpinning] = useState(false);
  const [shuffleNotice, setShuffleNotice] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const diceTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  useEffect(() => {
    if (!isStudioOpen) {
      setMobileExpanded(false);
      setShuffleNotice(null);
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const appShell = document.querySelector<HTMLElement>('[data-nota-app-shell="true"]');
    if (appShell) {
      appShell.inert = true;
    }

    const rafId = window.requestAnimationFrame(() => {
      const firstFocusable = panelRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (firstFocusable || panelRef.current)?.focus();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeStudio();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;

      const focusables = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => el.offsetParent !== null);

      if (focusables.length === 0) {
        e.preventDefault();
        panelRef.current.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey) {
        if (!active || active === first || !panelRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !panelRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown);
      if (appShell) {
        appShell.inert = false;
      }
      const returnTarget = previousFocusRef.current;
      previousFocusRef.current = null;
      if (returnTarget && returnTarget.isConnected && returnTarget.offsetParent !== null) {
        returnTarget.focus();
      }
    };
  }, [isStudioOpen, closeStudio]);

  useEffect(() => {
    return () => {
      if (diceTimerRef.current !== null) window.clearTimeout(diceTimerRef.current);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  if (!isStudioOpen) return null;

  const clearShuffleNotice = () => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setShuffleNotice(null);
  };

  const handleShuffle = () => {
    const picked = shuffleLook();
    setDiceSpinning(false);
    requestAnimationFrame(() => {
      setDiceSpinning(true);
      if (diceTimerRef.current !== null) window.clearTimeout(diceTimerRef.current);
      diceTimerRef.current = window.setTimeout(() => setDiceSpinning(false), 460);
    });
    const desc = picked.isCustomized
      ? `${picked.look.name} + ${picked.titleFont.name}`
      : picked.look.name;
    setShuffleNotice(desc);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setShuffleNotice(null), 2600);
  };

  const lookDefaultAccent =
    mode === 'dark' ? resolved.look.dark.accent : resolved.look.light.accent;

  return (
    <>
      {/* Subtle tap-outside backdrop: keeps top of mobile screen & all of desktop visible for live preview */}
      <div
        className="fixed inset-0 z-40 bg-black/12 md:bg-transparent animate-fade-in"
        onClick={closeStudio}
        aria-hidden="true"
      />

      <aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Theme Studio"
        data-theme-studio="true"
        className={`fixed z-50 nota-sheet-surface flex flex-col overflow-hidden transition-[height] duration-200 ease-out focus:outline-none
          inset-x-0 bottom-0 rounded-t-3xl ${mobileExpanded ? 'h-[86dvh]' : 'h-[60dvh]'}
          md:inset-x-auto md:top-3 md:right-3 md:bottom-3 md:h-auto md:w-[408px] md:max-w-[calc(100vw-1.5rem)] md:rounded-3xl
          animate-slide-in-up md:animate-slide-in-right`}
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {/* Mobile grabber & height toggle (peek vs tall) */}
        <div className="md:hidden flex items-center justify-center pt-2 pb-1 shrink-0">
          <button
            type="button"
            onClick={() => setMobileExpanded((v) => !v)}
            className="px-6 py-1 flex items-center justify-center rounded-full cursor-pointer"
            aria-label={mobileExpanded ? 'Show more live preview' : 'Expand theme picker'}
          >
            <span className="w-11 h-1.5 rounded-full bg-charcoal/25 dark:bg-text-dark/25" />
          </button>
        </div>

        {/* Studio Header */}
        <div className="px-4 pt-1.5 md:pt-4 pb-3 border-b border-charcoal/10 dark:border-white/10 shrink-0 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="font-display text-lg font-bold text-charcoal dark:text-text-dark leading-tight truncate">
                Theme Studio
              </h2>
              <p className="text-xs text-charcoal/65 dark:text-text-dark/65 truncate mt-0.5">
                {shuffleNotice
                  ? `Shuffled: ${shuffleNotice}`
                  : `${resolved.look.name}${resolved.isCustomized ? ' · Tweaked' : ''}`}
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {canUndo && (
                <button
                  type="button"
                  onClick={() => {
                    clearShuffleNotice();
                    undoChange();
                  }}
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl nota-keycap-secondary cursor-pointer"
                  aria-label="Undo last theme change"
                  title="Undo"
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
                  </svg>
                </button>
              )}

              <button
                type="button"
                onClick={handleShuffle}
                data-theme-shuffle="true"
                className="min-h-[38px] px-3 rounded-xl nota-keycap-primary inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                aria-label="Shuffle a surprise look"
                title="Surprise me"
              >
                <svg
                  className={`h-4 w-4 shrink-0 ${diceSpinning ? 'animate-dice-spin' : ''}`}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
                  <circle cx="8.5" cy="8.5" r="1.15" fill="currentColor" stroke="none" />
                  <circle cx="15.5" cy="8.5" r="1.15" fill="currentColor" stroke="none" />
                  <circle cx="12" cy="12" r="1.15" fill="currentColor" stroke="none" />
                  <circle cx="8.5" cy="15.5" r="1.15" fill="currentColor" stroke="none" />
                  <circle cx="15.5" cy="15.5" r="1.15" fill="currentColor" stroke="none" />
                </svg>
                <span>Shuffle</span>
              </button>

              <button
                type="button"
                onClick={toggleMode}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl nota-keycap-secondary cursor-pointer"
                aria-label={`Switch to ${mode === 'light' ? 'dark' : 'light'} mode`}
                title={`Switch to ${mode === 'light' ? 'dark' : 'light'} mode`}
              >
                {mode === 'light'
                  ? React.cloneElement(ICONS.moon, { className: 'h-4 w-4' })
                  : React.cloneElement(ICONS.sun, { className: 'h-4 w-4' })}
              </button>

              <button
                type="button"
                onClick={closeStudio}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-charcoal/65 dark:text-text-dark/65 hover:bg-charcoal/8 dark:hover:bg-white/10 transition-colors cursor-pointer"
                aria-label="Close Theme Studio"
              >
                {React.cloneElement(ICONS.close, { className: 'h-4 w-4' })}
              </button>
            </div>
          </div>

          {/* Connected 4-tab bar */}
          <div role="tablist" aria-label="Theme studio sections" className="grid grid-cols-4 p-1 rounded-2xl nota-well">
            {TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[38px] rounded-xl text-[13px] font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-xs'
                      : 'text-charcoal/65 dark:text-text-dark/65 hover:text-charcoal dark:hover:text-text-dark'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable tab body */}
        <div
          ref={bodyScrollRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3.5"
        >
          {activeTab === 'looks' && (
            <div className="grid grid-cols-2 gap-2.5">
              {LOOKS.map((look) => (
                <LookMiniCard
                  key={look.id}
                  look={look}
                  isSelected={resolved.look.id === look.id}
                  onSelect={(id) => {
                    clearShuffleNotice();
                    selectLook(id);
                  }}
                />
              ))}
            </div>
          )}

          {activeTab === 'fonts' && (
            <FontsTab
              activeTitleFontId={resolved.titleFont.id}
              activeBodyFontId={resolved.bodyFont.id}
              lookTitleFontId={resolved.look.titleFontId}
              lookBodyFontId={resolved.look.bodyFontId}
              onSelectTitleFont={(id) => {
                clearShuffleNotice();
                setTitleFont(id);
              }}
              onSelectBodyFont={(id) => {
                clearShuffleNotice();
                setBodyFont(id);
              }}
            />
          )}

          {activeTab === 'backdrops' && (
            <BackgroundsTab
              activeBackgroundId={resolved.background.id}
              mode={mode}
              animationsEnabled={config.animationsEnabled}
              motionPauseReason={motionPauseReason}
              onSelectBackground={(id) => {
                clearShuffleNotice();
                setBackground(id);
              }}
              onToggleAnimations={setAnimationsEnabled}
            />
          )}

          {activeTab === 'tune' && (
            <TuneTab
              mode={mode}
              activeAccentId={config.accentId}
              lookAccentHex={lookDefaultAccent}
              activeSurface={resolved.surface}
              lookSurface={resolved.look.surface}
              surfaceOverride={config.surfaceOverride}
              isCustomized={resolved.isCustomized}
              isDefaultLook={resolved.look.id === 'pocket-press'}
              syncStatus={syncStatus}
              onSetMode={(m) => {
                clearShuffleNotice();
                setMode(m);
              }}
              onSetAccent={(id) => {
                clearShuffleNotice();
                setAccent(id);
              }}
              onSetSurface={(s) => {
                clearShuffleNotice();
                setSurfaceOverride(s);
              }}
              onResetLookTweaks={() => {
                clearShuffleNotice();
                resetLookTweaks();
              }}
              onResetToDefault={() => {
                clearShuffleNotice();
                resetToDefault();
              }}
            />
          )}
        </div>
      </aside>
    </>
  );
};

export default ThemeStudioSheet;
