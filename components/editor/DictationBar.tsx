import React from 'react';
import type { DictationPhase } from '../../hooks/useDictation';

interface DictationBarProps {
  phase: DictationPhase;
  seconds: number;
  level: number;
  readySections: number;
  error: string;
  notice: string;
  canRetry: boolean;
  onStop: () => void;
  onRetry: () => void;
  onCancel: () => void;
  onDismissNotice: () => void;
}

const VU_WEIGHTS = [0.55, 1.0, 0.78, 0.48];

function formatTimer(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

const SpinnerIcon: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg
    className={`nota-dictation-spin ${className}`}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2.5" />
    <path d="M21 12a9 9 0 00-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);

const DictationBar: React.FC<DictationBarProps> = ({
  phase,
  seconds,
  level,
  readySections,
  error,
  notice,
  canRetry,
  onStop,
  onRetry,
  onCancel,
  onDismissNotice,
}) => {
  const isOpen = phase !== 'idle' || Boolean(notice);
  if (!isOpen) return null;

  const isRecording = phase === 'recording';
  const isBusy = phase === 'starting' || phase === 'transcribing';
  const isError = phase === 'error';

  return (
    <div
      role="region"
      aria-label="Voice dictation"
      className={`nota-dock-surface nota-dictation-bar absolute z-30 bottom-3 left-3 right-3 md:bottom-5 md:left-1/2 md:right-auto md:-translate-x-1/2 md:w-auto md:min-w-[300px] md:max-w-[440px] rounded-2xl px-3.5 py-2.5 animate-pop-in ${
        isRecording ? 'nota-dictation-live' : ''
      } ${isError ? 'nota-dictation-error' : ''}`}
    >
      {isRecording && (
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2.5 flex-1 min-w-0" role="status" aria-live="polite">
            <span className="nota-vu-meter" aria-hidden="true">
              {VU_WEIGHTS.map((weight, i) => {
                const heightPx = Math.round(4 + Math.min(1, level * weight * 1.15) * 14);
                return (
                  <span
                    key={i}
                    className="nota-vu-bar"
                    style={{ height: `${heightPx}px` }}
                  />
                );
              })}
              <span className="nota-vu-reduced-dot" />
            </span>
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-[13px] font-semibold text-charcoal dark:text-text-dark">
                Listening
              </span>
              <span className="text-[13px] font-semibold tabular-nums text-coral">
                {formatTimer(seconds)}
              </span>
              {readySections > 0 && (
                <span className="text-[12px] text-charcoal/55 dark:text-text-dark/55 truncate">
                  {readySections} {readySections === 1 ? 'part' : 'parts'} ready
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onStop}
              className="min-h-[40px] md:min-h-[36px] px-3.5 rounded-xl bg-coral text-white text-[13px] font-semibold inline-flex items-center gap-1.5 hover:brightness-105 active:scale-95 transition-[transform,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] shadow-sm cursor-pointer"
              aria-label="Stop dictating and insert text"
            >
              <span className="w-2.5 h-2.5 rounded-[2px] bg-current" aria-hidden="true" />
              <span>Stop</span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onCancel}
              className="min-h-[40px] min-w-[40px] md:min-h-[36px] md:min-w-0 md:px-2.5 rounded-xl text-charcoal/70 dark:text-text-dark/70 hover:text-coral hover:bg-coral/10 active:scale-95 transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
              aria-label="Cancel dictation"
              title="Cancel dictation (Esc)"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.1} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
              <kbd className="hidden md:inline-flex nota-kbd text-[10px] leading-none px-1.5 py-0.5 rounded">Esc</kbd>
            </button>
          </div>
        </div>
      )}

      {isBusy && (
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2.5 flex-1 min-w-0 text-charcoal dark:text-text-dark" role="status" aria-live="polite">
            <SpinnerIcon className="h-4 w-4 text-accent dark:text-accent-dark shrink-0" />
            <span className="text-[13px] font-semibold truncate">
              {phase === 'starting' ? 'Opening microphone...' : 'Transcribing...'}
            </span>
          </div>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onCancel}
            className="min-h-[40px] md:min-h-[34px] px-3 rounded-xl text-[13px] font-semibold text-charcoal/70 dark:text-text-dark/70 hover:text-coral hover:bg-coral/10 active:scale-95 transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer shrink-0"
            aria-label="Cancel dictation"
          >
            Cancel
          </button>
        </div>
      )}

      {isError && (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-start gap-2.5">
            <span
              className="mt-0.5 h-5 w-5 rounded-full bg-coral/15 text-coral flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01" />
              </svg>
            </span>
            <p role="alert" className="text-[13px] leading-snug font-medium text-charcoal dark:text-text-dark flex-1">
              {error}
            </p>
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[36px] min-w-[36px] -mr-1 -mt-1 rounded-lg text-charcoal/55 dark:text-text-dark/55 hover:text-charcoal dark:hover:text-text-dark hover:bg-charcoal/[0.06] dark:hover:bg-white/[0.08] flex items-center justify-center transition-[background-color,color] duration-150 cursor-pointer shrink-0"
              aria-label="Dismiss dictation error"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.1} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex items-center justify-end gap-2">
            {canRetry && (
              <button
                type="button"
                onClick={onCancel}
                className="min-h-[38px] md:min-h-[34px] px-3 rounded-xl text-[13px] font-semibold text-charcoal/70 dark:text-text-dark/70 hover:bg-charcoal/[0.06] dark:hover:bg-white/[0.08] transition-[background-color,color] duration-150 cursor-pointer"
              >
                Discard
              </button>
            )}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onRetry}
              className="min-h-[38px] md:min-h-[34px] px-3.5 rounded-xl nota-keycap-primary text-[13px] font-semibold cursor-pointer"
            >
              {canRetry ? 'Retry' : 'Try again'}
            </button>
          </div>
        </div>
      )}

      {phase === 'idle' && notice && (
        <div className="flex items-center gap-2.5">
          <p role="status" className="text-[13px] leading-snug font-medium text-charcoal/85 dark:text-text-dark/85 flex-1">
            {notice}
          </p>
          <button
            type="button"
            onClick={onDismissNotice}
            className="min-h-[36px] min-w-[36px] -mr-1 rounded-lg text-charcoal/55 dark:text-text-dark/55 hover:text-charcoal dark:hover:text-text-dark hover:bg-charcoal/[0.06] dark:hover:bg-white/[0.08] flex items-center justify-center transition-[background-color,color] duration-150 cursor-pointer shrink-0"
            aria-label="Dismiss dictation notice"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.1} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
};

export default DictationBar;
