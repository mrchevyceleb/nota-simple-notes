import React, { useRef, useEffect, useMemo } from 'react';
import { DrawingPath, Tool } from '../types';

interface DrawingCanvasProps {
  paths: DrawingPath[];
  onPathAdd: (path: DrawingPath) => void;
  onPathsDelete: (pathIds: string[]) => void;
  tool: Tool;
  color: string;
  strokeWidth: number;
  width: number;
  height: number;
  yOffset: number;
  scale?: number;
  isDarkPaper?: boolean;
  sharedActivePointersRef?: React.MutableRefObject<Set<number>>;
  sharedMultiTouchRef?: React.MutableRefObject<boolean>;
  className?: string;
  onDrawStart?: () => void;
  onDrawEnd?: () => void;
}

const getPathBounds = (path: DrawingPath): { minY: number; maxY: number } => {
  if (path.points.length === 0) return { minY: Infinity, maxY: -Infinity };
  let minY = path.points[0].y;
  let maxY = path.points[0].y;
  for (let i = 1; i < path.points.length; i++) {
    minY = Math.min(minY, path.points[i].y);
    maxY = Math.max(maxY, path.points[i].y);
  }
  return { minY, maxY };
};

const getTransformedPath = (path: DrawingPath, yOffset: number): DrawingPath => {
  return {
    ...path,
    points: path.points.map(p => ({
      x: p.x,
      y: p.y - yOffset,
    })),
  };
};

// Adapt primary neutral ink (black/white) to the active paper surface so strokes stay readable across themes
const resolveStrokeColor = (color: string, tool: Tool, isDarkPaper: boolean): string => {
  if (tool === Tool.Highlighter) return color;
  const upper = color.toUpperCase();
  if (isDarkPaper && (upper === '#2E2E2E' || upper === '#000000' || upper === '#1E293B')) {
    return '#F1F5F9';
  }
  if (!isDarkPaper && (upper === '#F8FAFC' || upper === '#FFFFFF' || upper === '#F1F5F9')) {
    return '#1E293B';
  }
  return color;
};

const drawSmoothedPath = (ctx: CanvasRenderingContext2D, path: DrawingPath, isDarkPaper: boolean) => {
  if (!path || path.points.length < 1) return;
  const { points } = path;
  const displayColor = resolveStrokeColor(path.color, path.tool, isDarkPaper);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = path.strokeWidth;

  if (path.tool === Tool.Highlighter) {
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = displayColor;
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.strokeStyle = displayColor;
  }

  if (points.length < 2) {
    const p = points[0];
    const radius = Math.max(1, path.strokeWidth / 2);
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, 2 * Math.PI);
    ctx.fillStyle = displayColor;
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);

    for (let i = 1; i < points.length - 2; i++) {
      const c = (points[i].x + points[i + 1].x) / 2;
      const d = (points[i].y + points[i + 1].y) / 2;
      ctx.quadraticCurveTo(points[i].x, points[i].y, c, d);
    }
    ctx.quadraticCurveTo(
      points[points.length - 2].x,
      points[points.length - 2].y,
      points[points.length - 1].x,
      points[points.length - 1].y
    );
    ctx.stroke();
  }

  ctx.restore();
};

const pointToSegmentDistance = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

const segmentsIntersect = (
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
  d: { x: number; y: number }
): boolean => {
  const orient = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
};

const segmentToSegmentDistance = (
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
  d: { x: number; y: number }
): number => {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(
    pointToSegmentDistance(a.x, a.y, c.x, c.y, d.x, d.y),
    pointToSegmentDistance(b.x, b.y, c.x, c.y, d.x, d.y),
    pointToSegmentDistance(c.x, c.y, a.x, a.y, b.x, b.y),
    pointToSegmentDistance(d.x, d.y, a.x, a.y, b.x, b.y)
  );
};

