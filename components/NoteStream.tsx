import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { NoteWithFolder } from '../App';
import { Note, TextBlock, CanvasTextBlock, CanvasDrawingBlock, DrawingBlock } from '../types';
import { ICONS, FOLDER_COLOR_VALUES } from '../constants';
import { ViewMode } from '../hooks/useViewMode';
import { useOnClickOutside } from '../hooks/useOnClickOutside';

const getPlainText = (html: string | undefined) => {
    if (!html) return '';
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return text.length > 150 ? text.substring(0, 150) : text;
};

const getNoteTextPreview = (note: Note): string => {
    const textBlock = note.content.find(b => b.type === 'text' || b.type === 'canvas-text') as TextBlock | CanvasTextBlock | undefined;
    return getPlainText(textBlock?.content);
};

const noteHasDrawing = (note: Note): boolean => {
    return (note.content || []).some(
        b => (b.type === 'canvas-drawing' && (b as CanvasDrawingBlock).paths.length > 0)
            || (b.type === 'drawing' && (b as DrawingBlock).paths.length > 0)
    );
};

const formatRelativeDate = (iso: string, nowMs: number): string => {
    const date = new Date(iso);
    const diffMs = nowMs - date.getTime();
    if (diffMs < 60_000) return 'Just now';
    if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
    const now = new Date(nowMs);
    const isSameDay = date.toDateString() === now.toDateString();
    if (isSameDay) {
        return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    const sameYear = date.getFullYear() === now.getFullYear();
    return date.toLocaleDateString('en-US', sameYear
        ? { month: 'short', day: 'numeric' }
        : { month: 'short', day: 'numeric', year: 'numeric' });
};

const SketchBadge: React.FC = () => (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-accent/10 text-accent text-[10px] font-semibold shrink-0">
        <svg className="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.536L16.732 3.732z" />
        </svg>
        Sketch
    </span>
);

const NotePreviewGrid: React.FC<{ note: NoteWithFolder; accentColor: string; showNoteColorLabels: boolean; showFolderPill: boolean; relativeDate: string; onOpen: (e: React.MouseEvent<HTMLButtonElement>) => void; }> = React.memo(({ note, accentColor, showNoteColorLabels, showFolderPill, relativeDate, onOpen }) => {
    const textPreview = getNoteTextPreview(note);
    const hasSketch = noteHasDrawing(note);

    return (
        <div className="bg-white dark:bg-charcoal-dark rounded-2xl shadow-card hover:shadow-card-hover dark:shadow-card-dark dark:hover:shadow-card-hover-dark transition-all duration-200 overflow-hidden h-48 sm:h-52 flex flex-col border border-chrome/50 dark:border-border-dark/50">
            {showNoteColorLabels && (
                <div className="h-1 w-full shrink-0" style={{ backgroundColor: accentColor }} />
            )}
            <div className="p-3.5 sm:p-4 flex-grow flex flex-col min-h-0">
                <h3 className="font-semibold font-sans text-[14.5px] sm:text-[15px] leading-snug text-charcoal dark:text-text-dark mb-1.5 line-clamp-2 pr-7">
                    <button
                        type="button"
                        onClick={onOpen}
                        className="text-left cursor-pointer md:cursor-grab active:md:cursor-grabbing focus:outline-none after:content-[''] after:absolute after:inset-0 after:z-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
                    >
                        {note.title || 'Untitled Note'}
                    </button>
                </h3>
                <p className="text-[12.5px] sm:text-[13px] text-charcoal/65 dark:text-text-dark/65 line-clamp-3 leading-relaxed flex-grow">
                    {textPreview || (hasSketch
                        ? <span className="italic text-accent/80">Handwritten sketch</span>
                        : <span className="italic text-charcoal/45 dark:text-text-dark/45">Blank page</span>
                    )}
                </p>
                {hasSketch && (
                    <div className="mt-1.5 flex items-center gap-1.5">
                        <SketchBadge />
                    </div>
                )}
                <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-chrome/35 dark:border-border-dark/35">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        {showFolderPill && (
                            <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-charcoal/70 dark:text-text-dark/70 min-w-0">
                                <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: accentColor }} />
                                <span className="truncate">{note.folderName}</span>
                            </span>
                        )}
                    </div>
                    <p className="text-[10.5px] text-charcoal/65 dark:text-text-dark/65 font-medium tracking-wide shrink-0">
                        {relativeDate}
                    </p>
                </div>
            </div>
        </div>
    );
});

