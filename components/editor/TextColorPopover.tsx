import React from 'react';
import { TEXT_COLORS } from '../../constants';

interface TextColorPopoverProps {
  isMobileView: boolean;
  popoverStyle: React.CSSProperties;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  onColorChange: (color: string) => void;
  onClose: () => void;
}

const TextColorPopover: React.FC<TextColorPopoverProps> = ({
  isMobileView,
  popoverStyle,
  popoverRef,
  onColorChange,
  onClose,
}) => {
  return (
    <>
      {isMobileView && (
        <div
          className="fixed inset-0 bg-black/25 backdrop-blur-[2px] z-40 animate-fade-in"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <div
        style={isMobileView ? {} : popoverStyle}
        className={
          isMobileView
            ? 'fixed bottom-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100vw-2rem)] max-w-xs'
            : 'fixed z-50'
        }
      >
        <div
          ref={popoverRef}
          className="mx-auto max-h-[calc(100dvh-2rem)] overflow-y-auto bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md rounded-2xl shadow-xl border border-chrome/60 dark:border-border-dark/70 p-3.5 animate-slide-in-down w-full sm:w-64"
        >
          <div className="flex items-center justify-between mb-2.5 px-1">
            <span className="text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55">
              Text Color
            </span>
            {isMobileView && (
              <button
                type="button"
                onClick={onClose}
                className="text-xs font-semibold text-accent hover:text-accent/80 px-2 py-0.5 rounded-full hover:bg-accent/10 transition-colors"
              >
                Done
              </button>
            )}
          </div>
          <div className="grid grid-cols-5 gap-2.5 place-items-center">
            {TEXT_COLORS.map(c => (
              <button
                key={c}
                type="button"
                aria-label={`Set text color ${c}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onColorChange(c)}
                className="h-8 w-8 rounded-full border-2 border-black/10 dark:border-white/15 hover:scale-115 active:scale-95 transition-transform shadow-sm"
                style={{ backgroundColor: c }}
                title={c}
              />
            ))}
          </div>
        </div>
      </div>
    </>
  );
};

export default TextColorPopover;
