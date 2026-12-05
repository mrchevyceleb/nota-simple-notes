import React, { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { NoteWithFolder } from '../App';
import {
  Folder,
  Note,
  TextBlock,
  CanvasTextBlock,
  CanvasDrawingBlock,
  DrawingBlock,
  DrawingPath,
  PaperStyle,
} from '../types';
import { ICONS, FOLDER_COLORS, FOLDER_COLOR_VALUES } from '../constants';
import { ViewMode } from '../hooks/useViewMode';

const MAX_PREVIEW_PATHS = 24;
const MAX_POINTS_PER_PATH = 40;

const decodeHtmlEntities = (text: string): string =>
  text
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'");

const getPlainText = (html: unknown) => {
  if (typeof html !== 'string' || !html) return '';
  const text = decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return text.length > 160 ? text.substring(0, 160) : text;
};

const getNoteTextPreview = (note: Note): string => {
  const textBlock = (note.content || []).find(
    b => b.type === 'text' || b.type === 'canvas-text'
  ) as TextBlock | CanvasTextBlock | undefined;
  return getPlainText(textBlock?.content);
};

const noteHasDrawing = (note: Note): boolean =>
  (note.content || []).some(
    b =>
      (b.type === 'canvas-drawing' && (b as CanvasDrawingBlock).paths?.length > 0) ||
      (b.type === 'drawing' && (b as DrawingBlock).paths?.length > 0)
  );

/**
 * Bounded path collection: stops immediately once MAX_PREVIEW_PATHS strokes are collected.
 */
const getSampledDrawingPaths = (note: Note): DrawingPath[] => {
  const paths: DrawingPath[] = [];
  for (const b of note.content || []) {
    const blockPaths =
      b.type === 'canvas-drawing'
        ? (b as CanvasDrawingBlock).paths
        : b.type === 'drawing'
          ? (b as DrawingBlock).paths
          : null;
    if (!blockPaths?.length) continue;
    for (let i = 0; i < blockPaths.length; i++) {
      if (blockPaths[i].points.length > 0) {
        paths.push(blockPaths[i]);
        if (paths.length >= MAX_PREVIEW_PATHS) return paths;
      }
    }
  }
  return paths;
};

const noteHasAudio = (note: Note): boolean =>
  (note.content || []).some(b => b.type === 'audio');

const noteHasImage = (note: Note): boolean =>
  (note.content || []).some(
    b =>
      b.type === 'canvas-image' ||
      ((b.type === 'canvas-text' || b.type === 'text') &&
        /<img\b/i.test((b as CanvasTextBlock | TextBlock).content || ''))
  );

/**
 * Subtle tactile paper-pattern whisper matching the note's chosen paper_style.
 */
const getCardPaperWhisperStyle = (paperStyle: PaperStyle, isLegal: boolean): React.CSSProperties => {
  const line = isLegal ? 'rgba(180, 134, 38, 0.14)' : 'rgba(125, 108, 92, 0.10)';
  switch (paperStyle) {
    case PaperStyle.Grid:
      return {
        backgroundImage: `linear-gradient(to right, ${line} 1px, transparent 1px), linear-gradient(to bottom, ${line} 1px, transparent 1px)`,
        backgroundSize: '18px 18px',
      };
    case PaperStyle.Dotted:
      return {
        backgroundImage: `radial-gradient(circle, ${line} 1px, transparent 1px)`,
        backgroundSize: '14px 14px',
      };
    case PaperStyle.College:
      return {
        backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 19px, ${line} 19px 20px)`,
      };
    case PaperStyle.Wide:
      return {
        backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 25px, ${line} 25px 26px)`,
      };
    default:
      return {};
  }
};

/**
 * Lightweight normalized SVG thumbnail of a note's actual drawing strokes.
 * Decimates points up-front so even huge sketches remain O(1) bounded.
 */
