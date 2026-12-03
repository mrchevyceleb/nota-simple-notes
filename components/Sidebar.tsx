import React, { useState, useRef, useEffect } from 'react';
import { Folder } from '../types';
import { ICONS, FOLDER_COLORS } from '../constants';
import Logo from './Logo';
import { useOnClickOutside } from '../hooks/useOnClickOutside';
import { supabase } from '../supabaseClient';
import { Theme } from '../hooks/useTheme';

interface SidebarProps {
    folders: Folder[];
    activeFolderId: string;
    onSelectFolder: (folderId: string) => void;
    onAddFolder: (name: string) => void;
    onDeleteFolder: (folderId: string) => void;
    onUpdateFolder: (folderId: string, updates: Partial<Folder>) => void;
    onReorderFolders: (reorderedFolders: Folder[]) => void;
    isOpen: boolean;
    onClose: () => void;
    userEmail?: string;
    theme: Theme;
    onToggleTheme: () => void;
    showNoteColorLabels: boolean;
    onToggleNoteColorLabels: () => void;
    onMoveNote: (noteId: string, sourceFolderId: string | null, destinationFolderId: string) => void;
    onToast?: (message: string, type?: 'error' | 'success' | 'info') => void;
    mfaEnabled?: boolean;
    onOpenSecurity?: () => void;
}

interface NavItemProps {
    folder: Folder;
    index: number;
    totalFolders: number;
    isActive: boolean;
    onSelectFolder: (folderId: string) => void;
    onOpenActionMenu: (folderId: string, rect: DOMRect) => void;
    onMoveFolder: (index: number, direction: 'up' | 'down') => void;
    onDropNote: (noteId: string, folderId: string) => void;
}

const clampPopoverPos = (rect: DOMRect, width: number, height: number) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const left = Math.max(12, Math.min(vw - width - 12, rect.right - width));
    const top = rect.bottom + 6 + height > vh - 12
        ? Math.max(12, rect.top - height - 6)
        : rect.bottom + 6;
    return { top, left };
};

