import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Folder, Note, Tool, CanvasBlock, CanvasDrawingBlock, PaperStyle, FontSize, CanvasTextBlock } from '../types';
import { FOLDER_COLORS, ICONS, PEN_COLORS, HIGHLIGHTER_COLORS, STROKE_WIDTHS } from '../constants';
import NoteCanvas from './NoteCanvas';
import EditorToolbar, { EditorToolStrip } from './editor/EditorToolbar';
import DrawingPopover from './editor/DrawingPopover';
import TextColorPopover from './editor/TextColorPopover';
import PaperOptionsPopover from './editor/PaperOptionsPopover';
import { usePopover } from '../hooks/usePopover';
import { useAudioRecorder } from '../hooks/useAudioRecorder';
import { useVisualViewport } from '../hooks/useVisualViewport';
import { useTheme } from '../hooks/useTheme';
import { isLegacyContent, migrateLegacyToCanvas, getDefaultCanvasWidth } from '../services/contentMigration';

export type EditorField = 'title' | 'content' | 'paper_style' | 'paper_color' | 'font_size';

const EDITOR_FIELDS: ReadonlyArray<EditorField> = [
  'title',
  'content',
  'paper_style',
  'paper_color',
  'font_size',
];

export interface NoteEditMeta {
  dirtyFields: EditorField[];
  baseRow: Note;
  baseUpdatedAt: string;
}

interface NoteEditorProps {
  note: Note;
  folderName: string;
  folders?: Folder[];
  autoFocusOnMount?: boolean;
  onBack: () => void;
  onUpdateNote: (note: Note, meta?: NoteEditMeta) => Promise<boolean>;
  onMoveNote?: (noteId: string, sourceFolderId: string | null, destinationFolderId: string) => Promise<boolean> | boolean | void;
}

const DRAFT_STORAGE_PREFIX = 'nota_unsaved_draft_';

interface StoredDraft {
  title: string;
  paper_style: PaperStyle;
  paper_color: 'white' | 'yellow';
  font_size: FontSize;
  content: CanvasBlock[];
  baseFingerprint: string;
  draftFingerprint: string;
  inFlightFingerprints: string[];
  savedAt: number;
}

const MAX_LOCAL_DRAFT_CHARS = 2_000_000;

