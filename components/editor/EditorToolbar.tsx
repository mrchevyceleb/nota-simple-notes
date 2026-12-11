import React, { useMemo } from 'react';
import { Tool } from '../../types';
import { ICONS } from '../../constants';
import { formatShortcut } from '../../utils/platform';
import type { DictationPhase } from '../../hooks/useDictation';

export interface EditorToolStripProps {
  activeTool: Tool;
  displayDrawingTool: Tool;
  drawingColor: string;
  canUndoDrawing: boolean;
  dictationPhase: DictationPhase;
  isDrawingPopoverOpen: boolean;
  isTextColorPopoverOpen: boolean;
  isMobileDock?: boolean;
  isKeyboardOpen?: boolean;
  onToolChange: (tool: Tool) => void;
  onActivateDrawingTool: () => void;
  onToggleDrawingPopover: () => void;
  onUndoDrawing: () => void;
  onToggleTextColorPopover: () => void;
  onTextCommand: (command: 'bold' | 'italic' | 'strikeThrough' | 'insertUnorderedList') => void;
  onImageUploadClick: () => void;
  onDictationToggle: () => void;
  onDismissKeyboard?: () => void;
  drawingToolsRef: React.RefObject<HTMLDivElement | null>;
  textColorButtonRef: React.RefObject<HTMLButtonElement | null>;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  onImageUpload: (event: React.ChangeEvent<HTMLInputElement>) => void;
}

