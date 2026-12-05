import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { NoteWithFolder } from '../App';
import { Folder } from '../types';
import { ICONS, FOLDER_COLORS } from '../constants';
import { ViewMode } from '../hooks/useViewMode';
import { Theme } from '../hooks/useTheme';
import { useOnClickOutside } from '../hooks/useOnClickOutside';
import { getSearchShortcutLabel } from '../utils/platform';
import NoteCard from './NoteCard';
import { EmptyNotebookState, EmptySearchState } from './EmptyNotebookState';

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

interface NoteStreamProps {
    title: string;
    showFolderPills: boolean;
    folders: Folder[];
    activeFolderId: string;
    onSelectFolder: (folderId: string) => void;
    notes: NoteWithFolder[];
    onSelectNote: (note: NoteWithFolder) => void;
    onAddNote: () => void;
    onDeleteNote: (noteId: string, folderId: string) => void;
    onTogglePin: (noteId: string, folderId: string) => void;
    onMoveNote: (noteId: string, sourceFolderId: string | null, destinationFolderId: string) => Promise<boolean> | boolean | void;
    onMenuClick: () => void;
    viewMode: ViewMode;
    onToggleViewMode: () => void;
    theme: Theme;
    onToggleTheme: () => void;
    showNoteColorLabels: boolean;
    searchQuery: string;
    onSearchChange: (query: string) => void;
}

