import crypto from 'node:crypto';
import { ApiError } from './errors.mjs';

export const PAPER_STYLES = new Set(['blank', 'wide', 'college', 'grid', 'dotted']);
export const PAPER_COLORS = new Set(['white', 'yellow']);
export const FONT_SIZES = new Set(['small', 'medium', 'large']);
const ALLOWED_HTML_TAGS = new Set([
  'b', 'i', 'u', 's', 'em', 'strong', 'span', 'br', 'p', 'div',
  'ul', 'ol', 'li', 'img', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'pre', 'code', 'hr', 'sub', 'sup',
]);
const ALLOWED_HTML_ATTRS = new Set(['style', 'class', 'href', 'src', 'alt', 'target', 'rel', 'data-checked']);

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Convert plain text into clean HTML paragraphs compatible with Nota's `prose` editor.
 */
export function textToHtml(text) {
  if (typeof text !== 'string') {
    throw new ApiError(400, 'invalid_text', 'text must be a string.');
  }
  const normalized = text.replace(/\r\n?/g, '\n');
  if (normalized === '') return '';
  return normalized
    .split(/\n{2,}/)
    .map(para => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/**
 * Server-side allowlist sanitizer matching `utils/sanitize.ts` (Nota's client also runs DOMPurify).
 */
export function sanitizeHtml(rawHtml) {
  if (typeof rawHtml !== 'string') {
    throw new ApiError(400, 'invalid_html', 'html must be a string.');
  }
  let html = rawHtml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|embed|svg|math|form|input|textarea|button)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|object|embed|svg|math|form|input|textarea|button)\b[^>]*\/?>/gi, '');

  html = html.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (full, tagName, attrChunk) => {
    const tag = tagName.toLowerCase();
    if (!ALLOWED_HTML_TAGS.has(tag)) return '';
    if (full.startsWith('</')) return `</${tag}>`;

    const safeAttrs = [];
    const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m;
    while ((m = attrRe.exec(attrChunk)) !== null) {
      const name = m[1].toLowerCase();
      if (!ALLOWED_HTML_ATTRS.has(name) || name.startsWith('on')) continue;
      const val = m[2] ?? m[3] ?? m[4] ?? '';
      if (name === 'href') {
        const trimmed = val.trim();
        if (!/^(https?:|mailto:|#)/i.test(trimmed)) continue;
      }
      if (name === 'src') {
        const trimmed = val.trim();
        if (!/^(https?:|data:image\/(png|jpeg|jpg|gif|webp);base64,)/i.test(trimmed)) continue;
      }
      if (name === 'style') {
        if (/expression\s*\(|javascript:|vbscript:|url\s*\(/i.test(val)) continue;
      }
      safeAttrs.push(`${name}="${escapeHtml(val)}"`);
    }
    const selfClose = tag === 'br' || tag === 'hr' || tag === 'img';
    return safeAttrs.length > 0
      ? `<${tag} ${safeAttrs.join(' ')}${selfClose ? ' /' : ''}>`
      : `<${tag}${selfClose ? ' /' : ''}>`;
  });

  return html;
}

export function htmlToPlainText(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function makeCanvasTextBlock(html = '') {
  return {
    id: `text-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    type: 'canvas-text',
    x: 0,
    y: 0,
    width: 1600,
    height: 800,
    zIndex: 10,
    content: html,
    style: { bold: false, italic: false },
  };
}

export function validateStrokes(strokes) {
  if (!Array.isArray(strokes)) {
    throw new ApiError(400, 'invalid_strokes', 'add_strokes must be an array of drawing paths.');
  }
  if (strokes.length > 500) {
    throw new ApiError(400, 'invalid_strokes', 'Too many strokes in one request (max 500).');
  }
  return strokes.map((s, idx) => {
    if (!s || typeof s !== 'object' || !Array.isArray(s.points) || s.points.length === 0) {
      throw new ApiError(400, 'invalid_strokes', `Stroke ${idx} must have a non-empty points array.`);
    }
    if (s.points.length > 5000) {
      throw new ApiError(400, 'invalid_strokes', `Stroke ${idx} exceeds 5000 points.`);
    }
    const points = s.points.map((pt, pIdx) => {
      if (!pt || typeof pt.x !== 'number' || typeof pt.y !== 'number' || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
        throw new ApiError(400, 'invalid_strokes', `Stroke ${idx} point ${pIdx} must have finite numeric x and y.`);
      }
      return { x: pt.x, y: pt.y };
    });
    const tool = s.tool === 'highlighter' ? 'highlighter' : 'pen';
    const color = typeof s.color === 'string' && s.color.trim() ? s.color.trim() : '#1E293B';
    const strokeWidth = typeof s.strokeWidth === 'number' && Number.isFinite(s.strokeWidth) && s.strokeWidth > 0 && s.strokeWidth <= 64
      ? s.strokeWidth
      : (tool === 'highlighter' ? 18 : 4);
    const id = typeof s.id === 'string' && s.id.trim()
      ? s.id.trim()
      : `path-${Date.now()}-${idx}-${crypto.randomBytes(2).toString('hex')}`;
    return { id, points, color, strokeWidth, tool };
  });
}

export function validateRawContentBlocks(content) {
  if (!Array.isArray(content)) {
    throw new ApiError(400, 'invalid_content', 'content must be an array of Nota blocks.');
  }
  if (content.length > 200) {
    throw new ApiError(400, 'invalid_content', 'content exceeds maximum of 200 blocks.');
  }
  const allowedTypes = new Set(['canvas-text', 'canvas-drawing', 'canvas-image', 'text', 'drawing', 'audio']);
  return content.map((block, idx) => {
    if (!block || typeof block !== 'object' || !allowedTypes.has(block.type)) {
      throw new ApiError(400, 'invalid_content', `Block ${idx} has an unsupported or missing type.`);
    }
    if (block.type === 'canvas-text' || block.type === 'text') {
      return {
        ...block,
        id: typeof block.id === 'string' && block.id ? block.id : `text-${Date.now()}-${idx}`,
        content: sanitizeHtml(typeof block.content === 'string' ? block.content : ''),
      };
    }
    if (block.type === 'canvas-drawing' || block.type === 'drawing') {
      return {
        ...block,
        id: typeof block.id === 'string' && block.id ? block.id : `drawing-${Date.now()}-${idx}`,
        paths: validateStrokes(Array.isArray(block.paths) ? block.paths : []),
      };
    }
    if (block.type === 'canvas-image') {
      const src = typeof block.src === 'string' ? block.src.trim() : '';
      if (!/^(https?:|data:image\/(png|jpeg|jpg|gif|webp);base64,)/i.test(src)) {
        throw new ApiError(400, 'invalid_content', `Block ${idx} (canvas-image) must have an https:// or data:image/*;base64 src.`);
      }
      return {
        ...block,
        id: typeof block.id === 'string' && block.id ? block.id : `image-${Date.now()}-${idx}`,
        src,
      };
    }
    if (block.type === 'audio') {
      const src = typeof block.src === 'string' ? block.src.trim() : '';
      if (!/^(https?:|data:audio\/[a-z0-9.+-]+;base64,)/i.test(src)) {
        throw new ApiError(400, 'invalid_content', `Block ${idx} (audio) must have an https:// or data:audio/*;base64 src.`);
      }
      return {
        ...block,
        id: typeof block.id === 'string' && block.id ? block.id : `audio-${Date.now()}-${idx}`,
        src,
      };
    }
    return block;
  });
}

