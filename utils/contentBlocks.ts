import { CanvasBlock, ContentBlock, DrawingPath, Note, Tool } from '../types';

const VALID_DRAWING_TOOLS = new Set<string>([Tool.Pen, Tool.Highlighter, Tool.Eraser]);

const sanitizeDrawingPaths = (rawPaths: unknown): DrawingPath[] => {
  if (!Array.isArray(rawPaths)) return [];
  const valid: DrawingPath[] = [];
  for (const raw of rawPaths) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Record<string, unknown>;
    if (!Array.isArray(p.points)) continue;
    const points = p.points.filter(
      (pt): pt is { x: number; y: number } =>
        Boolean(
          pt &&
          typeof pt === 'object' &&
          typeof (pt as { x?: unknown }).x === 'number' &&
          Number.isFinite((pt as { x: number }).x) &&
          typeof (pt as { y?: unknown }).y === 'number' &&
          Number.isFinite((pt as { y: number }).y)
        )
    );
    valid.push({
      id: typeof p.id === 'string' && p.id ? p.id : `path-${valid.length}`,
      points,
      color: typeof p.color === 'string' && p.color ? p.color : '#1E293B',
      strokeWidth: typeof p.strokeWidth === 'number' && Number.isFinite(p.strokeWidth) && p.strokeWidth > 0 ? p.strokeWidth : 4,
      tool: (typeof p.tool === 'string' && VALID_DRAWING_TOOLS.has(p.tool) ? p.tool : Tool.Pen) as DrawingPath['tool'],
    });
  }
  return valid;
};

const sanitizeStyle = (raw: unknown): { bold: boolean; italic: boolean } => {
  if (!raw || typeof raw !== 'object') return { bold: false, italic: false };
  const s = raw as Record<string, unknown>;
  return { bold: Boolean(s.bold), italic: Boolean(s.italic) };
};

const finiteNumber = (val: unknown, fallback: number): number =>
  typeof val === 'number' && Number.isFinite(val) ? val : fallback;

const KNOWN_BLOCK_TYPES = new Set([
  'canvas-text',
  'text',
  'canvas-drawing',
  'drawing',
  'canvas-image',
  'audio',
]);

export function isKnownBlock(item: unknown): item is ContentBlock | CanvasBlock {
  return Boolean(
    item &&
    typeof item === 'object' &&
    typeof (item as { type?: unknown }).type === 'string' &&
    KNOWN_BLOCK_TYPES.has((item as { type: string }).type)
  );
}

/**
 * Produces a validated rendering view of known blocks so malformed entries
 * (null items, `paths: null`, missing strings) can never crash previews or
 * NoteEditor rendering. Does NOT mutate raw stored content; callers that save
 * edits should preserve unrecognized/opaque blocks alongside edited known blocks.
 */
export function sanitizeRenderableBlocks(raw: unknown): CanvasBlock[] {
  if (!Array.isArray(raw)) return [];
  const valid: Array<ContentBlock | CanvasBlock> = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const b = item as Record<string, unknown>;
    const type = b.type;
    if (typeof type !== 'string') continue;
    const id = typeof b.id === 'string' && b.id ? b.id : `block-${type}-${i}`;

    if (type === 'canvas-text') {
      valid.push({
        id,
        type: 'canvas-text',
        x: finiteNumber(b.x, 0),
        y: finiteNumber(b.y, 0),
        width: finiteNumber(b.width, 1200),
        height: finiteNumber(b.height, 800),
        zIndex: finiteNumber(b.zIndex, 10),
        content: typeof b.content === 'string' ? b.content : '',
        style: sanitizeStyle(b.style),
      });
    } else if (type === 'text') {
      valid.push({
        id,
        type: 'text',
        content: typeof b.content === 'string' ? b.content : '',
        style: sanitizeStyle(b.style),
      });
    } else if (type === 'canvas-drawing') {
      valid.push({
        id,
        type: 'canvas-drawing',
        x: finiteNumber(b.x, 0),
        y: finiteNumber(b.y, 0),
        width: finiteNumber(b.width, 1200),
        height: finiteNumber(b.height, 800),
        zIndex: finiteNumber(b.zIndex, 5),
        paths: sanitizeDrawingPaths(b.paths),
      });
    } else if (type === 'drawing') {
      valid.push({
        id,
        type: 'drawing',
        width: finiteNumber(b.width, 1200),
        height: finiteNumber(b.height, 800),
        paths: sanitizeDrawingPaths(b.paths),
      });
    } else if (type === 'canvas-image') {
      if (typeof b.src !== 'string' || !b.src) continue;
      valid.push({
        id,
        type: 'canvas-image',
        x: finiteNumber(b.x, 0),
        y: finiteNumber(b.y, 0),
        width: finiteNumber(b.width, 400),
        height: finiteNumber(b.height, 300),
        zIndex: finiteNumber(b.zIndex, 8),
        src: b.src,
        ...(typeof b.alt === 'string' ? { alt: b.alt } : {}),
      });
    } else if (type === 'audio') {
      if (typeof b.src !== 'string' || !b.src) continue;
      valid.push({
        id,
        type: 'audio',
        src: b.src,
      });
    }
  }
  return valid as CanvasBlock[];
}

/**
 * Extracts unrecognized/opaque non-null block objects from a raw content array
 * so edits in NoteEditor carry them through saves without data loss.
 */
export function extractOpaqueBlocks(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(item => Boolean(item && typeof item === 'object' && !isKnownBlock(item)));
}