const NoteStream: React.FC<NoteStreamProps> = ({
    title,
    showFolderPills,
    folders = [],
    activeFolderId,
    onSelectFolder,
    notes,
    onSelectNote,
    onAddNote,
    onDeleteNote,
    onTogglePin,
    onMoveNote,
    onMenuClick,
    viewMode,
    onToggleViewMode,
    theme,
    onToggleTheme,
    showNoteColorLabels,
    searchQuery,
    onSearchChange,
}) => {
    const [noteToDelete, setNoteToDelete] = useState<NoteWithFolder | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const confirmationModalRef = useRef<HTMLDivElement>(null);
    const deleteCancelBtnRef = useRef<HTMLButtonElement>(null);
    const deleteConfirmBtnRef = useRef<HTMLButtonElement>(null);
    const notesHeadingRef = useRef<HTMLHeadingElement>(null);
    const deleteReturnFocusRef = useRef<HTMLElement | null>(null);
    const wasDeleteModalOpenRef = useRef(false);
    const confirmedDeleteNextNoteIdRef = useRef<string | null>(null);
    const deletedNoteIdRef = useRef<string | null>(null);
    const wasConfirmedDeleteRef = useRef(false);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const mobileSearchInputRef = useRef<HTMLInputElement>(null);
    const shortcutLabel = useMemo(() => getSearchShortcutLabel(), []);

    const handleRequestDelete = useCallback(
        (note: NoteWithFolder, returnFocusEl?: HTMLElement | null) => {
            deleteReturnFocusRef.current = returnFocusEl ?? (document.activeElement as HTMLElement | null);
            wasConfirmedDeleteRef.current = false;
            confirmedDeleteNextNoteIdRef.current = null;
            deletedNoteIdRef.current = null;
            setNoteToDelete(note);
        },
        []
    );

    useOnClickOutside(confirmationModalRef, () => setNoteToDelete(null));

    useEffect(() => {
        if (noteToDelete) {
            wasDeleteModalOpenRef.current = true;
            deleteCancelBtnRef.current?.focus();

            const handleModalKeyDown = (e: KeyboardEvent) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                if (e.key === 'Escape') {
                    e.preventDefault();
                    setNoteToDelete(null);
                    return;
                }
                if (e.key === 'Tab') {
                    const focusables = [deleteCancelBtnRef.current, deleteConfirmBtnRef.current].filter(
                        (el): el is HTMLButtonElement => Boolean(el)
                    );
                    if (focusables.length === 0) return;
                    const first = focusables[0];
                    const last = focusables[focusables.length - 1];
                    if (e.shiftKey) {
                        if (document.activeElement === first || !focusables.includes(document.activeElement as HTMLButtonElement)) {
                            e.preventDefault();
                            last.focus();
                        }
                    } else if (document.activeElement === last || !focusables.includes(document.activeElement as HTMLButtonElement)) {
                        e.preventDefault();
                        first.focus();
                    }
                }
            };

            document.addEventListener('keydown', handleModalKeyDown, true);
            return () => {
                document.removeEventListener('keydown', handleModalKeyDown, true);
            };
        }

        if (!wasDeleteModalOpenRef.current) return;
        wasDeleteModalOpenRef.current = false;

        if (wasConfirmedDeleteRef.current) {
            const nextId = confirmedDeleteNextNoteIdRef.current;
            const deletedId = deletedNoteIdRef.current;
            wasConfirmedDeleteRef.current = false;
            confirmedDeleteNextNoteIdRef.current = null;
            deletedNoteIdRef.current = null;
            deleteReturnFocusRef.current = null;

            const isVisibleTrigger = (el: HTMLElement | null): el is HTMLElement =>
                Boolean(el && el.isConnected && el.offsetParent !== null && el.dataset.noteCardTrigger !== deletedId);

            const preferredTrigger =
                nextId && nextId !== deletedId
                    ? document.querySelector<HTMLElement>(`[data-note-card-trigger="${CSS.escape(nextId)}"]`)
                    : null;

            const nextTrigger =
                (isVisibleTrigger(preferredTrigger) ? preferredTrigger : null) ||
                Array.from(document.querySelectorAll<HTMLElement>('[data-note-card-trigger]')).find(isVisibleTrigger) ||
                null;

            if (nextTrigger) {
                nextTrigger.focus();
            } else {
                notesHeadingRef.current?.focus();
            }
            return;
        }

        const returnTarget = deleteReturnFocusRef.current;
        deleteReturnFocusRef.current = null;
        if (returnTarget && returnTarget.isConnected && returnTarget.offsetParent !== null) {
            returnTarget.focus();
        } else {
            notesHeadingRef.current?.focus();
        }
    }, [noteToDelete]);

    const handleMobileSearchFocus = () => {
        const input = [mobileSearchInputRef.current, searchInputRef.current].find(
            (el): el is HTMLInputElement => Boolean(el && el.offsetParent !== null)
        );
        if (!input) return;
        input.scrollIntoView({ behavior: 'smooth', block: 'center' });
        input.focus();
    };

    useEffect(() => {
        const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
        return () => window.clearInterval(id);
    }, []);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                if (noteToDelete) return;
                const visibleInput = [searchInputRef.current, mobileSearchInputRef.current].find(
                    (el): el is HTMLInputElement => Boolean(el && el.offsetParent !== null)
                );
                visibleInput?.focus();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [noteToDelete]);

    const pinnedNotes = notes.filter(n => n.is_pinned);
    const otherNotes = notes.filter(n => !n.is_pinned);
    const orderedNotesRef = useRef<NoteWithFolder[]>([]);
    orderedNotesRef.current = [...pinnedNotes, ...otherNotes];

    const activeFolderIdRef = useRef(activeFolderId);
    activeFolderIdRef.current = activeFolderId;

    const pendingMoveFocusRef = useRef<{
        noteId: string;
        nextNoteId: string | null;
        originActiveFolderId: string;
        outcome: 'pending' | 'succeeded' | 'failed';
        leavesCurrentView: boolean;
        optimisticFocusTarget: HTMLElement | null;
    } | null>(null);
    const moveFocusTimeoutRef = useRef<number | null>(null);

    const cancelPendingMoveFocus = useCallback(() => {
        pendingMoveFocusRef.current = null;
        if (moveFocusTimeoutRef.current !== null) {
            window.clearTimeout(moveFocusTimeoutRef.current);
            moveFocusTimeoutRef.current = null;
        }
    }, []);

    // Switching notebooks invalidates any in-flight move focus restoration from the previous view.
    useEffect(() => {
        cancelPendingMoveFocus();
        return cancelPendingMoveFocus;
    }, [activeFolderId, cancelPendingMoveFocus]);

    const focusReplacementControl = useCallback((noteId: string, nextNoteId: string | null): HTMLElement | null => {
        const isVisibleTrigger = (el: HTMLElement | null): el is HTMLElement =>
            Boolean(el && el.isConnected && el.offsetParent !== null);
        const preferredTrigger = nextNoteId
            ? document.querySelector<HTMLElement>(`[data-note-card-trigger="${CSS.escape(nextNoteId)}"]`)
            : null;
        const fallbackTrigger =
            (isVisibleTrigger(preferredTrigger) ? preferredTrigger : null) ||
            Array.from(document.querySelectorAll<HTMLElement>('[data-note-card-trigger]')).find(
                el => isVisibleTrigger(el) && el.dataset.noteCardTrigger !== noteId
            ) ||
            null;

        const target = fallbackTrigger ?? notesHeadingRef.current;
        target?.focus();
        return target ?? null;
    }, []);

    const tryRestoreMoveFocus = useCallback(() => {
        const pending = pendingMoveFocusRef.current;
        if (!pending || pending.outcome === 'pending') return;

        // If user switched folders, cancel without touching focus.
        if (pending.originActiveFolderId !== activeFolderIdRef.current) {
            cancelPendingMoveFocus();
            return;
        }
        const activeEl = document.activeElement;
        const focusIsAvailable =
            !activeEl ||
            activeEl === document.body ||
            activeEl === document.documentElement ||
            (pending.optimisticFocusTarget !== null && activeEl === pending.optimisticFocusTarget);
        if (!focusIsAvailable) {
            cancelPendingMoveFocus();
            return;
        }

        const isVisibleTrigger = (el: HTMLElement | null): el is HTMLElement =>
            Boolean(el && el.isConnected && el.offsetParent !== null);

        if (pending.outcome === 'failed' || !pending.leavesCurrentView) {
            const sameCard = document.querySelector<HTMLElement>(`[data-note-card-trigger="${CSS.escape(pending.noteId)}"]`);
            if (isVisibleTrigger(sameCard)) {
                cancelPendingMoveFocus();
                sameCard.focus();
                return;
            }
            // On a failed single-notebook move, rollback reconciliation may still be re-rendering the card;
            // wait for the next notes update (with a fallback timeout handled in handleMoveNoteFromCard).
            return;
        }

        cancelPendingMoveFocus();
        // If optimistic focus already placed keyboard focus on a live neighbor/heading, keep it there.
        if (pending.optimisticFocusTarget && activeEl === pending.optimisticFocusTarget && pending.optimisticFocusTarget.isConnected) {
            return;
        }
        focusReplacementControl(pending.noteId, pending.nextNoteId);
    }, [cancelPendingMoveFocus, focusReplacementControl]);

    useEffect(() => {
        tryRestoreMoveFocus();
    }, [notes, tryRestoreMoveFocus]);

    const handleMoveNoteFromCard = useCallback(
        async (noteId: string, sourceFolderId: string | null, destinationFolderId: string): Promise<boolean> => {
            const originActiveFolderId = activeFolderIdRef.current;
            const leavesCurrentView = originActiveFolderId !== 'all' && destinationFolderId !== originActiveFolderId;
            const orderedNotes = orderedNotesRef.current;
            const idx = orderedNotes.findIndex(n => n.id === noteId);
            const nextNote = idx >= 0 ? (orderedNotes[idx + 1] ?? orderedNotes[idx - 1] ?? null) : null;

            cancelPendingMoveFocus();
            const requestState = {
                noteId,
                nextNoteId: nextNote?.id ?? null,
                originActiveFolderId,
                outcome: 'pending' as 'pending' | 'succeeded' | 'failed',
                leavesCurrentView,
                optimisticFocusTarget: null as HTMLElement | null,
            };
            pendingMoveFocusRef.current = requestState;

            const movePromise = onMoveNote(noteId, sourceFolderId, destinationFolderId);

            // Immediately place focus on a valid control after optimistic render so slow networks
            // never strand keyboard focus on document.body while the request is in flight.
            window.requestAnimationFrame(() => {
                if (
                    pendingMoveFocusRef.current !== requestState ||
                    requestState.outcome !== 'pending' ||
                    activeFolderIdRef.current !== requestState.originActiveFolderId
                ) {
                    return;
                }
                const activeEl = document.activeElement;
                if (activeEl && activeEl !== document.body && activeEl !== document.documentElement) {
                    return;
                }
                if (requestState.leavesCurrentView) {
                    requestState.optimisticFocusTarget = focusReplacementControl(requestState.noteId, requestState.nextNoteId);
                } else {
                    const sameCard = document.querySelector<HTMLElement>(`[data-note-card-trigger="${CSS.escape(noteId)}"]`);
                    if (sameCard && sameCard.isConnected && sameCard.offsetParent !== null) {
                        sameCard.focus();
                        requestState.optimisticFocusTarget = sameCard;
                    }
                }
            });

            const moved = Boolean(await movePromise);

            if (
                pendingMoveFocusRef.current !== requestState ||
                activeFolderIdRef.current !== requestState.originActiveFolderId
            ) {
                return moved;
            }
            requestState.outcome = moved ? 'succeeded' : 'failed';

            window.requestAnimationFrame(() => {
                if (
                    pendingMoveFocusRef.current === requestState &&
                    activeFolderIdRef.current === requestState.originActiveFolderId
                ) {
                    tryRestoreMoveFocus();
                }
            });

            // If a failed move's card never returned (e.g. note was deleted remotely), fall back cleanly to heading.
            if (!moved && leavesCurrentView) {
                moveFocusTimeoutRef.current = window.setTimeout(() => {
                    moveFocusTimeoutRef.current = null;
                    if (
                        pendingMoveFocusRef.current !== requestState ||
                        activeFolderIdRef.current !== requestState.originActiveFolderId
                    ) {
                        return;
                    }
                    const sameCard = document.querySelector<HTMLElement>(`[data-note-card-trigger="${CSS.escape(noteId)}"]`);
                    if (sameCard && sameCard.isConnected && sameCard.offsetParent !== null) {
                        tryRestoreMoveFocus();
                        return;
                    }
                    const activeEl = document.activeElement;
                    const focusIsAvailable =
                        !activeEl ||
                        activeEl === document.body ||
                        activeEl === document.documentElement ||
                        (requestState.optimisticFocusTarget !== null && activeEl === requestState.optimisticFocusTarget);
                    pendingMoveFocusRef.current = null;
                    if (focusIsAvailable && requestState.originActiveFolderId === activeFolderIdRef.current) {
                        notesHeadingRef.current?.focus();
                    }
                }, 1500);
            }

            return moved;
        },
        [cancelPendingMoveFocus, focusReplacementControl, onMoveNote, tryRestoreMoveFocus]
    );

    const activeFolderIndex = folders.findIndex(f => f.id === activeFolderId);
    const activeFolder = activeFolderIndex >= 0 ? folders[activeFolderIndex] : null;
    const activeFolderAccent = activeFolder
        ? FOLDER_COLORS[(((activeFolder.color_index ?? activeFolderIndex) % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length].hex
        : null;

    const confirmDelete = () => {
        if (noteToDelete) {
            const orderedNotes = [...pinnedNotes, ...otherNotes];
            const idx = orderedNotes.findIndex(n => n.id === noteToDelete.id);
            const nextNote =
                (idx >= 0 ? orderedNotes[idx + 1] ?? orderedNotes[idx - 1] : null) ?? null;
            wasConfirmedDeleteRef.current = true;
            deletedNoteIdRef.current = noteToDelete.id;
            confirmedDeleteNextNoteIdRef.current = nextNote?.id ?? null;
            onDeleteNote(noteToDelete.id, noteToDelete.folderId);
            setNoteToDelete(null);
        }
    };

    const renderNotes = (notesToRender: NoteWithFolder[]) => {
        const gridClasses = 'grid grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5 sm:gap-5';
        const listClasses = 'flex flex-col gap-3 max-w-4xl';

        return (
            <div className={viewMode === 'grid' ? gridClasses : listClasses}>
                {notesToRender.map((note, idx) => (
                    <NoteCard
                        key={note.id}
                        note={note}
                        folders={folders}
                        index={idx}
                        viewMode={viewMode}
                        onSelect={onSelectNote}
                        onTogglePin={onTogglePin}
                        onDelete={handleRequestDelete}
                        onMoveNote={handleMoveNoteFromCard}
                        showNoteColorLabels={showNoteColorLabels}
                        showFolderPill={showFolderPills}
                        relativeDate={formatRelativeDate(note.updated_at, nowMs)}
                    />
                ))}
            </div>
        );
    };

    const SectionHeader: React.FC<{ children: React.ReactNode; pinned?: boolean }> = ({ children, pinned }) => (
        <div className="flex items-center gap-2.5 mb-3.5 sm:mb-4">
            {pinned && (
                <span className="h-2 w-2 rounded-full bg-accent dark:bg-accent-dark shrink-0 shadow-[0_0_8px_rgba(217,85,45,0.55)]" aria-hidden="true" />
            )}
            <h2 className="text-[11px] font-bold font-sans uppercase tracking-[0.14em] text-charcoal/55 dark:text-text-dark/50">
                {children}
            </h2>
            <div className="flex-grow h-px bg-gradient-to-r from-charcoal/14 dark:from-white/14 to-transparent" />
        </div>
    );

    const totalNoteCount = folders.reduce((sum, f) => sum + f.notes.length, 0);

    return (
        <>
            <div className="px-4 pb-[calc(7.25rem+env(safe-area-inset-bottom))] md:pb-10 sm:px-6 lg:px-9 w-full animate-slide-in-right">
                <header
                    className="sticky top-0 bg-paper/96 dark:bg-paper-dark/96 backdrop-blur-xl z-20 -mx-4 sm:-mx-6 lg:-mx-9 px-4 sm:px-6 lg:px-9 pb-3 sm:pb-4 mb-5 sm:mb-7 border-b border-charcoal/[0.08] dark:border-white/[0.07] shadow-[0_1px_0_rgba(65,48,33,0.04)] dark:shadow-[0_1px_0_rgba(0,0,0,0.25)] space-y-2.5 sm:space-y-0"
                    style={{
                        paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
                        paddingLeft: 'max(1rem, env(safe-area-inset-left))',
                        paddingRight: 'max(1rem, env(safe-area-inset-right))',
                    }}
                >
                    <div className="flex items-center justify-between gap-2 sm:gap-4">
                        <div className="flex items-center gap-2 sm:gap-3.5 flex-1 min-w-0">
                            <button
                                type="button"
                                onClick={onMenuClick}
                                className="min-h-[42px] min-w-[42px] -ml-1 flex items-center justify-center rounded-xl nota-keycap-secondary text-charcoal dark:text-text-dark md:hidden shrink-0"
                                aria-label="Open menu"
                            >
                                {React.cloneElement(ICONS.menu, { className: 'h-5 w-5' })}
                            </button>

                            <div className="flex items-center gap-2.5 min-w-0">
                                {activeFolderAccent && (
                                    <span
                                        className="h-3 w-3 rounded-full shrink-0 ring-4 ring-white/50 dark:ring-black/30"
                                        style={{ backgroundColor: activeFolderAccent }}
                                        aria-hidden="true"
                                    />
                                )}
                                <h1
                                    ref={notesHeadingRef}
                                    tabIndex={-1}
                                    className="font-display text-2xl sm:text-[32px] font-bold text-charcoal dark:text-text-dark truncate tracking-[-0.02em] leading-tight focus:outline-none"
                                >
                                    {title}
                                </h1>
                                <span className="hidden sm:inline-flex items-center font-mono text-[11px] font-semibold px-2 py-0.5 rounded-full bg-charcoal/[0.06] dark:bg-white/[0.08] text-charcoal/60 dark:text-text-dark/60 shrink-0 tabular-nums">
                                    {notes.length}
                                </span>
                            </div>

                            {/* Desktop / Tablet Recessed Search Well with Platform-Aware Keycap */}
                            <div className="relative hidden sm:block w-full max-w-xs ml-2 nota-well rounded-xl transition-all">
                                <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-charcoal/45 dark:text-text-dark/45">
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
                                    className="w-full bg-transparent rounded-xl pl-10 pr-16 py-2 text-base md:text-sm font-medium focus:outline-none text-charcoal dark:text-text-dark placeholder:text-charcoal/45 dark:placeholder:text-text-dark/40"
                                />
                                {searchQuery ? (
                                    <button
                                        type="button"
                                        onClick={() => onSearchChange('')}
                                        aria-label="Clear search"
                                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-charcoal/55 hover:text-charcoal dark:text-text-dark/55 dark:hover:text-text-dark hover:bg-charcoal/8 dark:hover:bg-white/10 transition-colors cursor-pointer"
                                    >
                                        <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4}>
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                        </svg>
                                    </button>
                                ) : (
                                    <kbd className="nota-kbd pointer-events-none hidden lg:inline-flex items-center absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-semibold rounded-md tracking-tight">
                                        {shortcutLabel}
                                    </kbd>
                                )}
                            </div>
                        </div>

                        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                            <button
                                type="button"
                                onClick={onToggleTheme}
                                className="md:hidden min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl nota-keycap-secondary text-charcoal/75 dark:text-[#F5C065]"
                                aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
                                title={`Theme: ${theme === 'light' ? 'Light' : 'Dark'}`}
                            >
                                {theme === 'light'
                                    ? React.cloneElement(ICONS.moon, { className: 'h-4 w-4' })
                                    : React.cloneElement(ICONS.sun, { className: 'h-4 w-4' })}
                            </button>
                            <button
                                type="button"
                                onClick={onToggleViewMode}
                                className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl nota-keycap-secondary text-charcoal/75 dark:text-text-dark/80 cursor-pointer"
                                aria-label={`Switch to ${viewMode === 'grid' ? 'list' : 'grid'} view`}
                                title={`Switch to ${viewMode === 'grid' ? 'list' : 'grid'} view`}
                            >
                                {viewMode === 'grid'
                                    ? React.cloneElement(ICONS.list, { className: 'h-[18px] w-[18px]' })
                                    : React.cloneElement(ICONS.grid, { className: 'h-[18px] w-[18px]' })}
                            </button>
                            <button
                                type="button"
                                onClick={onAddNote}
                                aria-label="New Note"
                                className="hidden md:inline-flex nota-keycap-primary min-h-[42px] px-4 py-2 rounded-xl items-center gap-2 font-sans font-semibold text-sm shrink-0 cursor-pointer"
                            >
                                {React.cloneElement(ICONS.plus, { className: 'h-4 w-4' })}
                                <span>New Note</span>
                            </button>
                        </div>
                    </div>

                    {/* Dedicated crisp mobile search well (16px prevents iOS focus auto-zoom) */}
                    <div className="relative sm:hidden nota-well rounded-xl transition-all">
                        <span className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-charcoal/45 dark:text-text-dark/45">
                            {React.cloneElement(ICONS.search, { className: 'h-4 w-4' })}
                        </span>
                        <input
                            ref={mobileSearchInputRef}
                            type="text"
                            inputMode="search"
                            enterKeyHint="search"
                            placeholder="Search notes..."
                            value={searchQuery}
                            onChange={(e) => onSearchChange(e.target.value)}
                            className="w-full min-h-[44px] bg-transparent rounded-xl pl-10 pr-10 py-2 text-base font-medium focus:outline-none text-charcoal dark:text-text-dark placeholder:text-charcoal/45 dark:placeholder:text-text-dark/40"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => onSearchChange('')}
                                aria-label="Clear search"
                                className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-charcoal/55 dark:text-text-dark/55"
                            >
                                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        )}
                    </div>

                    {/* Phone-first quick folder filter pill strip for effortless one-thumb switching */}
                    {folders.length > 0 && (
                        <nav
                            aria-label="Filter by notebook"
                            className="md:hidden flex items-center gap-2 overflow-x-auto no-scrollbar pt-0.5 pb-0.5 -mx-1 px-1"
                        >
                            <button
                                type="button"
                                aria-pressed={activeFolderId === 'all'}
                                onClick={() => onSelectFolder('all')}
                                className={`shrink-0 min-h-[36px] px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition-colors motion-safe:transition-all motion-safe:active:scale-95 ${
                                    activeFolderId === 'all'
                                        ? 'bg-charcoal text-paper-sheet dark:bg-text-dark dark:text-paper-dark shadow-sm'
                                        : 'bg-paper-sheet/80 dark:bg-charcoal-dark/80 text-charcoal/75 dark:text-text-dark/75 border border-chrome/70 dark:border-border-dark/70'
                                }`}
                            >
                                <span>All</span>
                                <span className="font-mono text-[10px] opacity-75">{totalNoteCount}</span>
                            </button>
                            {folders.map((folder, index) => {
                                const color = FOLDER_COLORS[(((folder.color_index ?? index) % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length];
                                const isSelected = activeFolderId === folder.id;
                                return (
                                    <button
                                        key={folder.id}
                                        type="button"
                                        aria-pressed={isSelected}
                                        onClick={() => onSelectFolder(folder.id)}
                                        className={`shrink-0 min-h-[36px] px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition-colors motion-safe:transition-all motion-safe:active:scale-95 ${
                                            isSelected
                                                ? 'bg-charcoal text-paper-sheet dark:bg-text-dark dark:text-paper-dark shadow-sm'
                                                : 'bg-paper-sheet/80 dark:bg-charcoal-dark/80 text-charcoal/75 dark:text-text-dark/75 border border-chrome/70 dark:border-border-dark/70'
                                        }`}
                                    >
                                        <span
                                            className="w-2 h-2 rounded-full shrink-0"
                                            style={{ backgroundColor: color.hex }}
                                            aria-hidden="true"
                                        />
                                        <span className="max-w-[120px] truncate">{folder.name}</span>
                                        <span className="font-mono text-[10px] opacity-70">{folder.notes.length}</span>
                                    </button>
                                );
                            })}
                        </nav>
                    )}
                </header>

                {notes.length === 0 ? (
                    searchQuery ? (
                        <EmptySearchState
                            searchQuery={searchQuery}
                            onClearSearch={() => onSearchChange('')}
                        />
                    ) : (
                        <EmptyNotebookState
                            folderTitle={title}
                            isAllNotes={activeFolderId === 'all'}
                            onAddNote={onAddNote}
                        />
                    )
                ) : (
                    <div className="space-y-8">
                        {pinnedNotes.length > 0 && (
                            <section>
                                <SectionHeader pinned>Pinned</SectionHeader>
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

            {/* Mobile one-thumb anodized floating bottom dock */}
            <div
                className="md:hidden fixed inset-x-0 bottom-0 z-20 pointer-events-none px-4"
                style={{
                    paddingBottom: 'max(1rem, env(safe-area-inset-bottom))',
                    paddingLeft: 'max(1rem, env(safe-area-inset-left))',
                    paddingRight: 'max(1rem, env(safe-area-inset-right))',
                }}
            >
                <div className="flex items-center justify-between gap-3 max-w-md mx-auto">
                    <div className="pointer-events-auto nota-dock-surface inline-flex items-center rounded-full p-1">
                        <button
                            type="button"
                            onClick={onMenuClick}
                            aria-label="Open folders"
                            className="min-h-[44px] px-3.5 rounded-full flex items-center gap-2 text-sm font-semibold text-charcoal dark:text-text-dark hover:bg-charcoal/5 dark:hover:bg-white/10 transition-colors motion-safe:transition-all motion-safe:active:scale-95"
                        >
                            <span className="text-accent dark:text-accent-dark">
                                {React.cloneElement(ICONS.folder, { className: 'h-4 w-4' })}
                            </span>
                            <span>Folders</span>
                        </button>
                        <div className="h-5 w-px bg-charcoal/12 dark:bg-white/12" />
                        <button
                            type="button"
                            onClick={handleMobileSearchFocus}
                            aria-label="Focus search"
                            className="min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-charcoal/75 dark:text-text-dark/80 hover:bg-charcoal/5 dark:hover:bg-white/10 transition-colors motion-safe:transition-all motion-safe:active:scale-95"
                        >
                            {React.cloneElement(ICONS.search, { className: 'h-[18px] w-[18px]' })}
                        </button>
                    </div>

                    <button
                        type="button"
                        onClick={onAddNote}
                        aria-label="New Note"
                        className="pointer-events-auto nota-keycap-primary min-h-[52px] px-5 rounded-full font-sans font-semibold text-[15px] flex items-center gap-2"
                    >
                        {React.cloneElement(ICONS.plus, { className: 'h-5 w-5' })}
                        <span>New Note</span>
                    </button>
                </div>
            </div>

            {noteToDelete && (
                <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
                    <div
                        ref={confirmationModalRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="delete-note-title"
                        aria-describedby="delete-note-description"
                        className="nota-sheet-surface rounded-3xl p-6 w-full max-w-sm text-center animate-pop-in"
                    >
                        <div className="w-12 h-12 rounded-2xl bg-coral/12 flex items-center justify-center mx-auto mb-4">
                            {React.cloneElement(ICONS.trash, { className: 'h-6 w-6 text-coral' })}
                        </div>
                        <h3 id="delete-note-title" className="font-display text-xl font-bold text-charcoal dark:text-text-dark">Delete Note?</h3>
                        <p id="delete-note-description" className="text-sm text-charcoal/65 dark:text-text-dark/65 mt-2 leading-relaxed">
                            Are you sure you want to permanently delete &ldquo;{noteToDelete.title || 'Untitled Note'}&rdquo;? This cannot be undone.
                        </p>
                        <div className="flex gap-3 mt-6">
                            <button
                                ref={deleteCancelBtnRef}
                                type="button"
                                onClick={() => setNoteToDelete(null)}
                                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl nota-keycap-secondary font-semibold text-sm cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                ref={deleteConfirmBtnRef}
                                type="button"
                                onClick={confirmDelete}
                                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-coral text-white font-semibold text-sm hover:brightness-105 transition-colors motion-safe:transition-all motion-safe:active:scale-95 shadow-md cursor-pointer"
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
