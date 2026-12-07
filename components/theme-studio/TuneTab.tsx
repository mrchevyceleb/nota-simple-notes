import React from 'react';
import { ACCENT_SWATCHES } from '../../themes/contrast';
import { ColorMode, SurfaceStyle } from '../../themes/types';
import { ThemeSyncStatus } from '../../hooks/useThemeStudio';

interface TuneTabProps {
  mode: ColorMode;
  activeAccentId: string | null;
  lookAccentHex: string;
  activeSurface: SurfaceStyle;
  lookSurface: SurfaceStyle;
  surfaceOverride: SurfaceStyle | null;
  isCustomized: boolean;
  isDefaultLook: boolean;
  syncStatus: ThemeSyncStatus;
  onSetMode: (mode: ColorMode) => void;
  onSetAccent: (accentId: string | null) => void;
  onSetSurface: (surface: SurfaceStyle | null) => void;
  onResetLookTweaks: () => void;
  onResetToDefault: () => void;
}

const SURFACE_OPTIONS: Array<{ id: SurfaceStyle; label: string }> = [
  { id: 'tactile', label: 'Tactile' },
  { id: 'glass', label: 'Glass' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'editorial', label: 'Press' },
];

const TuneTab: React.FC<TuneTabProps> = ({
  mode,
  activeAccentId,
  lookAccentHex,
  activeSurface,
  lookSurface,
  surfaceOverride,
  isCustomized,
  isDefaultLook,
  syncStatus,
  onSetMode,
  onSetAccent,
  onSetSurface,
  onResetLookTweaks,
  onResetToDefault,
}) => {
  return (
    <div className="space-y-5">
      {/* Light / Dark mode */}
      <section className="space-y-2">
        <h3 className="text-xs font-semibold text-charcoal/65 dark:text-text-dark/65 px-0.5">
          Appearance mode
        </h3>
        <div role="radiogroup" aria-label="Appearance mode" className="grid grid-cols-2 p-1 rounded-2xl nota-well">
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'light'}
            onClick={() => onSetMode('light')}
            className={`min-h-[42px] rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
              mode === 'light'
                ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-xs'
                : 'text-charcoal/65 dark:text-text-dark/65'
            }`}
          >
            Light
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'dark'}
            onClick={() => onSetMode('dark')}
            className={`min-h-[42px] rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
              mode === 'dark'
                ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-xs'
                : 'text-charcoal/65 dark:text-text-dark/65'
            }`}
          >
            Dark
          </button>
        </div>
      </section>

      {/* Accent Ink Swatches */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h3 className="text-xs font-semibold text-charcoal/65 dark:text-text-dark/65">
            Accent ink
          </h3>
          {activeAccentId && (
            <button
              type="button"
              onClick={() => onSetAccent(null)}
              className="text-xs font-semibold text-accent dark:text-accent-dark hover:underline cursor-pointer"
            >
              Use look default
            </button>
          )}
        </div>
        <div className="grid grid-cols-6 gap-2.5 place-items-center py-1">
          <button
            type="button"
            onClick={() => onSetAccent(null)}
            aria-pressed={activeAccentId === null}
            aria-label="Look default accent"
            title="Look default"
            className={`h-10 w-10 rounded-full flex items-center justify-center border-2 transition-transform motion-safe:hover:scale-105 motion-safe:active:scale-95 cursor-pointer ${
              activeAccentId === null
                ? 'border-charcoal dark:border-text-dark scale-105 ring-2 ring-accent/30'
                : 'border-charcoal/20 dark:border-white/20'
            }`}
            style={{ backgroundColor: lookAccentHex }}
          >
            <span className="h-2.5 w-2.5 rounded-full bg-white/90 shadow-xs" />
          </button>
          {ACCENT_SWATCHES.map((sw) => {
            const hex = mode === 'dark' ? sw.darkHex : sw.lightHex;
            const isSelected = activeAccentId === sw.id;
            return (
              <button
                key={sw.id}
                type="button"
                onClick={() => onSetAccent(sw.id)}
                aria-pressed={isSelected}
                aria-label={`${sw.name} accent`}
                title={sw.name}
                className={`h-10 w-10 rounded-full border-2 transition-transform motion-safe:hover:scale-105 motion-safe:active:scale-95 cursor-pointer flex items-center justify-center ${
                  isSelected
                    ? 'border-charcoal dark:border-text-dark scale-105 ring-2 ring-accent/30'
                    : 'border-black/15 dark:border-white/20'
                }`}
                style={{ backgroundColor: hex }}
              >
                {isSelected && (
                  <svg className="h-4 w-4 text-white drop-shadow-xs" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* Surface Material */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-0.5">
          <h3 className="text-xs font-semibold text-charcoal/65 dark:text-text-dark/65">
            Card &amp; surface feel
          </h3>
          {surfaceOverride && (
            <button
              type="button"
              onClick={() => onSetSurface(null)}
              className="text-xs font-semibold text-accent dark:text-accent-dark hover:underline cursor-pointer"
            >
              Reset ({lookSurface})
            </button>
          )}
        </div>
        <div role="radiogroup" aria-label="Surface feel" className="grid grid-cols-5 p-1 rounded-2xl nota-well gap-0.5">
          {SURFACE_OPTIONS.map((opt) => {
            const active = activeSurface === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onSetSurface(opt.id)}
                className={`min-h-[38px] px-1 rounded-xl text-[12px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-xs'
                    : 'text-charcoal/65 dark:text-text-dark/65 hover:text-charcoal dark:hover:text-text-dark'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Sync status & resets */}
      <section className="pt-3 border-t border-charcoal/12 dark:border-white/12 space-y-2.5">
        <div className="flex items-center justify-between text-xs text-charcoal/65 dark:text-text-dark/65 px-0.5">
          <span>Cross-device sync</span>
          <span className="font-semibold text-charcoal dark:text-text-dark">
            {syncStatus === 'saving'
              ? 'Saving to account…'
              : syncStatus === 'synced'
                ? 'Synced on all devices'
                : syncStatus === 'offline'
                  ? 'Saved locally (will sync online)'
                  : 'Saved on this device'}
          </span>
        </div>

        <div className="flex items-center gap-2 pt-1">
          {isCustomized && (
            <button
              type="button"
              onClick={onResetLookTweaks}
              className="flex-1 min-h-[42px] px-3 py-2 rounded-xl nota-keycap-secondary text-xs font-semibold cursor-pointer"
            >
              Reset look tweaks
            </button>
          )}
          {(!isDefaultLook || isCustomized) && (
            <button
              type="button"
              onClick={onResetToDefault}
              className="flex-1 min-h-[42px] px-3 py-2 rounded-xl nota-keycap-secondary text-xs font-semibold cursor-pointer"
            >
              Restore Pocket Field Press
            </button>
          )}
        </div>
      </section>
    </div>
  );
};

export default TuneTab;