const NotePreviewList: React.FC<{ note: NoteWithFolder; accentColor: string; showNoteColorLabels: boolean; showFolderPill: boolean; relativeDate: string; onOpen: (e: React.MouseEvent<HTMLButtonElement>) => void; }> = React.memo(({ note, accentColor, showNoteColorLabels, showFolderPill, relativeDate, onOpen }) => {
    const textPreview = getNoteTextPreview(note);
    const hasSketch = noteHasDrawing(note);

    return (
        <div className="bg-white dark:bg-charcoal-dark rounded-2xl shadow-card hover:shadow-card-hover dark:shadow-card-dark dark:hover:shadow-card-hover-dark transition-all duration-200 flex items-stretch overflow-hidden border border-chrome/50 dark:border-border-dark/50">
            {showNoteColorLabels && (
                <div className="w-1 shrink-0" style={{ backgroundColor: accentColor }} />
            )}
            <div className="flex-grow min-w-0 flex items-center p-3.5 sm:p-4 pr-12 sm:pr-20">
                <div className="flex-grow min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <h3 className="font-semibold font-sans text-[15px] truncate text-charcoal dark:text-text-dark">
                            <button
                                type="button"
                                onClick={onOpen}
                                className="text-left max-w-full truncate cursor-pointer md:cursor-grab active:md:cursor-grabbing focus:outline-none after:content-[''] after:absolute after:inset-0 after:z-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
                            >
                                {note.title || 'Untitled Note'}
                            </button>
                        </h3>
                        {hasSketch && <SketchBadge />}
                    </div>
                    <p className="text-[13px] text-charcoal/65 dark:text-text-dark/65 truncate mt-0.5">
                        {textPreview || (hasSketch
                            ? <span className="italic text-accent/80">Handwritten sketch</span>
                            : <span className="italic text-charcoal/45 dark:text-text-dark/45">Blank page</span>
                        )}
                    </p>
                    <div className="flex sm:hidden items-center gap-2 mt-1.5 text-[11px] text-charcoal/70 dark:text-text-dark/70 min-w-0">
                        {showFolderPill && (
                            <span className="inline-flex items-center gap-1 min-w-0 max-w-[140px]">
                                <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: accentColor }} />
                                <span className="truncate font-medium">{note.folderName}</span>
                            </span>
                        )}
                        <span className="shrink-0 font-medium">{relativeDate}</span>
                    </div>
                </div>
                <div className="ml-3 shrink-0 hidden sm:flex items-center gap-3 min-w-0">
                    {showFolderPill && (
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-chrome/40 dark:bg-border-dark/40 text-charcoal/75 dark:text-text-dark/75 max-w-[140px]">
                            <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: accentColor }} />
                            <span className="truncate">{note.folderName}</span>
                        </span>
                    )}
                    <p className="text-[11px] text-charcoal/65 dark:text-text-dark/65 font-medium tracking-wide shrink-0">
                        {relativeDate}
                    </p>
                </div>
            </div>
        </div>
    );
});

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

interface NoteCardProps {
    note: NoteWithFolder;
    viewMode: ViewMode;
    onSelect: () => void;
    onTogglePin: (noteId: string, folderId: string) => void;
    onDelete: () => void;
    showNoteColorLabels: boolean;
    showFolderPill: boolean;
    relativeDate: string;
}