const MiniSketchPreview: React.FC<{ paths: DrawingPath[] }> = React.memo(({ paths }) => {
  const geometry = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const sampledStrokes: Array<{
      id: string;
      color: string;
      strokeWidth: number;
      tool: DrawingPath['tool'];
      pts: Array<{ x: number; y: number }>;
    }> = [];

    const limit = Math.min(paths.length, MAX_PREVIEW_PATHS);
    for (let pi = 0; pi < limit; pi++) {
      const p = paths[pi];
      const len = p.points.length;
      if (len === 0) continue;
      const pts: Array<{ x: number; y: number }> = [];
      if (len <= MAX_POINTS_PER_PATH) {
        for (let i = 0; i < len; i++) {
          const pt = p.points[i];
          pts.push(pt);
          if (pt.x < minX) minX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y > maxY) maxY = pt.y;
        }
      } else {
        // Extrema- and endpoint-preserving uniform sampler strictly bounded to MAX_POINTS_PER_PATH points
        const lastIdx = len - 1;
        let pMinX = 0;
        let pMaxX = 0;
        let pMinY = 0;
        let pMaxY = 0;
        for (let i = 1; i < len; i++) {
          const pt = p.points[i];
          if (pt.x < p.points[pMinX].x) pMinX = i;
          if (pt.x > p.points[pMaxX].x) pMaxX = i;
          if (pt.y < p.points[pMinY].y) pMinY = i;
          if (pt.y > p.points[pMaxY].y) pMaxY = i;
        }
        const indexSet = new Set<number>([0, lastIdx, pMinX, pMaxX, pMinY, pMaxY]);
        const remaining = MAX_POINTS_PER_PATH - indexSet.size;
        if (remaining > 0) {
          const step = lastIdx / (remaining + 1);
          for (let k = 1; k <= remaining && indexSet.size < MAX_POINTS_PER_PATH; k++) {
            const idx = Math.min(lastIdx, Math.max(0, Math.round(k * step)));
            indexSet.add(idx);
          }
        }
        const sortedIndices = Array.from(indexSet).sort((a, b) => a - b);
        for (let i = 0; i < sortedIndices.length; i++) {
          const pt = p.points[sortedIndices[i]];
          pts.push(pt);
          if (pt.x < minX) minX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y > maxY) maxY = pt.y;
        }
      }
      sampledStrokes.push({
        id: p.id,
        color: p.color,
        strokeWidth: p.strokeWidth || 3,
        tool: p.tool,
        pts,
      });
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
    const pad = 12;
    const w = Math.max(40, maxX - minX + pad * 2);
    const h = Math.max(24, maxY - minY + pad * 2);
    const ox = minX - pad;
    const oy = minY - pad;

    const shapes = sampledStrokes.map(s => {
      const upper = (s.color || '').toUpperCase();
      const isNeutralInk =
        upper === '#2E2E2E' || upper === '#000000' || upper === '#1E293B' || upper === '#F8FAFC';
      const stroke = isNeutralInk ? 'currentColor' : s.color;
      const width = Math.max(2, Math.min(6, s.strokeWidth * (w / 180)));
      const opacity = s.tool === 'highlighter' ? 0.45 : 0.9;

      if (s.pts.length === 1) {
        return {
          kind: 'dot' as const,
          id: s.id,
          cx: +(s.pts[0].x - ox).toFixed(1),
          cy: +(s.pts[0].y - oy).toFixed(1),
          r: Math.max(1.5, width / 2),
          stroke,
          opacity,
        };
      }
      return {
        kind: 'polyline' as const,
        id: s.id,
        points: s.pts.map(pt => `${(pt.x - ox).toFixed(1)},${(pt.y - oy).toFixed(1)}`).join(' '),
        stroke,
        width,
        opacity,
      };
    });

    return { viewBox: `0 0 ${w.toFixed(1)} ${h.toFixed(1)}`, shapes };
  }, [paths]);

  if (!geometry) return null;

  return (
    <div className="mt-2 h-11 rounded-xl bg-charcoal/[0.035] dark:bg-white/[0.04] border border-chrome/50 dark:border-border-dark/60 px-2 py-1 flex items-center justify-between gap-2 overflow-hidden min-w-0">
      <svg
        viewBox={geometry.viewBox}
        className="h-full w-full min-w-0 flex-1 text-charcoal/80 dark:text-text-dark/85"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        {geometry.shapes.map(shape =>
          shape.kind === 'dot' ? (
            <circle
              key={shape.id}
              cx={shape.cx}
              cy={shape.cy}
              r={shape.r}
              fill={shape.stroke}
              fillOpacity={shape.opacity}
            />
          ) : (
            <polyline
              key={shape.id}
              points={shape.points}
              fill="none"
              stroke={shape.stroke}
              strokeWidth={shape.width}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeOpacity={shape.opacity}
            />
          )
        )}
      </svg>
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-accent/12 dark:bg-accent-dark/20 text-accent dark:text-accent-dark text-[10px] font-semibold shrink-0">
        <svg className="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.3}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.536L16.732 3.732z" />
        </svg>
        Sketch
      </span>
    </div>
  );
});

const SketchPill: React.FC = () => (
  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-accent/12 dark:bg-accent-dark/20 text-accent dark:text-accent-dark text-[10px] font-semibold shrink-0">
    <svg className="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.536L16.732 3.732z" />
    </svg>
    Sketch
  </span>
);

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

const isVisibleFocusable = (el: HTMLElement | null): el is HTMLElement =>
  Boolean(el && el.isConnected && el.offsetParent !== null);

