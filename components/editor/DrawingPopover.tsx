import React from 'react';
import { Tool } from '../../types';
import { ICONS, PEN_COLORS, HIGHLIGHTER_COLORS, STROKE_WIDTHS } from '../../constants';

interface DrawingPopoverProps {
  isMobileView: boolean;
  popoverStyle: React.CSSProperties;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  activeTool: Tool;
  setActiveTool: (tool: Tool) => void;
  penColor: string;
  setPenColor: (color: string) => void;
  highlighterColor: string;
  setHighlighterColor: (color: string) => void;
  strokeWidth: number;
  setStrokeWidth: (width: number) => void;
  hasDrawings: boolean;
  onClearDrawing: () => void;
  onClose: () => void;
}

const DrawingPopover: React.FC<DrawingPopoverProps> = ({
  isMobileView,
  popoverStyle,
  popoverRef,
  activeTool,
  setActiveTool,
  penColor,
  setPenColor,
  highlighterColor,
  setHighlighterColor,
  strokeWidth,
  setStrokeWidth,
  hasDrawings,
  onClearDrawing,
  onClose,
}) => {
  const effectiveDrawingTool = activeTool === Tool.Highlighter || activeTool === Tool.Eraser ? activeTool : Tool.Pen;
  const currentDrawingColor = effectiveDrawingTool === Tool.Highlighter ? highlighterColor : penColor;
  const palette = effectiveDrawingTool === Tool.Highlighter ? HIGHLIGHTER_COLORS : PEN_COLORS;

  return (
    <>
      {isMobileView && (
        <div
          className="absolute inset-0 bg-black/30 backdrop-blur-[2px] z-40 animate-fade-in"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <div
        style={isMobileView ? {} : popoverStyle}
        className={
          isMobileView
            ? 'absolute bottom-0 inset-x-0 z-50 mx-auto w-full max-w-md max-h-[calc(100%-0.75rem)] flex flex-col'
            : 'fixed z-50 w-72'
        }
      >
        <div
          ref={popoverRef}
          style={isMobileView ? { paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' } : undefined}
          className={`w-full overflow-y-auto min-h-0 bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md shadow-xl border border-chrome/60 dark:border-border-dark/70 ${
            isMobileView
              ? 'rounded-t-3xl px-4 pt-2.5 animate-slide-in-up'
              : 'max-h-[calc(100dvh-2rem)] rounded-2xl p-3.5 animate-slide-in-down'
          }`}
        >
          {isMobileView && (
            <div className="w-10 h-1 rounded-full bg-charcoal/15 dark:bg-text-dark/20 mx-auto mb-3" aria-hidden="true" />
          )}
          <div className="flex items-center justify-between mb-2.5 px-1">
            <span className="text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55">
              Drawing Tool
            </span>
            {isMobileView && (
              <button
                type="button"
                onClick={onClose}
                className="text-sm font-semibold text-accent hover:text-accent/80 px-2.5 py-1 rounded-full hover:bg-accent/10 transition-colors"
              >
                Done
              </button>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2 mb-3.5">
            <button
              type="button"
              onClick={() => setActiveTool(Tool.Pen)}
              className={`min-h-[44px] rounded-xl flex items-center justify-center gap-1.5 transition-all active:scale-95 ${
                activeTool === Tool.Pen
                  ? 'bg-accent/15 text-accent ring-1 ring-accent/30 dark:bg-accent/25'
                  : 'bg-black/[0.03] dark:bg-white/[0.04] hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'
              }`}
            >
              {ICONS.pen}
              <span className="text-xs font-semibold">Pen</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTool(Tool.Highlighter)}
              className={`min-h-[44px] rounded-xl flex items-center justify-center gap-1.5 transition-all active:scale-95 ${
                activeTool === Tool.Highlighter
                  ? 'bg-accent/15 text-accent ring-1 ring-accent/30 dark:bg-accent/25'
                  : 'bg-black/[0.03] dark:bg-white/[0.04] hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'
              }`}
            >
              {ICONS.highlighter}
              <span className="text-xs font-semibold">Highlight</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTool(Tool.Eraser)}
              className={`min-h-[44px] rounded-xl flex items-center justify-center gap-1.5 transition-all active:scale-95 ${
                activeTool === Tool.Eraser
                  ? 'bg-accent/15 text-accent ring-1 ring-accent/30 dark:bg-accent/25'
                  : 'bg-black/[0.03] dark:bg-white/[0.04] hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'
              }`}
            >
              {ICONS.eraser}
              <span className="text-xs font-semibold">Eraser</span>
            </button>
          </div>

          {effectiveDrawingTool !== Tool.Eraser && (
            <>
              <div className="text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55 mb-2 px-1">
                Ink Color
              </div>
              <div className="flex items-center justify-between gap-1.5 mb-3.5 px-0.5">
                {palette.map(c => {
                  const isLightSwatch = c.toLowerCase() === '#f8fafc' || c.toLowerCase() === '#fef9e7';
                  return (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Select color ${c}`}
                    onClick={() => {
                      if (effectiveDrawingTool === Tool.Highlighter) {
                        setHighlighterColor(c);
                        setActiveTool(Tool.Highlighter);
                      } else {
                        setPenColor(c);
                        setActiveTool(Tool.Pen);
                      }
                    }}
                    className={`h-8 w-8 sm:h-9 sm:w-9 rounded-full border-2 transition-all active:scale-90 ${
                      currentDrawingColor === c
                        ? 'border-accent scale-110 ring-2 ring-accent/25 shadow-sm'
                        : isLightSwatch
                          ? 'border-charcoal/25 dark:border-white/35 hover:scale-110'
                          : 'border-black/10 dark:border-white/15 hover:scale-110'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                  );
                })}
              </div>
            </>
          )}

          <div className="text-xs font-semibold uppercase tracking-wider text-charcoal/55 dark:text-text-dark/55 mb-2 px-1">
            {effectiveDrawingTool === Tool.Eraser ? 'Eraser Size' : 'Stroke Width'}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {STROKE_WIDTHS.map((w, idx) => (
              <button
                key={w}
                type="button"
                aria-label={`Stroke width ${idx === 0 ? 'thin' : idx === 1 ? 'medium' : 'thick'}`}
                onClick={() => setStrokeWidth(w)}
                className={`min-h-[44px] rounded-xl flex items-center justify-center transition-all active:scale-95 ${
                  strokeWidth === w
                    ? 'bg-accent/15 ring-1 ring-accent/30 dark:bg-accent/25'
                    : 'bg-black/[0.03] dark:bg-white/[0.04] hover:bg-black/5 dark:hover:bg-white/10'
                }`}
              >
                <span
                  className="rounded-full bg-charcoal dark:bg-text-dark transition-all"
                  style={{ width: `${Math.min(28, 12 + idx * 7)}px`, height: `${Math.max(2, Math.min(10, w / 2))}px` }}
                />
              </button>
            ))}
          </div>

          <div className="h-px bg-chrome/60 dark:bg-border-dark/60 my-3" />
          <button
            type="button"
            onClick={onClearDrawing}
            disabled={!hasDrawings}
            className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-sm font-semibold text-coral bg-coral/10 hover:bg-coral/15 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed transition-all"
          >
            {React.cloneElement(ICONS.clearCanvas, { className: 'h-4 w-4' })}
            <span>Clear All Drawings</span>
          </button>
        </div>
      </div>
    </>
  );
};

export default DrawingPopover;