const NoteCard: React.FC<NoteCardProps> = React.memo(({ note, viewMode, onSelect, onTogglePin, onDelete, showNoteColorLabels, showFolderPill, relativeDate }) => {
    const commonButtonClasses = "p-1.5 bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-sm rounded-lg text-charcoal/55 dark:text-text-dark/55 transition-all duration-150 shadow-sm border border-chrome/40 dark:border-border-dark/40";
    const pinButtonClasses = `${commonButtonClasses} hover:bg-accent/10 hover:text-accent hover:scale-105 active:scale-95`;
    const deleteButtonClasses = `${commonButtonClasses} hover:bg-coral/10 hover:text-coral hover:scale-105 active:scale-95`;

    const rawColorIndex = note.folderColorIndex ?? 0;
    const safeColorIndex = ((rawColorIndex % FOLDER_COLOR_VALUES.length) + FOLDER_COLOR_VALUES.length) % FOLDER_COLOR_VALUES.length;
    const accentColor = FOLDER_COLOR_VALUES[safeColorIndex];

    const handleDragStart = (e: React.DragEvent) => {
        e.dataTransfer.setData('text/plain', note.id);
        e.dataTransfer.effectAllowed = 'move';
    };

    const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
    const pressTimer = useRef<number | null>(null);
    const pressOrigin = useRef<{ x: number; y: number } | null>(null);
    const longPressed = useRef(false);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => () => {
        if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    }, []);

    useEffect(() => {
        if (!menu) return;
        const previouslyFocused = document.activeElement as HTMLElement | null;
        menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
        return () => previouslyFocused?.focus();
    }, [menu]);

    const cancelPress = () => {
        if (pressTimer.current !== null) {
            window.clearTimeout(pressTimer.current);
            pressTimer.current = null;
        }
    };

    const handlePointerDown = (e: React.PointerEvent) => {
        longPressed.current = false;
        if (e.pointerType !== 'touch') return;
        if ((e.target as HTMLElement).closest('.note-action-btn')) return;
        const origin = { x: e.clientX, y: e.clientY };
        pressOrigin.current = origin;
        cancelPress();
        pressTimer.current = window.setTimeout(() => {
            pressTimer.current = null;
            longPressed.current = true;
            setMenu(origin);
        }, LONG_PRESS_MS);
    };

    const handlePointerMove = (e: React.PointerEvent) => {
        const origin = pressOrigin.current;
        if (origin && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > LONG_PRESS_MOVE_TOLERANCE_PX) {
            cancelPress();
        }
    };

    const handleContextMenu = (e: React.MouseEvent) => {
        e.preventDefault();
        cancelPress();
        setMenu({ x: e.clientX, y: e.clientY });
    };

    const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            setMenu(null);
            return;
        }
        const forward = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey);
        const backward = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey);
        if (!forward && !backward) return;
        e.preventDefault();
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = index < 0 ? 0 : (index + (forward ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
    };

    const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        if (longPressed.current) {
            longPressed.current = false;
            if (e.detail > 0) {
                return;
            }
        }
        onSelect();
    };

    return (
        <article
            className="relative group rounded-2xl"
            draggable
            onDragStart={handleDragStart}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={cancelPress}
            onPointerCancel={cancelPress}
            onContextMenu={handleContextMenu}
            style={{ WebkitTouchCallout: 'none' }}
        >
            <div className="w-full h-full text-left rounded-2xl transform transition-transform duration-200 group-hover:-translate-y-0.5 group-active:scale-[0.99]">
                {viewMode === 'grid'
                    ? <NotePreviewGrid note={note} accentColor={accentColor} showNoteColorLabels={showNoteColorLabels} showFolderPill={showFolderPill} relativeDate={relativeDate} onOpen={handleClick} />
                    : <NotePreviewList note={note} accentColor={accentColor} showNoteColorLabels={showNoteColorLabels} showFolderPill={showFolderPill} relativeDate={relativeDate} onOpen={handleClick} />}
            </div>

            {/* Desktop hover action buttons */}
            <div className={`hidden md:flex absolute items-center gap-1.5 z-[1] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-all duration-200 pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto ${
                viewMode === 'grid'
                    ? 'top-3 right-3 flex-row'
                    : 'top-1/2 -translate-y-1/2 right-3 flex-row'
            }`}>
                <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onTogglePin(note.id, note.folderId); }}
                    className={`${pinButtonClasses} note-action-btn`}
                    aria-label={note.is_pinned ? 'Unpin note' : 'Pin note'}
                >
                    {note.is_pinned
                        ? React.cloneElement(ICONS.pinFilled, { className: 'h-4 w-4 text-accent' })
                        : React.cloneElement(ICONS.pin, { className: 'h-4 w-4' })}
                </button>
                <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onDelete(); }}
                    className={`${deleteButtonClasses} note-action-btn`}
                    aria-label="Delete note"
                >
                    {React.cloneElement(ICONS.trash, { className: 'h-4 w-4' })}
                </button>
            </div>

            {/* Mobile touch-accessible options trigger */}
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    setMenu({ x: rect.left, y: rect.bottom + 4 });
                }}
                className={`md:hidden note-action-btn absolute z-[1] p-1.5 rounded-lg text-charcoal/40 dark:text-text-dark/40 hover:text-charcoal dark:hover:text-text-dark hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all ${
                    viewMode === 'grid' ? 'top-2.5 right-2' : 'top-1/2 -translate-y-1/2 right-2'
                }`}
                aria-label={`Note options for ${note.title || 'Untitled Note'}`}
            >
                {React.cloneElement(ICONS.ellipsisVertical, { className: 'h-4 w-4' })}
            </button>

            {/* Pinned indicator badge */}
            {note.is_pinned && (
                <div className="absolute top-3 right-9 md:right-3 opacity-100 md:group-hover:opacity-0 transition-opacity duration-200 pointer-events-none">
                    <div className="p-1 bg-accent/12 rounded-lg">
                        {React.cloneElement(ICONS.pinFilled, { className: 'h-3.5 w-3.5 text-accent' })}
                    </div>
                </div>
            )}

            {menu && createPortal(
                <>
                    <div
                        className="fixed inset-0 z-[60]"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => { e.stopPropagation(); setMenu(null); }}
                        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu(null); }}
                    />
                    <div
                        ref={menuRef}
                        role="menu"
                        onKeyDown={handleMenuKeyDown}
                        className="fixed z-[61] min-w-40 p-1.5 flex flex-col gap-1 rounded-2xl bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md shadow-xl border border-chrome/50 dark:border-border-dark/50 animate-slide-in-down"
                        style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 176)), top: Math.max(8, Math.min(menu.y, window.innerHeight - 110)) }}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                        onContextMenu={(e) => e.stopPropagation()}
                    >
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => { setMenu(null); onTogglePin(note.id, note.folderId); }}
                            className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium text-charcoal dark:text-text-dark hover:bg-accent/10 transition-colors"
                        >
                            {React.cloneElement(note.is_pinned ? ICONS.pinFilled : ICONS.pin, { className: 'h-4 w-4' })}
                            {note.is_pinned ? 'Unpin note' : 'Pin note'}
                        </button>
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => { setMenu(null); onDelete(); }}
                            className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium text-coral hover:bg-coral/10 transition-colors"
                        >
                            {React.cloneElement(ICONS.trash, { className: 'h-4 w-4' })}
                            Delete note
                        </button>
                    </div>
                </>,
                document.body
            )}
        </article>
    );
}, (prevProps, nextProps) =>
    prevProps.note.id === nextProps.note.id &&
    prevProps.note.updated_at === nextProps.note.updated_at &&
    prevProps.note.title === nextProps.note.title &&
    prevProps.note.is_pinned === nextProps.note.is_pinned &&
    prevProps.note.folderId === nextProps.note.folderId &&
    prevProps.note.folderName === nextProps.note.folderName &&
    prevProps.note.folderColorIndex === nextProps.note.folderColorIndex &&
    prevProps.note.content.length === nextProps.note.content.length &&
    prevProps.viewMode === nextProps.viewMode &&
    prevProps.showNoteColorLabels === nextProps.showNoteColorLabels &&
    prevProps.showFolderPill === nextProps.showFolderPill &&
    prevProps.relativeDate === nextProps.relativeDate
);