export interface NoteCardProps {
  note: NoteWithFolder;
  folders: Folder[];
  index: number;
  viewMode: ViewMode;
  onSelect: (note: NoteWithFolder) => void;
  onTogglePin: (noteId: string, folderId: string) => void;
  onDelete: (note: NoteWithFolder, returnFocusEl?: HTMLElement | null) => void;
  onMoveNote: (noteId: string, sourceFolderId: string | null, destinationFolderId: string) => Promise<boolean> | boolean | void;
  showNoteColorLabels: boolean;
  showFolderPill: boolean;
  relativeDate: string;
}

const NoteCard: React.FC<NoteCardProps> = React.memo(({
  note,
  folders,
  index,
  viewMode,
  onSelect,
  onTogglePin,
  onDelete,
  onMoveNote,
  showNoteColorLabels,
  showFolderPill,
  relativeDate,
}) => {
  const rawColorIndex = note.folderColorIndex ?? 0;
  const safeColorIndex = ((rawColorIndex % FOLDER_COLOR_VALUES.length) + FOLDER_COLOR_VALUES.length) % FOLDER_COLOR_VALUES.length;
  const accentColor = FOLDER_COLOR_VALUES[safeColorIndex];

  const textPreview = getNoteTextPreview(note);
  const hasSketch = useMemo(() => noteHasDrawing(note), [note.content]);
  const drawingPaths = useMemo(
    () => (viewMode === 'grid' && hasSketch ? getSampledDrawingPaths(note) : []),
    [viewMode, hasSketch, note.content]
  );
  const hasAudio = noteHasAudio(note);
  const hasImage = noteHasImage(note);
  const isLegalPad = note.paper_color === 'yellow';
  const paperWhisper = useMemo(
    () => getCardPaperWhisperStyle(note.paper_style, isLegalPad),
    [note.paper_style, isLegalPad]
  );

  // Subtle organic tilt angle alternating by card index for playful toy feel on hover (motion-safe only)
  const hoverTiltClass =
    index % 2 === 0
      ? 'motion-safe:md:group-hover:-rotate-[0.45deg]'
      : 'motion-safe:md:group-hover:rotate-[0.45deg]';

  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData('application/x-nota-note-id', note.id);
    e.dataTransfer.setData('text/plain', note.id);
    e.dataTransfer.effectAllowed = 'move';
  };

  const [menu, setMenu] = useState<{ x: number; y: number; mobile: boolean; view: 'actions' | 'move'; directMove?: boolean } | null>(null);
  const pressTimer = useRef<number | null>(null);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const longPressed = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const primaryCardBtnRef = useRef<HTMLButtonElement>(null);
  const mobileOptionsBtnRef = useRef<HTMLButtonElement>(null);
  const menuReturnFocusRef = useRef<HTMLElement | null>(null);
  const skipMenuFocusRestoreRef = useRef(false);
  const isMenuOpen = Boolean(menu);

  useEffect(() => () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
  }, []);

  useEffect(() => {
    if (!isMenuOpen) return;
    skipMenuFocusRestoreRef.current = false;
    const returnTarget = menuReturnFocusRef.current || (document.activeElement as HTMLElement | null);
    return () => {
      if (!skipMenuFocusRestoreRef.current && isVisibleFocusable(returnTarget)) {
        returnTarget.focus();
      }
    };
  }, [isMenuOpen]);

  useEffect(() => {
    if (!isMenuOpen) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [isMenuOpen, menu?.view]);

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
      menuReturnFocusRef.current = isVisibleFocusable(mobileOptionsBtnRef.current)
        ? mobileOptionsBtnRef.current
        : primaryCardBtnRef.current;
      setMenu({ ...origin, mobile: window.innerWidth < 768, view: 'actions' });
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
    menuReturnFocusRef.current = primaryCardBtnRef.current || (document.activeElement as HTMLElement | null);
    setMenu({ x: e.clientX, y: e.clientY, mobile: window.innerWidth < 768, view: 'actions' });
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (menu?.view === 'move' && !menu.directMove) {
        setMenu(prev => (prev ? { ...prev, view: 'actions' } : null));
      } else {
        setMenu(null);
      }
      return;
    }
    const forward = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey);
    const backward = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey);
    if (!forward && !backward) return;
    e.preventDefault();
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])'));
    const idx = items.indexOf(document.activeElement as HTMLElement);
    const next = idx < 0 ? 0 : (idx + (forward ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (longPressed.current) {
      longPressed.current = false;
      if (e.detail > 0) return;
    }
    onSelect(note);
  };

  const openMobileMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    menuReturnFocusRef.current = e.currentTarget;
    const rect = e.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.bottom + 4, mobile: window.innerWidth < 768, view: 'actions' });
  };

  const openMoveMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    menuReturnFocusRef.current = e.currentTarget;
    const rect = e.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.right - 236, y: rect.bottom + 6, mobile: window.innerWidth < 768, view: 'move', directMove: true });
  };

  const handleMoveToFolder = (destinationFolderId: string) => {
    if (destinationFolderId !== note.folderId) {
      skipMenuFocusRestoreRef.current = true;
      setMenu(null);
      void onMoveNote(note.id, note.folderId, destinationFolderId);
    } else {
      setMenu(null);
    }
  };

  const handleDeleteFromMenu = () => {
    skipMenuFocusRestoreRef.current = true;
    const returnTarget =
      (isVisibleFocusable(menuReturnFocusRef.current) ? menuReturnFocusRef.current : null) ||
      (isVisibleFocusable(mobileOptionsBtnRef.current) ? mobileOptionsBtnRef.current : null) ||
      primaryCardBtnRef.current;
    setMenu(null);
    onDelete(note, returnTarget);
  };

  const surfaceClass = isLegalPad ? 'nota-legal-card' : 'nota-card-surface';
  const titleTextClass = isLegalPad
    ? 'text-[#2B2010] dark:text-[#F8E7BE]'
    : 'text-charcoal dark:text-text-dark';
  const bodyTextClass = isLegalPad
    ? 'text-[#5A4624] dark:text-[#D9C69D]'
    : 'text-charcoal/70 dark:text-text-dark/70';
  const metaTextClass = isLegalPad
    ? 'text-[#775D30] dark:text-[#C5B084]'
    : 'text-charcoal/60 dark:text-text-dark/60';
  const footerDividerClass = isLegalPad
    ? 'border-[#C99F3F]/25 dark:border-[#EABA54]/20'
    : 'border-chrome/55 dark:border-border-dark/65';

  const actionBtnClass =
    'p-1.5 rounded-lg bg-paper-sheet/95 dark:bg-charcoal-dark/95 backdrop-blur-md text-charcoal/65 dark:text-text-dark/65 border border-chrome/70 dark:border-border-dark/70 shadow-sm transition-colors duration-150 motion-safe:transition-all motion-safe:hover:scale-105 motion-safe:active:scale-95';

  return (
    <article
      className="relative group rounded-2xl animate-card-enter"
      style={{
        WebkitTouchCallout: 'none',
        animationDelay: `${Math.min(index * 35, 240)}ms`,
      }}
      draggable
      onDragStart={handleDragStart}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      onContextMenu={handleContextMenu}
    >
      <div
        className={`nota-card-motion w-full h-full text-left rounded-2xl motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:md:group-hover:-translate-y-1 ${hoverTiltClass} motion-safe:group-active:scale-[0.985]`}
      >
        {viewMode === 'grid' ? (
          <div
            className={`${surfaceClass} relative rounded-2xl overflow-hidden h-[204px] sm:h-[220px] flex flex-col`}
            style={paperWhisper}
          >
            {/* Crafted folder color ribbon across the top edge */}
            {showNoteColorLabels && (
              <div
                className="h-1.5 w-full shrink-0"
                style={{
                  background: `linear-gradient(90deg, ${accentColor} 0%, color-mix(in srgb, ${accentColor} 78%, white) 100%)`,
                }}
              />
            )}

            <div className="p-3.5 sm:p-4 flex-grow flex flex-col min-h-0">
              {/* Flex header reserves dedicated room for mobile 44x44 options button and desktop Pin/Delete controls */}
              <div className="flex items-start gap-1 mb-1.5 min-w-0">
                <h3 className={`flex-1 min-w-0 font-display font-semibold text-[14.5px] sm:text-[16px] leading-[1.28] ${titleTextClass} tracking-[-0.01em]`}>
                  <button
                    ref={primaryCardBtnRef}
                    data-note-card-trigger={note.id}
                    type="button"
                    onClick={handleClick}
                    className="block w-full text-left line-clamp-2 cursor-pointer md:cursor-grab active:md:cursor-grabbing focus:outline-none after:content-[''] after:absolute after:inset-0 after:z-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
                  >
                    {note.is_pinned && (
                      <span
                        className="md:hidden inline-flex align-middle mr-1 -mt-0.5 text-accent dark:text-accent-dark"
                        aria-hidden="true"
                      >
                        {React.cloneElement(ICONS.pinFilled, { className: 'h-3.5 w-3.5' })}
                      </span>
                    )}
                    {note.title || 'Untitled Note'}
                  </button>
                </h3>

                {/* Dedicated right column: desktop reserves width for hover Pin/Move/Delete so titles never get covered; mobile gives full 44x44 touch target */}
                <div className="relative flex items-start justify-end shrink-0 -mt-2.5 -mr-2.5 md:mt-0 md:mr-0 md:w-[92px] md:min-h-[28px]">
                  {note.is_pinned && (
                    <span
                      className="hidden md:inline-flex items-center justify-center w-6 h-6 rounded-lg bg-accent/12 dark:bg-accent-dark/20 text-accent dark:text-accent-dark md:group-hover:opacity-0 md:group-focus-within:opacity-0 transition-opacity"
                      title="Pinned note"
                      aria-hidden="true"
                    >
                      {React.cloneElement(ICONS.pinFilled, { className: 'h-3.5 w-3.5' })}
                    </span>
                  )}
                  <button
                    ref={mobileOptionsBtnRef}
                    type="button"
                    onClick={openMobileMenu}
                    className="md:hidden note-action-btn relative z-[2] min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-charcoal/50 dark:text-text-dark/50 hover:text-charcoal dark:hover:text-text-dark hover:bg-black/5 dark:hover:bg-white/10 transition-colors motion-safe:transition-all motion-safe:active:scale-90"
                    aria-label={`Note options for ${note.title || 'Untitled Note'}`}
                  >
                    {React.cloneElement(ICONS.ellipsisVertical, { className: 'h-4 w-4' })}
                  </button>
                </div>
              </div>

              {/* Body excerpt + live miniature sketch preview */}
              <div className="flex-grow min-h-0 flex flex-col justify-between">
                <p className={`text-[12.5px] sm:text-[13px] ${bodyTextClass} ${hasSketch ? 'line-clamp-2' : 'line-clamp-3'} leading-[1.52]`}>
                  {textPreview || (hasSketch
                    ? <span className="italic text-accent dark:text-accent-dark">Handwritten sketch</span>
                    : <span className="italic opacity-55">Blank page</span>
                  )}
                </p>

                {hasSketch ? (
                  <MiniSketchPreview paths={drawingPaths} />
                ) : (hasAudio || hasImage || isLegalPad) ? (
                  <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                    {isLegalPad && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#D98A16]/15 text-[#9A6008] dark:text-[#F0B85A] text-[10px] font-semibold">
                        Legal Pad
                      </span>
                    )}
                    {hasAudio && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#1F8A5B]/12 text-[#1F8A5B] dark:text-[#4ADE9D] text-[10px] font-semibold">
                        Voice
                      </span>
                    )}
                    {hasImage && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#2F6FED]/12 text-[#2F6FED] dark:text-[#78A6FF] text-[10px] font-semibold">
                        Photo
                      </span>
                    )}
                  </div>
                ) : null}
              </div>

              {/* Footer metadata */}
              <div className={`flex items-center justify-between gap-2 mt-2.5 pt-2 border-t ${footerDividerClass}`}>
                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                  {showFolderPill && (
                    <span className={`inline-flex items-center gap-1.5 text-[10.5px] font-semibold ${metaTextClass} min-w-0`}>
                      <span
                        className="h-2 w-2 rounded-full shrink-0 ring-2 ring-white/50 dark:ring-black/25"
                        style={{ backgroundColor: accentColor }}
                      />
                      <span className="truncate">{note.folderName}</span>
                    </span>
                  )}
                </div>
                <p className={`text-[10.5px] ${metaTextClass} font-mono font-medium tracking-tight shrink-0`}>
                  {relativeDate}
                </p>
              </div>
            </div>
          </div>
        ) : (
          /* List view — crafted tactile horizontal index slip */
          <div
            className={`${surfaceClass} relative rounded-2xl flex items-stretch overflow-hidden`}
            style={paperWhisper}
          >
            {showNoteColorLabels && (
              <div className="w-1.5 shrink-0" style={{ backgroundColor: accentColor }} />
            )}
            <div className="flex-grow min-w-0 flex items-center p-3.5 sm:px-5 sm:py-4 gap-3">
              <div className="flex-grow min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  {note.is_pinned && (
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-accent/12 dark:bg-accent-dark/20 text-accent dark:text-accent-dark shrink-0" aria-hidden="true">
                      {React.cloneElement(ICONS.pinFilled, { className: 'h-3 w-3' })}
                    </span>
                  )}
                  <h3 className={`font-display font-semibold text-[16px] truncate ${titleTextClass}`}>
                    <button
                      ref={primaryCardBtnRef}
                      data-note-card-trigger={note.id}
                      type="button"
                      onClick={handleClick}
                      className="text-left max-w-full truncate cursor-pointer md:cursor-grab active:md:cursor-grabbing focus:outline-none after:content-[''] after:absolute after:inset-0 after:z-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
                    >
                      {note.title || 'Untitled Note'}
                    </button>
                  </h3>
                  {hasSketch && <SketchPill />}
                  {isLegalPad && (
                    <span className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#D98A16]/15 text-[#9A6008] dark:text-[#F0B85A] text-[10px] font-semibold shrink-0">
                      Legal
                    </span>
                  )}
                </div>
                <p className={`text-[13px] ${bodyTextClass} truncate mt-0.5`}>
                  {textPreview || (hasSketch
                    ? <span className="italic text-accent dark:text-accent-dark">Handwritten sketch</span>
                    : <span className="italic opacity-55">Blank page</span>
                  )}
                </p>
                <div className={`flex sm:hidden items-center gap-2 mt-1.5 text-[11px] ${metaTextClass} min-w-0`}>
                  {showFolderPill && (
                    <span className="inline-flex items-center gap-1 min-w-0 max-w-[150px]">
                      <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: accentColor }} />
                      <span className="truncate font-semibold">{note.folderName}</span>
                    </span>
                  )}
                  <span className="shrink-0 font-mono text-[10.5px]">{relativeDate}</span>
                </div>
              </div>

              <div className="shrink-0 hidden sm:flex items-center justify-end gap-3 min-w-0 md:min-w-[108px] md:group-hover:opacity-0 md:group-focus-within:opacity-0 transition-opacity">
                {showFolderPill && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-charcoal/[0.05] dark:bg-white/[0.07] text-charcoal/75 dark:text-text-dark/80 max-w-[150px]">
                    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: accentColor }} />
                    <span className="truncate">{note.folderName}</span>
                  </span>
                )}
                <p className={`text-[11px] ${metaTextClass} font-mono font-medium shrink-0`}>
                  {relativeDate}
                </p>
              </div>

              {/* Mobile list 3-dot trigger inside flex row (full 44x44 touch target) */}
              <button
                ref={mobileOptionsBtnRef}
                type="button"
                onClick={openMobileMenu}
                className="md:hidden note-action-btn relative z-[2] min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-charcoal/50 dark:text-text-dark/50 hover:text-charcoal dark:hover:text-text-dark hover:bg-black/5 dark:hover:bg-white/10 transition-colors motion-safe:transition-all motion-safe:active:scale-90 shrink-0"
                aria-label={`Note options for ${note.title || 'Untitled Note'}`}
              >
                {React.cloneElement(ICONS.ellipsisVertical, { className: 'h-4 w-4' })}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Desktop hover/focus action buttons (sits inside reserved header slot on grid, metadata slot on list) */}
      <div
        className={`hidden md:flex absolute items-center gap-1 z-[2] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-200 motion-reduce:transition-none pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto ${
          viewMode === 'grid'
            ? 'top-4 right-3.5 flex-row'
            : 'top-1/2 -translate-y-1/2 right-3.5 flex-row'
        }`}
      >
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onTogglePin(note.id, note.folderId); }}
          className={`${actionBtnClass} hover:bg-accent/12 hover:text-accent dark:hover:text-accent-dark hover:border-accent/35 note-action-btn cursor-pointer`}
          aria-label={note.is_pinned ? 'Unpin note' : 'Pin note'}
          title={note.is_pinned ? 'Unpin note' : 'Pin note'}
        >
          {note.is_pinned
            ? React.cloneElement(ICONS.pinFilled, { className: 'h-3.5 w-3.5 text-accent dark:text-accent-dark' })
            : React.cloneElement(ICONS.pin, { className: 'h-3.5 w-3.5' })}
        </button>
        {folders.length > 0 && (
          <button
            type="button"
            onClick={openMoveMenu}
            className={`${actionBtnClass} hover:bg-accent/12 hover:text-accent dark:hover:text-accent-dark hover:border-accent/35 note-action-btn cursor-pointer`}
            aria-label={`Move ${note.title || 'Untitled Note'} to notebook`}
            title="Move to notebook"
          >
            {React.cloneElement(ICONS.folder, { className: 'h-3.5 w-3.5' })}
          </button>
        )}
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onDelete(note, e.currentTarget); }}
          className={`${actionBtnClass} hover:bg-coral/12 hover:text-coral hover:border-coral/35 note-action-btn cursor-pointer`}
          aria-label="Delete note"
          title="Delete note"
        >
          {React.cloneElement(ICONS.trash, { className: 'h-3.5 w-3.5' })}
        </button>
      </div>

      {/* Context / Action Menu Portal */}
      {menu && createPortal(
        <>
          <div
            className={`fixed inset-0 z-[60] ${menu.mobile ? 'bg-black/40 backdrop-blur-[3px] animate-fade-in' : ''}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); setMenu(null); }}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu(null); }}
          />
          {menu.mobile ? (
            <div
              ref={menuRef}
              role="menu"
              onKeyDown={handleMenuKeyDown}
              className="fixed bottom-0 inset-x-0 z-[61] mx-auto w-full max-w-md rounded-t-3xl nota-sheet-surface px-4 pt-2.5 animate-slide-in-up flex flex-col gap-1.5"
              style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
            >
              <div className="w-10 h-1 rounded-full bg-charcoal/20 dark:bg-text-dark/25 mx-auto mb-1.5" aria-hidden="true" />
              {menu.view === 'actions' ? (
                <>
                  <p className="font-display text-sm font-semibold text-charcoal/65 dark:text-text-dark/65 px-3 pb-1 truncate">
                    {note.title || 'Untitled Note'}
                  </p>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMenu(null); onTogglePin(note.id, note.folderId); }}
                    className="flex items-center gap-3 px-3.5 min-h-[48px] rounded-2xl text-[15px] font-semibold text-charcoal dark:text-text-dark hover:bg-accent/10 transition-colors motion-safe:transition-all motion-safe:active:scale-[0.99]"
                  >
                    {React.cloneElement(note.is_pinned ? ICONS.pinFilled : ICONS.pin, { className: 'h-5 w-5 text-accent dark:text-accent-dark' })}
                    {note.is_pinned ? 'Unpin note' : 'Pin note'}
                  </button>
                  {folders.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => setMenu(prev => (prev ? { ...prev, view: 'move' } : null))}
                      className="flex items-center justify-between gap-3 px-3.5 min-h-[48px] rounded-2xl text-[15px] font-semibold text-charcoal dark:text-text-dark hover:bg-accent/10 transition-colors motion-safe:transition-all motion-safe:active:scale-[0.99]"
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        {React.cloneElement(ICONS.folder, { className: 'h-5 w-5 text-charcoal/65 dark:text-text-dark/65 shrink-0' })}
                        <span className="truncate">Move to notebook</span>
                      </span>
                      <span className="flex items-center gap-1 text-xs font-medium text-charcoal/55 dark:text-text-dark/55 shrink-0 max-w-[120px]">
                        <span className="truncate">{note.folderName}</span>
                        <svg className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleDeleteFromMenu}
                    className="flex items-center gap-3 px-3.5 min-h-[48px] rounded-2xl text-[15px] font-semibold text-coral hover:bg-coral/10 transition-colors motion-safe:transition-all motion-safe:active:scale-[0.99]"
                  >
                    {React.cloneElement(ICONS.trash, { className: 'h-5 w-5' })}
                    Delete note
                  </button>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2 px-1 pb-1">
                    <button
                      type="button"
                      onClick={() => setMenu(prev => (prev ? { ...prev, view: 'actions' } : null))}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-charcoal/70 dark:text-text-dark/70 hover:bg-charcoal/8 dark:hover:bg-white/10 transition-colors"
                      aria-label="Back to note actions"
                    >
                      {React.cloneElement(ICONS.back, { className: 'h-4 w-4' })}
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="font-display text-sm font-bold text-charcoal dark:text-text-dark truncate">
                        Move to notebook
                      </p>
                      <p className="text-[11px] text-charcoal/55 dark:text-text-dark/55 truncate">
                        {note.title || 'Untitled Note'}
                      </p>
                    </div>
                  </div>
                  <div className="max-h-[48dvh] overflow-y-auto overscroll-contain flex flex-col gap-1 pr-0.5">
                    {folders.map((folder, folderIdx) => {
                      const rawIdx = folder.color_index ?? folderIdx;
                      const safeIdx = ((rawIdx % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length;
                      const folderColor = FOLDER_COLORS[safeIdx];
                      const isCurrent = folder.id === note.folderId;
                      return (
                        <button
                          key={folder.id}
                          type="button"
                          role="menuitem"
                          aria-current={isCurrent ? 'true' : undefined}
                          onClick={() => handleMoveToFolder(folder.id)}
                          className={`flex items-center justify-between gap-3 px-3.5 min-h-[48px] rounded-2xl text-[15px] font-semibold transition-colors motion-safe:transition-all motion-safe:active:scale-[0.99] ${
                            isCurrent
                              ? 'bg-accent/12 dark:bg-accent-dark/18 text-accent dark:text-accent-dark'
                              : 'text-charcoal dark:text-text-dark hover:bg-charcoal/[0.05] dark:hover:bg-white/[0.07]'
                          }`}
                        >
                          <span className="flex items-center gap-3 min-w-0">
                            <span
                              className="h-3 w-3 rounded-full shrink-0 ring-2 ring-white/50 dark:ring-black/25"
                              style={{ backgroundColor: folderColor.hex }}
                              aria-hidden="true"
                            />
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
                </>
              )}
              <button
                type="button"
                onClick={() => setMenu(null)}
                className="mt-1 min-h-[46px] rounded-2xl nota-keycap-secondary text-sm font-semibold"
              >
                Cancel
              </button>
            </div>
          ) : (() => {
            const popWidth = menu.view === 'move' ? 236 : 204;
            const popHeight = menu.view === 'move'
              ? Math.min(320, 56 + folders.length * 40)
              : 148;
            return (
              <div
                ref={menuRef}
                role="menu"
                onKeyDown={handleMenuKeyDown}
                className="fixed z-[61] p-1.5 flex flex-col gap-1 rounded-2xl nota-sheet-surface animate-slide-in-down"
                style={{
                  width: `${popWidth}px`,
                  left: Math.max(8, Math.min(menu.x, window.innerWidth - popWidth - 12)),
                  top: Math.max(8, Math.min(menu.y, window.innerHeight - popHeight - 12)),
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.stopPropagation()}
              >
                {menu.view === 'actions' ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setMenu(null); onTogglePin(note.id, note.folderId); }}
                      className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-semibold text-charcoal dark:text-text-dark hover:bg-accent/10 transition-colors cursor-pointer"
                    >
                      {React.cloneElement(note.is_pinned ? ICONS.pinFilled : ICONS.pin, { className: 'h-4 w-4 text-accent dark:text-accent-dark' })}
                      {note.is_pinned ? 'Unpin note' : 'Pin note'}
                    </button>
                    {folders.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => setMenu(prev => (prev ? { ...prev, view: 'move' } : null))}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-sm font-semibold text-charcoal dark:text-text-dark hover:bg-accent/10 transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          {React.cloneElement(ICONS.folder, { className: 'h-4 w-4 text-charcoal/65 dark:text-text-dark/65 shrink-0' })}
                          <span className="truncate">Move to…</span>
                        </span>
                        <svg className="h-3.5 w-3.5 opacity-60 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleDeleteFromMenu}
                      className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-semibold text-coral hover:bg-coral/10 transition-colors cursor-pointer"
                    >
                      {React.cloneElement(ICONS.trash, { className: 'h-4 w-4' })}
                      Delete note
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-1.5 px-1.5 py-1 border-b border-charcoal/[0.08] dark:border-white/[0.08]">
                      {!menu.directMove && (
                        <button
                          type="button"
                          onClick={() => setMenu(prev => (prev ? { ...prev, view: 'actions' } : null))}
                          className="p-1 rounded-lg text-charcoal/60 dark:text-text-dark/60 hover:bg-charcoal/8 dark:hover:bg-white/10 transition-colors cursor-pointer"
                          aria-label="Back to note actions"
                        >
                          {React.cloneElement(ICONS.back, { className: 'h-3.5 w-3.5' })}
                        </button>
                      )}
                      <span className="text-xs font-bold uppercase tracking-[0.08em] text-charcoal/60 dark:text-text-dark/60 truncate px-1">
                        Move to notebook
                      </span>
                    </div>
                    <div className="max-h-60 overflow-y-auto overscroll-contain flex flex-col gap-0.5 py-0.5">
                      {folders.map((folder, folderIdx) => {
                        const rawIdx = folder.color_index ?? folderIdx;
                        const safeIdx = ((rawIdx % FOLDER_COLORS.length) + FOLDER_COLORS.length) % FOLDER_COLORS.length;
                        const folderColor = FOLDER_COLORS[safeIdx];
                        const isCurrent = folder.id === note.folderId;
                        return (
                          <button
                            key={folder.id}
                            type="button"
                            role="menuitem"
                            aria-current={isCurrent ? 'true' : undefined}
                            onClick={() => handleMoveToFolder(folder.id)}
                            className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-[13px] font-semibold text-left transition-colors cursor-pointer ${
                              isCurrent
                                ? 'bg-accent/12 dark:bg-accent-dark/18 text-accent dark:text-accent-dark'
                                : 'text-charcoal dark:text-text-dark hover:bg-charcoal/[0.05] dark:hover:bg-white/[0.07]'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <span
                                className="h-2.5 w-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: folderColor.hex }}
                                aria-hidden="true"
                              />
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
                  </>
                )}
              </div>
            );
          })()}
        </>,
        document.body
      )}
    </article>
  );
}, (prevProps, nextProps) =>
  prevProps.note === nextProps.note &&
  prevProps.folders === nextProps.folders &&
  prevProps.index === nextProps.index &&
  prevProps.viewMode === nextProps.viewMode &&
  prevProps.showNoteColorLabels === nextProps.showNoteColorLabels &&
  prevProps.showFolderPill === nextProps.showFolderPill &&
  prevProps.relativeDate === nextProps.relativeDate &&
  prevProps.onSelect === nextProps.onSelect &&
  prevProps.onDelete === nextProps.onDelete &&
  prevProps.onTogglePin === nextProps.onTogglePin &&
  prevProps.onMoveNote === nextProps.onMoveNote
);

export default NoteCard;