const DrawingCanvas: React.FC<DrawingCanvasProps> = ({
  paths,
  onPathAdd,
  onPathsDelete,
  tool,
  color,
  strokeWidth,
  width,
  height,
  yOffset,
  scale = 1,
  isDarkPaper = false,
  sharedActivePointersRef,
  sharedMultiTouchRef,
  className = '',
  onDrawStart,
  onDrawEnd,
}) => {
  const staticCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawingCanvasRef = useRef<HTMLCanvasElement>(null);
  const onDrawEndRef = useRef(onDrawEnd);
  onDrawEndRef.current = onDrawEnd;

  const localActivePointersRef = useRef<Set<number>>(new Set());
  const localMultiTouchRef = useRef<boolean>(false);
  const activePointersRef = sharedActivePointersRef ?? localActivePointersRef;
  const multiTouchRef = sharedMultiTouchRef ?? localMultiTouchRef;

  const isDrawingRef = useRef(false);
  const drawingPointerIdRef = useRef<number | null>(null);
  const strokeStartedAtRef = useRef<number>(0);
  const currentPathRef = useRef<DrawingPath | null>(null);
  const lastLocalPointRef = useRef<{ x: number; y: number } | null>(null);
  const lastMidPointRef = useRef<{ x: number; y: number } | null>(null);
  const lastEraserPointRef = useRef<{ x: number; y: number } | null>(null);
  const pendingTouchEraserRef = useRef<{ x: number; y: number } | null>(null);
  const erasedThisGestureRef = useRef<boolean>(false);

  const visiblePaths = useMemo(() => {
    return paths.filter(path => {
      const { minY, maxY } = getPathBounds(path);
      return maxY >= yOffset && minY <= yOffset + height;
    });
  }, [paths, yOffset, height]);

  const transformedVisiblePaths = useMemo(() => {
    return visiblePaths.map(path => ({
      originalId: path.id,
      ...getTransformedPath(path, yOffset),
    }));
  }, [visiblePaths, yOffset]);

  // Render committed paths to the static canvas (integer pixel dimensions prevent Android DPR thrash)
  useEffect(() => {
    const dpr = window.devicePixelRatio || 1;
    const staticCanvas = staticCanvasRef.current;
    const staticCtx = staticCanvas?.getContext('2d');

    if (!staticCanvas || !staticCtx) return;

    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (staticCanvas.width !== targetW || staticCanvas.height !== targetH) {
      staticCanvas.width = targetW;
      staticCanvas.height = targetH;
      staticCanvas.style.width = `${width}px`;
      staticCanvas.style.height = `${height}px`;
    }

    staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    staticCtx.clearRect(0, 0, width, height);

    transformedVisiblePaths.forEach(path => {
      drawSmoothedPath(staticCtx, path, isDarkPaper);
    });
  }, [transformedVisiblePaths, width, height, isDarkPaper]);

  // Resize temporary live drawing canvas cleanly
  useEffect(() => {
    const dpr = window.devicePixelRatio || 1;
    const drawingCanvas = drawingCanvasRef.current;
    if (!drawingCanvas) return;

    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (drawingCanvas.width !== targetW || drawingCanvas.height !== targetH) {
      drawingCanvas.width = targetW;
      drawingCanvas.height = targetH;
      drawingCanvas.style.width = `${width}px`;
      drawingCanvas.style.height = `${height}px`;
    }
    const ctx = drawingCanvas.getContext('2d');
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }, [width, height]);

  // Release GPU backing stores and clear interaction state immediately on unmount
  useEffect(() => {
    return () => {
      if (isDrawingRef.current) {
        isDrawingRef.current = false;
        drawingPointerIdRef.current = null;
        onDrawEndRef.current?.();
      }
      const staticCanvas = staticCanvasRef.current;
      const drawingCanvas = drawingCanvasRef.current;
      if (staticCanvas) {
        staticCanvas.width = 1;
        staticCanvas.height = 1;
      }
      if (drawingCanvas) {
        drawingCanvas.width = 1;
        drawingCanvas.height = 1;
      }
    };
  }, []);

  const clearLiveCanvas = () => {
    const canvas = drawingCanvasRef.current;
    const drawingCtx = canvas?.getContext('2d');
    if (drawingCtx) {
      const dpr = window.devicePixelRatio || 1;
      drawingCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawingCtx.clearRect(0, 0, width, height);
    }
  };

  const finishStroke = (commit: boolean) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;

    const pointerId = drawingPointerIdRef.current;
    drawingPointerIdRef.current = null;
    const canvas = drawingCanvasRef.current;
    if (pointerId !== null && canvas?.hasPointerCapture?.(pointerId)) {
      try {
        canvas.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture already released
      }
    }

    if (commit && currentPathRef.current && currentPathRef.current.points.length > 0) {
      onPathAdd(currentPathRef.current);
    }

    clearLiveCanvas();
    currentPathRef.current = null;
    lastLocalPointRef.current = null;
    lastMidPointRef.current = null;
    lastEraserPointRef.current = null;
    pendingTouchEraserRef.current = null;
    erasedThisGestureRef.current = false;
    onDrawEnd?.();
  };

  const collectEraserHits = (
    fromPt: { x: number; y: number },
    toPt: { x: number; y: number },
    isTouch: boolean,
    hits: Set<string>
  ) => {
    const eraserRadius = isTouch
      ? Math.max(18, strokeWidth * 2.5)
      : Math.max(12, strokeWidth * 2);
    for (const path of transformedVisiblePaths) {
      if (hits.has(path.originalId)) continue;
      const pts = path.points;
      if (pts.length === 0) continue;
      const threshold = eraserRadius + (path.strokeWidth || 2) / 2;
      if (pts.length === 1) {
        if (pointToSegmentDistance(pts[0].x, pts[0].y, fromPt.x, fromPt.y, toPt.x, toPt.y) <= threshold) {
          hits.add(path.originalId);
        }
        continue;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        if (segmentToSegmentDistance(fromPt, toPt, pts[i], pts[i + 1]) <= threshold) {
          hits.add(path.originalId);
          break;
        }
      }
    }
  };

  // Abort any in-progress accidental single-finger start if a second finger lands anywhere (even on another segment)
  const abortIfMultiTouch = (): boolean => {
    if (activePointersRef.current.size <= 1) return false;
    multiTouchRef.current = true;
    pendingTouchEraserRef.current = null;
    if (isDrawingRef.current) {
      const isAccidentalStart =
        Date.now() - strokeStartedAtRef.current < 180 &&
        (currentPathRef.current?.points.length ?? 0) <= 6;
      finishStroke(!isAccidentalStart);
    }
    return true;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.stopPropagation();
    if (activePointersRef.current.size === 0) {
      multiTouchRef.current = false;
    }
    activePointersRef.current.add(event.pointerId);

    if (abortIfMultiTouch()) return;
    if (multiTouchRef.current) return;

    const isPenEraser = event.pointerType === 'pen' && (event.button === 5 || (event.buttons & 32) === 32);
    if (event.button !== 0 && !isPenEraser) return;

    if (isPenEraser) event.preventDefault();
    const canvas = drawingCanvasRef.current;
    if (!canvas) return;

    try {
      canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not have an active pointer id
    }

    onDrawStart?.();
    isDrawingRef.current = true;
    drawingPointerIdRef.current = event.pointerId;
    strokeStartedAtRef.current = Date.now();
    erasedThisGestureRef.current = false;

    const activeTool = isPenEraser ? Tool.Eraser : tool;
    const rect = canvas.getBoundingClientRect();
    const invScale = scale > 0 ? 1 / scale : 1;
    const localPoint = {
      x: (event.clientX - rect.left) * invScale,
      y: (event.clientY - rect.top) * invScale,
    };

    if (activeTool === Tool.Eraser) {
      lastEraserPointRef.current = localPoint;
      if (event.pointerType === 'touch') {
        // Defer touch erase until single-finger drag or tap-release so starting a two-finger pinch never deletes ink.
        pendingTouchEraserRef.current = localPoint;
      } else {
        const hits = new Set<string>();
        collectEraserHits(localPoint, localPoint, false, hits);
        if (hits.size > 0) {
          erasedThisGestureRef.current = true;
          onPathsDelete(Array.from(hits));
        }
      }
      return;
    }

    const absolutePoint = {
      x: localPoint.x,
      y: localPoint.y + yOffset,
    };

    const newPath: DrawingPath = {
      id: `path-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      points: [absolutePoint],
      color,
      strokeWidth,
      tool: activeTool,
    };
    currentPathRef.current = newPath;
    lastLocalPointRef.current = localPoint;
    lastMidPointRef.current = localPoint;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = newPath.strokeWidth;

    const displayColor = resolveStrokeColor(newPath.color, newPath.tool, isDarkPaper);
    if (newPath.tool === Tool.Highlighter) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = displayColor;
      ctx.fillStyle = displayColor;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = displayColor;
      ctx.fillStyle = displayColor;
    }

    ctx.beginPath();
    ctx.arc(localPoint.x, localPoint.y, Math.max(1, newPath.strokeWidth / 2), 0, 2 * Math.PI);
    ctx.fill();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (abortIfMultiTouch() || multiTouchRef.current) {
      pendingTouchEraserRef.current = null;
      return;
    }
    if (!isDrawingRef.current) return;
    if (event.pointerId !== drawingPointerIdRef.current) return;

    const canvas = drawingCanvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const invScale = scale > 0 ? 1 / scale : 1;
    const getLocalPoint = (e: { clientX: number; clientY: number }) => ({
      x: (e.clientX - rect.left) * invScale,
      y: (e.clientY - rect.top) * invScale,
    });

    const nativeEvt = event.nativeEvent as PointerEvent;
    const rawCoalesced = nativeEvt.getCoalescedEvents?.();
    const coalescedLocalPoints =
      rawCoalesced && rawCoalesced.length > 0
        ? rawCoalesced.map(getLocalPoint)
        : [getLocalPoint(event)];
    if (coalescedLocalPoints.length === 0) return;

    const isPenEraser = event.pointerType === 'pen' && (event.buttons & 32) === 32;
    const activeTool = isPenEraser ? Tool.Eraser : tool;

    if (activeTool === Tool.Eraser) {
      const isTouch = event.pointerType === 'touch';
      // Wait for small single-finger drag before erasing on touch so two-finger pinch startup stays safe
      if (isTouch && pendingTouchEraserRef.current) {
        const origin = pendingTouchEraserRef.current;
        const latest = coalescedLocalPoints[coalescedLocalPoints.length - 1];
        if (Math.hypot(latest.x - origin.x, latest.y - origin.y) < 4) {
          return;
        }
        pendingTouchEraserRef.current = null;
      }

      const hits = new Set<string>();
      let prevPt = lastEraserPointRef.current ?? coalescedLocalPoints[0];
      for (const localEraserPoint of coalescedLocalPoints) {
        collectEraserHits(prevPt, localEraserPoint, isTouch, hits);
        prevPt = localEraserPoint;
      }
      lastEraserPointRef.current = prevPt;
      if (hits.size > 0) {
        erasedThisGestureRef.current = true;
        onPathsDelete(Array.from(hits));
      }
      return;
    }

    const ctx = canvas.getContext('2d');
    const path = currentPathRef.current;
    if (!ctx || !path) return;

    let prevPt = lastLocalPointRef.current ?? coalescedLocalPoints[0];
    let prevMid = lastMidPointRef.current ?? prevPt;
    const filtered: { x: number; y: number }[] = [];

    for (const pt of coalescedLocalPoints) {
      if (Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y) < 0.65) continue;
      filtered.push(pt);
      const mid = { x: (prevPt.x + pt.x) / 2, y: (prevPt.y + pt.y) / 2 };
      ctx.beginPath();
      ctx.moveTo(prevMid.x, prevMid.y);
      ctx.quadraticCurveTo(prevPt.x, prevPt.y, mid.x, mid.y);
      ctx.stroke();
      prevPt = pt;
      prevMid = mid;
    }

    if (filtered.length > 0) {
      lastLocalPointRef.current = prevPt;
      lastMidPointRef.current = prevMid;
      for (const pt of filtered) {
        path.points.push({ x: pt.x, y: pt.y + yOffset });
      }
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const wasMultiTouch = multiTouchRef.current || activePointersRef.current.size > 1;
    activePointersRef.current.delete(event.pointerId);
    if (activePointersRef.current.size === 0) {
      multiTouchRef.current = false;
    }
    if (event.pointerId !== drawingPointerIdRef.current) return;

    // Single-finger tap erase commits cleanly on lift only if no second finger ever touched during this gesture
    if (!wasMultiTouch && pendingTouchEraserRef.current && !erasedThisGestureRef.current) {
      const tapPt = pendingTouchEraserRef.current;
      pendingTouchEraserRef.current = null;
      const hits = new Set<string>();
      collectEraserHits(tapPt, tapPt, true, hits);
      if (hits.size > 0) {
        onPathsDelete(Array.from(hits));
      }
    } else {
      pendingTouchEraserRef.current = null;
    }
    finishStroke(!wasMultiTouch);
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(event.pointerId);
    if (activePointersRef.current.size === 0) {
      multiTouchRef.current = false;
    }
    if (event.pointerId !== drawingPointerIdRef.current) return;
    pendingTouchEraserRef.current = null;
    const isShortAccidental =
      multiTouchRef.current ||
      (Date.now() - strokeStartedAtRef.current < 160 &&
        (currentPathRef.current?.points.length ?? 0) <= 5);
    finishStroke(!isShortAccidental);
  };

  const handleLostPointerCapture = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const wasMultiTouch = multiTouchRef.current || activePointersRef.current.size > 1;
    activePointersRef.current.delete(event.pointerId);
    if (activePointersRef.current.size === 0) {
      multiTouchRef.current = false;
    }
    if (event.pointerId !== drawingPointerIdRef.current) return;
    pendingTouchEraserRef.current = null;
    finishStroke(!wasMultiTouch);
  };

  return (
    <div className={`absolute top-0 left-0 ${className}`} style={{ width, height: height + 1, top: `${yOffset}px` }}>
      <canvas ref={staticCanvasRef} className="absolute top-0 left-0 pointer-events-none" />
      <canvas
        ref={drawingCanvasRef}
        className="absolute top-0 left-0 touch-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          if (e.nativeEvent instanceof PointerEvent && (e.nativeEvent.pointerType === 'pen' || e.nativeEvent.pointerType === 'touch')) {
            e.preventDefault();
          }
        }}
      />
    </div>
  );
};

export default React.memo(DrawingCanvas);
