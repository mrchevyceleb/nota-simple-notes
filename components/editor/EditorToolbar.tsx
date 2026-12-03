import React, { useMemo } from 'react';
import { Tool } from '../../types';
import { ICONS } from '../../constants';

export interface EditorToolStripProps {
  activeTool: Tool;
  displayDrawingTool: Tool;
  drawingColor: string;
  canUndoDrawing: boolean;
  isRecording: boolean;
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
  onRecordToggle: () => void;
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
  isRecording,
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
  onRecordToggle,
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

  // Mobile dock buttons fit all 9 Text-mode tools cleanly even on 360px-390px phones with >=44px height and zero ring clipping.
  const btnSize = isMobileDock
    ? 'min-h-[44px] min-w-[36px] px-1 py-2'
    : 'p-2.5 min-h-[38px] min-w-[36px]';

  return (
    <div
      className={`flex items-center ${
        isMobileDock
          ? 'justify-between gap-1 px-1.5 py-1'
          : 'gap-1.5 px-3 py-1.5'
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
            className={`${btnSize} flex items-center justify-center rounded-xl transition-all active:scale-90 shrink-0 ${
              activeTool === Tool.Text
                ? 'bg-accent/15 text-accent ring-1 ring-inset ring-accent/35 dark:bg-accent/25'
                : 'hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'
            }`}
            aria-label="Text tool"
            title="Text tool"
          >
            {ICONS.text}
          </button>

          <div
            ref={drawingToolsRef}
            className={`relative shrink-0 inline-flex items-center rounded-xl transition-all ${
              isDrawingToolActive || isDrawingPopoverOpen
                ? 'bg-accent/15 text-accent ring-1 ring-inset ring-accent/35 dark:bg-accent/25'
                : 'text-charcoal dark:text-text-dark hover:bg-black/5 dark:hover:bg-white/10'
            }`}
          >
            <button
              type="button"
              onClick={onActivateDrawingTool}
              className={`${
                isMobileDock ? 'min-w-[38px] min-h-[44px] px-1.5' : 'pl-2.5 pr-1.5 min-h-[38px]'
              } rounded-l-xl active:scale-95 transition-transform flex items-center justify-center`}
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
                isMobileDock ? 'min-w-[28px] min-h-[44px] pl-1 pr-1' : 'pl-1 pr-2 min-h-[38px]'
              } rounded-r-xl active:scale-95 transition-transform flex items-center justify-center gap-0.5 border-l border-current/15`}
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
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>

          {isDrawingToolActive && isMobileDock && (
            <button
              type="button"
              onClick={() => onToolChange(activeTool === Tool.Eraser ? Tool.Pen : Tool.Eraser)}
              className={`${btnSize} flex items-center justify-center rounded-xl transition-all active:scale-90 shrink-0 ${
                activeTool === Tool.Eraser
                  ? 'bg-accent/15 text-accent ring-1 ring-inset ring-accent/35 dark:bg-accent/25'
                  : 'hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'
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
              className={`${btnSize} flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 disabled:opacity-35 disabled:cursor-not-allowed transition-all shrink-0 text-charcoal dark:text-text-dark`}
              aria-label="Undo last stroke"
              title="Undo last stroke (Ctrl/Cmd+Z)"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
              </svg>
            </button>
          )}

          <div className={`${isMobileDock ? 'hidden sm:block' : ''} h-6 w-px bg-chrome/70 dark:bg-border-dark/70 mx-0.5 shrink-0`} />

          {activeTool === Tool.Text && (
            <>
              <button
                type="button"
                aria-label="Bold"
                title="Bold"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onTextCommand('bold')}
                className={`${btnSize} flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark`}
              >
                {ICONS.bold}
              </button>
              <button
                type="button"
                aria-label="Italic"
                title="Italic"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onTextCommand('italic')}
                className={`${btnSize} flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark`}
              >
                {ICONS.italic}
              </button>
              <button
                type="button"
                aria-label="Strikethrough"
                title="Strikethrough"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onTextCommand('strikeThrough')}
                className={`${btnSize} flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark`}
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
                className={`${btnSize} flex items-center justify-center rounded-xl active:scale-90 transition-all shrink-0 ${
                  isTextColorPopoverOpen
                    ? 'bg-accent/15 text-accent ring-1 ring-inset ring-accent/35 dark:bg-accent/25'
                    : 'hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'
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
                className={`${btnSize} flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark`}
              >
                {ICONS.bulletList}
              </button>

              <div className={`${isMobileDock ? 'hidden sm:block' : ''} h-6 w-px bg-chrome/70 dark:bg-border-dark/70 mx-0.5 shrink-0`} />
            </>
          )}

          <button
            type="button"
            onClick={onImageUploadClick}
            className={`${btnSize} flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark`}
            aria-label="Add image"
            title="Add image"
          >
            {ICONS.image}
          </button>
          <input type="file" accept="image/*" ref={imageInputRef} onChange={onImageUpload} className="hidden" />

          <button
            type="button"
            onClick={onRecordToggle}
            className={`${btnSize} flex items-center justify-center rounded-xl active:scale-90 transition-all shrink-0 ${
              isRecording
                ? 'text-coral bg-coral/10 pulse-rec-animation'
                : 'hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'
            }`}
            aria-label={isRecording ? 'Stop recording' : 'Start recording'}
            title={isRecording ? 'Stop recording' : 'Voice memo'}
          >
            {isRecording ? ICONS.stop : ICONS.mic}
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
          className="min-h-[44px] min-w-[44px] ml-0.5 flex items-center justify-center rounded-xl bg-chrome/45 dark:bg-charcoal-dark text-charcoal/75 dark:text-text-dark/80 active:scale-90 transition-all shrink-0"
          aria-label="Hide keyboard"
          title="Hide keyboard"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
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
  paperToolsRef: React.RefObject<HTMLButtonElement | null>;
  isPaperPopoverOpen: boolean;
  paperPopoverContent: React.ReactNode;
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
  paperToolsRef,
  isPaperPopoverOpen,
  paperPopoverContent,
  showInlineToolStrip,
  ...toolStripProps
}) => {
  return (
    <header
      className="shrink-0 z-20 bg-paper/95 dark:bg-paper-dark/95 backdrop-blur-md border-b border-chrome/70 dark:border-border-dark/70"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      <div className="flex items-center px-2 sm:px-4 py-2 sm:py-2.5 gap-1.5 sm:gap-3">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark"
          aria-label="Go back"
        >
          {ICONS.back}
        </button>
        <div className="flex flex-col flex-1 min-w-0">
          <input
            type="text"
            value={title}
            onChange={onTitleChange}
            enterKeyHint="done"
            className="font-sans font-bold text-base sm:text-lg bg-transparent focus:outline-none focus:bg-black/[0.04] dark:focus:bg-white/[0.06] rounded-lg px-2 py-0.5 w-full transition-colors truncate"
            placeholder="Untitled Note"
          />
          <p className="text-[11px] font-medium text-charcoal/50 dark:text-text-dark/50 px-2 truncate">{folderName}</p>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          {saveStatus === 'saved' ? (
            <div className="flex items-center gap-1.5 text-emerald-600/80 dark:text-emerald-400/85 animate-saved-pop px-1" aria-live="polite">
              {React.cloneElement(ICONS.checkmark, { className: 'h-4 w-4' })}
              <span className="text-xs font-semibold hidden sm:inline">Saved</span>
            </div>
          ) : saveStatus === 'error' ? (
            <button
              type="button"
              onClick={onRetrySave}
              aria-label="Save failed, retry saving"
              className="text-xs sm:text-sm font-semibold text-coral bg-coral/10 hover:bg-coral/20 active:scale-95 px-2.5 py-1.5 rounded-full transition-all whitespace-nowrap"
            >
              <span className="sm:hidden">Retry</span>
              <span className="hidden sm:inline">Save failed — Retry</span>
            </button>
          ) : (
            <span className="text-xs font-medium text-charcoal/55 dark:text-text-dark/55 animate-pulse px-1" aria-live="polite">
              Saving…
            </span>
          )}

          <div className="relative">
            <button
              type="button"
              ref={paperToolsRef}
              onClick={onTogglePaperPopover}
              className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-all active:scale-90 ${
                isPaperPopoverOpen
                  ? 'bg-accent/15 text-accent dark:bg-accent/25'
                  : 'hover:bg-black/5 dark:hover:bg-white/10 text-charcoal/75 dark:text-text-dark/75'
              }`}
              aria-label="Paper options"
              title="Paper & text options"
            >
              {ICONS.paperOptions}
            </button>
            {isPaperPopoverOpen && paperPopoverContent}
          </div>
        </div>
      </div>

      {showInlineToolStrip && (
        <div className="border-t border-chrome/60 dark:border-border-dark/60">
          <EditorToolStrip {...toolStripProps} />
        </div>
      )}
    </header>
  );
};

export default EditorToolbar;