export const EditorToolStrip: React.FC<EditorToolStripProps> = ({
  activeTool,
  displayDrawingTool,
  drawingColor,
  canUndoDrawing,
  dictationPhase,
  isDrawingPopoverOpen,
  isTextColorPopoverOpen,
  isMobileDock = false,
  isKeyboardOpen = false,
  onToolChange,
  onActivateDrawingTool,
  onToggleDrawingPopover,
  onUndoDrawing,
  onToggleTextColorPopover,
  onTextCommand,
  onImageUploadClick,
  onDictationToggle,
  onDismissKeyboard,
  drawingToolsRef,
  textColorButtonRef,
  imageInputRef,
  onImageUpload,
}) => {
  const isDrawingToolActive = useMemo(
    () => [Tool.Pen, Tool.Highlighter, Tool.Eraser].includes(activeTool),
    [activeTool]
  );
  const undoShortcut = useMemo(() => formatShortcut('Z'), []);

  // Mobile dock buttons fit all 9 Text-mode tools cleanly even on 360px-390px phones with >=44px height and zero ring clipping.
  const btnSize = isMobileDock
    ? 'min-h-[44px] min-w-[36px] px-1 py-2'
    : 'p-2 min-h-[36px] min-w-[36px]';

  const activePillClass =
    'bg-accent/14 dark:bg-accent-dark/22 text-accent dark:text-accent-dark ring-1 ring-inset ring-accent/35 dark:ring-accent-dark/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-none';
  const idleBtnClass =
    'hover:bg-charcoal/[0.06] dark:hover:bg-white/[0.08] text-charcoal/80 dark:text-text-dark/80';

  return (
    <div
      className={`flex items-center ${
        isMobileDock
          ? 'justify-between gap-1 px-1.5 py-1'
          : 'gap-1.5 px-3.5 py-1.5'
      }`}
    >
      <div className="relative flex-1 min-w-0">
        <div
          className={`flex items-center ${
            isMobileDock
              ? 'justify-between sm:justify-start gap-0 sm:gap-1.5 py-0.5 px-0.5'
              : 'gap-1.5 py-0.5 px-0.5'
          } overflow-x-auto no-scrollbar [&_svg]:h-5 [&_svg]:w-5`}
        >
          <button
            type="button"
            onClick={() => onToolChange(Tool.Text)}
            className={`${btnSize} flex items-center justify-center rounded-xl transition-all active:scale-90 shrink-0 cursor-pointer ${
              activeTool === Tool.Text ? activePillClass : idleBtnClass
            }`}
            aria-label="Text tool"
            title="Text tool"
          >
            {ICONS.text}
          </button>

          <div
            ref={drawingToolsRef}
            className={`relative shrink-0 inline-flex items-center rounded-xl transition-all ${
              isDrawingToolActive || isDrawingPopoverOpen ? activePillClass : idleBtnClass
            }`}
          >
            <button
              type="button"
              onClick={onActivateDrawingTool}
              className={`${
                isMobileDock ? 'min-w-[38px] min-h-[44px] px-1.5' : 'pl-2.5 pr-1.5 min-h-[36px]'
              } rounded-l-xl active:scale-95 transition-transform flex items-center justify-center cursor-pointer`}
              aria-label="Draw"
              title={
                isDrawingToolActive
                  ? 'Open drawing options'
                  : displayDrawingTool === Tool.Highlighter
                    ? 'Switch to highlighter'
                    : 'Switch to pen'
              }
            >
              {displayDrawingTool === Tool.Eraser
                ? ICONS.eraser
                : displayDrawingTool === Tool.Highlighter
                  ? ICONS.highlighter
                  : ICONS.pen}
            </button>
            <button
              type="button"
              onClick={onToggleDrawingPopover}
              className={`${
                isMobileDock ? 'min-w-[28px] min-h-[44px] pl-1 pr-1' : 'pl-1 pr-2 min-h-[36px]'
              } rounded-r-xl active:scale-95 transition-transform flex items-center justify-center gap-0.5 border-l border-current/15 cursor-pointer`}
              aria-label="Drawing tools"
              aria-expanded={isDrawingPopoverOpen}
              title="Drawing tools & ink options"
            >
              {displayDrawingTool !== Tool.Eraser && (
                <span
                  className="h-2.5 w-2.5 rounded-full ring-1 ring-black/20 dark:ring-white/30 shrink-0"
                  style={{ backgroundColor: drawingColor }}
                />
              )}
              <svg
                className={`!h-3 !w-3 opacity-65 transition-transform ${isMobileDock ? 'rotate-180' : ''}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>

          {isDrawingToolActive && isMobileDock && (
            <button
              type="button"
              onClick={() => onToolChange(activeTool === Tool.Eraser ? Tool.Pen : Tool.Eraser)}
              className={`${btnSize} flex items-center justify-center rounded-xl transition-all active:scale-90 shrink-0 ${
                activeTool === Tool.Eraser ? activePillClass : idleBtnClass
              }`}
              aria-label={activeTool === Tool.Eraser ? 'Switch to pen' : 'Eraser'}
              title={activeTool === Tool.Eraser ? 'Switch to pen' : 'Eraser'}
            >
              {activeTool === Tool.Eraser ? ICONS.pen : ICONS.eraser}
            </button>
          )}

          {isDrawingToolActive && (
            <button
              type="button"
              onClick={onUndoDrawing}
              disabled={!canUndoDrawing}
              className={`${btnSize} flex items-center justify-center rounded-xl ${idleBtnClass} active:scale-90 disabled:opacity-35 disabled:cursor-not-allowed transition-all shrink-0 cursor-pointer`}
              aria-label="Undo last stroke"
              title={`Undo last stroke (${undoShortcut})`}
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.85}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
              </svg>
            </button>
          )}

          <div className={`${isMobileDock ? 'hidden sm:block' : ''} h-5 w-px bg-charcoal/12 dark:bg-white/12 mx-0.5 shrink-0`} />

          {activeTool === Tool.Text && (
            <>
              <button
                type="button"
                aria-label="Bold"
                title="Bold"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onTextCommand('bold')}
                className={`${btnSize} flex items-center justify-center rounded-xl ${idleBtnClass} active:scale-90 transition-all shrink-0 cursor-pointer`}
              >
                {ICONS.bold}
              </button>
              <button
                type="button"
                aria-label="Italic"
                title="Italic"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onTextCommand('italic')}
                className={`${btnSize} flex items-center justify-center rounded-xl ${idleBtnClass} active:scale-90 transition-all shrink-0 cursor-pointer`}
              >
                {ICONS.italic}
              </button>
              <button
                type="button"
                aria-label="Strikethrough"
                title="Strikethrough"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onTextCommand('strikeThrough')}
                className={`${btnSize} flex items-center justify-center rounded-xl ${idleBtnClass} active:scale-90 transition-all shrink-0 cursor-pointer`}
              >
                {ICONS.strikethrough}
              </button>
              <button
                type="button"
                aria-label="Text color"
                title="Text color"
                ref={textColorButtonRef}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onToggleTextColorPopover}
                className={`${btnSize} flex items-center justify-center rounded-xl active:scale-90 transition-all shrink-0 cursor-pointer ${
                  isTextColorPopoverOpen ? activePillClass : idleBtnClass
                }`}
              >
                {ICONS.textColor}
              </button>
              <button
                type="button"
                aria-label="Bullet list"
                title="Bullet list"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onTextCommand('insertUnorderedList')}
                className={`${btnSize} flex items-center justify-center rounded-xl ${idleBtnClass} active:scale-90 transition-all shrink-0 cursor-pointer`}
              >
                {ICONS.bulletList}
              </button>

              <div className={`${isMobileDock ? 'hidden sm:block' : ''} h-5 w-px bg-charcoal/12 dark:bg-white/12 mx-0.5 shrink-0`} />
            </>
          )}

          <button
            type="button"
            onClick={onImageUploadClick}
            className={`${btnSize} flex items-center justify-center rounded-xl ${idleBtnClass} active:scale-90 transition-all shrink-0 cursor-pointer`}
            aria-label="Add image"
            title="Add image"
          >
            {ICONS.image}
          </button>
          <input type="file" accept="image/*" ref={imageInputRef} onChange={onImageUpload} className="hidden" />

          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onDictationToggle}
            disabled={dictationPhase === 'starting' || dictationPhase === 'transcribing'}
            className={`${btnSize} flex items-center justify-center rounded-xl active:scale-90 transition-[transform,background-color,color,box-shadow] duration-150 shrink-0 cursor-pointer disabled:cursor-default disabled:opacity-70 ${
              dictationPhase === 'recording'
                ? 'bg-coral text-white shadow-sm pulse-rec-animation'
                : dictationPhase === 'starting' || dictationPhase === 'transcribing'
                  ? 'text-accent dark:text-accent-dark bg-accent/10 dark:bg-accent-dark/15'
                  : idleBtnClass
            }`}
            aria-label={dictationPhase === 'recording' ? 'Stop dictating' : dictationPhase === 'starting' ? 'Opening microphone' : dictationPhase === 'transcribing' ? 'Transcribing dictation' : 'Dictate'}
            aria-pressed={dictationPhase === 'recording'}
            title={dictationPhase === 'recording' ? 'Stop dictating' : dictationPhase === 'starting' ? 'Opening microphone...' : dictationPhase === 'transcribing' ? 'Transcribing...' : 'Dictate'}
          >
            {dictationPhase === 'recording' ? ICONS.stop : dictationPhase === 'starting' || dictationPhase === 'transcribing' ? (
              <svg className="h-5 w-5 nota-dictation-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2.4" />
                <path d="M21 12a9 9 0 00-9-9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
              </svg>
            ) : ICONS.mic}
          </button>
        </div>

        {isMobileDock && isKeyboardOpen && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-paper/95 dark:from-paper-dark/95 to-transparent sm:hidden"
          />
        )}
      </div>

      {isMobileDock && isKeyboardOpen && onDismissKeyboard && (
        <button
          type="button"
          onClick={onDismissKeyboard}
          className="min-h-[44px] min-w-[44px] ml-0.5 flex items-center justify-center rounded-xl nota-keycap-secondary text-charcoal/80 dark:text-text-dark/80 active:scale-90 transition-all shrink-0"
          aria-label="Hide keyboard"
          title="Hide keyboard"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      )}
    </div>
  );
};

interface EditorToolbarProps extends Omit<EditorToolStripProps, 'isMobileDock' | 'isKeyboardOpen' | 'onDismissKeyboard'> {
  title: string;
  folderName: string;
  saveStatus: 'saved' | 'saving' | 'error';
  onRetrySave?: () => void;
  onBack: () => void;
  onTitleChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onTogglePaperPopover: () => void;
  onToggleExportPopover: () => void;
  onOpenThemeStudio?: () => void;
  paperToolsRef: React.RefObject<HTMLButtonElement | null>;
  isPaperPopoverOpen: boolean;
  paperPopoverContent: React.ReactNode;
  exportButtonRef: React.RefObject<HTMLButtonElement | null>;
  isExportPopoverOpen: boolean;
  exportPopoverContent: React.ReactNode;
  showInlineToolStrip: boolean;
}

const EditorToolbar: React.FC<EditorToolbarProps> = ({
  title,
  folderName,
  saveStatus,
  onRetrySave,
  onBack,
  onTitleChange,
  onTogglePaperPopover,
  onToggleExportPopover,
  onOpenThemeStudio,
  paperToolsRef,
  isPaperPopoverOpen,
  paperPopoverContent,
  exportButtonRef,
  isExportPopoverOpen,
  exportPopoverContent,
  showInlineToolStrip,
  ...toolStripProps
}) => {
  return (
    <header
      className="shrink-0 z-20 nota-header-surface border-b"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      <div className="flex items-center px-2.5 sm:px-4 py-2 sm:py-2.5 gap-1.5 sm:gap-3">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl nota-keycap-secondary text-charcoal dark:text-text-dark shrink-0 cursor-pointer"
          aria-label="Go back"
        >
          {React.cloneElement(ICONS.back, { className: 'h-5 w-5' })}
        </button>

        <div className="flex flex-col flex-1 min-w-0">
          <input
            type="text"
            value={title}
            onChange={onTitleChange}
            enterKeyHint="done"
            className="font-display font-bold text-lg sm:text-xl text-charcoal dark:text-text-dark bg-transparent focus:outline-none focus:bg-charcoal/[0.05] dark:focus:bg-white/[0.07] rounded-lg px-2 py-0.5 w-full transition-colors truncate tracking-[-0.015em]"
            placeholder="Untitled Note"
          />
          <p className="text-[11px] font-semibold text-charcoal/55 dark:text-text-dark/50 px-2 truncate">
            {folderName}
          </p>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          {saveStatus === 'saved' ? (
            <div
              className="flex items-center gap-1.5 text-[#17744B] dark:text-[#5EE2A8] bg-[#1F8A5B]/10 dark:bg-[#1F8A5B]/20 px-2 sm:px-2.5 py-1 rounded-full animate-saved-pop"
              aria-live="polite"
            >
              {React.cloneElement(ICONS.checkmark, { className: 'h-3.5 w-3.5' })}
              <span className="text-[11px] font-semibold hidden sm:inline">Saved</span>
            </div>
          ) : saveStatus === 'error' ? (
            <button
              type="button"
              onClick={onRetrySave}
              aria-label="Save failed, retry saving"
              className="text-xs sm:text-sm font-semibold text-coral bg-coral/12 hover:bg-coral/20 active:scale-95 px-3 py-1.5 rounded-full transition-all whitespace-nowrap cursor-pointer"
            >
              <span className="sm:hidden">Retry</span>
              <span className="hidden sm:inline">Save failed — Retry</span>
            </button>
          ) : (
            <span className="text-xs font-semibold text-charcoal/55 dark:text-text-dark/55 animate-pulse px-2" aria-live="polite">
              Saving…
            </span>
          )}

          <div className="relative">
            <button
              type="button"
              ref={exportButtonRef}
              data-export-trigger="editor"
              onClick={onToggleExportPopover}
              className={`min-h-[42px] min-w-[42px] md:px-3 flex items-center justify-center gap-1.5 rounded-xl transition-[transform,background-color,color,box-shadow,border-color] duration-150 cursor-pointer ${
                isExportPopoverOpen
                  ? 'bg-accent/15 text-accent dark:bg-accent-dark/25 dark:text-accent-dark ring-1 ring-accent/35'
                  : 'nota-keycap-secondary text-charcoal/85 dark:text-text-dark/85'
              }`}
              aria-label="Export note"
              aria-expanded={isExportPopoverOpen}
              aria-haspopup="dialog"
              title="Export note (.rtf / .txt)"
            >
              {React.cloneElement(ICONS.export, { className: 'h-5 w-5' })}
              <span className="hidden md:inline text-sm font-semibold">Export</span>
            </button>
            {isExportPopoverOpen && exportPopoverContent}
          </div>

          {onOpenThemeStudio && (
            <button
              type="button"
              data-theme-studio-trigger="editor"
              onClick={onOpenThemeStudio}
              className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl nota-keycap-secondary text-accent dark:text-accent-dark cursor-pointer"
              aria-label="Open Theme Studio"
              title="Themes & look"
            >
              {React.cloneElement(ICONS.palette, { className: 'h-5 w-5' })}
            </button>
          )}

          <div className="relative">
            <button
              type="button"
              ref={paperToolsRef}
              onClick={onTogglePaperPopover}
              className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl transition-all cursor-pointer ${
                isPaperPopoverOpen
                  ? 'bg-accent/15 text-accent dark:bg-accent-dark/25 dark:text-accent-dark ring-1 ring-accent/35'
                  : 'nota-keycap-secondary text-charcoal/80 dark:text-text-dark/80'
              }`}
              aria-label="Paper options"
              title="Paper & text options"
            >
              {React.cloneElement(ICONS.paperOptions, { className: 'h-5 w-5' })}
            </button>
            {isPaperPopoverOpen && paperPopoverContent}
          </div>
        </div>
      </div>

      {showInlineToolStrip && (
        <div className="border-t border-charcoal/[0.07] dark:border-white/[0.06] bg-paper-sheet/35 dark:bg-charcoal-dark/25">
          <EditorToolStrip {...toolStripProps} />
        </div>
      )}
    </header>
  );
};

export default EditorToolbar;
