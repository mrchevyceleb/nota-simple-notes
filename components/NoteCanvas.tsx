import React, { useRef, useEffect, useState, useMemo, useCallback, forwardRef, useImperativeHandle } from 'react';
import { AudioBlock, CanvasBlock, CanvasTextBlock, CanvasDrawingBlock, CanvasImageBlock, Tool, DrawingPath, PaperStyle } from '../types';
import { getPaperPatternStyles, LINE_COLOR_ON_LIGHT, LINE_COLOR_ON_DARK } from '../constants';
import DrawingCanvas from './DrawingCanvas';
import EditableTextBlock, { getTextOffsets, restoreTextOffsets } from './editor/EditableTextBlock';
import { useTheme } from '../hooks/useTheme';
import { useOptionalThemeStudio } from '../hooks/useThemeStudio';
import { scrollCaretIntoView } from '../hooks/useVisualViewport';
import { formatShortcut } from '../utils/platform';
import { insertTextIntoEditable, escapePlainTextToHtml } from '../utils/dictation/insertText';
import { isEmptyTextHtml } from '../utils/noteExport';
import { consumeSavedNotePlace, type NoteViewPlace } from '../utils/appUpdate';

export { isEmptyTextHtml };

export interface NoteCanvasHandle {
  insertTextAtCursor: (text: string) => boolean;
  capturePlace: () => NoteViewPlace | null;
}

interface NoteCanvasProps {
  noteId: string;
  blocks: CanvasBlock[];
  onBlockUpdate: (block: CanvasBlock) => void;
  onBlockAdd: (block: CanvasBlock) => void;
  onBlockDelete: (blockId: string) => void;
  onDeleteDrawingPaths?: (pathIds: string[]) => void;
  activeTool: Tool;
  paperStyle: PaperStyle;
  paperColor: 'white' | 'yellow';
  fontSize: 'small' | 'medium' | 'large';
  drawingColor: string;
  strokeWidth: number;
  isPopoverOpen?: boolean;
  isMobileView?: boolean;
  isKeyboardOpen?: boolean;
  viewportHeight?: number | null;
  autoFocusOnMount?: boolean;
  onInteractionStart?: () => void;
  onInteractionEnd?: () => void;
  className?: string;
}

const SEGMENT_HEIGHT = 1200;

const focusTextBlockAtEnd = (element: HTMLElement) => {
  element.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
};

interface DragState {
  blockId: string | null;
  startX: number;
  startY: number;
  blockStartX: number;
  blockStartY: number;
}

interface PinchState {
  startDist: number;
  startScale: number;
  lastMidX: number;
  lastMidY: number;
  isZooming: boolean;
}

