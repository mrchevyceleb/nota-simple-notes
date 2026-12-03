import React, { useRef, useEffect, useState, useMemo, useCallback } from 'react';
import { AudioBlock, CanvasBlock, CanvasTextBlock, CanvasDrawingBlock, CanvasImageBlock, Tool, DrawingPath, PaperStyle } from '../types';
import { getPaperPatternStyles, LINE_COLOR_ON_LIGHT, LINE_COLOR_ON_DARK } from '../constants';
import DrawingCanvas from './DrawingCanvas';
import EditableTextBlock from './editor/EditableTextBlock';
import { useTheme } from '../hooks/useTheme';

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
  onInteractionStart?: () => void;
  onInteractionEnd?: () => void;
  className?: string;
}

const SEGMENT_HEIGHT = 1200;
const CANVAS_PADDING = 500;
const MIN_CANVAS_SIZE = { width: 1600, height: 2000 };

const focusTextBlockAtEnd = (element: HTMLElement) => {
  element.focus();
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

const NoteCanvas: React.FC<NoteCanvasProps> = ({
  blocks,
  onBlockUpdate,
  onBlockAdd,
  onBlockDelete,
  activeTool,
  paperStyle,
  paperColor,
  fontSize,
  drawingColor,
  strokeWidth,
  isPopoverOpen = false,
  onInteractionStart,
  onInteractionEnd,
  className = '',
}) => {
  const [theme] = useTheme();
  const [editorWidth, setEditorWidth] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 0));
  const [focusedTextBlockId, setFocusedTextBlockId] = useState<string | null>(null);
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
  const focusFirstBlockPendingRef = useRef(false);
  // Tool state checks - define these early so they can be used in effects
  const isDrawingToolActive = useMemo(
    () => [Tool.Pen, Tool.Highlighter, Tool.Eraser].includes(activeTool),
    [activeTool]
  );

  const isTextToolActive = useMemo(() => activeTool === Tool.Text, [activeTool]);
  const isHandToolActive = useMemo(() => activeTool === Tool.Hand, [activeTool]);

  // Extract drawing blocks and text blocks with safety checks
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

  // Calculate canvas bounds based on content.
  // Drawing blocks are sized from actual stroke coordinates so adding a drawing block
  // never artificially expands canvasBounds.width or rescales ink strokes.
  const canvasBounds = useMemo(() => {
    let maxX = MIN_CANVAS_SIZE.width;
    let maxY = MIN_CANVAS_SIZE.height;

    (blocks || []).forEach(block => {
      if (block.type === 'canvas-drawing') {
        for (const path of block.paths) {
          for (const pt of path.points) {
            if (pt.x + CANVAS_PADDING > maxX) maxX = pt.x + CANVAS_PADDING;
            if (pt.y + CANVAS_PADDING > maxY) maxY = pt.y + CANVAS_PADDING;
          }
        }
      } else if ('x' in block && 'y' in block && 'width' in block && 'height' in block) {
        maxX = Math.max(maxX, block.x + block.width + CANVAS_PADDING);
        maxY = Math.max(maxY, block.y + block.height + CANVAS_PADDING);
      }
    });

    return { width: Math.ceil(maxX), height: Math.ceil(maxY) };
  }, [blocks]);

  // Collect all drawing paths from all drawing blocks
  const allDrawingPaths = useMemo(() => {
    return drawingBlocks.flatMap(block => block.paths);
  }, [drawingBlocks]);

  // Paper styling
  const paperStyleProps: React.CSSProperties = useMemo(() => {
    const isWhitePaper = paperColor === 'white';

    const backgroundColor = isWhitePaper
      ? (theme === 'dark' ? '#0F172A' : '#FAFAF7')
      : '#FEF9E7';

    const isEffectivelyDarkBackground = theme === 'dark' && isWhitePaper;
    const lineColor = isEffectivelyDarkBackground ? LINE_COLOR_ON_DARK : LINE_COLOR_ON_LIGHT;
    const patternStyles = getPaperPatternStyles(lineColor)[paperStyle];

    return {
        ...patternStyles,
        backgroundColor,
    };
  }, [paperStyle, paperColor, theme]);

  const fontSizeClass = useMemo(() => {
    const sizeMap = {
        small: 'prose-sm',
        medium: 'prose-xl',
        large: 'prose-2xl',
    };
    return sizeMap[fontSize] ?? 'prose-xl';
  }, [fontSize]);

  // Track paper width and visible scroll viewport width for responsive layout
  useEffect(() => {
    const resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === paperRef.current) {
          setEditorWidth(entry.contentRect.width);
        } else if (entry.target === scrollRef.current) {
          setViewportWidth(entry.contentRect.width);
        }
      }
    });
    if (paperRef.current) {
      resizeObserver.observe(paperRef.current);
    }
    if (scrollRef.current) {
      resizeObserver.observe(scrollRef.current);
    }
    return () => resizeObserver.disconnect();
  }, []);

  // Focus the first text block when the Text tool is switched on. New blocks focus themselves on creation.
  useEffect(() => {
    focusFirstBlockPendingRef.current = isTextToolActive;
  }, [isTextToolActive]);

  useEffect(() => {
    const firstTextBlock = textBlocks[0];
    if (!isTextToolActive || !focusFirstBlockPendingRef.current || !firstTextBlock) return;
    const timeoutId = setTimeout(() => {
      const element = textBlockRefs.current.get(firstTextBlock.id);
      if (!element) return;
      focusFirstBlockPendingRef.current = false;
      focusTextBlockAtEnd(element);
    }, 100);
    return () => clearTimeout(timeoutId);
  }, [isTextToolActive, textBlocks]);

  // Drawing canvas virtualization (segments)
  const numSegments = Math.ceil(canvasBounds.height / SEGMENT_HEIGHT);
  const canvasSegments = useMemo(() => Array.from({ length: numSegments }, (_, i) => i), [numSegments]);

  // Handle drawing path additions
  const handlePathAdd = useCallback((newPath: DrawingPath) => {
    let drawingBlock = drawingBlocks[0];

    if (!drawingBlock) {
      drawingBlock = {
        id: `drawing-${Date.now()}`,
        type: 'canvas-drawing',
        x: 0,
        y: 0,
        width: editorWidth,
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
  }, [drawingBlocks, editorWidth, canvasBounds.height, onBlockAdd, onBlockUpdate]);

  // Handle drawing path deletions (eraser)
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

  // Block drag handlers for Hand tool
  const handleBlockDragStart = useCallback((e: React.MouseEvent | React.TouchEvent, block: CanvasBlock) => {
    if (!isHandToolActive) return;
    // Only handle positioned blocks (not AudioBlocks)
    if (!("x" in block) || !("y" in block)) return;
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

  // Zoom controls
  const handleZoomIn = useCallback(() => {
    setScale(prev => Math.min(3, prev + 0.1));
  }, []);

  const handleZoomOut = useCallback(() => {
    setScale(prev => Math.max(0.1, prev - 0.1));
  }, []);

  const handleResetZoom = useCallback(() => {
    setScale(1);
  }, []);

  // Keyboard shortcuts for zoom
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

  // Handle canvas click for text tool (create new text block)
  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTextToolActive || !paperRef.current) return;

    const target = e.target as HTMLElement;
    if (target.closest('[data-text-block]')) {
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
      width: Math.min(editorWidth - 100, 700),
      height: 100,
      zIndex: 10,
      content: '',
      style: { bold: false, italic: false },
    };

    onBlockAdd(newTextBlock);
    requestAnimationFrame(() => {
      const element = textBlockRefs.current.get(newTextBlock.id);
      if (element) focusTextBlockAtEnd(element);
    });
  }, [isTextToolActive, editorWidth, scale, onBlockAdd]);

  return (
    <div
      ref={mainRef}
      className={`relative flex-1 overflow-hidden flex flex-col bg-paper dark:bg-paper-dark ${className}`}
      onMouseMove={handleBlockDrag}
      onMouseUp={handleBlockDragEnd}
      onMouseLeave={handleBlockDragEnd}
      onTouchMove={handleBlockDrag}
      onTouchEnd={handleBlockDragEnd}
    >
      {/* Zoom Controls */}
      <div className="absolute bottom-4 right-4 z-30 flex items-center gap-1 bg-white/95 dark:bg-charcoal-dark/95 backdrop-blur-md rounded-full shadow-card border border-chrome/60 dark:border-border-dark/60 px-1.5 py-1">
        <button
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
          onClick={handleResetZoom}
          className="px-2 h-8 flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 active:scale-95 transition-all text-xs font-semibold tabular-nums text-charcoal dark:text-text-dark min-w-[3.25rem]"
          title="Reset Zoom (Ctrl 0)"
          aria-label="Reset zoom"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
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

      <div ref={scrollRef} className="flex-1 overflow-auto">
          <div
            ref={paperRef}
            style={{
              ...paperStyleProps,
              width: `${canvasBounds.width}px`,
              height: `${canvasBounds.height}px`,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            className={`relative transition-all duration-200 ${isHandToolActive ? 'cursor-grab' : ''} ${dragState.blockId ? 'cursor-grabbing' : ''}`}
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

            {/* Text blocks (positioned absolutely, draggable with Hand tool) */}
            {textBlocks.map(block => {
              const availableWidth = viewportWidth > 0 ? Math.max(0, viewportWidth - block.x - 16) : block.width;
              const maxBlockWidth = availableWidth > 0 ? Math.min(block.width, availableWidth) : block.width;
              return (
              <div
                key={block.id}
                data-text-block
                className={`absolute px-4 md:px-8 py-8 ${isHandToolActive ? 'pointer-events-auto cursor-grab' : isTextToolActive ? 'pointer-events-auto' : 'pointer-events-none'}`}
                style={{
                  left: `${block.x}px`,
                  top: `${block.y}px`,
                  width: `${maxBlockWidth}px`,
                  minHeight: `${block.height}px`,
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
                  onFocus={() => setFocusedTextBlockId(block.id)}
                  onBlur={() => setFocusedTextBlockId(null)}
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

            {/* Image blocks (draggable with Hand tool) */}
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

            {/* Audio blocks (positioned at bottom of canvas) */}
            {audioBlocks.length > 0 && (
              <div
                className="absolute w-full max-w-4xl left-1/2 transform -translate-x-1/2 px-4 md:px-8 z-20 pt-8 pb-8"
                style={{ top: `${canvasBounds.height - 200}px` }}
              >
                <div className="space-y-6">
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
  );
};

export default NoteCanvas;