const NavItem: React.FC<NavItemProps> = React.memo(({ folder, index, totalFolders, isActive, onSelectFolder, onOpenActionMenu, onMoveFolder, onDropNote }) => {
    const rawColorIndex = folder.color_index ?? index;
    const safeColorIndex = ((rawColorIndex % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length;
    const color = FOLDER_COLORS[safeColorIndex];
    const [isDragOver, setIsDragOver] = useState(false);

    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setIsDragOver(true);
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragOver(false);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragOver(false);
        const noteId = e.dataTransfer.getData('text/plain');
        if (noteId) {
            onDropNote(noteId, folder.id);
        }
    };

    return (
        <div
            className={`relative w-full group rounded-xl transition-all ${isDragOver ? 'ring-2 ring-accent bg-accent/10 scale-[1.01]' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            <button
                type="button"
                className={`w-full min-h-[44px] flex items-center gap-3 pl-3 pr-11 md:pr-3 py-2.5 rounded-xl transition-all active:scale-[0.98] cursor-pointer text-left ${isActive ? 'bg-accent/12 text-accent dark:bg-accent/20 shadow-[inset_0_0_0_1px_rgba(74,144,226,0.18)]' : 'text-charcoal/75 dark:text-text-dark/75 hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'}`}
                onClick={() => onSelectFolder(folder.id)}
            >
                <span className={`${color.icon} shrink-0`}>
                    {ICONS.folder}
                </span>
                <span className="flex-grow truncate font-medium text-[14px]">{folder.name}</span>
                <span className={`text-[11px] font-semibold tabular-nums px-1.5 py-0.5 rounded-md transition-opacity md:group-hover:opacity-0 md:group-focus-within:opacity-0 ${isActive ? 'bg-accent/15 text-accent' : 'text-charcoal/40 dark:text-text-dark/40'}`}>
                    {folder.notes.length}
                </span>
            </button>
            <div className="absolute top-1/2 -translate-y-1/2 right-1 flex items-center opacity-75 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity">
                {index > 0 && (
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onMoveFolder(index, 'up'); }}
                        className="hidden md:inline-flex p-1.5 rounded-lg text-charcoal/45 dark:text-text-dark/45 hover:bg-black/5 dark:hover:bg-white/10 hover:text-charcoal dark:hover:text-text-dark transition-all"
                        aria-label="Move folder up"
                    >
                        {ICONS.arrowUp}
                    </button>
                )}
                {index < totalFolders - 1 && (
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onMoveFolder(index, 'down'); }}
                        className="hidden md:inline-flex p-1.5 rounded-lg text-charcoal/45 dark:text-text-dark/45 hover:bg-black/5 dark:hover:bg-white/10 hover:text-charcoal dark:hover:text-text-dark transition-all"
                        aria-label="Move folder down"
                    >
                        {ICONS.arrowDown}
                    </button>
                )}
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        onOpenActionMenu(folder.id, e.currentTarget.getBoundingClientRect());
                    }}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-charcoal/50 dark:text-text-dark/50 hover:bg-black/5 dark:hover:bg-white/10 hover:text-charcoal dark:hover:text-text-dark active:scale-90 transition-all"
                    aria-label={`Folder options for ${folder.name}`}
                >
                    {ICONS.ellipsisVertical}
                </button>
            </div>
        </div>
    );
});

const Sidebar: React.FC<SidebarProps> = ({ folders, activeFolderId, onSelectFolder, onAddFolder, onDeleteFolder, onUpdateFolder, onReorderFolders, isOpen, onClose, userEmail, theme, onToggleTheme, showNoteColorLabels, onToggleNoteColorLabels, onMoveNote, onToast, mfaEnabled = false, onOpenSecurity }) => {
    const [newFolderName, setNewFolderName] = useState('');
    const [colorPickerState, setColorPickerState] = useState<{ folderId: string; rect: DOMRect } | null>(null);
    const [actionMenu, setActionMenu] = useState<{ folderId: string; rect: DOMRect } | null>(null);
    const [folderToDelete, setFolderToDelete] = useState<Folder | null>(null);
    const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
    const [editingFolderName, setEditingFolderName] = useState('');

    const colorPickerRef = useRef<HTMLDivElement>(null);
    const actionMenuRef = useRef<HTMLDivElement>(null);
    const confirmationModalRef = useRef<HTMLDivElement>(null);
    const renameInputRef = useRef<HTMLInputElement>(null);
    const drawerTouchStartRef = useRef<{ x: number; y: number } | null>(null);

    const handleDrawerTouchStart = (e: React.TouchEvent<HTMLElement>) => {
        if (!isOpen || e.touches.length !== 1) return;
        drawerTouchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    };

    const handleDrawerTouchEnd = (e: React.TouchEvent<HTMLElement>) => {
        const start = drawerTouchStartRef.current;
        drawerTouchStartRef.current = null;
        if (!isOpen || !start || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - start.x;
        const dy = e.changedTouches[0].clientY - start.y;
        if (dx < -56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            onClose();
        }
    };

    useOnClickOutside(colorPickerRef, () => setColorPickerState(null));
    useOnClickOutside(actionMenuRef, () => setActionMenu(null));
    useOnClickOutside(confirmationModalRef, () => setFolderToDelete(null));

    useEffect(() => {
        if (editingFolderId && renameInputRef.current) {
            renameInputRef.current.focus();
            renameInputRef.current.select();
        }
    }, [editingFolderId]);

    useEffect(() => {
        if (!actionMenu && !colorPickerState && !folderToDelete) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setActionMenu(null);
                setColorPickerState(null);
                setFolderToDelete(null);
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [actionMenu, colorPickerState, folderToDelete]);

    const totalNoteCount = folders.reduce((sum, f) => sum + f.notes.length, 0);

    const handleAddFolder = (e: React.FormEvent) => {
        e.preventDefault();
        if (newFolderName.trim()) {
            onAddFolder(newFolderName.trim());
            setNewFolderName('');
        }
    };

    const handleColorChange = (folderId: string, colorIndex: number) => {
        onUpdateFolder(folderId, { color_index: colorIndex });
        setColorPickerState(null);
    };

    const handleOpenColorPicker = (folderId: string, rect: DOMRect) => {
        setColorPickerState({ folderId, rect });
    };

    const handleOpenActionMenu = (folderId: string, rect: DOMRect) => {
        setActionMenu({ folderId, rect });
    };

    const handleMoveFolder = (index: number, direction: 'up' | 'down') => {
        const newFolders = [...folders];
        const [movedFolder] = newFolders.splice(index, 1);
        const newIndex = direction === 'up' ? index - 1 : index + 1;
        newFolders.splice(newIndex, 0, movedFolder);
        onReorderFolders(newFolders);
    };

    const handleStartRename = (folder: Folder) => {
        setActionMenu(null);
        setEditingFolderId(folder.id);
        setEditingFolderName(folder.name);
    };

    const handleFinishRename = () => {
        if (editingFolderId && editingFolderName.trim()) {
            onUpdateFolder(editingFolderId, { name: editingFolderName.trim() });
        }
        setEditingFolderId(null);
        setEditingFolderName('');
    };

    const handleSignOut = async () => {
        const { error } = await supabase.auth.signOut();
        if (error) {
            console.error('Error signing out:', error.message);
            onToast?.(`Could not sign out: ${error.message}`, 'error');
        }
    };

    const confirmDelete = () => {
        if (folderToDelete) {
            onDeleteFolder(folderToDelete.id);
            setFolderToDelete(null);
        }
    };

    const handleDropNote = (noteId: string, folderId: string) => {
        onMoveNote(noteId, null, folderId);
    };

    const actionMenuFolderIndex = actionMenu ? folders.findIndex(f => f.id === actionMenu.folderId) : -1;
    const actionMenuPos = actionMenu ? clampPopoverPos(actionMenu.rect, 176, 236) : null;
    const colorPickerPos = colorPickerState ? clampPopoverPos(colorPickerState.rect, 212, 60) : null;

    return (
        <>
            {isOpen && <div className="fixed inset-0 bg-black/35 backdrop-blur-sm z-30 md:hidden animate-fade-in" onClick={onClose} aria-hidden="true" />}
            <aside
                onTouchStart={handleDrawerTouchStart}
                onTouchEnd={handleDrawerTouchEnd}
                onTouchCancel={() => { drawerTouchStartRef.current = null; }}
                style={{
                    paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
                    paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
                }}
                className={`fixed top-0 left-0 h-[100dvh] md:h-full w-72 md:w-64 max-w-[82vw] bg-paper dark:bg-paper-dark px-3 border-r border-chrome/60 dark:border-border-dark/60 z-40 flex flex-col transition-transform duration-300 ease-out md:static md:translate-x-0 md:shrink-0 ${isOpen ? 'translate-x-0 shadow-2xl md:shadow-none' : '-translate-x-full'}`}
            >
                <div className="px-2 pt-1 pb-4 flex items-center justify-between">
                    <Logo />
                    <button
                        type="button"
                        onClick={onClose}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-charcoal/50 dark:text-text-dark/50 hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 md:hidden transition-all"
                        aria-label="Close menu"
                    >
                        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <nav className="flex-grow space-y-1 overflow-y-auto overscroll-contain pr-1 -mr-1">
                    <button
                        type="button"
                        onClick={() => onSelectFolder('all')}
                        className={`w-full min-h-[44px] text-left flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all active:scale-[0.98] font-medium text-[14px] ${activeFolderId === 'all' ? 'bg-accent/12 text-accent dark:bg-accent/20 shadow-[inset_0_0_0_1px_rgba(74,144,226,0.18)]' : 'text-charcoal/75 dark:text-text-dark/75 hover:bg-black/[0.04] dark:hover:bg-white/[0.04]'}`}
                    >
                        <span className={activeFolderId === 'all' ? 'text-accent' : 'text-charcoal/40 dark:text-text-dark/40'}>
                            {ICONS.folder}
                        </span>
                        <span className="flex-grow truncate">All Notes</span>
                        <span className={`text-[11px] font-semibold tabular-nums px-1.5 py-0.5 rounded-md ${activeFolderId === 'all' ? 'bg-accent/15 text-accent' : 'text-charcoal/40 dark:text-text-dark/40'}`}>
                            {totalNoteCount}
                        </span>
                    </button>

                    <div className="h-px bg-chrome/60 dark:bg-border-dark/60 my-3 mx-2" />

                    {folders.map((folder, index) => (
                        editingFolderId === folder.id ? (
                            <div key={folder.id} className="w-full pl-2 pr-1 py-1">
                                <input
                                    ref={renameInputRef}
                                    type="text"
                                    value={editingFolderName}
                                    onChange={(e) => setEditingFolderName(e.target.value)}
                                    onBlur={handleFinishRename}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleFinishRename();
                                        if (e.key === 'Escape') setEditingFolderId(null);
                                    }}
                                    className="w-full min-h-[44px] text-base md:text-[14px] font-medium bg-white dark:bg-charcoal-dark border border-accent/60 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-accent/40 transition-all"
                                />
                            </div>
                        ) : (
                            <NavItem
                                key={folder.id}
                                folder={folder}
                                index={index}
                                totalFolders={folders.length}
                                isActive={activeFolderId === folder.id}
                                onSelectFolder={onSelectFolder}
                                onOpenActionMenu={handleOpenActionMenu}
                                onMoveFolder={handleMoveFolder}
                                onDropNote={handleDropNote}
                            />
                        )
                    ))}
                </nav>

                <div className="mt-4 shrink-0 space-y-3">
                    <form onSubmit={handleAddFolder}>
                        <div className="relative">
                            <input
                                type="text"
                                value={newFolderName}
                                onChange={(e) => setNewFolderName(e.target.value)}
                                placeholder="New Folder..."
                                enterKeyHint="done"
                                className="w-full min-h-[44px] bg-white/70 dark:bg-charcoal-dark/70 border border-chrome/70 dark:border-border-dark/60 rounded-xl text-base md:text-[13px] px-3.5 py-2 pr-11 focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent/60 transition-all placeholder:text-charcoal/40 dark:placeholder:text-text-dark/40"
                            />
                            <button
                                type="submit"
                                className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-charcoal/45 dark:text-text-dark/45 hover:text-accent active:scale-90 disabled:text-charcoal/20 dark:disabled:text-text-dark/20 transition-all rounded-lg hover:bg-accent/10"
                                disabled={!newFolderName.trim()}
                                aria-label="Add new folder"
                            >
                                {React.cloneElement(ICONS.plus, { className: 'h-5 w-5' })}
                            </button>
                        </div>
                    </form>
                    {onOpenSecurity && (
                        <button
                            type="button"
                            data-security-trigger="true"
                            onClick={onOpenSecurity}
                            className="w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/75 dark:bg-charcoal-dark/75 border border-chrome/65 dark:border-border-dark/60 hover:border-accent/50 hover:bg-white dark:hover:bg-charcoal-dark active:scale-[0.98] transition-all text-left"
                        >
                            <span className="flex items-center gap-2.5 min-w-0">
                                <span className={mfaEnabled ? 'text-emerald-600 dark:text-emerald-400 shrink-0' : 'text-accent shrink-0'}>
                                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
                                    </svg>
                                </span>
                                <span className="text-[13px] font-semibold text-charcoal dark:text-text-dark truncate">
                                    Security &amp; 2FA
                                </span>
                            </span>
                            <span className={`shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                                mfaEnabled
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            }`}>
                                {mfaEnabled ? '2FA On' : 'Set up'}
                            </span>
                        </button>
                    )}
                    <div className="px-2 py-3 border-t border-chrome/60 dark:border-border-dark/60 flex flex-col gap-2">
                        <div className="flex items-center justify-between w-full">
                            <div className="min-w-0 overflow-hidden mr-2">
                                <p className="text-[12px] text-charcoal/55 dark:text-text-dark/55 truncate font-medium" title={userEmail}>
                                    {userEmail}
                                </p>
                                <button type="button" onClick={handleSignOut} className="text-[12px] text-accent hover:text-accent/80 transition-colors mt-0.5 font-semibold">
                                    Sign Out
                                </button>
                            </div>
                            <div className="flex items-center shrink-0 gap-0.5">
                                <button
                                    type="button"
                                    onClick={onToggleNoteColorLabels}
                                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-charcoal/50 dark:text-text-dark/50 hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all"
                                    aria-label={`Turn folder color labels ${showNoteColorLabels ? 'off' : 'on'}`}
                                    title={`Folder color bars: ${showNoteColorLabels ? 'On' : 'Off'}`}
                                >
                                    <span className={!showNoteColorLabels ? 'opacity-40' : 'text-accent'}>
                                        {ICONS.label}
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    onClick={onToggleTheme}
                                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-charcoal/50 dark:text-text-dark/50 hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all"
                                    aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
                                    title={`Theme: ${theme === 'light' ? 'Light' : 'Dark'}`}
                                >
                                    {theme === 'light' ? ICONS.moon : ICONS.sun}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </aside>
            {actionMenu && actionMenuPos && (
                <div
                    ref={actionMenuRef}
                    style={{ top: `${actionMenuPos.top}px`, left: `${actionMenuPos.left}px` }}
                    className="fixed z-50 bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md w-44 rounded-2xl shadow-xl border border-chrome/50 dark:border-border-dark/50 animate-slide-in-down flex flex-col p-1.5"
                >
                    <button
                        type="button"
                        onClick={() => {
                            const folder = folders.find(f => f.id === actionMenu.folderId);
                            if (folder) handleStartRename(folder);
                        }}
                        className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left hover:bg-black/[0.04] dark:hover:bg-white/[0.06] w-full transition-colors"
                    >
                        <span className="text-charcoal/55 dark:text-text-dark/55">{React.cloneElement(ICONS.rename, { className: 'h-4 w-4' })}</span>
                        <span className="font-medium">Rename</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            handleOpenColorPicker(actionMenu.folderId, actionMenu.rect);
                            setActionMenu(null);
                        }}
                        className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left hover:bg-black/[0.04] dark:hover:bg-white/[0.06] w-full transition-colors"
                    >
                        <span className="text-charcoal/55 dark:text-text-dark/55">{React.cloneElement(ICONS.palette, { className: 'h-4 w-4' })}</span>
                        <span className="font-medium">Change Color</span>
                    </button>
                    {actionMenuFolderIndex > 0 && (
                        <button
                            type="button"
                            onClick={() => {
                                handleMoveFolder(actionMenuFolderIndex, 'up');
                                setActionMenu(null);
                            }}
                            className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left hover:bg-black/[0.04] dark:hover:bg-white/[0.06] w-full transition-colors"
                        >
                            <span className="text-charcoal/55 dark:text-text-dark/55">{React.cloneElement(ICONS.arrowUp, { className: 'h-4 w-4' })}</span>
                            <span className="font-medium">Move Up</span>
                        </button>
                    )}
                    {actionMenuFolderIndex >= 0 && actionMenuFolderIndex < folders.length - 1 && (
                        <button
                            type="button"
                            onClick={() => {
                                handleMoveFolder(actionMenuFolderIndex, 'down');
                                setActionMenu(null);
                            }}
                            className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left hover:bg-black/[0.04] dark:hover:bg-white/[0.06] w-full transition-colors"
                        >
                            <span className="text-charcoal/55 dark:text-text-dark/55">{React.cloneElement(ICONS.arrowDown, { className: 'h-4 w-4' })}</span>
                            <span className="font-medium">Move Down</span>
                        </button>
                    )}
                    <div className="h-px bg-chrome/50 dark:bg-border-dark/50 my-1 mx-1" />
                    <button
                        type="button"
                        onClick={() => {
                            const folder = folders.find(f => f.id === actionMenu.folderId);
                            if (folder) setFolderToDelete(folder);
                            setActionMenu(null);
                        }}
                        className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left text-coral hover:bg-coral/10 w-full transition-colors"
                    >
                        <span className="text-coral">{React.cloneElement(ICONS.trash, { className: 'h-4 w-4' })}</span>
                        <span className="font-medium">Delete Folder</span>
                    </button>
                </div>
            )}
            {colorPickerState && colorPickerPos && (
                <div
                    ref={colorPickerRef}
                    style={{ top: `${colorPickerPos.top}px`, left: `${colorPickerPos.left}px` }}
                    className="fixed z-50 bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md p-3 rounded-2xl shadow-xl border border-chrome/50 dark:border-border-dark/50 animate-slide-in-down"
                >
                    <div className="flex gap-2.5">
                        {FOLDER_COLORS.map((color, index) => (
                            <button
                                key={index}
                                type="button"
                                onClick={() => handleColorChange(colorPickerState.folderId, index)}
                                className={`h-8 w-8 rounded-full ${color.bg} transition-transform hover:scale-115 active:scale-95 ring-2 ring-transparent hover:ring-charcoal/15 dark:hover:ring-white/20`}
                                aria-label={`Set folder color to option ${index + 1}`}
                            />
                        ))}
                    </div>
                </div>
            )}
            {folderToDelete && (
                <div className="fixed inset-0 bg-black/45 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
                    <div ref={confirmationModalRef} className="bg-white dark:bg-charcoal-dark rounded-2xl shadow-2xl p-6 w-full max-w-sm text-center border border-chrome/30 dark:border-border-dark/40 animate-pop-in">
                        <div className="w-12 h-12 rounded-full bg-coral/10 flex items-center justify-center mx-auto mb-4">
                            {React.cloneElement(ICONS.trash, { className: 'h-6 w-6 text-coral' })}
                        </div>
                        <h3 className="text-lg font-bold font-sans">Delete &ldquo;{folderToDelete.name}&rdquo;?</h3>
                        <p className="text-sm text-charcoal/60 dark:text-text-dark/60 mt-2">
                            All notes inside this folder will be permanently deleted. This cannot be undone.
                        </p>
                        <div className="flex gap-3 mt-6">
                            <button type="button" onClick={() => setFolderToDelete(null)} className="flex-1 px-4 py-2.5 rounded-xl bg-chrome/40 dark:bg-border-dark/40 hover:bg-chrome/60 dark:hover:bg-border-dark/60 font-semibold text-sm active:scale-95 transition-all">
                                Cancel
                            </button>
                            <button type="button" onClick={confirmDelete} className="flex-1 px-4 py-2.5 rounded-xl bg-coral text-white font-semibold text-sm hover:bg-coral/90 active:scale-95 transition-all shadow-sm">
                                Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
};

export default Sidebar;
