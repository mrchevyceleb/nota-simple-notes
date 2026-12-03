import React, { useRef, useEffect, useState, useMemo, useCallback } from 'react';
import { AudioBlock, CanvasBlock, CanvasTextBlock, CanvasDrawingBlock, CanvasImageBlock, Tool, DrawingPath, PaperStyle } from '../types';
import { getPaperPatternStyles, LINE_COLOR_ON_LIGHT, LINE_COLOR_ON_DARK } from '../constants';
import DrawingCanvas from './DrawingCanvas';
import EditableTextBlock from './editor/EditableTextBlock';
import { useTheme } from '../hooks/useTheme';
import { scrollCaretIntoView } from '../hooks/useVisualViewport';

interface NoteCanvasProps {
  blocks: CanvasBlock[];
  onBlockUpdate: (block: CanvasBlock) => void;
  onBlockAdd: (block: CanvasBlock) => void;
  onBlockDelete: (blockId: string) => void;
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

const NoteCanvas: React.FC<NoteCanvasProps> = ({
  blocks,
  onBlockUpdate,
  onBlockAdd,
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
}) => {
  const [theme] = useTheme();
  const [editorWidth, setEditorWidth] = useState(0);
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 390,
    height: typeof window !== 'undefined' ? window.innerHeight : 760,
  }));
  const [maxTextDomBottom, setMaxTextDomBottom] = useState(0);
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
  const textWrapperRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const previousToolRef = useRef<Tool>(activeTool);
  const hasAutoFocusedOnMountRef = useRef(false);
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

  const textBlocks = useMemo(
    () => (blocks || []).filter(b => b && b.type === 'canvas-text') as CanvasTextBlock[],
    [blocks]
  );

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

  // Measure actual rendered height of text blocks so long typed notes always extend the paper seamlessly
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

  // Responsive canvas bounds:
  // Width matches the visible viewport by default so phones NEVER scroll sideways into empty space.
  // Expands horizontally ONLY when actual drawings, images, or offset text blocks extend past the viewport.
  const canvasBounds = useMemo(() => {
    const baseWidth = Math.max(320, viewportSize.width);
    const baseHeight = Math.max(viewportSize.height + 180, 1000);

    let maxX = baseWidth;
    let maxY = Math.max(baseHeight, maxTextDomBottom + 280);

    (blocks || []).forEach(block => {
      if (block.type === 'canvas-drawing') {
        for (const path of block.paths) {
          const pad = Math.ceil((path.strokeWidth || 4) / 2) + 8;
          for (const pt of path.points) {
            if (pt.x + pad > maxX) maxX = pt.x + pad;
            if (pt.y + 320 > maxY) maxY = pt.y + 320;
          }
        }
      } else if (block.type === 'canvas-image') {
        maxX = Math.max(maxX, block.x + block.width + 24);
        maxY = Math.max(maxY, block.y + block.height + 240);
      } else if (block.type === 'canvas-text') {
        // Primary full-width text blocks (x <= 48) wrap inside the viewport without forcing horizontal scroll.
        if (block.x > 48) {
          maxX = Math.max(maxX, block.x + Math.min(block.width, baseWidth) + 24);
        }
        maxY = Math.max(maxY, block.y + Math.min(block.height, 400) + 240);
      }
    });

    if (audioBlocks.length > 0) {
      maxY = Math.max(maxY, maxTextDomBottom + 160 + audioBlocks.length * 90);
    }

    return { width: Math.ceil(maxX), height: Math.ceil(maxY) };
  }, [blocks, viewportSize.width, viewportSize.height, maxTextDomBottom, audioBlocks.length]);

  const allDrawingPaths = useMemo(() => {
    return drawingBlocks.flatMap(block => block.paths);
  }, [drawingBlocks]);

  const paperStyleProps: React.CSSProperties = useMemo(() => {
    const isWhitePaper = paperColor === 'white';

    const backgroundColor = isWhitePaper
      ? (theme === 'dark' ? '#0F172A' : '#FAFAF8')
      : '#FEF9E7';

    const isEffectivelyDarkBackground = theme === 'dark' && isWhitePaper;
    const lineColor = isEffectivelyDarkBackground ? LINE_COLOR_ON_DARK : LINE_COLOR_ON_LIGHT;
    const patternStyles = getPaperPatternStyles(lineColor)[paperStyle];

    return {
      ...patternStyles,
      backgroundColor,
    };
  }, [paperStyle, paperColor, theme]);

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

  // Re-check caret visibility whenever mobile virtual keyboard opens or visualViewport resizes
  useEffect(() => {
    if (!isMobileView) return;
    if (!isKeyboardOpen && viewportHeight === null) return;
    ensureCaretVisible();
    const timer = window.setTimeout(ensureCaretVisible, 160);
    return () => window.clearTimeout(timer);
  }, [isMobileView, isKeyboardOpen, viewportHeight, ensureCaretVisible]);

  // Smart auto-focus:
  // - On a newly created empty note (or desktop): focus body immediately for instant capture.
  // - On an existing note opened on mobile: stay calm in reading view until Matt taps to edit.
  // - Whenever switching back from Pen/Highlighter/Eraser/Hand -> Text: focus body cleanly.
  useEffect(() => {
    if (!firstTextBlockId) return;

    const switchedToText = previousToolRef.current !== Tool.Text && activeTool === Tool.Text;
    previousToolRef.current = activeTool;

    const shouldAutoFocusInitial =
      !hasAutoFocusedOnMountRef.current &&
      isTextToolActive &&
      (autoFocusOnMount || !isMobileView);

    if (!switchedToText && !shouldAutoFocusInitial) return;

    const timeoutId = window.setTimeout(() => {
      const element = textBlockRefs.current.get(firstTextBlockId);
      if (!element) return;
      hasAutoFocusedOnMountRef.current = true;
      focusTextBlockAtEnd(element);
      ensureCaretVisible();
    }, 80);
    return () => window.clearTimeout(timeoutId);
  }, [activeTool, isTextToolActive, firstTextBlockId, autoFocusOnMount, isMobileView, ensureCaretVisible]);

  // Two-finger pan & pinch-to-zoom on touch screens (lets Matt scroll & zoom while in Drawing mode!)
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

      // Smooth two-finger pan
      const panDx = pinch.lastMidX - midX;
      const panDy = pinch.lastMidY - midY;
      scroller.scrollLeft += panDx;
      scroller.scrollTop += panDy;
      pinch.lastMidX = midX;
      pinch.lastMidY = midY;

      // Smooth pinch-to-zoom once fingers deliberately spread or pinch
      const ratio = dist / pinch.startDist;
      if (pinch.isZooming || Math.abs(ratio - 1) > 0.06) {
        pinch.isZooming = true;
        const nextScale = Math.max(0.5, Math.min(3, Number((pinch.startScale * ratio).toFixed(3))));
        setScale(nextScale);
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
    drawingBlocks.forEach(block => {
      const updatedPaths = block.paths.filter(p => !pathIdsToDelete.includes(p.id));
      if (updatedPaths.length !== block.paths.length) {
        const updatedBlock: CanvasDrawingBlock = {
          ...block,
          paths: updatedPaths,
        };
        onBlockUpdate(updatedBlock);
      }
    });
  }, [drawingBlocks, onBlockUpdate]);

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

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTextToolActive || !paperRef.current) return;

    const target = e.target as HTMLElement;
    if (target.closest('[data-text-block]')) {
      return;
    }

    // On phones (or when tapping empty space with a primary text block present), focus the primary text
    // block cleanly instead of spawning overlapping floating text boxes.
    const primaryTextBlock = textBlocks[0];
    if (isMobileView && primaryTextBlock) {
      const element = textBlockRefs.current.get(primaryTextBlock.id);
      if (element) {
        focusTextBlockAtEnd(element);
        ensureCaretVisible();
      }
      return;
    }

    const rect = paperRef.current.getBoundingClientRect();
    const clickX = (e.clientX - rect.left) / scale;
    const clickY = (e.clientY - rect.top) / scale;

    const newTextBlock: CanvasTextBlock = {
      id: `text-${Date.now()}`,
      type: 'canvas-text',
      x: Math.max(0, clickX - 50),
      y: clickY,
      width: Math.min(Math.max(260, editorWidth - 100), 700),
      height: 100,
      zIndex: 10,
      content: '',
      style: { bold: false, italic: false },
    };

    onBlockAdd(newTextBlock);
    requestAnimationFrame(() => {
      const element = textBlockRefs.current.get(newTextBlock.id);
      if (element) {
        focusTextBlockAtEnd(element);
        ensureCaretVisible();
      }
    });
  }, [isTextToolActive, textBlocks, isMobileView, editorWidth, scale, onBlockAdd, ensureCaretVisible]);

  const needsHorizontalScroll =
    scale > 1.001 || (viewportSize.width > 0 && canvasBounds.width > viewportSize.width + 1);
  const showMobileZoomPill = Math.abs(scale - 1) > 0.01 || isDrawingToolActive || isHandToolActive;

  return (
    <div
      ref={mainRef}
      className={`relative flex-1 min-h-0 overflow-hidden flex flex-col bg-paper dark:bg-paper-dark ${className}`}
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
        } absolute bottom-3 right-3 md:bottom-4 md:right-4 z-30 items-center gap-0.5 md:gap-1 bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md rounded-full shadow-card border border-chrome/60 dark:border-border-dark/60 px-1.5 py-1`}
      >
        <button
          type="button"
          onClick={handleZoomOut}
          className="w-8 h-8 flex items-center justify-center rounded-full text-charcoal/75 dark:text-text-dark/75 hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all"
          title="Zoom Out (Ctrl -)"
          aria-label="Zoom out"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
          </svg>
        </button>
        <button
          type="button"
          onClick={handleResetZoom}
          className="px-2 h-8 flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition-all text-xs font-semibold tabular-nums text-charcoal dark:text-text-dark min-w-[3.1rem]"
          title="Reset Zoom (Ctrl 0)"
          aria-label="Reset zoom"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          onClick={handleZoomIn}
          className="w-8 h-8 flex items-center justify-center rounded-full text-charcoal/75 dark:text-text-dark/75 hover:bg-black/5 dark:hover:bg-white/10 active:scale-90 transition-all"
          title="Zoom In (Ctrl +)"
          aria-label="Zoom in"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
        </button>
      </div>

      <div
        ref={scrollRef}
        className={`flex-1 min-h-0 overflow-y-auto overscroll-contain ${
          needsHorizontalScroll ? 'overflow-x-auto' : 'overflow-x-hidden'
        }`}
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <div
          style={{
            width: `${Math.ceil(canvasBounds.width * scale)}px`,
            height: `${Math.ceil(canvasBounds.height * scale)}px`,
            position: 'relative',
          }}
        >
          <div
            ref={paperRef}
            style={{
              ...paperStyleProps,
              width: `${canvasBounds.width}px`,
              height: `${canvasBounds.height}px`,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            className={`relative ${isHandToolActive ? 'cursor-grab' : ''} ${dragState.blockId ? 'cursor-grabbing' : ''}`}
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
                  className={`z-10 ${isDrawingToolActive && !isPopoverOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}
                  onDrawStart={onInteractionStart}
                  onDrawEnd={onInteractionEnd}
                />
              );
            })}

            {/* Text blocks */}
            {textBlocks.map(block => {
              const isPrimaryBlock = block.x <= 48;
              const blockLeft = isMobileView && isPrimaryBlock ? 0 : block.x;
              const availableWidth = viewportSize.width > 0 ? Math.max(0, viewportSize.width - blockLeft) : block.width;
              const maxBlockWidth = isPrimaryBlock
                ? Math.min(availableWidth, 960)
                : (availableWidth > 0 ? Math.min(block.width, availableWidth) : block.width);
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
                  className={`absolute px-4 md:px-8 pt-5 pb-16 md:py-8 ${isHandToolActive ? 'pointer-events-auto cursor-grab' : isTextToolActive ? 'pointer-events-auto' : 'pointer-events-none'}`}
                  style={{
                    left: `${blockLeft}px`,
                    top: `${block.y}px`,
                    width: `${maxBlockWidth}px`,
                    minHeight: `${isMobileView ? 240 : block.height}px`,
                    zIndex: block.zIndex,
                  }}
                  onMouseDown={(e) => {
                    if (isTextToolActive) {
                      e.stopPropagation();
                    } else {
                      handleBlockDragStart(e, block);
                    }
                  }}
                  onTouchStart={(e) => {
                    if (isTextToolActive) {
                      e.stopPropagation();
                    } else {
                      handleBlockDragStart(e, block);
                    }
                  }}
                >
                  <EditableTextBlock
                    block={block}
                    isTextToolActive={isTextToolActive}
                    fontSizeClass={fontSizeClass}
                    paperColor={paperColor}
                    onUpdate={onBlockUpdate}
                    onFocus={ensureCaretVisible}
                    onBlur={() => {}}
                    onCaretActivity={ensureCaretVisible}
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
};

export default NoteCanvas;
