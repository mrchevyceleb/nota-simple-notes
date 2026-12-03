import React, { useMemo } from 'react';
import { Tool } from '../../types';
import { ICONS } from '../../constants';

interface EditorToolbarProps {
  title: string;
  folderName: string;
  saveStatus: 'saved' | 'saving' | 'error';
  onRetrySave?: () => void;
  activeTool: Tool;
  displayDrawingTool: Tool;
  drawingColor: string;
  canUndoDrawing: boolean;
  isRecording: boolean;
  isDrawingPopoverOpen: boolean;
  isTextColorPopoverOpen: boolean;
  onBack: () => void;
  onTitleChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onToolChange: (tool: Tool) => void;
  onActivateDrawingTool: () => void;
  onToggleDrawingPopover: () => void;
  onUndoDrawing: () => void;
  onToggleTextColorPopover: () => void;
  onTogglePaperPopover: () => void;
  onTextCommand: (command: 'bold' | 'italic' | 'strikeThrough' | 'insertUnorderedList') => void;
  onImageUploadClick: () => void;
  onRecordToggle: () => void;
  drawingToolsRef: React.RefObject<HTMLDivElement | null>;
  paperToolsRef: React.RefObject<HTMLButtonElement | null>;
  textColorButtonRef: React.RefObject<HTMLButtonElement | null>;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  isPaperPopoverOpen: boolean;
  paperPopoverContent: React.ReactNode;
  onImageUpload: (event: React.ChangeEvent<HTMLInputElement>) => void;
}