const NoteCanvas = forwardRef<NoteCanvasHandle, NoteCanvasProps>(({
  noteId,
  blocks,
  onBlockUpdate,
  onBlockAdd,
  onBlockDelete,
  onDeleteDrawingPaths,
  activeTool,
  paperStyle,
  paperColor,
  fontSize,
  drawingColor,
  strokeWidth,
  isPopoverOpen = false,
  isMobileView = false,
  isKeyboardOpen = false,
  viewportHeight = null,
  autoFocusOnMount = false,
  onInteractionStart,
  onInteractionEnd,
  className = '',
}, ref) => {
  const [theme] = useTheme();
  const studio = useOptionalThemeStudio();
  const [editorWidth, setEditorWidth] = useState(0);
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 390,
    height: typeof window !== 'undefined' ? window.innerHeight : 760,
  }));
  const [maxTextDomBottom, setMaxTextDomBottom] = useState(0);
  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
  const [pendingTextBlock, setPendingTextBlock] = useState<CanvasTextBlock | null>(null);
  const [scale, setScale] = useState(1);
  const [dragState, setDragState] = useState<DragState>({
    blockId: null,
    startX: 0,
    startY: 0,
    blockStartX: 0,
    blockStartY: 0,
  });

  const mainRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const textBlockRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastSelectionRef = useRef<{ blockId: string; range: Range; offsets: { start: number; end: number } | null } | null>(null);
  const pendingPlaceRef = useRef<NoteViewPlace | null | undefined>(undefined);
  const textWrapperRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const sharedActivePointersRef = useRef<Set<number>>(new Set());
  const sharedMultiTouchRef = useRef<boolean>(false);
  const previousToolRef = useRef<Tool>(activeTool);
  const hasAutoFocusedOnMountRef = useRef(false);
  const blockSeqRef = useRef(0);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const pinchStateRef = useRef<PinchState | null>(null);

  const isDrawingToolActive = useMemo(
    () => [Tool.Pen, Tool.Highlighter, Tool.Eraser].includes(activeTool),
    [activeTool]
  );

  const isTextToolActive = useMemo(() => activeTool === Tool.Text, [activeTool]);
  const isHandToolActive = useMemo(() => activeTool === Tool.Hand, [activeTool]);

  const drawingBlocks = useMemo(
    () => (blocks || []).filter(b => b && b.type === 'canvas-drawing') as CanvasDrawingBlock[],
    [blocks]
  );

  const allTextBlocks = useMemo(
    () => (blocks || []).filter(b => b && b.type === 'canvas-text') as CanvasTextBlock[],
    [blocks]
  );

  const primaryTextBlock = useMemo(
    () => allTextBlocks.find(b => !isEmptyTextHtml(b.content)) || allTextBlocks[0],
    [allTextBlocks]
  );

  const textBlocks = useMemo(() => {
    const persisted = allTextBlocks.filter(
      b => (b === primaryTextBlock && !pendingTextBlock) || b.id === focusedBlockId || !isEmptyTextHtml(b.content)
    );
    return pendingTextBlock ? [...persisted, pendingTextBlock] : persisted;
  }, [allTextBlocks, focusedBlockId, pendingTextBlock, primaryTextBlock]);

  const imageBlocks = useMemo(
    () => (blocks || []).filter(b => b && b.type === 'canvas-image') as CanvasImageBlock[],
    [blocks]
  );

  const audioBlocks = useMemo(
    () => (blocks || []).filter(b => b && b.type === 'audio') as AudioBlock[],
    [blocks]
  );

  const textBlockIdsKey = useMemo(
    () => textBlocks.map(b => b.id).join(','),
    [textBlocks]
  );
  const firstTextBlockId = textBlocks[0]?.id ?? null;

  // Measure rendered height of text blocks when IDs/layout change (never re-attached per keystroke)
  useEffect(() => {
    const measure = () => {
      let bottom = 0;
      textWrapperRefs.current.forEach((el) => {
        const elBottom = el.offsetTop + el.offsetHeight;
        if (elBottom > bottom) bottom = elBottom;
      });
      setMaxTextDomBottom(prev => (Math.abs(prev - bottom) > 8 ? bottom : prev));
    };

    const rafId = window.requestAnimationFrame(measure);
    const ro = new ResizeObserver(measure);
    textWrapperRefs.current.forEach(el => ro.observe(el));
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [textBlockIdsKey, fontSize, viewportSize.width]);

  // Responsive canvas bounds: matches visible viewport width by default so phones never scroll sideways.
  const canvasBounds = useMemo(() => {
    const baseWidth = Math.max(320, viewportSize.width);
    const baseHeight = Math.max(viewportSize.height + 180, 1000);

    let maxX = baseWidth;
    let maxY = Math.max(baseHeight, maxTextDomBottom + 280);

    drawingBlocks.forEach(block => {
      for (const path of block.paths) {
        const pad = Math.ceil((path.strokeWidth || 4) / 2) + 8;
        for (const pt of path.points) {
          if (pt.x + pad > maxX) maxX = pt.x + pad;
          if (pt.y + 320 > maxY) maxY = pt.y + 320;
        }
      }
    });
    imageBlocks.forEach(block => {
      maxX = Math.max(maxX, block.x + block.width + 24);
      maxY = Math.max(maxY, block.y + block.height + 240);
    });
    textBlocks.forEach(block => {
      if (block.x > 48) {
        maxX = Math.max(maxX, block.x + Math.min(block.width, baseWidth) + 24);
      }
      maxY = Math.max(maxY, block.y + Math.min(block.height, 400) + 240);
    });

    if (audioBlocks.length > 0) {
      maxY = Math.max(maxY, maxTextDomBottom + 160 + audioBlocks.length * 90);
    }

    return { width: Math.ceil(maxX), height: Math.ceil(maxY) };
  }, [drawingBlocks, imageBlocks, textBlocks, viewportSize.width, viewportSize.height, maxTextDomBottom, audioBlocks.length]);

  const allDrawingPaths = useMemo(() => {
    return drawingBlocks.flatMap(block => block.paths);
  }, [drawingBlocks]);

  const paperStyleProps: React.CSSProperties = useMemo(() => {
    const isWhitePaper = paperColor === 'white';

    const backgroundColor = isWhitePaper
      ? (studio?.resolved.palette.editorSheetBg ?? (theme === 'dark' ? '#1C1916' : '#FFFDF8'))
      : '#FBF1C7';

    const isEffectivelyDarkBackground = theme === 'dark' && isWhitePaper;
    const lineColor = isWhitePaper
      ? (studio?.resolved.palette.paperLine ?? (isEffectivelyDarkBackground ? LINE_COLOR_ON_DARK : LINE_COLOR_ON_LIGHT))
      : LINE_COLOR_ON_LIGHT;
    const patternStyles = getPaperPatternStyles(lineColor)[paperStyle];

    return {
      ...patternStyles,
      backgroundColor,
    };
  }, [paperStyle, paperColor, theme, studio?.resolved.palette.editorSheetBg, studio?.resolved.palette.paperLine]);

  // Keep mobile text >= 16px even on Small so iOS Safari never auto-zooms on focus
  const fontSizeClass = useMemo(() => {
    const sizeMap = {
      small: 'prose-base md:prose-sm',
      medium: 'prose-lg md:prose-xl',
      large: 'prose-xl md:prose-2xl',
    };
    return sizeMap[fontSize] ?? 'prose-lg md:prose-xl';
  }, [fontSize]);

  // Track paper width and visible scroll viewport dimensions
  useEffect(() => {
    const resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === paperRef.current) {
          const w = Math.round(entry.contentRect.width);
          setEditorWidth(prev => (prev === w ? prev : w));
        } else if (entry.target === scrollRef.current) {
          const w = Math.round(entry.contentRect.width);
          const h = Math.round(entry.contentRect.height);
          setViewportSize(prev => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
        }
      }
    });
    if (paperRef.current) resizeObserver.observe(paperRef.current);
    if (scrollRef.current) resizeObserver.observe(scrollRef.current);
    return () => resizeObserver.disconnect();
  }, []);

  const ensureCaretVisible = useCallback(() => {
    window.requestAnimationFrame(() => {
      scrollCaretIntoView(scrollRef.current, isMobileView ? 52 : 36, 24);
    });
  }, [isMobileView]);

  const captureCursor = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    for (const [blockId, el] of textBlockRefs.current.entries()) {
      if (el.contains(range.startContainer) && el.contains(range.endContainer)) {
        lastSelectionRef.current = { blockId, range: range.cloneRange(), offsets: getTextOffsets(el) };
        return;
      }
    }
  }, []);

  useEffect(() => {
    document.addEventListener('selectionchange', captureCursor);
    return () => document.removeEventListener('selectionchange', captureCursor);
  }, [captureCursor]);

  const insertTextAtCursor = useCallback((rawText: string): boolean => {
    const trimmed = rawText.trim();
    if (!trimmed) return false;
    const saved = lastSelectionRef.current;
    const targetBlock = (saved && textBlocks.find(b => b.id === saved.blockId)) || textBlocks[0];
    if (!targetBlock) {
      onBlockAdd({
        id: `text-${Date.now()}`, type: 'canvas-text', x: 0, y: 0,
        width: Math.max(320, editorWidth || viewportSize.width), height: 800, zIndex: 10,
        content: escapePlainTextToHtml(trimmed), style: { bold: false, italic: false },
      });
      return true;
    }
    const el = textBlockRefs.current.get(targetBlock.id);
    if (!el) return false;

    const liveSel = window.getSelection();
    const liveRange = liveSel && liveSel.rangeCount > 0 ? liveSel.getRangeAt(0) : null;
    let targetRange: Range | null =
      liveRange && el.contains(liveRange.startContainer) && el.contains(liveRange.endContainer) ? liveRange.cloneRange() : null;
    if (!targetRange && saved?.blockId === targetBlock.id) {
      if (el.contains(saved.range.startContainer) && el.contains(saved.range.endContainer)) {
        targetRange = saved.range.cloneRange();
      } else if (saved.offsets) {
        restoreTextOffsets(el, saved.offsets);
        const r = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
        if (r && el.contains(r.startContainer) && el.contains(r.endContainer)) targetRange = r.cloneRange();
      }
    }
    if (!targetRange) { targetRange = document.createRange(); targetRange.selectNodeContents(el); targetRange.collapse(false); }

    const nextRange = insertTextIntoEditable(el, targetRange, trimmed);
    if (!nextRange) return false;
    lastSelectionRef.current = { blockId: targetBlock.id, range: nextRange.cloneRange(), offsets: getTextOffsets(el) };
    ensureCaretVisible();
    return true;
  }, [editorWidth, ensureCaretVisible, onBlockAdd, textBlocks, viewportSize.width]);

  const capturePlace = useCallback((): NoteViewPlace | null => {
    const scroller = scrollRef.current;
    if (!scroller) return null;
    const entry = Array.from(textBlockRefs.current.entries()).find(([, el]) => el === document.activeElement);
    const range = entry && window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
    const r = range?.getClientRects()[0] ?? range?.getBoundingClientRect();
    const box = r?.width || r?.height ? r : (range?.startContainer.nodeType === 1 ? (range.startContainer as Element) : range?.startContainer.parentElement)?.getBoundingClientRect();
    const sRect = scroller.getBoundingClientRect();
    const inView = Boolean(entry && box && box.bottom >= sRect.top && box.top <= sRect.bottom);
    return {
      noteId, scrollTop: scroller.scrollTop, scrollLeft: scroller.scrollLeft, scale: scaleRef.current,
      blockId: inView ? entry![0] : null, offsets: inView ? getTextOffsets(entry![1]) : null,
    };
  }, [noteId]);

  useImperativeHandle(ref, () => ({ insertTextAtCursor, capturePlace }), [insertTextAtCursor, capturePlace]);

  useEffect(() => {
    if (pendingPlaceRef.current === undefined) pendingPlaceRef.current = consumeSavedNotePlace(noteId);
    const place = pendingPlaceRef.current;
    const scroller = scrollRef.current;
    if (!place || !scroller) return;
    if (place.scale >= 0.5 && place.scale <= 3 && Math.abs(scale - place.scale) > 0.005) {
      scaleRef.current = place.scale; setScale(place.scale); return;
    }
    if (place.scrollTop > 0 && scroller.scrollHeight - scroller.clientHeight < place.scrollTop && maxTextDomBottom === 0) return;

    pendingPlaceRef.current = null;
    scroller.scrollTo(place.scrollLeft || 0, place.scrollTop);
    const el = place.blockId && place.offsets && !isMobileView ? textBlockRefs.current.get(place.blockId) : null;
    if (el && place.offsets) {
      el.focus({ preventScroll: true });
      restoreTextOffsets(el, place.offsets);
      scroller.scrollTo(place.scrollLeft || 0, place.scrollTop);
      captureCursor();
    }
  }, [noteId, scale, canvasBounds.height, canvasBounds.width, maxTextDomBottom, isMobileView, captureCursor]);

  useEffect(() => {
    if (!isMobileView) return;
    if (!isKeyboardOpen && viewportHeight === null) return;
    ensureCaretVisible();
    const timer = window.setTimeout(ensureCaretVisible, 160);
    return () => window.clearTimeout(timer);
  }, [isMobileView, isKeyboardOpen, viewportHeight, ensureCaretVisible]);

  // Smart auto-focus:
  // - Brand-new empty notes focus body immediately (no artificial timeout delay) for fast capture.
  // - Existing notes open calmly at the top on both mobile and desktop until tapped.
  // - Explicitly switching back from Pen/Highlighter/Eraser/Hand -> Text focuses the body cleanly.
  useEffect(() => {
    if (!firstTextBlockId) return;

    const switchedToText = previousToolRef.current !== Tool.Text && activeTool === Tool.Text;
    previousToolRef.current = activeTool;

    const shouldAutoFocusInitial =
      !hasAutoFocusedOnMountRef.current &&
      isTextToolActive &&
      autoFocusOnMount;

    if (!switchedToText && !shouldAutoFocusInitial) return;

    const rafId = window.requestAnimationFrame(() => {
      const element = textBlockRefs.current.get(firstTextBlockId);
      if (!element) return;
      hasAutoFocusedOnMountRef.current = true;
      focusTextBlockAtEnd(element);
      ensureCaretVisible();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [activeTool, isTextToolActive, firstTextBlockId, autoFocusOnMount, ensureCaretVisible]);

  useEffect(() => {
    if (!pendingTextBlock) return;
    const element = textBlockRefs.current.get(pendingTextBlock.id);
    if (element && document.activeElement !== element) {
      focusTextBlockAtEnd(element);
      captureCursor();
      ensureCaretVisible();
    }
  }, [pendingTextBlock?.id, captureCursor, ensureCaretVisible]);

  // Global pointer cleanup guarantees sharedActivePointersRef never retains stale IDs
  // if a canvas segment unmounts mid-erase or a finger lifts outside the canvas.
  useEffect(() => {
    const clearPointer = (e: PointerEvent) => {
      if (sharedActivePointersRef.current.delete(e.pointerId)) {
        if (sharedActivePointersRef.current.size === 0) {
          sharedMultiTouchRef.current = false;
        }
      }
    };
    const clearAllOnBlur = () => {
      sharedActivePointersRef.current.clear();
      sharedMultiTouchRef.current = false;
    };
    window.addEventListener('pointerup', clearPointer);
    window.addEventListener('pointercancel', clearPointer);
    window.addEventListener('blur', clearAllOnBlur);
    return () => {
      window.removeEventListener('pointerup', clearPointer);
      window.removeEventListener('pointercancel', clearPointer);
      window.removeEventListener('blur', clearAllOnBlur);
    };
  }, []);

  // Two-finger pan & midpoint-anchored pinch-to-zoom on touch screens
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;

    const getTouchMetrics = (t1: Touch, t2: Touch) => {
      const dx = t2.clientX - t1.clientX;
      const dy = t2.clientY - t1.clientY;
      return {
        dist: Math.hypot(dx, dy),
        midX: (t1.clientX + t2.clientX) / 2,
        midY: (t1.clientY + t2.clientY) / 2,
      };
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        sharedMultiTouchRef.current = true;
        const { dist, midX, midY } = getTouchMetrics(e.touches[0], e.touches[1]);
        pinchStateRef.current = {
          startDist: Math.max(1, dist),
          startScale: scaleRef.current,
          lastMidX: midX,
          lastMidY: midY,
          isZooming: false,
        };
      } else {
        pinchStateRef.current = null;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      const pinch = pinchStateRef.current;
      if (!pinch || e.touches.length !== 2) return;

      e.preventDefault();
      const { dist, midX, midY } = getTouchMetrics(e.touches[0], e.touches[1]);
      const prevMidX = pinch.lastMidX;
      const prevMidY = pinch.lastMidY;
      pinch.lastMidX = midX;
      pinch.lastMidY = midY;

      const ratio = dist / pinch.startDist;
      const prevScale = scaleRef.current;
      const shouldZoom = pinch.isZooming || Math.abs(ratio - 1) > 0.06;

      if (shouldZoom) {
        pinch.isZooming = true;
        const nextScale = Math.max(0.5, Math.min(3, Number((pinch.startScale * ratio).toFixed(3))));
        // Anchor directly from previous midpoint before panning so boundary clamping at prevScale never causes drift.
        const rect = scroller.getBoundingClientRect();
        const prevViewX = prevMidX - rect.left;
        const prevViewY = prevMidY - rect.top;
        const nextViewX = midX - rect.left;
        const nextViewY = midY - rect.top;
        const contentX = (scroller.scrollLeft + prevViewX) / prevScale;
        const contentY = (scroller.scrollTop + prevViewY) / prevScale;
        const targetLeft = Math.max(0, contentX * nextScale - nextViewX);
        const targetTop = Math.max(0, contentY * nextScale - nextViewY);

        if (Math.abs(nextScale - prevScale) > 0.002) {
          scaleRef.current = nextScale;
          setScale(nextScale);
          window.requestAnimationFrame(() => {
            scroller.scrollLeft = targetLeft;
            scroller.scrollTop = targetTop;
          });
        } else {
          // Scale didn't cross the update threshold: pan purely at prevScale to avoid drift
          scroller.scrollLeft = Math.max(0, scroller.scrollLeft + (prevMidX - midX));
          scroller.scrollTop = Math.max(0, scroller.scrollTop + (prevMidY - midY));
        }
      } else {
        scroller.scrollLeft += prevMidX - midX;
        scroller.scrollTop += prevMidY - midY;
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchStateRef.current = null;
      }
    };

    scroller.addEventListener('touchstart', handleTouchStart, { passive: true });
    scroller.addEventListener('touchmove', handleTouchMove, { passive: false });
    scroller.addEventListener('touchend', handleTouchEnd, { passive: true });
    scroller.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      scroller.removeEventListener('touchstart', handleTouchStart);
      scroller.removeEventListener('touchmove', handleTouchMove);
      scroller.removeEventListener('touchend', handleTouchEnd);
      scroller.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, []);

  const numSegments = Math.ceil(canvasBounds.height / SEGMENT_HEIGHT);
  const canvasSegments = useMemo(() => Array.from({ length: numSegments }, (_, i) => i), [numSegments]);

  const handlePathAdd = useCallback((newPath: DrawingPath) => {
    let drawingBlock = drawingBlocks[0];

    if (!drawingBlock) {
      drawingBlock = {
        id: `drawing-${Date.now()}`,
        type: 'canvas-drawing',
        x: 0,
        y: 0,
        width: editorWidth || viewportSize.width,
        height: canvasBounds.height,
        zIndex: 5,
        paths: [newPath],
      };
      onBlockAdd(drawingBlock);
    } else {
      const updatedBlock: CanvasDrawingBlock = {
        ...drawingBlock,
        paths: [...drawingBlock.paths, newPath],
      };
      onBlockUpdate(updatedBlock);
    }
  }, [drawingBlocks, editorWidth, viewportSize.width, canvasBounds.height, onBlockAdd, onBlockUpdate]);

  const handlePathsDelete = useCallback((pathIdsToDelete: string[]) => {
    if (pathIdsToDelete.length === 0) return;
    if (onDeleteDrawingPaths) {
      onDeleteDrawingPaths(pathIdsToDelete);
      return;
    }
    const idSet = new Set(pathIdsToDelete);
    drawingBlocks.forEach(block => {
      const updatedPaths = block.paths.filter(p => !idSet.has(p.id));
      if (updatedPaths.length !== block.paths.length) {
        onBlockUpdate({ ...block, paths: updatedPaths });
      }
    });
  }, [onDeleteDrawingPaths, drawingBlocks, onBlockUpdate]);

  const handleBlockDragStart = useCallback((e: React.MouseEvent | React.TouchEvent, block: CanvasBlock) => {
    if (!isHandToolActive) return;
    if (!('x' in block) || !('y' in block)) return;
    e.preventDefault();
    e.stopPropagation();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    setDragState({
      blockId: block.id,
      startX: clientX,
      startY: clientY,
      blockStartX: block.x,
      blockStartY: block.y,
    });
    onInteractionStart?.();
  }, [isHandToolActive, onInteractionStart]);

  const handleBlockDrag = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    if (!dragState.blockId) return;
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    const deltaX = (clientX - dragState.startX) / scale;
    const deltaY = (clientY - dragState.startY) / scale;
    const block = blocks.find(b => b.id === dragState.blockId);
    if (block && 'x' in block && 'y' in block) {
      onBlockUpdate({
        ...block,
        x: Math.max(0, dragState.blockStartX + deltaX),
        y: Math.max(0, dragState.blockStartY + deltaY),
      } as CanvasBlock);
    }
  }, [dragState, scale, blocks, onBlockUpdate]);

  const handleBlockDragEnd = useCallback(() => {
    if (dragState.blockId) {
      setDragState({
        blockId: null,
        startX: 0,
        startY: 0,
        blockStartX: 0,
        blockStartY: 0,
      });
      onInteractionEnd?.();
    }
  }, [dragState.blockId, onInteractionEnd]);

  const handleZoomIn = useCallback(() => {
    setScale(prev => Math.min(3, Number((prev + 0.15).toFixed(2))));
  }, []);

  const handleZoomOut = useCallback(() => {
    setScale(prev => Math.max(0.5, Number((prev - 0.15).toFixed(2))));
  }, []);

  const handleResetZoom = useCallback(() => {
    setScale(1);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isModKey = e.ctrlKey || e.metaKey;
      if (!isModKey) return;

      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === '-') {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === '0') {
        e.preventDefault();
        handleResetZoom();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleZoomIn, handleZoomOut, handleResetZoom]);

  const handleTextBlockUpdate = useCallback((updated: CanvasTextBlock) => {
    if (pendingTextBlock?.id === updated.id) {
      if (isEmptyTextHtml(updated.content)) {
        setPendingTextBlock(updated);
        return;
      }
      setPendingTextBlock(prev => (prev?.id === updated.id ? null : prev));
    }
    onBlockUpdate(updated);
  }, [onBlockUpdate, pendingTextBlock]);

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTextToolActive || !paperRef.current) return;

    const target = e.target as HTMLElement;
    if (target.closest('[contenteditable="true"], a, button, input, textarea, audio')) {
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;

    if (isMobileView && primaryTextBlock) {
      const element = textBlockRefs.current.get(primaryTextBlock.id);
      if (element) {
        focusTextBlockAtEnd(element);
        captureCursor();
        ensureCaretVisible();
      }
      return;
    }

    const paperWidth = Math.max(320, editorWidth || viewportSize.width);
    let x = 0;
    let y = 0;
    let width = paperWidth;
    let height = 800;

    if (!isMobileView) {
      const rect = paperRef.current.getBoundingClientRect();
      const clickX = (e.clientX - rect.left) / scale;
      const clickY = (e.clientY - rect.top) / scale;
      x = Math.max(0, Math.round(clickX - 40));
      y = Math.max(0, Math.round(clickY - 40));
      const caretX = rect.left + (x + 32) * scale;
      const caretY = rect.top + (y + 32) * scale;
      for (const el of textBlockRefs.current.values()) {
        const box = el.getBoundingClientRect();
        if (caretX >= box.left - 8 && caretX <= box.right && caretY >= box.top - 8 && caretY <= box.bottom) {
          focusTextBlockAtEnd(el);
          captureCursor();
          ensureCaretVisible();
          return;
        }
      }
      width = Math.min(700, Math.max(260, paperWidth - x - 24));
      height = 100;
    }

    const newTextBlock: CanvasTextBlock = {
      id: `text-${Date.now()}-${++blockSeqRef.current}`,
      type: 'canvas-text',
      x,
      y,
      width,
      height,
      zIndex: 10,
      content: '',
      style: { bold: false, italic: false },
    };

    setFocusedBlockId(newTextBlock.id);
    setPendingTextBlock(newTextBlock);
  }, [isTextToolActive, isMobileView, primaryTextBlock, editorWidth, viewportSize.width, scale, captureCursor, ensureCaretVisible]);

  const scaledWidth = Math.ceil(canvasBounds.width * scale);
  const scaledHeight = Math.ceil(canvasBounds.height * scale);
  const needsHorizontalScroll = viewportSize.width > 0 && scaledWidth > viewportSize.width + 1;
  const showMobileZoomPill = Math.abs(scale - 1) > 0.01 || isDrawingToolActive || isHandToolActive;

  return (
    <div
      ref={mainRef}
      className={`relative flex-1 min-h-0 overflow-hidden flex flex-col bg-transparent ${className}`}
      onMouseMove={handleBlockDrag}
      onMouseUp={handleBlockDragEnd}
      onMouseLeave={handleBlockDragEnd}
      onTouchMove={handleBlockDrag}
      onTouchEnd={handleBlockDragEnd}
    >
      {/* Zoom Controls: always visible on desktop; on mobile only when zoomed or drawing/panning */}
      <div
        className={`${
          showMobileZoomPill ? 'flex' : 'hidden md:flex'
        } absolute bottom-3 right-3 md:bottom-4 md:right-4 z-30 items-center gap-0.5 md:gap-1 nota-dock-surface rounded-full px-1 py-1`}
      >
        <button
          type="button"
          onClick={handleZoomOut}
          className="min-w-[40px] min-h-[40px] md:min-w-0 md:min-h-0 md:w-8 md:h-8 flex items-center justify-center rounded-full text-charcoal/75 dark:text-text-dark/80 hover:bg-charcoal/8 dark:hover:bg-white/10 active:scale-90 transition-all cursor-pointer"
          title={`Zoom Out (${formatShortcut('-')})`}
          aria-label="Zoom out"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
          </svg>
        </button>
        <button
          type="button"
          onClick={handleResetZoom}
          className="px-2 min-h-[40px] md:min-h-0 md:h-8 flex items-center justify-center rounded-full hover:bg-charcoal/8 dark:hover:bg-white/10 active:scale-95 transition-all font-mono text-xs font-semibold tabular-nums text-charcoal dark:text-text-dark min-w-[3.1rem] cursor-pointer"
          title={`Reset Zoom (${formatShortcut('0')})`}
          aria-label="Reset zoom"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          onClick={handleZoomIn}
          className="min-w-[40px] min-h-[40px] md:min-w-0 md:min-h-0 md:w-8 md:h-8 flex items-center justify-center rounded-full text-charcoal/75 dark:text-text-dark/80 hover:bg-charcoal/8 dark:hover:bg-white/10 active:scale-90 transition-all cursor-pointer"
          title={`Zoom In (${formatShortcut('+')})`}
          aria-label="Zoom in"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
        </button>
      </div>

      <div
        ref={scrollRef}
        data-editor-scroller
        className={`flex-1 min-h-0 overflow-y-auto overscroll-contain ${
          needsHorizontalScroll ? 'overflow-x-auto' : 'overflow-x-hidden'
        }`}
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {/* Overflow-hidden sizer clips the unscaled layout footprint so zooming out leaves zero phantom scroll space */}
        <div
          style={{
            width: `${scaledWidth}px`,
            height: `${scaledHeight}px`,
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <div
            ref={paperRef}
            data-paper-color={paperColor}
            style={{
              ...paperStyleProps,
              width: `${canvasBounds.width}px`,
              height: `${canvasBounds.height}px`,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            className={`nota-editor-paper relative ${isHandToolActive ? 'cursor-grab' : ''} ${dragState.blockId ? 'cursor-grabbing' : ''}`}
            onClick={handleCanvasClick}
          >
            {/* Drawing canvas segments (virtualized) */}
            {editorWidth > 0 && canvasSegments.map(i => {
              const yOffset = i * SEGMENT_HEIGHT;
              return (
                <DrawingCanvas
                  key={i}
                  paths={allDrawingPaths}
                  onPathAdd={handlePathAdd}
                  onPathsDelete={handlePathsDelete}
                  tool={activeTool}
                  color={drawingColor}
                  strokeWidth={strokeWidth}
                  width={canvasBounds.width}
                  height={SEGMENT_HEIGHT}
                  yOffset={yOffset}
                  scale={scale}
                  isDarkPaper={theme === 'dark' && paperColor === 'white'}
                  sharedActivePointersRef={sharedActivePointersRef}
                  sharedMultiTouchRef={sharedMultiTouchRef}
                  className={`z-10 ${isDrawingToolActive && !isPopoverOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}
                  onDrawStart={onInteractionStart}
                  onDrawEnd={onInteractionEnd}
                />
              );
            })}

            {/* Text blocks (exact x preserved so ink annotations never shift away from text) */}
            {textBlocks.map(block => {
              const rowWidth = !isMobileView && block.x > 48 ? canvasBounds.width : viewportSize.width;
              const availableWidth = rowWidth > 0 ? Math.max(0, rowWidth - block.x) : block.width;
              const maxBlockWidth = availableWidth > 0 ? Math.min(block.width, availableWidth) : block.width;
              return (
                <div
                  key={block.id}
                  ref={(el) => {
                    if (el) {
                      textWrapperRefs.current.set(block.id, el);
                    } else {
                      textWrapperRefs.current.delete(block.id);
                    }
                  }}
                  data-text-block
                  className={`absolute px-4 md:px-8 pt-5 pb-16 md:py-8 ${isHandToolActive ? 'pointer-events-auto cursor-grab' : 'pointer-events-none'}`}
                  style={{
                    left: `${block.x}px`,
                    top: `${block.y}px`,
                    width: `${maxBlockWidth}px`,
                    minHeight: `${isMobileView ? 240 : block.height}px`,
                    zIndex: block.zIndex,
                  }}
                  onMouseDown={(e) => {
                    if (isHandToolActive) {
                      handleBlockDragStart(e, block);
                    }
                  }}
                  onTouchStart={(e) => {
                    if (isHandToolActive) {
                      handleBlockDragStart(e, block);
                    }
                  }}
                >
                  <EditableTextBlock
                    block={block}
                    isTextToolActive={isTextToolActive}
                    fontSizeClass={fontSizeClass}
                    paperColor={paperColor}
                    onUpdate={handleTextBlockUpdate}
                    onFocus={() => {
                      setFocusedBlockId(block.id);
                      ensureCaretVisible();
                    }}
                    onBlur={() => {
                      setFocusedBlockId(prev => (prev === block.id ? null : prev));
                      const el = textBlockRefs.current.get(block.id);
                      if (isEmptyTextHtml(el ? el.innerHTML : block.content)) {
                        if (pendingTextBlock?.id === block.id) {
                          setPendingTextBlock(prev => (prev?.id === block.id ? null : prev));
                        } else if (block !== primaryTextBlock) {
                          onBlockDelete(block.id);
                        }
                      }
                    }}
                    onCaretActivity={() => { captureCursor(); ensureCaretVisible(); }}
                    registerRef={(id, el) => {
                      if (el) {
                        textBlockRefs.current.set(id, el);
                      } else {
                        textBlockRefs.current.delete(id);
                      }
                    }}
                  />
                </div>
              );
            })}

            {/* Image blocks */}
            {imageBlocks.map(block => (
              <div
                key={block.id}
                className={`${isHandToolActive ? 'cursor-grab pointer-events-auto' : 'pointer-events-none'}`}
                style={{
                  position: 'absolute',
                  left: `${block.x}px`,
                  top: `${block.y}px`,
                  width: `${block.width}px`,
                  height: `${block.height}px`,
                  zIndex: block.zIndex,
                }}
                onMouseDown={(e) => handleBlockDragStart(e, block)}
                onTouchStart={(e) => handleBlockDragStart(e, block)}
              >
                <img
                  src={block.src}
                  alt={block.alt || ''}
                  className="w-full h-full object-contain rounded-lg shadow-md"
                  draggable={false}
                />
              </div>
            ))}

            {/* Audio blocks */}
            {audioBlocks.length > 0 && (
              <div
                className="absolute w-full max-w-4xl left-1/2 transform -translate-x-1/2 px-4 md:px-8 z-20 pt-8 pb-12"
                style={{ top: `${Math.max(maxTextDomBottom + 24, canvasBounds.height - 200)}px` }}
              >
                <div className="space-y-4">
                  {audioBlocks.map(block => (
                    <div key={block.id} className="relative group w-full flex justify-center items-center py-2">
                      <audio src={block.src} controls className="shadow-lg rounded-full w-full max-w-md" />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

NoteCanvas.displayName = 'NoteCanvas';

export default NoteCanvas;
