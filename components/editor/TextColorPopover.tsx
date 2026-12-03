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
          className="absolute inset-0 bg-black/40 backdrop-blur-[3px] z-40 animate-fade-in"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <div
        style={isMobileView ? {} : popoverStyle}
        className={
          isMobileView
            ? 'absolute bottom-0 inset-x-0 z-50 mx-auto w-full max-w-md max-h-[calc(100%-0.75rem)] flex flex-col'
            : 'fixed z-50'
        }
      >
        <div
          ref={popoverRef}
          style={isMobileView ? { paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' } : undefined}
          className={`mx-auto overflow-y-auto min-h-0 nota-sheet-surface ${
            isMobileView
              ? 'w-full rounded-t-3xl px-4 pt-2.5 animate-slide-in-up'
              : 'w-72 max-h-[calc(100dvh-2rem)] rounded-2xl p-3.5 animate-slide-in-down'
          }`}
        >
          {isMobileView && (
            <div className="w-10 h-1 rounded-full bg-charcoal/20 dark:bg-text-dark/25 mx-auto mb-3" aria-hidden="true" />
          )}
          <div className="flex items-center justify-between mb-3 px-1">
            <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-charcoal/55 dark:text-text-dark/55">
              Text Ink
            </span>
            {isMobileView && (
              <button
                type="button"
                onClick={onClose}
                className="text-sm font-semibold text-accent dark:text-accent-dark hover:opacity-80 px-2.5 py-1 rounded-full hover:bg-accent/10 transition-colors"
              >
                Done
              </button>
            )}
          </div>
          <div className="grid grid-cols-6 gap-2.5 place-items-center pb-1">
            {TEXT_COLORS.map(c => {
              const isLightSwatch = c.toLowerCase() === '#fffdf8' || c.toLowerCase() === '#cfc5b8';
              return (
                <button
                  key={c}
                  type="button"
                  aria-label={`Set text color ${c}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onColorChange(c)}
                  className={`h-9 w-9 rounded-full border-2 hover:scale-110 active:scale-95 transition-transform shadow-sm cursor-pointer ${
                    isLightSwatch
                      ? 'border-charcoal/25 dark:border-white/35'
                      : 'border-black/15 dark:border-white/15'
                  }`}
                  style={{ backgroundColor: c }}
                  title={c}
                />
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
};

export default TextColorPopover;
