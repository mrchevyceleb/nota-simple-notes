import React, { useState, useRef, useEffect } from 'react';
import { Folder } from '../types';
import { ICONS, FOLDER_COLORS } from '../constants';
import Logo from './Logo';
import FolderTabIcon from './FolderTabIcon';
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
    activeLookName?: string;
    onOpenThemeStudio?: () => void;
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
            className={`relative w-full group rounded-xl transition-all duration-150 ${isDragOver ? 'ring-2 ring-accent dark:ring-accent-dark bg-accent/12 scale-[1.02]' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            <button
                type="button"
                className={`w-full min-h-[44px] flex items-center gap-3 pl-3 pr-11 md:pr-3 py-2 rounded-xl transition-all duration-150 active:scale-[0.98] cursor-pointer text-left ${
                    isActive
                        ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark shadow-[0_2px_8px_-2px_rgba(35,27,21,0.12),inset_0_1px_0_rgba(255,255,255,0.95)] dark:shadow-[0_4px_12px_-3px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,240,224,0.09)] ring-1 ring-chrome/80 dark:ring-border-dark/90'
                        : 'text-charcoal/80 dark:text-text-dark/75 hover:bg-charcoal/[0.045] dark:hover:bg-white/[0.05]'
                }`}
                onClick={() => onSelectFolder(folder.id)}
            >
                <FolderTabIcon
                    color={color.hex}
                    backColor={color.backHex}
                    isActive={isActive}
                    className="w-6 h-6"
                />
                <span className={`flex-grow truncate text-[14px] ${isActive ? 'font-bold' : 'font-medium'}`}>
                    {folder.name}
                </span>
                <span
                    className={`font-mono text-[11px] font-semibold tabular-nums px-2 py-0.5 rounded-full transition-opacity md:group-hover:opacity-0 md:group-focus-within:opacity-0 ${
                        isActive
                            ? 'bg-charcoal/[0.07] dark:bg-white/[0.1] text-charcoal dark:text-text-dark'
                            : 'text-charcoal/50 dark:text-text-dark/45'
                    }`}
                >
                    {folder.notes.length}
                </span>
            </button>
            <div className="absolute top-1/2 -translate-y-1/2 right-1 flex items-center opacity-75 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity">
                {index > 0 && (
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onMoveFolder(index, 'up'); }}
                        className="hidden md:inline-flex p-1.5 rounded-lg text-charcoal/50 dark:text-text-dark/50 hover:bg-charcoal/8 dark:hover:bg-white/10 hover:text-charcoal dark:hover:text-text-dark transition-all cursor-pointer"
                        aria-label="Move folder up"
                    >
                        {ICONS.arrowUp}
                    </button>
                )}
                {index < totalFolders - 1 && (
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onMoveFolder(index, 'down'); }}
                        className="hidden md:inline-flex p-1.5 rounded-lg text-charcoal/50 dark:text-text-dark/50 hover:bg-charcoal/8 dark:hover:bg-white/10 hover:text-charcoal dark:hover:text-text-dark transition-all cursor-pointer"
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
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-charcoal/55 dark:text-text-dark/55 hover:bg-charcoal/8 dark:hover:bg-white/10 hover:text-charcoal dark:hover:text-text-dark transition-colors motion-safe:transition-all motion-safe:active:scale-90 cursor-pointer"
                    aria-label={`Folder options for ${folder.name}`}
                >
                    {ICONS.ellipsisVertical}
                </button>
            </div>
        </div>
    );
});

const Sidebar: React.FC<SidebarProps> = ({ folders, activeFolderId, onSelectFolder, onAddFolder, onDeleteFolder, onUpdateFolder, onReorderFolders, isOpen, onClose, userEmail, theme, onToggleTheme, activeLookName, onOpenThemeStudio, showNoteColorLabels, onToggleNoteColorLabels, onMoveNote, onToast, mfaEnabled = false, onOpenSecurity }) => {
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
    const actionMenuPos = actionMenu ? clampPopoverPos(actionMenu.rect, 184, 240) : null;
    const colorPickerPos = colorPickerState ? clampPopoverPos(colorPickerState.rect, 212, 64) : null;
    const activePickerFolderIndex = colorPickerState ? folders.findIndex(f => f.id === colorPickerState.folderId) : -1;
    const activePickerFolder = activePickerFolderIndex >= 0 ? folders[activePickerFolderIndex] : null;
    const activePickerColorIndex = activePickerFolder
        ? ((((activePickerFolder.color_index ?? activePickerFolderIndex) % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length)
        : -1;

    return (
        <>
            {isOpen && (
                <div
                    className="fixed inset-0 bg-black/40 backdrop-blur-[3px] z-30 md:hidden animate-fade-in"
                    onClick={onClose}
                    aria-hidden="true"
                />
            )}
            <aside
                onTouchStart={handleDrawerTouchStart}
                onTouchEnd={handleDrawerTouchEnd}
                onTouchCancel={() => { drawerTouchStartRef.current = null; }}
                style={{
                    paddingTop: 'max(0.85rem, env(safe-area-inset-top))',
                    paddingBottom: 'max(0.85rem, env(safe-area-inset-bottom))',
                }}
                className={`nota-rail-surface fixed top-0 left-0 h-[100dvh] md:h-full w-72 md:w-[264px] max-w-[84vw] px-3.5 z-40 flex flex-col transition-[transform,visibility] duration-300 ease-out md:static md:translate-x-0 md:visible md:pointer-events-auto md:shrink-0 ${
                    isOpen ? 'translate-x-0 visible pointer-events-auto shadow-2xl md:shadow-none' : '-translate-x-full invisible pointer-events-none'
                }`}
            >
                {/* Brand Header */}
                <div className="px-1.5 pt-1 pb-5 flex items-center justify-between">
                    <Logo />
                    <button
                        type="button"
                        onClick={onClose}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-charcoal/55 dark:text-text-dark/55 hover:bg-charcoal/8 dark:hover:bg-white/10 transition-colors motion-safe:transition-all motion-safe:active:scale-90 md:hidden"
                        aria-label="Close menu"
                    >
                        {ICONS.close}
                    </button>
                </div>

                {/* Primary Binder Navigation */}
                <nav className="flex-grow space-y-1 overflow-y-auto overscroll-contain pr-1 -mr-1">
                    <button
                        type="button"
                        onClick={() => onSelectFolder('all')}
                        className={`group w-full min-h-[46px] text-left flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all duration-150 active:scale-[0.98] cursor-pointer text-[14px] ${
                            activeFolderId === 'all'
                                ? 'bg-paper-sheet dark:bg-charcoal-dark text-charcoal dark:text-text-dark font-bold shadow-[0_2px_8px_-2px_rgba(35,27,21,0.12),inset_0_1px_0_rgba(255,255,255,0.95)] dark:shadow-[0_4px_12px_-3px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,240,224,0.09)] ring-1 ring-chrome/80 dark:ring-border-dark/90'
                                : 'text-charcoal/80 dark:text-text-dark/75 font-medium hover:bg-charcoal/[0.045] dark:hover:bg-white/[0.05]'
                        }`}
                    >
                        <span className={activeFolderId === 'all' ? 'text-accent dark:text-accent-dark' : 'text-charcoal/50 dark:text-text-dark/45'}>
                            <FolderTabIcon color="currentColor" isAllNotes isActive={activeFolderId === 'all'} className="w-6 h-6" />
                        </span>
                        <span className="flex-grow truncate">All Notes</span>
                        <span className={`font-mono text-[11px] font-semibold tabular-nums px-2 py-0.5 rounded-full ${
                            activeFolderId === 'all'
                                ? 'bg-accent/14 dark:bg-accent-dark/22 text-accent dark:text-accent-dark'
                                : 'text-charcoal/50 dark:text-text-dark/45'
                        }`}>
                            {totalNoteCount}
                        </span>
                    </button>

                    <div className="pt-4 pb-1.5 px-2.5 flex items-center gap-2">
                        <span className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-charcoal/45 dark:text-text-dark/40">
                            Notebooks
                        </span>
                        <div className="flex-1 h-px bg-charcoal/10 dark:bg-white/10" />
                    </div>

                    {folders.map((folder, index) => (
                        editingFolderId === folder.id ? (
                            <div key={folder.id} className="w-full px-1 py-1">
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
                                    className="w-full min-h-[44px] text-base md:text-[14px] font-semibold bg-paper-sheet dark:bg-charcoal-dark border-2 border-accent dark:border-accent-dark rounded-xl px-3 py-2 focus:outline-none transition-all text-charcoal dark:text-text-dark"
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

                {/* Bottom Utility Tray */}
                <div className="mt-4 shrink-0 space-y-2.5">
                    <form onSubmit={handleAddFolder}>
                        <div className="relative nota-well rounded-xl transition-all">
                            <input
                                type="text"
                                value={newFolderName}
                                onChange={(e) => setNewFolderName(e.target.value)}
                                placeholder="New notebook..."
                                enterKeyHint="done"
                                className="w-full min-h-[44px] bg-transparent rounded-xl text-base md:text-[13px] font-medium px-3.5 py-2 pr-11 focus:outline-none text-charcoal dark:text-text-dark placeholder:text-charcoal/45 dark:placeholder:text-text-dark/40"
                            />
                            <button
                                type="submit"
                                className={`absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg transition-all cursor-pointer ${
                                    newFolderName.trim()
                                        ? 'nota-keycap-primary !shadow-sm'
                                        : 'text-charcoal/35 dark:text-text-dark/30 cursor-not-allowed'
                                }`}
                                disabled={!newFolderName.trim()}
                                aria-label="Add new folder"
                            >
                                {React.cloneElement(ICONS.plus, { className: 'h-4 w-4' })}
                            </button>
                        </div>
                    </form>

                    {onOpenThemeStudio && (
                        <button
                            type="button"
                            data-theme-studio-trigger="sidebar"
                            onClick={onOpenThemeStudio}
                            className="w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl nota-keycap-secondary text-left cursor-pointer"
                        >
                            <span className="flex items-center gap-2.5 min-w-0">
                                <span
                                    className="h-4 w-4 rounded-full shrink-0 border border-black/15 dark:border-white/25 shadow-xs"
                                    style={{
                                        background: 'conic-gradient(from 135deg, var(--nota-logo-top), var(--nota-accent), var(--nota-logo-bot), var(--nota-logo-top))',
                                    }}
                                    aria-hidden="true"
                                />
                                <span className="text-[13px] font-semibold text-charcoal dark:text-text-dark shrink-0">
                                    Themes
                                </span>
                            </span>
                            {activeLookName && (
                                <span className="shrink min-w-0 max-w-[132px] truncate text-[11px] font-medium text-charcoal/60 dark:text-text-dark/60">
                                    {activeLookName}
                                </span>
                            )}
                        </button>
                    )}

                    {onOpenSecurity && (
                        <button
                            type="button"
                            data-security-trigger="true"
                            onClick={onOpenSecurity}
                            className="w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl nota-keycap-secondary text-left cursor-pointer"
                        >
                            <span className="flex items-center gap-2.5 min-w-0">
                                <span className={mfaEnabled ? 'text-[#1F8A5B] dark:text-[#4ADE9D] shrink-0' : 'text-accent dark:text-accent-dark shrink-0'}>
                                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.1}>
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
                                    </svg>
                                </span>
                                <span className="text-[13px] font-semibold text-charcoal dark:text-text-dark truncate">
                                    Security &amp; 2FA
                                </span>
                            </span>
                            <span className={`shrink-0 inline-flex items-center gap-1.5 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                                mfaEnabled
                                    ? 'bg-[#1F8A5B]/15 text-[#146542] dark:text-[#5EE2A8]'
                                    : 'bg-[#D98A16]/16 text-[#8F5907] dark:text-[#F5C065]'
                            }`}>
                                <span className={`w-1.5 h-1.5 rounded-full ${mfaEnabled ? 'bg-[#1F8A5B] dark:bg-[#5EE2A8]' : 'bg-[#D98A16] dark:bg-[#F5C065]'}`} />
                                {mfaEnabled ? '2FA On' : 'Set up'}
                            </span>
                        </button>
                    )}

                    {/* Account + Tactile Controls Footer */}
                    <div className="pt-2.5 px-1 border-t border-charcoal/10 dark:border-white/10 flex items-center justify-between gap-2">
                        <div className="min-w-0 overflow-hidden">
                            <p className="text-[12px] text-charcoal/65 dark:text-text-dark/60 truncate font-medium" title={userEmail}>
                                {userEmail}
                            </p>
                            <button
                                type="button"
                                onClick={handleSignOut}
                                className="text-[12px] text-accent dark:text-accent-dark hover:underline transition-colors mt-0.5 font-semibold cursor-pointer"
                            >
                                Sign Out
                            </button>
                        </div>

                        <div className="flex items-center shrink-0 gap-1.5">
                            <button
                                type="button"
                                onClick={onToggleNoteColorLabels}
                                className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl transition-all active:scale-90 cursor-pointer ${
                                    showNoteColorLabels
                                        ? 'nota-keycap-secondary text-accent dark:text-accent-dark'
                                        : 'text-charcoal/45 dark:text-text-dark/40 hover:bg-charcoal/6 dark:hover:bg-white/8'
                                }`}
                                aria-label={`Turn folder color labels ${showNoteColorLabels ? 'off' : 'on'}`}
                                title={`Folder color bars: ${showNoteColorLabels ? 'On' : 'Off'}`}
                            >
                                {React.cloneElement(ICONS.label, { className: 'h-4 w-4' })}
                            </button>
                            <button
                                type="button"
                                onClick={onToggleTheme}
                                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl nota-keycap-secondary text-charcoal/80 dark:text-[#F5C065] cursor-pointer"
                                aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
                                title={`Theme: ${theme === 'light' ? 'Light' : 'Dark'}`}
                            >
                                {theme === 'light'
                                    ? React.cloneElement(ICONS.moon, { className: 'h-4 w-4' })
                                    : React.cloneElement(ICONS.sun, { className: 'h-4 w-4' })}
                            </button>
                        </div>
                    </div>
                </div>
            </aside>

            {actionMenu && actionMenuPos && (
                <div
                    ref={actionMenuRef}
                    style={{ top: `${actionMenuPos.top}px`, left: `${actionMenuPos.left}px` }}
                    className="fixed z-50 nota-sheet-surface w-46 rounded-2xl animate-slide-in-down flex flex-col p-1.5"
                >
                    <button
                        type="button"
                        onClick={() => {
                            const folder = folders.find(f => f.id === actionMenu.folderId);
                            if (folder) handleStartRename(folder);
                        }}
                        className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left hover:bg-charcoal/[0.05] dark:hover:bg-white/[0.07] w-full transition-colors cursor-pointer"
                    >
                        <span className="text-charcoal/60 dark:text-text-dark/60">{React.cloneElement(ICONS.rename, { className: 'h-4 w-4' })}</span>
                        <span className="font-semibold">Rename</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            handleOpenColorPicker(actionMenu.folderId, actionMenu.rect);
                            setActionMenu(null);
                        }}
                        className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left hover:bg-charcoal/[0.05] dark:hover:bg-white/[0.07] w-full transition-colors cursor-pointer"
                    >
                        <span className="text-charcoal/60 dark:text-text-dark/60">{React.cloneElement(ICONS.palette, { className: 'h-4 w-4' })}</span>
                        <span className="font-semibold">Change Color</span>
                    </button>
                    {actionMenuFolderIndex > 0 && (
                        <button
                            type="button"
                            onClick={() => {
                                handleMoveFolder(actionMenuFolderIndex, 'up');
                                setActionMenu(null);
                            }}
                            className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left hover:bg-charcoal/[0.05] dark:hover:bg-white/[0.07] w-full transition-colors cursor-pointer"
                        >
                            <span className="text-charcoal/60 dark:text-text-dark/60">{React.cloneElement(ICONS.arrowUp, { className: 'h-4 w-4' })}</span>
                            <span className="font-semibold">Move Up</span>
                        </button>
                    )}
                    {actionMenuFolderIndex >= 0 && actionMenuFolderIndex < folders.length - 1 && (
                        <button
                            type="button"
                            onClick={() => {
                                handleMoveFolder(actionMenuFolderIndex, 'down');
                                setActionMenu(null);
                            }}
                            className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left hover:bg-charcoal/[0.05] dark:hover:bg-white/[0.07] w-full transition-colors cursor-pointer"
                        >
                            <span className="text-charcoal/60 dark:text-text-dark/60">{React.cloneElement(ICONS.arrowDown, { className: 'h-4 w-4' })}</span>
                            <span className="font-semibold">Move Down</span>
                        </button>
                    )}
                    <div className="h-px bg-chrome/60 dark:bg-border-dark/60 my-1 mx-1" />
                    <button
                        type="button"
                        onClick={() => {
                            const folder = folders.find(f => f.id === actionMenu.folderId);
                            if (folder) setFolderToDelete(folder);
                            setActionMenu(null);
                        }}
                        className="flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] text-left text-coral hover:bg-coral/10 w-full transition-colors cursor-pointer"
                    >
                        <span className="text-coral">{React.cloneElement(ICONS.trash, { className: 'h-4 w-4' })}</span>
                        <span className="font-semibold">Delete Notebook</span>
                    </button>
                </div>
            )}

            {colorPickerState && colorPickerPos && (
                <div
                    ref={colorPickerRef}
                    style={{ top: `${colorPickerPos.top}px`, left: `${colorPickerPos.left}px` }}
                    className="fixed z-50 nota-sheet-surface p-2 md:p-2.5 rounded-2xl animate-slide-in-down"
                >
                    <div className="flex gap-1 md:gap-1.5">
                        {FOLDER_COLORS.map((color, index) => {
                            const isCurrent = activePickerColorIndex === index;
                            return (
                                <button
                                    key={color.name}
                                    type="button"
                                    aria-pressed={isCurrent}
                                    onClick={() => handleColorChange(colorPickerState.folderId, index)}
                                    className="group min-h-[44px] min-w-[44px] md:min-h-[36px] md:min-w-[36px] flex items-center justify-center rounded-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                    aria-label={`Set folder color to ${color.name}`}
                                    title={color.name}
                                >
                                    <span
                                        style={{ backgroundColor: color.swatch }}
                                        className={`relative h-8 w-8 md:h-7 md:w-7 rounded-full shadow-sm motion-safe:transition-transform motion-safe:group-hover:scale-110 motion-safe:group-active:scale-95 ${
                                            isCurrent
                                                ? 'ring-2 ring-offset-2 ring-charcoal dark:ring-text-dark dark:ring-offset-charcoal-dark motion-safe:scale-105'
                                                : 'ring-2 ring-transparent group-hover:ring-charcoal/25 dark:group-hover:ring-white/30'
                                        }`}
                                    >
                                        <span
                                            className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_1px_1px_rgba(255,255,255,0.45)]"
                                            aria-hidden="true"
                                        />
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {folderToDelete && (
                <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
                    <div ref={confirmationModalRef} className="nota-sheet-surface rounded-3xl p-6 w-full max-w-sm text-center animate-pop-in">
                        <div className="w-12 h-12 rounded-2xl bg-coral/12 flex items-center justify-center mx-auto mb-4">
                            {React.cloneElement(ICONS.trash, { className: 'h-6 w-6 text-coral' })}
                        </div>
                        <h3 className="font-display text-xl font-bold text-charcoal dark:text-text-dark">
                            Delete &ldquo;{folderToDelete.name}&rdquo;?
                        </h3>
                        <p className="text-sm text-charcoal/65 dark:text-text-dark/65 mt-2 leading-relaxed">
                            All notes inside this notebook will be permanently deleted. This cannot be undone.
                        </p>
                        <div className="flex gap-3 mt-6">
                            <button
                                type="button"
                                onClick={() => setFolderToDelete(null)}
                                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl nota-keycap-secondary font-semibold text-sm cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={confirmDelete}
                                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-coral text-white font-semibold text-sm hover:brightness-105 active:scale-95 transition-all shadow-md cursor-pointer"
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

export default Sidebar;