const readStoredDraft = (noteId: string): StoredDraft | null => {
  try {
    const raw = window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${noteId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft;
    if (
      !parsed ||
      !Array.isArray(parsed.content) ||
      typeof parsed.baseFingerprint !== 'string' ||
      typeof parsed.draftFingerprint !== 'string'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const writeStoredDraft = (
  note: Note,
  baseFingerprint: string,
  draftFingerprint: string,
  inFlightFingerprints: string[]
): void => {
  try {
    const draft: StoredDraft = {
      title: note.title,
      paper_style: note.paper_style,
      paper_color: note.paper_color,
      font_size: note.font_size,
      content: note.content as CanvasBlock[],
      baseFingerprint,
      draftFingerprint,
      inFlightFingerprints: inFlightFingerprints.slice(-6),
      savedAt: Date.now(),
    };
    const serialized = JSON.stringify(draft);
    if (serialized.length > MAX_LOCAL_DRAFT_CHARS) return;
    window.localStorage.setItem(`${DRAFT_STORAGE_PREFIX}${note.id}`, serialized);
  } catch {
    // Ignore storage quota / private-mode errors
  }
};

const clearStoredDraftIfMatching = (noteId: string, expectedDraftFingerprint?: string): void => {
  try {
    if (expectedDraftFingerprint) {
      const existing = readStoredDraft(noteId);
      if (existing && existing.draftFingerprint !== expectedDraftFingerprint) {
        return;
      }
    }
    window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${noteId}`);
  } catch {
    // Ignore storage errors
  }
};

const detectCompactMobileViewport = (): boolean => {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth < 768) return true;
  const isTouchDevice = window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  return isTouchDevice && window.innerHeight < 520;
};

const debounce = <T extends (...args: any[]) => any,>(func: T, delay: number) => {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let pendingArgs: Parameters<T> | null = null;

  const debounced = (...args: Parameters<T>): void => {
    pendingArgs = args;
    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(() => {
      timeout = null;
      const argsToRun = pendingArgs;
      pendingArgs = null;
      if (argsToRun) func(...argsToRun);
    }, delay);
  };

  debounced.flush = (): void => {
    if (timeout) {
      clearTimeout(timeout);
      timeout = null;
    }
    if (pendingArgs) {
      const argsToRun = pendingArgs;
      pendingArgs = null;
      func(...argsToRun);
    }
  };

  debounced.cancel = (): void => {
    if (timeout) {
      clearTimeout(timeout);
      timeout = null;
    }
    pendingArgs = null;
  };

  return debounced;
};

const canonicalStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => (item === undefined ? 'null' : canonicalStringify(item))).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
};

const compactHash = (input: string): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
};

type DrawingUndoEntry = {
  block: CanvasDrawingBlock;
  followingIds: string[];
};

const noteFingerprint = (n: Note): string =>
  compactHash(
    canonicalStringify({
      title: n.title,
      paper_style: n.paper_style,
      paper_color: n.paper_color,
      font_size: n.font_size,
      content: n.content,
    })
  );

const compareUpdatedAt = (a?: string, b?: string): number => {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
    return ta - tb;
  }
  return a < b ? -1 : a > b ? 1 : 0;
};

const defaultCanvasBlock = (): CanvasBlock[] => [{
  id: `text-${Date.now()}`,
  type: 'canvas-text',
  x: 0, y: 0,
  width: getDefaultCanvasWidth(),
  height: 800,
  zIndex: 10,
  content: '',
  style: { bold: false, italic: false }
}];

const popoverPositioner = (rect: DOMRect): React.CSSProperties => {
  const halfWidth = 148;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const center = rect.left + rect.width / 2;
  const clamped = Math.max(halfWidth + 12, Math.min(vw - halfWidth - 12, center));
  return {
    position: 'fixed',
    top: `${rect.bottom + 12}px`,
    left: `${clamped}px`,
    transform: 'translateX(-50%)',
  };
};

const NoteEditor: React.FC<NoteEditorProps> = ({ note, folderName, folders = [], autoFocusOnMount = false, onBack, onUpdateNote, onMoveNote }) => {
  const [theme] = useTheme();
  const migratedContent = useMemo(() => {
    try {
      if (!note.content || !Array.isArray(note.content)) {
        console.warn('Invalid note content, creating default');
        return defaultCanvasBlock();
      }
      if (isLegacyContent(note.content)) {
        console.log('Migrating legacy note to canvas format...');
        return migrateLegacyToCanvas(note.content, getDefaultCanvasWidth());
      }
      return note.content as CanvasBlock[];
    } catch (error) {
      console.error('Error migrating note:', error);
      return defaultCanvasBlock();
    }
  }, [note.id]);

  // Recover a local unsaved draft ONLY when the server still matches this draft's base
  // or one of this session's earlier in-flight saves — never clobbering another device's newer edit.
  const initialDraftRecovery = useMemo(() => {
    const baseNote: Note = { ...note, content: migratedContent };
    const serverFp = noteFingerprint(baseNote);
    const stored = readStoredDraft(note.id);
    if (!stored) return { note: baseNote, recovered: false, baseFp: serverFp };

    if (stored.draftFingerprint === serverFp) {
      clearStoredDraftIfMatching(note.id, stored.draftFingerprint);
      return { note: baseNote, recovered: false, baseFp: serverFp };
    }

    const serverMatchesOurLineage =
      stored.baseFingerprint === serverFp ||
      (Array.isArray(stored.inFlightFingerprints) && stored.inFlightFingerprints.includes(serverFp));

    if (serverMatchesOurLineage) {
      return {
        note: {
          ...baseNote,
          title: stored.title,
          paper_style: stored.paper_style,
          paper_color: stored.paper_color,
          font_size: stored.font_size,
          content: stored.content,
        },
        recovered: true,
        baseFp: stored.baseFingerprint,
      };
    }

    // Another device wrote a newer unrelated server revision; preserve server state and drop stale local draft.
    clearStoredDraftIfMatching(note.id, stored.draftFingerprint);
    return { note: baseNote, recovered: false, baseFp: serverFp };
  }, [note.id]);

  const [currentNote, setCurrentNote] = useState<Note>(initialDraftRecovery.note);
  const [activeTool, setActiveTool] = useState<Tool>(Tool.Text);
  const [lastDrawingTool, setLastDrawingTool] = useState<Tool>(Tool.Pen);
  const [penColor, setPenColor] = useState(() =>
    theme === 'dark' && initialDraftRecovery.note.paper_color === 'white' ? PEN_COLORS[1] : PEN_COLORS[0]
  );
  const [highlighterColor, setHighlighterColor] = useState(HIGHLIGHTER_COLORS[0]);
  const [strokeWidth, setStrokeWidth] = useState(STROKE_WIDTHS[1]);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>(
    initialDraftRecovery.recovered ? 'saving' : 'saved'
  );
  const [isMobileView, setIsMobileView] = useState(detectCompactMobileViewport);
  const [isInteracting, setIsInteracting] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [undoDepth, setUndoDepth] = useState(0);
  const { viewportHeight, offsetTop, isKeyboardOpen } = useVisualViewport(isMobileView);
  const edgeSwipeRef = useRef<{ id: number; x: number; y: number } | null>(null);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const drawingUndoStackRef = useRef<DrawingUndoEntry[][]>([]);
  const lastSeenNotePropRef = useRef<Note>(note);
  const lastServerUpdatedAtRef = useRef<string>(note.updated_at);
  const editorBaseRowRef = useRef<Note>({ ...note, content: migratedContent });
  const dirtyFieldVersionsRef = useRef<Map<EditorField, number>>(
    (() => {
      const initial = new Map<EditorField, number>();
      if (initialDraftRecovery.recovered) {
        for (const field of EDITOR_FIELDS) {
          if (canonicalStringify(initialDraftRecovery.note[field]) !== canonicalStringify(editorBaseRowRef.current[field])) {
            initial.set(field, 1);
          }
        }
      }
      return initial;
    })()
  );
  const baseServerFingerprintRef = useRef<string>(initialDraftRecovery.baseFp);
  const pendingLocalFingerprintsRef = useRef<string[]>([]);
  const clearCancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const clearConfirmBtnRef = useRef<HTMLButtonElement | null>(null);

  const drawingPopover = usePopover({ onPositionUpdate: popoverPositioner });
  const paperPopover = usePopover();
  const folderPopover = usePopover();
  const textColorPopover = usePopover({ onPositionUpdate: popoverPositioner });

  const onUpdateNoteRef = useRef(onUpdateNote);
  useEffect(() => { onUpdateNoteRef.current = onUpdateNote; }, [onUpdateNote]);

  const mountedRef = useRef(true);
  const draftRef = useRef<Note>(currentNote);
  const dirtyVersionRef = useRef(initialDraftRecovery.recovered ? 1 : 0);
  const savedVersionRef = useRef(0);
  const inFlightSaveRef = useRef<{ version: number; promise: Promise<boolean> } | null>(null);

  const persistNote = useCallback((noteToSave: Note, version: number): Promise<boolean> => {
    const existing = inFlightSaveRef.current;
    if (existing && existing.version === version) {
      return existing.promise;
    }

    const promise = (async () => {
      const saveFp = noteFingerprint(noteToSave);
      pendingLocalFingerprintsRef.current = [
        ...pendingLocalFingerprintsRef.current.filter(fp => fp !== saveFp).slice(-7),
        saveFp,
      ];
      let ok = false;
      const baseRowSnapshot = editorBaseRowRef.current;
      const dirtySet = new Set<EditorField>(dirtyFieldVersionsRef.current.keys());
      for (const field of EDITOR_FIELDS) {
        if (canonicalStringify(noteToSave[field]) !== canonicalStringify(baseRowSnapshot[field])) {
          dirtySet.add(field);
        }
      }
      const dirtySnapshot: EditorField[] = Array.from(dirtySet);
      try {
        ok = await onUpdateNoteRef.current(noteToSave, {
          dirtyFields: dirtySnapshot,
          baseRow: baseRowSnapshot,
          baseUpdatedAt: lastServerUpdatedAtRef.current,
        });
      } catch (err) {
        console.error('Failed to save note:', err);
        ok = false;
      } finally {
        if (!ok) {
          pendingLocalFingerprintsRef.current = pendingLocalFingerprintsRef.current.filter(fp => fp !== saveFp);
        }
        if (inFlightSaveRef.current?.promise === promise) {
          inFlightSaveRef.current = null;
        }
      }
      if (ok) {
        savedVersionRef.current = Math.max(savedVersionRef.current, version);
        const nextBase: Record<string, unknown> = { ...editorBaseRowRef.current };
        for (const field of dirtySnapshot) {
          nextBase[field] = noteToSave[field];
          const fieldVersion = dirtyFieldVersionsRef.current.get(field);
          if (fieldVersion === undefined || fieldVersion <= version) {
            dirtyFieldVersionsRef.current.delete(field);
          }
        }
        editorBaseRowRef.current = nextBase as unknown as Note;
        if (savedVersionRef.current >= dirtyVersionRef.current && dirtyFieldVersionsRef.current.size === 0) {
          baseServerFingerprintRef.current = saveFp;
          clearStoredDraftIfMatching(noteToSave.id, saveFp);
          if (mountedRef.current) {
            setSaveStatus('saved');
          }
        }
        return true;
      }
      if (mountedRef.current && savedVersionRef.current < dirtyVersionRef.current && dirtyVersionRef.current === version) {
        setSaveStatus('error');
      }
      return false;
    })();

    inFlightSaveRef.current = { version, promise };
    return promise;
  }, []);

  const debouncedOnUpdateNote = useRef(
    debounce((noteToSave: Note, version: number) => {
      void persistNote(noteToSave, version);
    }, 500)
  ).current;

  // Immediately persist any recovered local draft on mount
  useEffect(() => {
    if (!initialDraftRecovery.recovered) return;
    const version = Math.max(dirtyVersionRef.current, 1);
    dirtyVersionRef.current = version;
    draftRef.current = initialDraftRecovery.note;
    void persistNote(initialDraftRecovery.note, version);
  }, [initialDraftRecovery, persistNote]);

  useEffect(() => {
    mountedRef.current = true;
    const flushIfDirty = () => {
      if (dirtyVersionRef.current > savedVersionRef.current) {
        debouncedOnUpdateNote.flush();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushIfDirty();
      }
    };
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyVersionRef.current > savedVersionRef.current) {
        debouncedOnUpdateNote.flush();
        e.preventDefault();
        e.returnValue = '';
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', flushIfDirty);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', flushIfDirty);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      mountedRef.current = false;
      debouncedOnUpdateNote.flush();
    };
  }, [debouncedOnUpdateNote]);

  const handleRetrySave = useCallback(() => {
    if (dirtyVersionRef.current > savedVersionRef.current) {
      setSaveStatus('saving');
      void persistNote(draftRef.current, dirtyVersionRef.current);
    }
  }, [persistNote]);

  const isLeavingRef = useRef(false);
  const handleBack = useCallback(async () => {
    if (isLeavingRef.current) return;
    if (dirtyVersionRef.current <= savedVersionRef.current) {
      onBack();
      return;
    }
    isLeavingRef.current = true;
    try {
      while (dirtyVersionRef.current > savedVersionRef.current) {
        debouncedOnUpdateNote.cancel();
        const targetVersion = dirtyVersionRef.current;
        const noteSnapshot = draftRef.current;
        if (mountedRef.current) setSaveStatus('saving');
        const ok = await persistNote(noteSnapshot, targetVersion);
        if (!ok) {
          return;
        }
      }
      if (mountedRef.current && dirtyVersionRef.current <= savedVersionRef.current) {
        onBack();
      }
    } finally {
      isLeavingRef.current = false;
    }
  }, [debouncedOnUpdateNote, onBack, persistNote]);

  // Always keep folder_id and is_pinned in sync with server/parent changes even while dirty or interacting
  // so typing after a move or pin never reverts those fields.
  useEffect(() => {
    if (draftRef.current.folder_id !== note.folder_id || draftRef.current.is_pinned !== note.is_pinned) {
      draftRef.current = { ...draftRef.current, folder_id: note.folder_id, is_pinned: note.is_pinned };
      setCurrentNote(prev =>
        prev.folder_id === note.folder_id && prev.is_pinned === note.is_pinned
          ? prev
          : { ...prev, folder_id: note.folder_id, is_pinned: note.is_pinned }
      );
    }
  }, [note.folder_id, note.is_pinned]);

  useEffect(() => {
    if (isInteracting || saveStatus !== 'saved') return;
    if (note === lastSeenNotePropRef.current) return;
    lastSeenNotePropRef.current = note;

    if (compareUpdatedAt(note.updated_at, lastServerUpdatedAtRef.current) < 0) {
      return;
    }

    const safeIncomingContent = Array.isArray(note.content) ? note.content : defaultCanvasBlock();
    const newContent = isLegacyContent(safeIncomingContent)
      ? migrateLegacyToCanvas(safeIncomingContent, getDefaultCanvasWidth())
      : safeIncomingContent as CanvasBlock[];
    const incomingNote = { ...note, content: newContent };
    const incomingFp = noteFingerprint(incomingNote);
    const draftFp = noteFingerprint(draftRef.current);

    if (incomingFp === draftFp) {
      lastServerUpdatedAtRef.current = note.updated_at;
      editorBaseRowRef.current = incomingNote;
      pendingLocalFingerprintsRef.current = pendingLocalFingerprintsRef.current.filter(fp => fp !== incomingFp);
      return;
    }
    if (pendingLocalFingerprintsRef.current.includes(incomingFp)) {
      lastServerUpdatedAtRef.current = note.updated_at;
      editorBaseRowRef.current = incomingNote;
      pendingLocalFingerprintsRef.current = pendingLocalFingerprintsRef.current.filter(fp => fp !== incomingFp);
      return;
    }

    lastServerUpdatedAtRef.current = note.updated_at;
    editorBaseRowRef.current = incomingNote;
    dirtyFieldVersionsRef.current.clear();
    baseServerFingerprintRef.current = incomingFp;
    const prevDrawings = (draftRef.current.content as CanvasBlock[]).filter(b => b.type === 'canvas-drawing');
    const nextDrawings = newContent.filter(b => b.type === 'canvas-drawing');
    if (canonicalStringify(prevDrawings) !== canonicalStringify(nextDrawings)) {
      drawingUndoStackRef.current = [];
      setUndoDepth(0);
    }
    draftRef.current = incomingNote;
    setCurrentNote(incomingNote);
  }, [note, isInteracting, saveStatus]);

  const canvasBlocks = currentNote.content as CanvasBlock[];

  const updateNote = useCallback((updater: (prev: Note) => Note, changedField?: EditorField) => {
    dirtyVersionRef.current += 1;
    const version = dirtyVersionRef.current;
    if (changedField) {
      dirtyFieldVersionsRef.current.set(changedField, version);
    }
    setSaveStatus(prev => (prev === 'saving' ? prev : 'saving'));
    setCurrentNote(prev => {
      const updatedNote = updater(prev);
      if (!changedField) {
        for (const field of EDITOR_FIELDS) {
          if (updatedNote[field] !== prev[field]) {
            dirtyFieldVersionsRef.current.set(field, version);
          }
        }
      }
      draftRef.current = updatedNote;
      writeStoredDraft(
        updatedNote,
        baseServerFingerprintRef.current,
        noteFingerprint(updatedNote),
        pendingLocalFingerprintsRef.current
      );
      debouncedOnUpdateNote(updatedNote, version);
      return updatedNote;
    });
  }, [debouncedOnUpdateNote]);

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    updateNote(prev => ({ ...prev, title: e.target.value }), 'title');
  };

  const pushDrawingUndoSnapshot = useCallback(() => {
    const blocks = draftRef.current.content as CanvasBlock[];
    const snapshot: DrawingUndoEntry[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type === 'canvas-drawing') {
        snapshot.push({
          block: { ...b, paths: [...b.paths] },
          followingIds: blocks.slice(i + 1).map(next => next.id),
        });
      }
    }
    drawingUndoStackRef.current = [...drawingUndoStackRef.current.slice(-49), snapshot];
    setUndoDepth(drawingUndoStackRef.current.length);
  }, []);

  useEffect(() => {
    drawingUndoStackRef.current = [];
    setUndoDepth(0);
    lastSeenNotePropRef.current = note;
    lastServerUpdatedAtRef.current = note.updated_at;
    editorBaseRowRef.current = { ...note, content: migratedContent };
    dirtyFieldVersionsRef.current.clear();
    if (initialDraftRecovery.recovered) {
      for (const field of EDITOR_FIELDS) {
        if (canonicalStringify(initialDraftRecovery.note[field]) !== canonicalStringify(editorBaseRowRef.current[field])) {
          dirtyFieldVersionsRef.current.set(field, Math.max(dirtyVersionRef.current, 1));
        }
      }
    }
    pendingLocalFingerprintsRef.current = [];
  }, [note.id]);

  const handleBlockUpdate = useCallback((block: CanvasBlock) => {
    if (block.type === 'canvas-drawing') {
      pushDrawingUndoSnapshot();
    }
    updateNote(prev => {
      const blocks = prev.content as CanvasBlock[];
      const blockExists = blocks.some(b => b.id === block.id);
      const newContent = blockExists
        ? blocks.map(b => b.id === block.id ? block : b)
        : [...blocks, block];
      return { ...prev, content: newContent };
    });
  }, [pushDrawingUndoSnapshot, updateNote]);

  const handleBlockAdd = useCallback((block: CanvasBlock) => {
    if (block.type === 'canvas-drawing') {
      pushDrawingUndoSnapshot();
    }
    updateNote(prev => ({ ...prev, content: [...(prev.content as CanvasBlock[]), block] }));
  }, [pushDrawingUndoSnapshot, updateNote]);

  const handleBlockDelete = useCallback((blockId: string) => {
    const deletingBlock = (draftRef.current.content as CanvasBlock[]).find(b => b.id === blockId);
    if (deletingBlock?.type === 'canvas-drawing') {
      pushDrawingUndoSnapshot();
    }
    updateNote(prev => ({ ...prev, content: (prev.content as CanvasBlock[]).filter(b => b.id !== blockId) }));
  }, [pushDrawingUndoSnapshot, updateNote]);

  // Functional path deletion prevents rapid eraser swipes from restoring previously erased strokes
  const handleDeleteDrawingPaths = useCallback((pathIds: string[]) => {
    if (pathIds.length === 0) return;
    const idSet = new Set(pathIds);
    const currentBlocks = draftRef.current.content as CanvasBlock[];
    const willDelete = currentBlocks.some(
      b => b.type === 'canvas-drawing' && (b as CanvasDrawingBlock).paths.some(p => idSet.has(p.id))
    );
    if (!willDelete) return;

    pushDrawingUndoSnapshot();
    updateNote(prev => ({
      ...prev,
      content: (prev.content as CanvasBlock[]).map(b => {
        if (b.type !== 'canvas-drawing') return b;
        const db = b as CanvasDrawingBlock;
        const nextPaths = db.paths.filter(p => !idSet.has(p.id));
        return nextPaths.length === db.paths.length ? b : { ...db, paths: nextPaths };
      }),
    }));
  }, [pushDrawingUndoSnapshot, updateNote]);

  const handlePaperStyleChange = (style: PaperStyle) => {
    updateNote(prev => ({ ...prev, paper_style: style }));
    if (!isMobileView) {
      paperPopover.close();
    }
  };

  const handlePaperColorChange = (color: 'white' | 'yellow') => {
    updateNote(prev => ({ ...prev, paper_color: color }));
    if (color === 'yellow' && penColor === PEN_COLORS[1]) {
      setPenColor(PEN_COLORS[0]);
    } else if (color === 'white' && theme === 'dark' && penColor === PEN_COLORS[0]) {
      setPenColor(PEN_COLORS[1]);
    }
    if (!isMobileView) {
      paperPopover.close();
    }
  };

  const handleFontSizeChange = (size: FontSize) => {
    updateNote(prev => ({ ...prev, font_size: size }));
  };

  const hasDrawings = useMemo(
    () => canvasBlocks.some(b => b.type === 'canvas-drawing' && (b as CanvasDrawingBlock).paths.length > 0),
    [canvasBlocks]
  );

  const handleSelectTool = useCallback((tool: Tool) => {
    setActiveTool(tool);
    if (tool === Tool.Pen || tool === Tool.Highlighter) {
      setLastDrawingTool(tool);
    }
  }, []);

  const handleActivateDrawingTool = useCallback(() => {
    const isCurrentlyDrawing = activeTool === Tool.Pen || activeTool === Tool.Highlighter || activeTool === Tool.Eraser;
    if (!isCurrentlyDrawing) {
      setActiveTool(lastDrawingTool);
      drawingPopover.close();
    } else {
      drawingPopover.toggle();
    }
  }, [activeTool, drawingPopover, lastDrawingTool]);

  const handleToggleDrawingPopover = useCallback(() => {
    const isCurrentlyDrawing = activeTool === Tool.Pen || activeTool === Tool.Highlighter || activeTool === Tool.Eraser;
    if (!drawingPopover.isOpen && !isCurrentlyDrawing) {
      setActiveTool(lastDrawingTool);
    }
    drawingPopover.toggle();
  }, [activeTool, drawingPopover, lastDrawingTool]);

  const handleUndoDrawing = useCallback(() => {
    if (drawingUndoStackRef.current.length === 0) return;
    const snapshot = drawingUndoStackRef.current[drawingUndoStackRef.current.length - 1];
    drawingUndoStackRef.current = drawingUndoStackRef.current.slice(0, -1);
    setUndoDepth(drawingUndoStackRef.current.length);
    updateNote(prev => {
      const restored: CanvasBlock[] = (prev.content as CanvasBlock[]).filter(b => b.type !== 'canvas-drawing');
      for (let i = snapshot.length - 1; i >= 0; i--) {
        const entry = snapshot[i];
        const followingSet = new Set(entry.followingIds);
        const insertIdx = restored.findIndex(b => followingSet.has(b.id));
        if (insertIdx >= 0) {
          restored.splice(insertIdx, 0, entry.block);
        } else {
          restored.push(entry.block);
        }
      }
      return { ...prev, content: restored };
    });
  }, [updateNote]);

  const anyPopoverOpen = drawingPopover.isOpen || textColorPopover.isOpen || paperPopover.isOpen || folderPopover.isOpen || showClearConfirm;

  const activeFolderIndex = folders.findIndex(f => f.id === currentNote.folder_id);
  const activeFolder = activeFolderIndex >= 0 ? folders[activeFolderIndex] : null;
  const activeFolderColorHex = activeFolder
    ? FOLDER_COLORS[(((activeFolder.color_index ?? activeFolderIndex) % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length].hex
    : undefined;

  const handleSelectFolderInEditor = useCallback((destinationFolderId: string) => {
    folderPopover.close();
    if (!onMoveNote || destinationFolderId === currentNote.folder_id) return;
    void onMoveNote(currentNote.id, currentNote.folder_id, destinationFolderId);
  }, [currentNote.folder_id, currentNote.id, folderPopover, onMoveNote]);

  const wasFolderPopoverOpenRef = useRef(false);
  useEffect(() => {
    if (folderPopover.isOpen) {
      wasFolderPopoverOpenRef.current = true;
      const container = folderPopover.popoverRef.current;
      const target =
        container?.querySelector<HTMLElement>('[role="menuitem"][aria-current="true"]') ||
        container?.querySelector<HTMLElement>('[role="menuitem"]');
      target?.focus();
      return;
    }
    if (wasFolderPopoverOpenRef.current) {
      wasFolderPopoverOpenRef.current = false;
      folderPopover.toggleRef.current?.focus();
    }
  }, [folderPopover.isOpen, folderPopover.popoverRef, folderPopover.toggleRef]);

  const handleFolderMenuKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      folderPopover.close();
      return;
    }
    const forward = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey);
    const backward = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey);
    if (!forward && !backward) return;
    e.preventDefault();
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])'));
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLElement);
    const next = idx < 0 ? 0 : (idx + (forward ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }, [folderPopover]);

  useEffect(() => {
    const isDrawing = activeTool === Tool.Pen || activeTool === Tool.Highlighter || activeTool === Tool.Eraser;
    if (!isDrawing) return;
    const isEditableElement = (el: HTMLElement | null) =>
      !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (anyPopoverOpen || e.altKey) return;
      if (isEditableElement(document.activeElement as HTMLElement | null) || isEditableElement(e.target as HTMLElement | null)) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && drawingUndoStackRef.current.length > 0) {
        e.preventDefault();
        handleUndoDrawing();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTool, anyPopoverOpen, handleUndoDrawing]);

  useEffect(() => {
    if (!showClearConfirm) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    clearCancelBtnRef.current?.focus();

    const handleModalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowClearConfirm(false);
        return;
      }
      if (e.key === 'Tab') {
        const focusables = [clearCancelBtnRef.current, clearConfirmBtnRef.current].filter(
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

    document.addEventListener('keydown', handleModalKeyDown);
    return () => {
      document.removeEventListener('keydown', handleModalKeyDown);
      previouslyFocused?.focus();
    };
  }, [showClearConfirm]);

  const handleClearDrawing = () => {
    if (!hasDrawings) return;
    drawingPopover.close();
    setShowClearConfirm(true);
  };

  const confirmClearDrawing = () => {
    drawingUndoStackRef.current = [];
    setUndoDepth(0);
    updateNote(prev => ({ ...prev, content: (prev.content as CanvasBlock[]).filter(b => b.type !== 'canvas-drawing') }));
    setShowClearConfirm(false);
  };

  const { isRecording, startRecording, stopRecording } = useAudioRecorder(handleBlockAdd);

  const handleImageUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      console.error('Image file too large. Maximum size is 10MB.');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => { console.error('Failed to read image file.'); };
    reader.onload = (e) => {
      const imageHtml = `<img src="${e.target?.result}" alt="uploaded image" class="max-w-full h-auto rounded-lg shadow-md my-4" />`;
      const textBlocks = canvasBlocks.filter(b => b.type === 'canvas-text') as CanvasTextBlock[];
      if (textBlocks.length > 0) {
        handleBlockUpdate({ ...textBlocks[0], content: textBlocks[0].content + imageHtml });
        // Persist photo edits right away instead of waiting for debounce
        window.setTimeout(() => debouncedOnUpdateNote.flush(), 0);
      }
    };
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    const handleResize = () => {
      setIsMobileView(detectCompactMobileViewport());
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handleTextCommand = useCallback((command: 'bold' | 'italic' | 'strikeThrough' | 'insertUnorderedList') => {
    document.execCommand(command, false);
  }, []);

  const handleTextColorChange = (color: string) => {
    document.execCommand('styleWithCSS', false, 'true');
    document.execCommand('foreColor', false, color);
    textColorPopover.close();
  };

  const isDrawingActive = activeTool === Tool.Pen || activeTool === Tool.Highlighter || activeTool === Tool.Eraser;
  const displayDrawingTool = isDrawingActive ? activeTool : lastDrawingTool;
  const currentDrawingColor = displayDrawingTool === Tool.Highlighter ? highlighterColor : penColor;

  const handleDismissKeyboard = useCallback(() => {
    const activeEl = document.activeElement as HTMLElement | null;
    activeEl?.blur();
  }, []);

  const handleEdgeTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isMobileView || activeTool !== Tool.Text || anyPopoverOpen || e.touches.length !== 1) {
      edgeSwipeRef.current = null;
      return;
    }
    const scrollable = (e.target as HTMLElement | null)?.closest<HTMLElement>('.nota-table-wrap, pre');
    if (scrollable && scrollable.scrollWidth > scrollable.clientWidth + 2) {
      edgeSwipeRef.current = null;
      return;
    }
    const scroller = e.currentTarget.querySelector<HTMLElement>('[data-editor-scroller]');
    if (scroller && scroller.scrollLeft > 2) {
      edgeSwipeRef.current = null;
      return;
    }
    const touch = e.touches[0];
    if (touch.clientX <= 36) {
      edgeSwipeRef.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
    } else {
      edgeSwipeRef.current = null;
    }
  };

  const handleEdgeTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = edgeSwipeRef.current;
    edgeSwipeRef.current = null;
    if (!start) return;
    const touch = Array.from(e.changedTouches).find(t => t.identifier === start.id);
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (dx > 72 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      void handleBack();
    }
  };

  const useFixedVisualViewport = isMobileView;
  const editorContainerStyle: React.CSSProperties | undefined = useFixedVisualViewport
    ? {
        height: viewportHeight ? `${viewportHeight}px` : '100dvh',
        transform: offsetTop > 0 ? `translateY(${offsetTop}px)` : undefined,
      }
    : undefined;

  const sharedToolStripProps = {
    activeTool,
    displayDrawingTool,
    drawingColor: currentDrawingColor,
    canUndoDrawing: undoDepth > 0,
    isRecording,
    isDrawingPopoverOpen: drawingPopover.isOpen,
    isTextColorPopoverOpen: textColorPopover.isOpen,
    onToolChange: handleSelectTool,
    onActivateDrawingTool: handleActivateDrawingTool,
    onToggleDrawingPopover: handleToggleDrawingPopover,
    onUndoDrawing: handleUndoDrawing,
    onToggleTextColorPopover: textColorPopover.toggle,
    onTextCommand: handleTextCommand,
    onImageUploadClick: () => imageInputRef.current?.click(),
    onRecordToggle: isRecording ? stopRecording : startRecording,
    drawingToolsRef: drawingPopover.toggleRef as React.RefObject<HTMLDivElement | null>,
    textColorButtonRef: textColorPopover.toggleRef as React.RefObject<HTMLButtonElement | null>,
    imageInputRef,
    onImageUpload: handleImageUpload,
  };

  return (
    <div
      style={editorContainerStyle}
      onTouchStartCapture={handleEdgeTouchStart}
      onTouchEndCapture={handleEdgeTouchEnd}
      onTouchCancelCapture={() => { edgeSwipeRef.current = null; }}
      className={
        useFixedVisualViewport
          ? 'fixed inset-x-0 top-0 flex flex-col w-full bg-paper dark:bg-paper-dark animate-fade-in overflow-hidden'
          : 'relative flex flex-col h-[100dvh] w-full bg-paper dark:bg-paper-dark animate-fade-in overflow-hidden'
      }
    >
      <EditorToolbar
        title={currentNote.title}
        folderName={folderName}
        folderColorHex={activeFolderColorHex}
        canSwitchFolder={Boolean(onMoveNote && folders.length > 0)}
        isFolderPopoverOpen={folderPopover.isOpen}
        folderTriggerRef={folderPopover.toggleRef as React.RefObject<HTMLButtonElement | null>}
        onToggleFolderPopover={() => {
          if (isMobileView && isKeyboardOpen) handleDismissKeyboard();
          folderPopover.toggle();
        }}
        folderPopoverContent={
          !isMobileView ? (
            <div
              ref={folderPopover.popoverRef}
              role="menu"
              aria-label="Move to notebook"
              onKeyDown={handleFolderMenuKeyDown}
              className="absolute left-0 top-full mt-1.5 z-50 w-56 p-1.5 rounded-2xl nota-sheet-surface animate-slide-in-down"
            >
              <div className="px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-[0.1em] text-charcoal/50 dark:text-text-dark/50">
                Move to notebook
              </div>
              <div className="max-h-60 overflow-y-auto overscroll-contain flex flex-col gap-0.5 mt-0.5">
                {folders.map((folder, idx) => {
                  const rawIdx = folder.color_index ?? idx;
                  const safeIdx = ((rawIdx % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length;
                  const fColor = FOLDER_COLORS[safeIdx];
                  const isCurrent = folder.id === currentNote.folder_id;
                  return (
                    <button
                      key={folder.id}
                      type="button"
                      role="menuitem"
                      aria-current={isCurrent ? 'true' : undefined}
                      onClick={() => handleSelectFolderInEditor(folder.id)}
                      className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-[13px] font-semibold text-left transition-colors cursor-pointer ${
                        isCurrent
                          ? 'bg-accent/12 dark:bg-accent-dark/18 text-accent dark:text-accent-dark'
                          : 'text-charcoal dark:text-text-dark hover:bg-charcoal/[0.05] dark:hover:bg-white/[0.07]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: fColor.hex }} aria-hidden="true" />
                        <span className="truncate">{folder.name}</span>
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        <span className="font-mono text-[11px] opacity-60 tabular-nums">{folder.notes.length}</span>
                        {isCurrent && React.cloneElement(ICONS.checkmark, { className: 'h-3.5 w-3.5' })}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null
        }
        saveStatus={saveStatus}
        onRetrySave={handleRetrySave}
        onBack={handleBack}
        onTitleChange={handleTitleChange}
        onTogglePaperPopover={() => {
          if (isMobileView && isKeyboardOpen) handleDismissKeyboard();
          paperPopover.toggle();
        }}
        paperToolsRef={paperPopover.toggleRef as React.RefObject<HTMLButtonElement | null>}
        isPaperPopoverOpen={paperPopover.isOpen}
        showInlineToolStrip={!isMobileView}
        paperPopoverContent={
          !isMobileView ? (
            <PaperOptionsPopover
              popoverRef={paperPopover.popoverRef}
              isMobileView={false}
              paperColor={currentNote.paper_color}
              paperStyle={currentNote.paper_style}
              fontSize={currentNote.font_size}
              onPaperColorChange={handlePaperColorChange}
              onPaperStyleChange={handlePaperStyleChange}
              onFontSizeChange={handleFontSizeChange}
              onClose={paperPopover.close}
            />
          ) : null
        }
        {...sharedToolStripProps}
      />

      {isMobileView && folderPopover.isOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[3px] animate-fade-in"
            onClick={folderPopover.close}
            aria-hidden="true"
          />
          <div
            ref={folderPopover.popoverRef}
            role="dialog"
            aria-modal="true"
            aria-label="Move to notebook"
            onKeyDown={handleFolderMenuKeyDown}
            className="fixed bottom-0 inset-x-0 z-50 mx-auto w-full max-w-md rounded-t-3xl nota-sheet-surface px-4 pt-2.5 animate-slide-in-up flex flex-col gap-1.5"
            style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
          >
            <div className="w-10 h-1 rounded-full bg-charcoal/20 dark:bg-text-dark/25 mx-auto mb-1" aria-hidden="true" />
            <p className="font-display text-sm font-bold text-charcoal dark:text-text-dark px-2 pb-1">
              Move to notebook
            </p>
            <div role="menu" aria-label="Notebooks" className="max-h-[48dvh] overflow-y-auto overscroll-contain flex flex-col gap-1">
              {folders.map((folder, idx) => {
                const rawIdx = folder.color_index ?? idx;
                const safeIdx = ((rawIdx % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length;
                const fColor = FOLDER_COLORS[safeIdx];
                const isCurrent = folder.id === currentNote.folder_id;
                return (
                  <button
                    key={folder.id}
                    type="button"
                    role="menuitem"
                    aria-current={isCurrent ? 'true' : undefined}
                    onClick={() => handleSelectFolderInEditor(folder.id)}
                    className={`flex items-center justify-between gap-3 px-3.5 min-h-[48px] rounded-2xl text-[15px] font-semibold transition-colors motion-safe:transition-all motion-safe:active:scale-[0.99] ${
                      isCurrent
                        ? 'bg-accent/12 dark:bg-accent-dark/18 text-accent dark:text-accent-dark'
                        : 'text-charcoal dark:text-text-dark hover:bg-charcoal/[0.05] dark:hover:bg-white/[0.07]'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: fColor.hex }} aria-hidden="true" />
                      <span className="truncate">{folder.name}</span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-xs opacity-65 tabular-nums">{folder.notes.length}</span>
                      {isCurrent && React.cloneElement(ICONS.checkmark, { className: 'h-4 w-4' })}
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={folderPopover.close}
              className="mt-1 min-h-[46px] rounded-2xl nota-keycap-secondary text-sm font-semibold"
            >
              Cancel
            </button>
          </div>
        </>
      )}

      {isMobileView && paperPopover.isOpen && (
        <PaperOptionsPopover
          popoverRef={paperPopover.popoverRef}
          isMobileView={true}
          paperColor={currentNote.paper_color}
          paperStyle={currentNote.paper_style}
          fontSize={currentNote.font_size}
          onPaperColorChange={handlePaperColorChange}
          onPaperStyleChange={handlePaperStyleChange}
          onFontSizeChange={handleFontSizeChange}
          onClose={paperPopover.close}
        />
      )}

      {drawingPopover.isOpen && (
        <DrawingPopover
          isMobileView={isMobileView}
          popoverStyle={drawingPopover.popoverStyle}
          popoverRef={drawingPopover.popoverRef}
          activeTool={activeTool}
          setActiveTool={handleSelectTool}
          penColor={penColor}
          setPenColor={setPenColor}
          highlighterColor={highlighterColor}
          setHighlighterColor={setHighlighterColor}
          strokeWidth={strokeWidth}
          setStrokeWidth={setStrokeWidth}
          hasDrawings={hasDrawings}
          onClearDrawing={handleClearDrawing}
          onClose={drawingPopover.close}
        />
      )}

      {textColorPopover.isOpen && (
        <TextColorPopover
          isMobileView={isMobileView}
          popoverStyle={textColorPopover.popoverStyle}
          popoverRef={textColorPopover.popoverRef}
          onColorChange={handleTextColorChange}
          onClose={textColorPopover.close}
        />
      )}

      {showClearConfirm && (
        <div
          className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setShowClearConfirm(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="clear-drawings-title"
            aria-describedby="clear-drawings-desc"
            className="nota-sheet-surface rounded-3xl p-6 w-full max-w-sm text-center animate-pop-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-2xl bg-coral/12 flex items-center justify-center mx-auto mb-3.5 text-coral">
              {React.cloneElement(ICONS.clearCanvas, { className: 'h-6 w-6' })}
            </div>
            <h3 id="clear-drawings-title" className="font-display text-xl font-bold text-charcoal dark:text-text-dark">
              Clear all drawings?
            </h3>
            <p id="clear-drawings-desc" className="text-sm text-charcoal/65 dark:text-text-dark/65 mt-1.5 leading-relaxed">
              This permanently removes every drawn stroke on this note and cannot be undone. Your text stays untouched.
            </p>
            <div className="flex gap-3 mt-5">
              <button
                ref={clearCancelBtnRef}
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl nota-keycap-secondary font-semibold text-sm cursor-pointer"
              >
                Cancel
              </button>
              <button
                ref={clearConfirmBtnRef}
                type="button"
                onClick={confirmClearDrawing}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-coral text-white font-semibold text-sm hover:brightness-105 active:scale-95 transition-all shadow-md cursor-pointer"
              >
                Clear Drawings
              </button>
            </div>
          </div>
        </div>
      )}

      <NoteCanvas
        blocks={canvasBlocks}
        onBlockUpdate={handleBlockUpdate}
        onBlockAdd={handleBlockAdd}
        onBlockDelete={handleBlockDelete}
        onDeleteDrawingPaths={handleDeleteDrawingPaths}
        activeTool={activeTool}
        paperStyle={currentNote.paper_style}
        paperColor={currentNote.paper_color}
        fontSize={currentNote.font_size}
        drawingColor={currentDrawingColor}
        strokeWidth={strokeWidth}
        isPopoverOpen={anyPopoverOpen}
        isMobileView={isMobileView}
        isKeyboardOpen={isKeyboardOpen}
        viewportHeight={viewportHeight}
        autoFocusOnMount={autoFocusOnMount}
        onInteractionStart={() => setIsInteracting(true)}
        onInteractionEnd={() => setIsInteracting(false)}
      />

      {isMobileView && (
        <nav
          aria-label="Editor tools"
          className="shrink-0 z-20 bg-paper/94 dark:bg-paper-dark/94 backdrop-blur-xl border-t border-charcoal/[0.09] dark:border-white/[0.08] shadow-[0_-6px_22px_-8px_rgba(35,27,21,0.12)] dark:shadow-[0_-6px_22px_-8px_rgba(0,0,0,0.5)]"
          style={{
            paddingBottom: isKeyboardOpen ? '4px' : 'max(4px, env(safe-area-inset-bottom))',
            paddingLeft: 'env(safe-area-inset-left)',
            paddingRight: 'env(safe-area-inset-right)',
          }}
        >
          <EditorToolStrip
            {...sharedToolStripProps}
            isMobileDock
            isKeyboardOpen={isKeyboardOpen}
            onDismissKeyboard={handleDismissKeyboard}
          />
        </nav>
      )}
    </div>
  );
};

export default NoteEditor;
