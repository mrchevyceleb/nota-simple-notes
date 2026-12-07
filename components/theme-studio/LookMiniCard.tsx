import React from 'react';
import { LookPreset } from '../../themes/types';
import { getBackgroundById } from '../../themes/backgrounds';
import { getFontById } from '../../themes/fonts';

interface LookMiniCardProps {
  look: LookPreset;
  isSelected: boolean;
  onSelect: (lookId: string) => void;
}

const LookMiniCard: React.FC<LookMiniCardProps> = React.memo(({ look, isSelected, onSelect }) => {
  const palette = look[look.defaultMode];
  const bg = getBackgroundById(look.backgroundId, 'tex-dot-desk');
  const titleFont = getFontById(look.titleFontId, 'fraunces');
  const bgLayer = look.defaultMode === 'dark' ? bg.dark : bg.light;
  const scrim = look.defaultMode === 'dark' ? bg.sceneScrimDark : bg.sceneScrimLight;
  const isAnimated = Boolean(bg.animatedEffect);

  return (
    <button
      type="button"
      onClick={() => onSelect(look.id)}
      aria-pressed={isSelected}
      data-look-id={look.id}
      className={`group relative flex flex-col text-left rounded-2xl overflow-hidden border transition-transform duration-150 motion-safe:hover:-translate-y-0.5 motion-safe:active:scale-[0.98] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        isSelected
          ? 'border-accent dark:border-accent-dark ring-2 ring-accent/30 dark:ring-accent-dark/35 shadow-md'
          : 'border-charcoal/14 dark:border-white/14 hover:border-charcoal/28 dark:hover:border-white/28'
      }`}
      style={{ backgroundColor: 'var(--nota-card-bg)' }}
    >
      {/* Live miniature Nota viewport stage */}
      <div
        className="relative h-[86px] w-full overflow-hidden p-2 flex flex-col justify-between"
        style={bgLayer}
      >
        {bg.sceneThumb && (
          <>
            <img
              src={bg.sceneThumb}
              alt=""
              loading="lazy"
              decoding="async"
              className="absolute inset-0 w-full h-full object-cover"
            />
            {scrim && (
              <div className="absolute inset-0" style={{ backgroundImage: scrim }} />
            )}
          </>
        )}

        {/* Miniature top bar */}
        <div className="relative z-10 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span
              className="h-4 w-4 rounded-[4px] flex items-center justify-center text-[9px] font-bold shadow-xs"
              style={{
                background: `linear-gradient(145deg, ${palette.logoGradTop}, ${palette.logoGradMid})`,
                color: palette.logoFg,
                fontFamily: titleFont.family,
              }}
            >
              N
            </span>
            <span
              className="h-1.5 w-9 rounded-full opacity-75"
              style={{ backgroundColor: palette.ink }}
            />
          </div>
          <span
            className="h-3.5 px-1.5 rounded-full flex items-center justify-center text-[8px] font-bold"
            style={{
              backgroundColor: palette.btnPrimaryMid,
              color: palette.btnPrimaryFg,
            }}
          >
            +
          </span>
        </div>

        {/* Miniature note cards */}
        <div className="relative z-10 grid grid-cols-2 gap-1.5 mt-1.5">
          <div
            className="p-1.5 border"
            style={{
              backgroundColor: palette.cardBg,
              borderColor: palette.borderStrong,
              borderRadius: `calc(${look.cardRadius} * 0.52)`,
              backdropFilter: look.surface === 'glass' ? 'blur(8px)' : undefined,
            }}
          >
            <div
              className="text-[10px] font-bold leading-tight truncate"
              style={{ color: palette.ink, fontFamily: titleFont.family }}
            >
              Aa
            </div>
            <div
              className="mt-1 h-1 w-full rounded-full opacity-45"
              style={{ backgroundColor: palette.ink }}
            />
            <div
              className="mt-0.5 h-1 w-2/3 rounded-full opacity-30"
              style={{ backgroundColor: palette.ink }}
            />
          </div>
          <div
            className="p-1.5 border flex flex-col justify-between"
            style={{
              backgroundColor: palette.cardBg,
              borderColor: palette.borderStrong,
              borderRadius: `calc(${look.cardRadius} * 0.52)`,
              backdropFilter: look.surface === 'glass' ? 'blur(8px)' : undefined,
            }}
          >
            <div
              className="h-1 w-3/4 rounded-full opacity-60"
              style={{ backgroundColor: palette.accent }}
            />
            <div className="space-y-0.5 mt-1">
              <div
                className="h-1 w-full rounded-full opacity-40"
                style={{ backgroundColor: palette.ink }}
              />
              <div
                className="h-1 w-4/5 rounded-full opacity-25"
                style={{ backgroundColor: palette.ink }}
              />
            </div>
          </div>
        </div>

        {/* Selected checkmark */}
        {isSelected && (
          <span
            className="absolute top-1.5 right-1.5 z-20 h-5 w-5 rounded-full flex items-center justify-center shadow-sm"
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

      {/* Clean label footer */}
      <div className="px-2.5 py-2 flex items-center justify-between gap-1.5">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold leading-tight truncate text-charcoal dark:text-text-dark">
            {look.name}
          </div>
          <div className="text-[11px] leading-snug truncate opacity-65 text-charcoal dark:text-text-dark mt-0.5">
            {look.tagline}
          </div>
        </div>
        {isAnimated && (
          <span
            className="shrink-0 text-accent dark:text-accent-dark opacity-80"
            title="Animated backdrop"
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
});

LookMiniCard.displayName = 'LookMiniCard';

export default LookMiniCard;