const EditorToolbar: React.FC<EditorToolbarProps> = ({
  title,
  folderName,
  saveStatus,
  onRetrySave,
  activeTool,
  displayDrawingTool,
  drawingColor,
  canUndoDrawing,
  isRecording,
  isDrawingPopoverOpen,
  isTextColorPopoverOpen,
  onBack,
  onTitleChange,
  onToolChange,
  onActivateDrawingTool,
  onToggleDrawingPopover,
  onUndoDrawing,
  onToggleTextColorPopover,
  onTogglePaperPopover,
  onTextCommand,
  onImageUploadClick,
  onRecordToggle,
  drawingToolsRef,
  paperToolsRef,
  textColorButtonRef,
  imageInputRef,
  isPaperPopoverOpen,
  paperPopoverContent,
  onImageUpload,
}) => {
  const isDrawingToolActive = useMemo(() => [Tool.Pen, Tool.Highlighter, Tool.Eraser].includes(activeTool), [activeTool]);

  return (
    <header className="shrink-0 z-20 bg-paper/90 dark:bg-paper-dark/90 backdrop-blur-md sticky top-0 border-b border-chrome/70 dark:border-border-dark/70">
      <div className="flex items-center px-2.5 sm:px-4 py-2.5 gap-2 sm:gap-3">
        <button
          type="button"
          onClick={onBack}
          className="p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark"
          aria-label="Go back"
        >
          {ICONS.back}
        </button>
        <div className="flex flex-col flex-1 min-w-0">
          <input
            type="text"
            value={title}
            onChange={onTitleChange}
            className="font-sans font-bold text-base sm:text-lg bg-transparent focus:outline-none focus:bg-black/[0.04] dark:focus:bg-white/[0.06] rounded-lg px-2 py-0.5 w-full transition-colors truncate"
            placeholder="Untitled Note"
          />
          <p className="text-[11px] font-medium text-charcoal/50 dark:text-text-dark/50 px-2 truncate">{folderName}</p>
        </div>
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {saveStatus === 'saved' ? (
            <div className="flex items-center gap-1.5 text-emerald-600/80 dark:text-emerald-400/85 animate-saved-pop" aria-live="polite">
              {React.cloneElement(ICONS.checkmark, { className: 'h-4 w-4' })}
              <span className="text-xs font-semibold hidden sm:inline">Saved</span>
            </div>
          ) : saveStatus === 'error' ? (
            <button
              type="button"
              onClick={onRetrySave}
              aria-label="Save failed, retry saving"
              className="text-xs sm:text-sm font-semibold text-coral bg-coral/10 hover:bg-coral/20 active:scale-95 px-2.5 py-1 rounded-full transition-all whitespace-nowrap"
            >
              <span className="sm:hidden">Retry</span>
              <span className="hidden sm:inline">Save failed — Retry</span>
            </button>
          ) : (
            <span className="text-xs font-medium text-charcoal/55 dark:text-text-dark/55 animate-pulse" aria-live="polite">
              Saving…
            </span>
          )}

          <div className="relative">
            <button
              type="button"
              ref={paperToolsRef}
              onClick={onTogglePaperPopover}
              className={`p-2 rounded-xl transition-all active:scale-90 ${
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

      <div className="border-t border-chrome/60 dark:border-border-dark/60">
        <div className="flex items-center gap-0.5 sm:gap-1.5 px-2 sm:px-3 py-1.5 overflow-x-auto no-scrollbar [&_svg]:h-5 [&_svg]:w-5 sm:[&_svg]:h-6 sm:[&_svg]:w-6">
          <button
            type="button"
            onClick={() => onToolChange(Tool.Text)}
            className={`p-1.5 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl transition-all active:scale-90 shrink-0 ${
              activeTool === Tool.Text
                ? 'bg-accent/15 text-accent ring-1 ring-accent/25 dark:bg-accent/25'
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
                ? 'bg-accent/15 text-accent ring-1 ring-accent/25 dark:bg-accent/25'
                : 'text-charcoal dark:text-text-dark hover:bg-black/5 dark:hover:bg-white/10'
            }`}
          >
            <button
              type="button"
              onClick={onActivateDrawingTool}
              className="pl-1.5 pr-1 sm:pl-2.5 sm:pr-1.5 py-1.5 sm:py-2.5 min-h-[36px] rounded-l-xl active:scale-95 transition-transform flex items-center"
              aria-label="Draw"
              title={
                isDrawingToolActive
                  ? 'Open drawing options'
                  : displayDrawingTool === Tool.Highlighter
                    ? 'Switch to highlighter'
                    : 'Switch to pen'
              }
            >
              {displayDrawingTool === Tool.Eraser ? ICONS.eraser : displayDrawingTool === Tool.Highlighter ? ICONS.highlighter : ICONS.pen}
            </button>
            <button
              type="button"
              onClick={onToggleDrawingPopover}
              className="pl-1 pr-1.5 sm:pl-1 sm:pr-2 py-1.5 sm:py-2.5 min-h-[36px] rounded-r-xl active:scale-95 transition-transform flex items-center gap-0.5 sm:gap-1 border-l border-current/15"
              aria-label="Drawing tools"
              aria-expanded={isDrawingPopoverOpen}
              title="Drawing tools & ink options"
            >
              {displayDrawingTool !== Tool.Eraser && (
                <span
                  className="h-2.5 w-2.5 rounded-full ring-1 ring-black/15 dark:ring-white/25 shrink-0"
                  style={{ backgroundColor: drawingColor }}
                />
              )}
              <svg className="!h-3 !w-3 opacity-65" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>

          {isDrawingToolActive && (
            <button
              type="button"
              onClick={onUndoDrawing}
              disabled={!canUndoDrawing}
              className="p-1.5 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 disabled:opacity-35 disabled:cursor-not-allowed transition-all shrink-0 text-charcoal dark:text-text-dark"
              aria-label="Undo last stroke"
              title="Undo last stroke (Ctrl/Cmd+Z)"
            >
              <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
              </svg>
            </button>
          )}

          <div className="h-5 sm:h-6 w-px bg-chrome/70 dark:bg-border-dark/70 mx-0.5 shrink-0" />

          {activeTool === Tool.Text && (
            <>
              <button type="button" aria-label="Bold" title="Bold" onMouseDown={(e) => { e.preventDefault(); onTextCommand('bold'); }} className="p-1 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark">{ICONS.bold}</button>
              <button type="button" aria-label="Italic" title="Italic" onMouseDown={(e) => { e.preventDefault(); onTextCommand('italic'); }} className="p-1 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark">{ICONS.italic}</button>
              <button type="button" aria-label="Strikethrough" title="Strikethrough" onMouseDown={(e) => { e.preventDefault(); onTextCommand('strikeThrough'); }} className="p-1 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark">{ICONS.strikethrough}</button>
              <button type="button" aria-label="Text color" title="Text color" ref={textColorButtonRef} onMouseDown={(e) => { e.preventDefault(); onToggleTextColorPopover(); }} className={`p-1 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl active:scale-90 transition-all shrink-0 ${isTextColorPopoverOpen ? 'bg-accent/15 text-accent dark:bg-accent/25' : 'hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'}`}>{ICONS.textColor}</button>
              <button type="button" aria-label="Bullet list" title="Bullet list" onMouseDown={(e) => { e.preventDefault(); onTextCommand('insertUnorderedList'); }} className="p-1 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark">{ICONS.bulletList}</button>

              <div className="h-5 sm:h-6 w-px bg-chrome/70 dark:bg-border-dark/70 mx-0.5 shrink-0" />
            </>
          )}

          <button type="button" onClick={onImageUploadClick} className="p-1.5 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all shrink-0 text-charcoal dark:text-text-dark" aria-label="Add image" title="Add image">{ICONS.image}</button>
          <input type="file" accept="image/*" ref={imageInputRef} onChange={onImageUpload} className="hidden" />

          <button type="button" onClick={onRecordToggle} className={`p-1.5 sm:p-2.5 min-h-[36px] min-w-[30px] flex items-center justify-center rounded-xl active:scale-90 transition-all shrink-0 ${isRecording ? 'text-coral bg-coral/10 pulse-rec-animation' : 'hover:bg-black/5 dark:hover:bg-white/10 text-charcoal dark:text-text-dark'}`} aria-label={isRecording ? 'Stop recording' : 'Start recording'} title={isRecording ? 'Stop recording' : 'Voice memo'}>
            {isRecording ? ICONS.stop : ICONS.mic}
          </button>
        </div>
      </div>
    </header>
  );
};

export default EditorToolbar;
