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
const VOID_TAGS = new Set(['br', 'hr', 'img']);
const DROP_CONTENT_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'noscript', 'template',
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

function isAsciiLetter(ch) {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(ch) {
  const code = ch.charCodeAt(0);
  return isAsciiLetter(ch) || (code >= 48 && code <= 57);
}

function isAttrNameChar(ch) {
  const code = ch.charCodeAt(0);
  return isTagNameChar(ch) || ch === '-' || ch === '_' || ch === ':' || ch === '.';
}

function isWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function sanitizeAttribute(name, rawVal) {
  if (!ALLOWED_HTML_ATTRS.has(name) || name.startsWith('on')) return null;
  const val = rawVal.trim();
  if (name === 'href') {
    if (!/^(https?:|mailto:|#)/i.test(val)) return null;
  } else if (name === 'src') {
    if (!/^(https?:|data:image\/(png|jpeg|jpg|gif|webp);base64,)/i.test(val)) return null;
  } else if (name === 'style') {
    if (/expression\s*\(|javascript:|vbscript:|url\s*\(|@import/i.test(val)) return null;
  }
  return `${name}="${escapeHtml(rawVal)}"`;
}

/**
 * Strict linear-time O(N) state-machine HTML sanitizer.
 * - Never backtracks (immune to ReDoS on malformed input).
 * - Emits only structural allowlisted tags and escaped text (cannot reconstruct
 *   active tags like `<scr<script>ipt>` across stripped fragments).
 */
export function sanitizeHtml(rawHtml) {
  if (typeof rawHtml !== 'string') {
    throw new ApiError(400, 'invalid_html', 'html must be a string.');
  }

  const len = rawHtml.length;
  const out = [];
  let i = 0;
  let skipUntilCloseTag = null;

  while (i < len) {
    const ch = rawHtml[i];
    if (ch !== '<') {
      const nextLt = rawHtml.indexOf('<', i);
      const end = nextLt === -1 ? len : nextLt;
      if (!skipUntilCloseTag) {
        out.push(rawHtml.slice(i, end).replace(/>/g, '&gt;'));
      }
      i = end;
      continue;
    }

    // HTML comments: <!-- ... -->
    if (rawHtml.startsWith('<!--', i)) {
      const closeIdx = rawHtml.indexOf('-->', i + 4);
      i = closeIdx === -1 ? len : closeIdx + 3;
      continue;
    }

    // Check closing or opening tag structure starting at i
    let j = i + 1;
    let isClosing = false;
    if (j < len && rawHtml[j] === '/') {
      isClosing = true;
      j += 1;
    }

    if (j >= len || !isAsciiLetter(rawHtml[j])) {
      if (!skipUntilCloseTag) out.push('&lt;');
      i += 1;
      continue;
    }

    const nameStart = j;
    while (j < len && isTagNameChar(rawHtml[j])) j += 1;
    const tag = rawHtml.slice(nameStart, j).toLowerCase();

    // Parse attributes linearly until '>' (or unclosed EOF / stray '<')
    const attrs = [];
    let aborted = false;
    while (j < len) {
      while (j < len && isWhitespace(rawHtml[j])) j += 1;
      if (j >= len) {
        aborted = true;
        break;
      }
      if (rawHtml[j] === '>') {
        j += 1;
        break;
      }
      if (rawHtml[j] === '/' && j + 1 < len && rawHtml[j + 1] === '>') {
        j += 2;
        break;
      }
      if (rawHtml[j] === '<') {
        aborted = true;
        break;
      }
      if (!isAttrNameChar(rawHtml[j])) {
        j += 1;
        continue;
      }

      const attrStart = j;
      while (j < len && isAttrNameChar(rawHtml[j])) j += 1;
      const attrName = rawHtml.slice(attrStart, j).toLowerCase();

      while (j < len && isWhitespace(rawHtml[j])) j += 1;
      let attrVal = '';
      if (j < len && rawHtml[j] === '=') {
        j += 1;
        while (j < len && isWhitespace(rawHtml[j])) j += 1;
        if (j < len && (rawHtml[j] === '"' || rawHtml[j] === "'")) {
          const quote = rawHtml[j];
          j += 1;
          const valStart = j;
          const closeQ = rawHtml.indexOf(quote, j);
          if (closeQ === -1) {
            aborted = true;
            break;
          }
          attrVal = rawHtml.slice(valStart, closeQ);
          j = closeQ + 1;
        } else {
          const valStart = j;
          while (j < len && !isWhitespace(rawHtml[j]) && rawHtml[j] !== '>' && rawHtml[j] !== '<') {
            j += 1;
          }
          attrVal = rawHtml.slice(valStart, j);
        }
      }

      if (!isClosing && !skipUntilCloseTag && ALLOWED_HTML_TAGS.has(tag)) {
        const sanitizedAttr = sanitizeAttribute(attrName, attrVal);
        if (sanitizedAttr) attrs.push(sanitizedAttr);
      }
    }

    if (aborted) {
      // Malformed / unclosed tag: emit literal escaped '<' and advance past only '<'
      // (or skip if inside dropped content tag).
      if (!skipUntilCloseTag) out.push('&lt;');
      i += 1;
      continue;
    }

    // Complete tag consumed [i..j)
    i = j;

    if (skipUntilCloseTag) {
      if (isClosing && tag === skipUntilCloseTag) {
        skipUntilCloseTag = null;
      }
      continue;
    }

    if (DROP_CONTENT_TAGS.has(tag)) {
      if (!isClosing) {
        skipUntilCloseTag = tag;
      }
      continue;
    }

    if (!ALLOWED_HTML_TAGS.has(tag)) {
      continue;
    }

    if (isClosing) {
      if (!VOID_TAGS.has(tag)) {
        out.push(`</${tag}>`);
      }
    } else if (VOID_TAGS.has(tag)) {
      out.push(attrs.length > 0 ? `<${tag} ${attrs.join(' ')} />` : `<${tag} />`);
    } else {
      out.push(attrs.length > 0 ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`);
    }
  }

  return out.join('');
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

function parseGeometry(block, idx, defaults) {
  const readNum = (field, fallback, { min = -100_000, max = 100_000 } = {}) => {
    const val = block[field];
    if (val === undefined) return fallback;
    if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
      throw new ApiError(400, 'invalid_content', `Block ${idx} has invalid numeric ${field}.`);
    }
    return val;
  };
  return {
    x: readNum('x', defaults.x),
    y: readNum('y', defaults.y),
    width: readNum('width', defaults.width, { min: 1, max: 50_000 }),
    height: readNum('height', defaults.height, { min: 1, max: 50_000 }),
    zIndex: readNum('zIndex', defaults.zIndex, { min: 0, max: 1000 }),
  };
}

function parseTextStyle(style, idx) {
  if (style === undefined) return { bold: false, italic: false };
  if (!style || typeof style !== 'object' || Array.isArray(style)) {
    throw new ApiError(400, 'invalid_content', `Block ${idx} style must be an object with boolean bold/italic.`);
  }
  const bold = style.bold === undefined ? false : style.bold;
  const italic = style.italic === undefined ? false : style.italic;
  if (typeof bold !== 'boolean' || typeof italic !== 'boolean') {
    throw new ApiError(400, 'invalid_content', `Block ${idx} style.bold and style.italic must be booleans.`);
  }
  return { bold, italic };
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
    const color = typeof s.color === 'string' && s.color.trim() ? s.color.trim().slice(0, 32) : '#1E293B';
    const strokeWidth = typeof s.strokeWidth === 'number' && Number.isFinite(s.strokeWidth) && s.strokeWidth > 0 && s.strokeWidth <= 64
      ? s.strokeWidth
      : (tool === 'highlighter' ? 18 : 4);
    const id = typeof s.id === 'string' && s.id.trim()
      ? s.id.trim().slice(0, 128)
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

  return content.map((block, idx) => {
    if (!block || typeof block !== 'object' || Array.isArray(block) || typeof block.type !== 'string') {
      throw new ApiError(400, 'invalid_content', `Block ${idx} has an unsupported or missing type.`);
    }
    const id = typeof block.id === 'string' && block.id.trim()
      ? block.id.trim().slice(0, 128)
      : `${block.type}-${Date.now()}-${idx}`;

    if (block.type === 'canvas-text') {
      if (block.content !== undefined && typeof block.content !== 'string') {
        throw new ApiError(400, 'invalid_content', `Block ${idx} (canvas-text) content must be a string.`);
      }
      return {
        id,
        type: 'canvas-text',
        ...parseGeometry(block, idx, { x: 0, y: 0, width: 1600, height: 800, zIndex: 10 }),
        content: sanitizeHtml(block.content || ''),
        style: parseTextStyle(block.style, idx),
      };
    }

    if (block.type === 'text') {
      if (block.content !== undefined && typeof block.content !== 'string') {
        throw new ApiError(400, 'invalid_content', `Block ${idx} (text) content must be a string.`);
      }
      return {
        id,
        type: 'text',
        content: sanitizeHtml(block.content || ''),
        style: parseTextStyle(block.style, idx),
      };
    }

    if (block.type === 'canvas-drawing') {
      return {
        id,
        type: 'canvas-drawing',
        ...parseGeometry(block, idx, { x: 0, y: 0, width: 1600, height: 2000, zIndex: 5 }),
        paths: validateStrokes(Array.isArray(block.paths) ? block.paths : []),
      };
    }

    if (block.type === 'drawing') {
      const width = block.width === undefined ? 1600 : block.width;
      const height = block.height === undefined ? 2000 : block.height;
      if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
        throw new ApiError(400, 'invalid_content', `Block ${idx} (drawing) width and height must be positive numbers.`);
      }
      return {
        id,
        type: 'drawing',
        width,
        height,
        paths: validateStrokes(Array.isArray(block.paths) ? block.paths : []),
      };
    }

    if (block.type === 'canvas-image') {
      const src = typeof block.src === 'string' ? block.src.trim() : '';
      if (!/^(https?:|data:image\/(png|jpeg|jpg|gif|webp);base64,)/i.test(src)) {
        throw new ApiError(400, 'invalid_content', `Block ${idx} (canvas-image) must have an https:// or data:image/*;base64 src.`);
      }
      if (block.alt !== undefined && typeof block.alt !== 'string') {
        throw new ApiError(400, 'invalid_content', `Block ${idx} (canvas-image) alt must be a string.`);
      }
      return {
        id,
        type: 'canvas-image',
        ...parseGeometry(block, idx, { x: 0, y: 0, width: 600, height: 400, zIndex: 8 }),
        src,
        ...(block.alt !== undefined ? { alt: block.alt.slice(0, 500) } : {}),
      };
    }

    if (block.type === 'audio') {
      const src = typeof block.src === 'string' ? block.src.trim() : '';
      if (!/^(https?:|data:audio\/[a-z0-9.+-]+;base64,)/i.test(src)) {
        throw new ApiError(400, 'invalid_content', `Block ${idx} (audio) must have an https:// or data:audio/*;base64 src.`);
      }
      return { id, type: 'audio', src };
    }

    throw new ApiError(400, 'invalid_content', `Block ${idx} has unsupported type "${block.type}".`);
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
