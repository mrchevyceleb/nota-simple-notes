import React from 'react';
import { ICONS } from '../../constants';
import { buildExportFilename, ExportFormat } from '../../utils/noteExport';

interface ExportPopoverProps {
  popoverRef: React.RefObject<HTMLDivElement | null>;
  isMobileView?: boolean;
  noteTitle: string;
  hasDrawings?: boolean;
  onExport: (format: ExportFormat) => void;
  onClose: () => void;
}

const FORMAT_OPTIONS: ReadonlyArray<{
  format: ExportFormat;
  label: string;
  description: string;
  accent: boolean;
}> = [
  {
    format: 'rtf',
    label: 'Rich Text (.rtf)',
    description: 'Headings, styles, lists, links, and tables',
    accent: true,
  },
  {
    format: 'txt',
    label: 'Plain Text (.txt)',
    description: 'Clean plain text for any editor',
    accent: false,
  },
];

const ExportPopover: React.FC<ExportPopoverProps> = ({
  popoverRef,
  isMobileView = false,
  noteTitle,
  hasDrawings = false,
  onExport,
  onClose,
}) => {
  const baseName = buildExportFilename(noteTitle, 'txt').slice(0, -4);

  const handleSelect = (format: ExportFormat) => {
    onExport(format);
    onClose();
  };

  const innerContent = (
    <>
      {isMobileView && (
        <div className="w-10 h-1 rounded-full bg-charcoal/20 dark:bg-text-dark/25 mx-auto mb-3" aria-hidden="true" />
      )}

      <div className="flex items-start justify-between gap-2 mb-3 px-0.5">
        <div className="min-w-0">
          <h2 className="font-display text-[15px] font-bold text-charcoal dark:text-text-dark leading-tight">
            Export note
          </h2>
          <p className="text-xs text-charcoal/60 dark:text-text-dark/60 truncate mt-0.5" title={baseName}>
            Saves as {baseName}
          </p>
        </div>
        {isMobileView && (
          <button
            type="button"
            onClick={onClose}
            className="text-sm font-semibold text-accent dark:text-accent-dark hover:opacity-80 px-2.5 py-1 rounded-full hover:bg-accent/10 transition-colors cursor-pointer shrink-0"
          >
            Done
          </button>
        )}
      </div>

      <div className="flex flex-col gap-2">
        {FORMAT_OPTIONS.map(opt => (
          <button
            key={opt.format}
            type="button"
            data-export-format={opt.format}
            onClick={() => handleSelect(opt.format)}
            className="group w-full min-h-[58px] px-3 py-2.5 rounded-xl border border-chrome/80 dark:border-border-dark bg-paper-sheet/75 dark:bg-white/[0.03] hover:border-accent/45 dark:hover:border-accent-dark/50 hover:bg-accent/[0.06] dark:hover:bg-accent-dark/[0.10] text-left flex items-center gap-3 transition-[transform,background-color,border-color,box-shadow] duration-150 ease-out motion-safe:active:scale-[0.98] cursor-pointer"
          >
            <span
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-150 ${
                opt.accent
                  ? 'bg-accent/12 dark:bg-accent-dark/18 text-accent dark:text-accent-dark'
                  : 'bg-charcoal/[0.07] dark:bg-white/[0.09] text-charcoal/80 dark:text-text-dark/85'
              }`}
              aria-hidden="true"
            >
              {opt.accent ? (
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.85}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14.25 3.75H7.5A2.25 2.25 0 005.25 6v12A2.25 2.25 0 007.5 20.25h9A2.25 2.25 0 0018.75 18V8.25L14.25 3.75z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14.25 3.75V8.25h4.5M8.75 12h4.25m-4.25 3.5h6.5" />
                </svg>
              ) : (
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.85}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14.25 3.75H7.5A2.25 2.25 0 005.25 6v12A2.25 2.25 0 007.5 20.25h9A2.25 2.25 0 0018.75 18V8.25L14.25 3.75z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14.25 3.75V8.25h4.5M8.75 12.25h6.5m-6.5 3.25h4.5" />
                </svg>
              )}
            </span>

            <span className="flex-1 min-w-0">
              <span className="block text-sm font-semibold leading-snug text-charcoal dark:text-text-dark">
                {opt.label}
              </span>
              <span className="block text-xs text-charcoal/60 dark:text-text-dark/60 leading-snug mt-0.5">
                {opt.description}
              </span>
            </span>

            <span
              className="shrink-0 text-charcoal/40 dark:text-text-dark/45 transition-transform duration-150 ease-out motion-safe:group-hover:translate-y-0.5 group-hover:text-accent dark:group-hover:text-accent-dark"
              aria-hidden="true"
            >
              {React.cloneElement(ICONS.export, { className: 'h-4 w-4' })}
            </span>
          </button>
        ))}
      </div>

      {hasDrawings && (
        <p className="text-xs text-charcoal/55 dark:text-text-dark/55 mt-2.5 px-1">
          Exports text content; drawings stay in Nota.
        </p>
      )}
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
            role="dialog"
            aria-label="Export note"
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
      role="dialog"
      aria-label="Export note"
      className="absolute top-full right-0 mt-2 w-80 max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto nota-sheet-surface rounded-2xl p-3.5 z-40 animate-slide-in-down"
    >
      {innerContent}
    </div>
  );
};

export default ExportPopover;
