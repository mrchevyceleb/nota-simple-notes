import React from 'react';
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

const PREVIEW_PATTERNS = getPaperPatternStyles('rgba(130, 114, 96, 0.36)');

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
        <div className="w-10 h-1 rounded-full bg-charcoal/20 dark:bg-text-dark/25 mx-auto mb-3" aria-hidden="true" />
      )}
      <div className="flex items-center justify-between mb-2 px-0.5">
        <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-charcoal/55 dark:text-text-dark/55">
          Paper Stock
        </span>
        {isMobileView && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-sm font-semibold text-accent dark:text-accent-dark hover:opacity-80 px-2.5 py-1 rounded-full hover:bg-accent/10 transition-colors"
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
          className={`min-h-[44px] w-full rounded-xl border-2 flex items-center justify-center text-xs font-semibold text-[#231B15] transition-all active:scale-95 cursor-pointer ${
            paperColor === 'white'
              ? 'border-accent dark:border-accent-dark ring-2 ring-accent/20 shadow-sm'
              : 'border-chrome dark:border-border-dark hover:border-charcoal/35'
          }`}
          style={{ backgroundColor: '#FFFDF8' }}
        >
          Cotton White
        </button>
        <button
          type="button"
          onClick={() => onPaperColorChange('yellow')}
          aria-label="Legal yellow paper"
          className={`min-h-[44px] w-full rounded-xl border-2 flex items-center justify-center text-xs font-semibold text-[#2B2010] transition-all active:scale-95 cursor-pointer ${
            paperColor === 'yellow'
              ? 'border-accent dark:border-accent-dark ring-2 ring-accent/20 shadow-sm'
              : 'border-chrome dark:border-border-dark hover:border-charcoal/35'
          }`}
          style={{ backgroundColor: '#FBF1C7' }}
        >
          Legal Pad
        </button>
      </div>

      <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-charcoal/55 dark:text-text-dark/55 mb-2 px-0.5">
        Paper Pattern
      </div>
      <div className="grid grid-cols-3 gap-2 mb-3.5">
        {Object.values(PaperStyle).map(style => (
          <button
            key={style}
            type="button"
            onClick={() => onPaperStyleChange(style)}
            className={`capitalize min-h-[48px] text-xs font-semibold rounded-xl border-2 flex items-center justify-center transition-all active:scale-95 text-charcoal dark:text-text-dark cursor-pointer ${
              paperStyle === style
                ? 'border-accent dark:border-accent-dark ring-2 ring-accent/20 shadow-sm'
                : 'border-chrome/80 dark:border-border-dark hover:border-charcoal/35'
            }`}
            style={{
              ...PREVIEW_PATTERNS[style],
              backgroundSize: style === PaperStyle.Blank ? undefined : '12px 12px',
            }}
          >
            <span className="px-1.5 py-0.5 rounded-md bg-paper-sheet/85 dark:bg-charcoal-dark/85 backdrop-blur-[1px]">
              {style}
            </span>
          </button>
        ))}
      </div>

      <div className="h-px bg-chrome/60 dark:bg-border-dark/60 my-2.5" />
      <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-charcoal/55 dark:text-text-dark/55 mb-2 px-0.5">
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
            className={`min-h-[44px] ${textClass} font-semibold rounded-xl border-2 flex items-center justify-center transition-all active:scale-95 cursor-pointer ${
              fontSize === size
                ? 'border-accent dark:border-accent-dark bg-accent/12 text-accent dark:bg-accent-dark/20 dark:text-accent-dark'
                : 'border-chrome/80 dark:border-border-dark hover:bg-charcoal/[0.04] dark:hover:bg-white/[0.05]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );

  if (isMobileView) {
    return (
      <>
        <div
          className="absolute inset-0 bg-black/40 backdrop-blur-[3px] z-40 animate-fade-in"
          onClick={onClose}
          aria-hidden="true"
        />
        <div className="absolute bottom-0 inset-x-0 z-50 mx-auto w-full max-w-md max-h-[calc(100%-0.75rem)] flex flex-col">
          <div
            ref={popoverRef}
            style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
            className="w-full overflow-y-auto min-h-0 nota-sheet-surface rounded-t-3xl px-4 pt-2.5 animate-slide-in-up"
          >
            {innerContent}
          </div>
        </div>
      </>
    );
  }

  return (
    <div
      ref={popoverRef}
      className="absolute top-full right-0 mt-2 w-64 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto nota-sheet-surface rounded-2xl p-3.5 z-40 animate-slide-in-down"
    >
      {innerContent}
    </div>
  );
};

export default PaperOptionsPopover;
