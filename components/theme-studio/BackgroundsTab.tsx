import React, { useMemo, useState } from 'react';
import { BACKGROUNDS } from '../../themes/backgrounds';
import { BackgroundCategory, ColorMode } from '../../themes/types';
import { MotionPauseReason } from '../../hooks/useMotionGuard';

interface BackgroundsTabProps {
  activeBackgroundId: string;
  mode: ColorMode;
  animationsEnabled: boolean;
  motionPauseReason: MotionPauseReason;
  onSelectBackground: (backgroundId: string) => void;
  onToggleAnimations: (enabled: boolean) => void;
}

const CATEGORIES: Array<{ id: 'all' | BackgroundCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'animated', label: 'Animated' },
  { id: 'scene', label: 'Scenes' },
  { id: 'paper', label: 'Paper' },
  { id: 'texture', label: 'Textures' },
  { id: 'gradient', label: 'Gradients' },
  { id: 'color', label: 'Colors' },
];

const BackgroundsTab: React.FC<BackgroundsTabProps> = ({
  activeBackgroundId,
  mode,
  animationsEnabled,
  motionPauseReason,
  onSelectBackground,
  onToggleAnimations,
}) => {
  const [category, setCategory] = useState<'all' | BackgroundCategory>('all');

  const items = useMemo(
    () =>
      category === 'all'
        ? BACKGROUNDS
        : BACKGROUNDS.filter((b) => b.category === category),
    [category]
  );

  const showMotionBar =
    category === 'animated' ||
    category === 'all' ||
    BACKGROUNDS.find((b) => b.id === activeBackgroundId)?.category === 'animated';

  return (
    <div className="space-y-3.5">
      {/* Connected horizontal filter strip */}
      <div
        role="tablist"
        aria-label="Background category"
        className="flex items-center gap-1 p-1 rounded-2xl nota-well overflow-x-auto no-scrollbar"
      >
        {CATEGORIES.map((cat) => {
          const active = category === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setCategory(cat.id)}
              className={`shrink-0 min-h-[36px] px-3 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                active
                  ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-xs'
                  : 'text-charcoal/65 dark:text-text-dark/65 hover:text-charcoal dark:hover:text-text-dark'
              }`}
            >
              {cat.label}
            </button>
          );
        })}
      </div>

      {/* Motion & battery control row */}
      {showMotionBar && (
        <div
          className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl border border-charcoal/12 dark:border-white/12"
          style={{ backgroundColor: 'var(--nota-card-bg)' }}
        >
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-charcoal dark:text-text-dark">
              Calm live motion
            </div>
            <p className="text-[11px] text-charcoal/65 dark:text-text-dark/65 leading-snug">
              {motionPauseReason === 'reduced-motion'
                ? 'Paused because reduced motion is on in your system settings.'
                : motionPauseReason === 'low-power'
                  ? 'Paused automatically to save battery.'
                  : animationsEnabled
                    ? 'Pauses automatically when hidden or on low power.'
                    : 'Animated backdrops hold a calm still frame.'}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={animationsEnabled}
            aria-label="Toggle animated backgrounds"
            onClick={() => onToggleAnimations(!animationsEnabled)}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
              animationsEnabled
                ? 'border-transparent'
                : 'bg-charcoal/15 dark:bg-white/15 border-charcoal/15 dark:border-white/15'
            }`}
            style={
              animationsEnabled
                ? { backgroundColor: 'var(--nota-btn-primary-mid)' }
                : undefined
            }
          >
            <span
              className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                animationsEnabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      )}

      {/* Visual swatch tile grid */}
      <div className="grid grid-cols-2 gap-2.5">
        {items.map((bg) => {
          const isSelected = bg.id === activeBackgroundId;
          const previewStyle = bg.sceneThumb
            ? bg.swatchStyle
            : bg.category === 'animated'
              ? bg.swatchStyle
              : mode === 'dark'
                ? bg.dark
                : bg.light;

          return (
            <button
              key={bg.id}
              type="button"
              onClick={() => onSelectBackground(bg.id)}
              aria-pressed={isSelected}
              data-bg-id={bg.id}
              className={`group relative flex flex-col text-left rounded-2xl overflow-hidden border transition-transform duration-150 motion-safe:hover:-translate-y-0.5 motion-safe:active:scale-[0.98] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                isSelected
                  ? 'border-accent dark:border-accent-dark ring-2 ring-accent/30 dark:ring-accent-dark/35 shadow-sm'
                  : 'border-charcoal/14 dark:border-white/14 hover:border-charcoal/28 dark:hover:border-white/28'
              }`}
              style={{ backgroundColor: 'var(--nota-card-bg)' }}
            >
              <div className="relative h-16 w-full overflow-hidden" style={previewStyle}>
                {bg.sceneThumb && (
                  <img
                    src={bg.sceneThumb}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                )}
                {isSelected && (
                  <span
                    className="absolute top-1.5 right-1.5 h-5 w-5 rounded-full flex items-center justify-center shadow-sm"
                    style={{
                      backgroundColor: 'var(--nota-btn-primary-mid)',
                      color: 'var(--nota-btn-primary-fg)',
                    }}
                    aria-hidden="true"
                  >
                    <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  </span>
                )}
              </div>
              <div className="px-2.5 py-2 flex items-center justify-between gap-1.5">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold truncate text-charcoal dark:text-text-dark">
                    {bg.name}
                  </div>
                  <div className="text-[11px] truncate text-charcoal/60 dark:text-text-dark/60">
                    {bg.tagline}
                  </div>
                </div>
                {bg.animatedEffect && (
                  <span
                    className="shrink-0 text-accent dark:text-accent-dark opacity-80"
                    aria-label="Animated"
                  >
                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
                    </svg>
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default BackgroundsTab;
