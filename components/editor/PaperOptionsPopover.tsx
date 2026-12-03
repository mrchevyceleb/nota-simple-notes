import React from 'react';
import { createPortal } from 'react-dom';
import { PaperStyle, FontSize } from '../../types';
import { getPaperPatternStyles } from '../../constants';

interface PaperOptionsPopoverProps {
  popoverRef: React.RefObject<HTMLDivElement | null>;
  isMobileView?: boolean;
  paperColor: 'white' | 'yellow';
  paperStyle: PaperStyle;
  fontSize: FontSize;
  onPaperColorChange: (color: 'white' | 'yellow') => void;
  onPaperStyleChange: (style: PaperStyle) => void;
  onFontSizeChange: (size: FontSize) => void;
  onClose?: () => void;
}

const PREVIEW_PATTERNS = getPaperPatternStyles('rgba(100, 116, 139, 0.35)');

const PaperOptionsPopover: React.FC<PaperOptionsPopoverProps> = ({
  popoverRef,
  isMobileView = false,
  paperColor,
  paperStyle,
  fontSize,
  onPaperColorChange,
  onPaperStyleChange,
  onFontSizeChange,
  onClose,
}) => {
  const innerContent = (
    <>
      {isMobileView && (
        <div className="w-10 h-1 rounded-full bg-charcoal/15 dark:bg-text-dark/20 mx-auto mb-3" aria-hidden="true" />
      )}
      <div className="flex items-center justify-between mb-2 px-0.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55">
          Paper Color
        </span>
        {isMobileView && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-sm font-semibold text-accent hover:text-accent/80 px-2.5 py-1 rounded-full hover:bg-accent/10 transition-colors"
          >
            Done
          </button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2 mb-3.5">
        <button
          type="button"
          onClick={() => onPaperColorChange('white')}
          aria-label="White paper"
          className={`min-h-[44px] w-full rounded-xl border-2 flex items-center justify-center text-xs font-semibold text-charcoal transition-all active:scale-95 ${
            paperColor === 'white'
              ? 'border-accent ring-2 ring-accent/20 shadow-sm'
              : 'border-chrome dark:border-border-dark hover:border-charcoal/30'
          }`}
          style={{ backgroundColor: '#FAFAF8' }}
        >
          Paper White
        </button>
        <button
          type="button"
          onClick={() => onPaperColorChange('yellow')}
          aria-label="Legal yellow paper"
          className={`min-h-[44px] w-full rounded-xl border-2 flex items-center justify-center text-xs font-semibold text-charcoal transition-all active:scale-95 ${
            paperColor === 'yellow'
              ? 'border-accent ring-2 ring-accent/20 shadow-sm'
              : 'border-chrome dark:border-border-dark hover:border-charcoal/30'
          }`}
          style={{ backgroundColor: '#FEF9E7' }}
        >
          Legal Pad
        </button>
      </div>

      <div className="text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55 mb-2 px-0.5">
        Paper Pattern
      </div>
      <div className="grid grid-cols-3 gap-2 mb-3.5">
        {Object.values(PaperStyle).map(style => (
          <button
            key={style}
            type="button"
            onClick={() => onPaperStyleChange(style)}
            className={`capitalize min-h-[48px] text-xs font-semibold rounded-xl border-2 flex items-center justify-center transition-all active:scale-95 text-charcoal dark:text-text-dark ${
              paperStyle === style
                ? 'border-accent ring-2 ring-accent/20 shadow-sm'
                : 'border-chrome/80 dark:border-border-dark hover:border-charcoal/30'
            }`}
            style={{
              ...PREVIEW_PATTERNS[style],
              backgroundSize: style === PaperStyle.Blank ? undefined : '12px 12px',
            }}
          >
            <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-charcoal-dark/80 backdrop-blur-[1px]">
              {style}
            </span>
          </button>
        ))}
      </div>

      <div className="h-px bg-chrome/60 dark:bg-border-dark/60 my-2.5" />
      <div className="text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55 mb-2 px-0.5">
        Text Size
      </div>
      <div className="grid grid-cols-3 gap-2">
        {([
          ['small', 'Small', 'text-xs'],
          ['medium', 'Medium', 'text-sm'],
          ['large', 'Large', 'text-base'],
        ] as const).map(([size, label, textClass]) => (
          <button
            key={size}
            type="button"
            onClick={() => onFontSizeChange(size)}
            className={`min-h-[44px] ${textClass} font-semibold rounded-xl border-2 flex items-center justify-center transition-all active:scale-95 ${
              fontSize === size
                ? 'border-accent bg-accent/10 text-accent dark:bg-accent/20'
                : 'border-chrome/80 dark:border-border-dark hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );

  if (isMobileView && typeof document !== 'undefined') {
    return createPortal(
      <>
        <div
          className="fixed inset-0 bg-black/30 backdrop-blur-[2px] z-40 animate-fade-in"
          onClick={onClose}
          aria-hidden="true"
        />
        <div className="fixed bottom-0 inset-x-0 z-50 mx-auto w-full max-w-md">
          <div
            ref={popoverRef}
            style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
            className="w-full max-h-[calc(100dvh-2rem)] overflow-y-auto bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md rounded-t-3xl shadow-xl border border-chrome/60 dark:border-border-dark/70 px-4 pt-2.5 animate-slide-in-up"
          >
            {innerContent}
          </div>
        </div>
      </>,
      document.body
    );
  }

  return (
    <div
      ref={popoverRef}
      className="absolute top-full right-0 mt-2 w-64 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md rounded-2xl shadow-xl border border-chrome/60 dark:border-border-dark/70 p-3.5 z-40 animate-slide-in-down"
    >
      {innerContent}
    </div>
  );
};

export default PaperOptionsPopover;