interface NoteStreamProps {
    title: string;
    showFolderPills: boolean;
    notes: NoteWithFolder[];
    onSelectNote: (note: NoteWithFolder) => void;
    onAddNote: () => void;
    onDeleteNote: (noteId: string, folderId: string) => void;
    onTogglePin: (noteId: string, folderId: string) => void;
    onMenuClick: () => void;
    viewMode: ViewMode;
    onToggleViewMode: () => void;
    showNoteColorLabels: boolean;
    searchQuery: string;
    onSearchChange: (query: string) => void;
}

const NoteStream: React.FC<NoteStreamProps> = ({ title, showFolderPills, notes, onSelectNote, onAddNote, onDeleteNote, onTogglePin, onMenuClick, viewMode, onToggleViewMode, showNoteColorLabels, searchQuery, onSearchChange }) => {
    const [noteToDelete, setNoteToDelete] = useState<NoteWithFolder | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const confirmationModalRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    useOnClickOutside(confirmationModalRef, () => setNoteToDelete(null));

    useEffect(() => {
        const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
        return () => window.clearInterval(id);
    }, []);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                searchInputRef.current?.focus();
            } else if (e.key === 'Escape' && noteToDelete) {
                setNoteToDelete(null);
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [noteToDelete]);

    const pinnedNotes = notes.filter(n => n.is_pinned);
    const otherNotes = notes.filter(n => !n.is_pinned);

    const confirmDelete = () => {
        if (noteToDelete) {
            onDeleteNote(noteToDelete.id, noteToDelete.folderId);
            setNoteToDelete(null);
        }
    };

    const renderNotes = (notesToRender: NoteWithFolder[]) => {
        const gridClasses = "grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-5";
        const listClasses = "flex flex-col gap-3";

        return (
            <div className={viewMode === 'grid' ? gridClasses : listClasses}>
                {notesToRender.map(note => (
                    <NoteCard
                        key={note.id}
                        note={note}
                        viewMode={viewMode}
                        onSelect={() => onSelectNote(note)}
                        onTogglePin={onTogglePin}
                        onDelete={() => setNoteToDelete(note)}
                        showNoteColorLabels={showNoteColorLabels}
                        showFolderPill={showFolderPills}
                        relativeDate={formatRelativeDate(note.updated_at, nowMs)}
                    />
                ))}
            </div>
        );
    };

    const SectionHeader: React.FC<{ children: React.ReactNode }> = ({ children }) => (
        <div className="flex items-center gap-3 mb-4">
            <h2 className="text-xs font-semibold font-sans uppercase tracking-wider text-charcoal/50 dark:text-text-dark/50">
                {children}
            </h2>
            <div className="flex-grow h-px bg-gradient-to-r from-chrome/60 dark:from-border-dark/60 to-transparent" />
        </div>
    );

    return (
        <>
            <div className="px-4 pb-8 sm:px-6 lg:px-8 w-full animate-slide-in-right">
                <header className="sticky top-0 bg-paper/90 dark:bg-paper-dark/90 backdrop-blur-md z-20 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 py-3.5 sm:py-4 mb-6 sm:mb-8 border-b border-chrome/60 dark:border-border-dark/60 space-y-2.5 sm:space-y-0">
                    <div className="flex items-center justify-between gap-2 sm:gap-4">
                        <div className="flex items-center gap-2.5 sm:gap-3 flex-1 min-w-0">
                            <button
                                type="button"
                                onClick={onMenuClick}
                                className="p-2 -ml-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all md:hidden shrink-0"
                                aria-label="Open menu"
                            >
                                {ICONS.menu}
                            </button>
                            <h1 className="text-xl sm:text-3xl font-bold font-sans text-charcoal dark:text-text-dark truncate tracking-tight">
                                {title}
                            </h1>
                            <div className="relative hidden sm:block w-full max-w-xs ml-3">
                                <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-charcoal/40 dark:text-text-dark/40">
                                    {React.cloneElement(ICONS.search, { className: 'h-4 w-4' })}
                                </span>
                                <input
                                    ref={searchInputRef}
                                    type="text"
                                    inputMode="search"
                                    enterKeyHint="search"
                                    placeholder="Search notes..."
                                    value={searchQuery}
                                    onChange={(e) => onSearchChange(e.target.value)}
                                    className="w-full bg-chrome/45 dark:bg-charcoal-dark/60 border border-chrome/60 dark:border-border-dark/50 rounded-xl pl-9 pr-12 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/45 focus:border-accent/60 transition-all placeholder:text-charcoal/40 dark:placeholder:text-text-dark/40"
                                />
                                {searchQuery ? (
                                    <button
                                        type="button"
                                        onClick={() => onSearchChange('')}
                                        aria-label="Clear search"
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-charcoal/45 hover:text-charcoal dark:text-text-dark/45 dark:hover:text-text-dark"
                                    >
                                        <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                        </svg>
                                    </button>
                                ) : (
                                    <kbd className="pointer-events-none hidden lg:inline-flex items-center absolute right-2.5 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-semibold text-charcoal/40 dark:text-text-dark/40 bg-white/70 dark:bg-paper-dark/70 rounded border border-chrome/70 dark:border-border-dark/60">
                                        ⌘K
                                    </kbd>
                                )}
                            </div>
                        </div>

                        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                            <button
                                type="button"
                                onClick={onToggleViewMode}
                                className="p-2.5 rounded-xl text-charcoal/55 dark:text-text-dark/55 hover:bg-black/5 dark:hover:bg-white/10 hover:text-charcoal dark:hover:text-text-dark active:scale-90 transition-all"
                                aria-label={`Switch to ${viewMode === 'grid' ? 'list' : 'grid'} view`}
                                title={`Switch to ${viewMode === 'grid' ? 'list' : 'grid'} view`}
                            >
                                {viewMode === 'grid' ? React.cloneElement(ICONS.list, { className: 'h-5 w-5' }) : React.cloneElement(ICONS.grid, { className: 'h-5 w-5' })}
                            </button>
                            <button
                                type="button"
                                onClick={onAddNote}
                                aria-label="New Note"
                                className="bg-accent hover:bg-accent/90 text-white font-semibold py-2 sm:py-2.5 px-3 sm:px-4 rounded-xl flex items-center gap-1.5 sm:gap-2 transition-all shadow-md hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.97] shrink-0"
                            >
                                {React.cloneElement(ICONS.plus, { className: 'h-5 w-5' })}
                                <span className="font-sans text-sm hidden sm:inline">New Note</span>
                            </button>
                        </div>
                    </div>

                    {/* Dedicated crisp mobile search bar */}
                    <div className="relative sm:hidden">
                        <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-charcoal/40 dark:text-text-dark/40">
                            {React.cloneElement(ICONS.search, { className: 'h-4 w-4' })}
                        </span>
                        <input
                            type="text"
                            inputMode="search"
                            enterKeyHint="search"
                            placeholder="Search notes..."
                            value={searchQuery}
                            onChange={(e) => onSearchChange(e.target.value)}
                            className="w-full bg-chrome/45 dark:bg-charcoal-dark/60 border border-chrome/60 dark:border-border-dark/50 rounded-xl pl-9 pr-9 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/45 focus:border-accent/60 transition-all placeholder:text-charcoal/40 dark:placeholder:text-text-dark/40"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => onSearchChange('')}
                                aria-label="Clear search"
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-charcoal/45"
                            >
                                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        )}
                    </div>
                </header>

                {notes.length === 0 ? (
                    <div className="flex flex-col items-center justify-center text-center py-20 px-4 animate-pop-in">
                        {searchQuery ? (
                            <>
                                <div className="w-16 h-16 rounded-2xl bg-chrome/40 dark:bg-charcoal-dark flex items-center justify-center mb-4 text-charcoal/35 dark:text-text-dark/35">
                                    {React.cloneElement(ICONS.search, { className: 'w-8 h-8' })}
                                </div>
                                <h2 className="text-xl font-bold font-sans text-charcoal dark:text-text-dark mb-1.5">No matching notes</h2>
                                <p className="font-body max-w-xs text-sm text-charcoal/55 dark:text-text-dark/55 mb-5">
                                    Nothing matched &ldquo;{searchQuery}&rdquo;. Try another keyword or clear your search.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => onSearchChange('')}
                                    className="px-4 py-2 rounded-xl text-sm font-semibold bg-chrome/50 dark:bg-charcoal-dark hover:bg-chrome/80 dark:hover:bg-border-dark active:scale-95 transition-all"
                                >
                                    Clear Search
                                </button>
                            </>
                        ) : (
                            <>
                                <div className="w-20 h-20 rounded-3xl bg-accent/10 dark:bg-accent/15 flex items-center justify-center mb-5 text-accent animate-float-gentle shadow-sm">
                                    <svg className="w-10 h-10" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10" />
                                    </svg>
                                </div>
                                <h2 className="text-xl font-bold font-sans text-charcoal dark:text-text-dark mb-1.5">
                                    Your notebook is ready
                                </h2>
                                <p className="font-body max-w-xs text-sm text-charcoal/55 dark:text-text-dark/55 mb-6">
                                    Start a fresh page — jot thoughts, sketch ideas, and pick up right where you left off on any device.
                                </p>
                                <button
                                    type="button"
                                    onClick={onAddNote}
                                    className="bg-accent hover:bg-accent/90 text-white font-semibold py-2.5 px-5 rounded-xl flex items-center gap-2 shadow-md hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.97] transition-all text-sm"
                                >
                                    {React.cloneElement(ICONS.plus, { className: 'h-4 w-4' })}
                                    <span>Create Your First Note</span>
                                </button>
                            </>
                        )}
                    </div>
                ) : (
                    <div className="space-y-8">
                        {pinnedNotes.length > 0 && (
                            <section>
                                <SectionHeader>Pinned</SectionHeader>
                                {renderNotes(pinnedNotes)}
                            </section>
                        )}
                        {otherNotes.length > 0 && (
                            <section>
                                {pinnedNotes.length > 0 && <SectionHeader>Recent</SectionHeader>}
                                {renderNotes(otherNotes)}
                            </section>
                        )}
                    </div>
                )}
            </div>

            {noteToDelete && (
                <div className="fixed inset-0 bg-black/45 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
                    <div ref={confirmationModalRef} className="bg-white dark:bg-charcoal-dark rounded-2xl shadow-2xl p-6 w-full max-w-sm text-center border border-chrome/30 dark:border-border-dark/40 animate-pop-in">
                        <div className="w-12 h-12 rounded-full bg-coral/10 flex items-center justify-center mx-auto mb-4">
                            {React.cloneElement(ICONS.trash, { className: 'h-6 w-6 text-coral' })}
                        </div>
                        <h3 className="text-lg font-bold font-sans">Delete Note?</h3>
                        <p className="text-sm text-charcoal/60 dark:text-text-dark/60 mt-2">
                            Are you sure you want to permanently delete &ldquo;{noteToDelete.title || 'Untitled Note'}&rdquo;? This cannot be undone.
                        </p>
                        <div className="flex gap-3 mt-6">
                            <button
                                type="button"
                                onClick={() => setNoteToDelete(null)}
                                className="flex-1 px-4 py-2.5 rounded-xl bg-chrome/40 dark:bg-border-dark/40 hover:bg-chrome/60 dark:hover:bg-border-dark/60 font-semibold text-sm active:scale-95 transition-all"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={confirmDelete}
                                className="flex-1 px-4 py-2.5 rounded-xl bg-coral text-white font-semibold text-sm hover:bg-coral/90 active:scale-95 transition-all shadow-sm"
                            >
                                Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
};

export default NoteStream;