export function applyTextUpdateToBlocks(existingBlocks, { mode, html }) {
  const blocks = Array.isArray(existingBlocks) ? existingBlocks.map(b => ({ ...b })) : [];
  const idx = blocks.findIndex(b => b && (b.type === 'canvas-text' || b.type === 'text'));
  if (idx === -1) {
    return [makeCanvasTextBlock(html), ...blocks];
  }
  const currentHtml = typeof blocks[idx].content === 'string' ? blocks[idx].content : '';
  const nextHtml = mode === 'append'
    ? (currentHtml ? `${currentHtml}${html}` : html)
    : html;
  blocks[idx] = { ...blocks[idx], content: nextHtml };
  return blocks;
}

export function appendStrokesToBlocks(existingBlocks, strokes) {
  const blocks = Array.isArray(existingBlocks) ? existingBlocks.map(b => ({ ...b })) : [];
  const idx = blocks.findIndex(b => b && (b.type === 'canvas-drawing' || b.type === 'drawing'));
  if (idx === -1) {
    blocks.push({
      id: `drawing-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      type: 'canvas-drawing',
      x: 0,
      y: 0,
      width: 1600,
      height: 2000,
      zIndex: 5,
      paths: strokes,
    });
  } else {
    const existingPaths = Array.isArray(blocks[idx].paths) ? blocks[idx].paths : [];
    blocks[idx] = { ...blocks[idx], paths: [...existingPaths, ...strokes] };
  }
  return blocks;
}

export function clearDrawingsFromBlocks(existingBlocks) {
  if (!Array.isArray(existingBlocks)) return [];
  return existingBlocks.filter(b => b && b.type !== 'canvas-drawing' && b.type !== 'drawing');
}

export function extractNotePlainText(note) {
  const blocks = Array.isArray(note?.content) ? note.content : [];
  const parts = blocks
    .filter(b => b && (b.type === 'canvas-text' || b.type === 'text'))
    .map(b => htmlToPlainText(b.content))
    .filter(Boolean);
  return parts.join('\n\n');
}

export function formatNoteResponse(note, folderNameById) {
  const blocks = Array.isArray(note.content) ? note.content : [];
  const firstTextBlock = blocks.find(b => b && (b.type === 'canvas-text' || b.type === 'text'));
  const strokeCount = blocks.reduce((acc, b) => {
    if (b && (b.type === 'canvas-drawing' || b.type === 'drawing') && Array.isArray(b.paths)) {
      return acc + b.paths.length;
    }
    return acc;
  }, 0);

  return {
    id: note.id,
    folder_id: note.folder_id,
    folder_name: folderNameById?.get(note.folder_id) ?? null,
    title: note.title,
    text: extractNotePlainText(note),
    html: typeof firstTextBlock?.content === 'string' ? firstTextBlock.content : '',
    content: blocks,
    has_drawings: strokeCount > 0,
    stroke_count: strokeCount,
    paper_style: note.paper_style,
    paper_color: note.paper_color,
    font_size: note.font_size,
    is_pinned: Boolean(note.is_pinned),
    created_at: note.created_at,
    updated_at: note.updated_at,
  };
}
