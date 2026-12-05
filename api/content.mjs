import crypto from 'node:crypto';
import { ApiError } from './errors.mjs';
import { markdownToHtml, looksLikeMarkdown } from './markdown.mjs';

export { markdownToHtml, looksLikeMarkdown };

export const PAPER_STYLES = new Set(['blank', 'wide', 'college', 'grid', 'dotted']);
export const PAPER_COLORS = new Set(['white', 'yellow']);
export const FONT_SIZES = new Set(['small', 'medium', 'large']);

const ALLOWED_HTML_TAGS = new Set([
  'b', 'i', 'u', 's', 'del', 'em', 'strong', 'span', 'br', 'p', 'div',
  'ul', 'ol', 'li', 'img', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'pre', 'code', 'hr', 'sub', 'sup',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
]);
const VOID_TAGS = new Set(['br', 'hr', 'img', 'col']);
// Only non-void elements whose inner text should be dropped until their closing tag.
// Void elements like <embed> are excluded here (and excluded from ALLOWED_HTML_TAGS) so they are dropped safely as a single tag.
const DROP_CONTENT_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'svg', 'math', 'noscript', 'template',
]);
const ALLOWED_HTML_ATTRS = new Set([
  'style', 'class', 'href', 'src', 'alt', 'target', 'rel', 'data-checked',
  'colspan', 'rowspan', 'scope', 'align', 'span', 'start',
]);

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

export function markdownToRichHtml(markdown, fieldName = 'markdown') {
  if (typeof markdown !== 'string') {
    throw new ApiError(400, `invalid_${fieldName}`, `${fieldName} must be a string.`);
  }
  if (markdown.trim() === '') return '';
  return sanitizeHtml(markdownToHtml(markdown));
}

export function textToRichHtml(text, fieldName = 'text') {
  if (typeof text !== 'string') {
    throw new ApiError(400, `invalid_${fieldName}`, `${fieldName} must be a string.`);
  }
  if (looksLikeMarkdown(text)) {
    return sanitizeHtml(markdownToHtml(text));
  }
  return textToHtml(text);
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

// Exact WHATWG HTML5 named character references for punctuation/URL/common attribute entities
const HTML_NAMED_ENTITIES = {
  amp: '&',
  AMP: '&',
  lt: '<',
  LT: '<',
  gt: '>',
  GT: '>',
  quot: '"',
  QUOT: '"',
  apos: "'",
  nbsp: '\u00a0',
  Tab: '\t',
  NewLine: '\n',
  excl: '!',
  num: '#',
  dollar: '$',
  percnt: '%',
  lpar: '(',
  rpar: ')',
  ast: '*',
  plus: '+',
  comma: ',',
  period: '.',
  sol: '/',
  colon: ':',
  semi: ';',
  equals: '=',
  quest: '?',
  commat: '@',
  lsqb: '[',
  bsol: '\\',
  rsqb: ']',
  Hat: '^',
  lowbar: '_',
  grave: '`',
  lcub: '{',
  verbar: '|',
  rcub: '}',
  tilde: '\u02dc',
  dash: '\u2010',
  hyphen: '\u2010',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  copy: '\u00a9',
  COPY: '\u00a9',
  reg: '\u00ae',
  REG: '\u00ae',
  trade: '\u2122',
  TRADE: '\u2122',
};

function decodeHtmlEntities(str) {
  return String(str).replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,15}));/g, (match, dec, hex, named) => {
    if (dec !== undefined) {
      const cp = Number(dec);
      if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return match;
    }
    if (hex !== undefined) {
      const cp = parseInt(hex, 16);
      if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return match;
    }
    return Object.prototype.hasOwnProperty.call(HTML_NAMED_ENTITIES, named)
      ? HTML_NAMED_ENTITIES[named]
      : match;
  });
}

function sanitizeAttribute(name, rawVal) {
  if (!ALLOWED_HTML_ATTRS.has(name) || name.startsWith('on')) return null;
  const decoded = decodeHtmlEntities(rawVal);
  const val = decoded.trim();
  if (name === 'href') {
    if (/[\u0000-\u001f\u007f]/.test(val) || !/^(https?:|mailto:|#)/i.test(val)) return null;
  } else if (name === 'src') {
    if (/[\u0000-\u001f\u007f]/.test(val) || !/^(https?:|data:image\/(png|jpeg|jpg|gif|webp);base64,)/i.test(val)) return null;
  } else if (name === 'style') {
    if (/expression\s*\(|javascript:|vbscript:|url\s*\(|@import/i.test(val)) return null;
  } else if (name === 'colspan' || name === 'rowspan' || name === 'span') {
    if (!/^[1-9]\d{0,2}$/.test(val) || Number(val) > 100) return null;
    return `${name}="${val}"`;
  } else if (name === 'start') {
    if (!/^-?\d{1,9}$/.test(val)) return null;
    return `${name}="${val}"`;
  } else if (name === 'scope') {
    if (!/^(col|row|colgroup|rowgroup)$/i.test(val)) return null;
    return `${name}="${val.toLowerCase()}"`;
  } else if (name === 'align') {
    if (!/^(left|center|right|justify)$/i.test(val)) return null;
    return `${name}="${val.toLowerCase()}"`;
  } else if (name === 'target') {
    if (!/^(_blank|_self)$/i.test(val)) return null;
    return `${name}="${val.toLowerCase()}"`;
  }
  return `${name}="${escapeHtml(decoded)}"`;
}

/**
 * Strict linear-time O(N) state-machine HTML sanitizer.
 * - Tracks last-seen positions for missing quotes so repeated malformed tags never rescan the suffix (strict O(N)).
 * - Drops void disallowed elements (such as <embed>) cleanly without eating subsequent paragraphs.
 * - Cannot reconstruct active markup across stripped tags.
 */
export function sanitizeHtml(rawHtml) {
  if (typeof rawHtml !== 'string') {
    throw new ApiError(400, 'invalid_html', 'html must be a string.');
  }

  const len = rawHtml.length;
  const out = [];
  let i = 0;
  let skipUntilCloseTag = null;
  let noDoubleQuoteFrom = Infinity;
  let noSingleQuoteFrom = Infinity;
  let noCommentCloseFrom = Infinity;

  while (i < len) {
    // Inside raw-text dropped blocks (<script>, <style>, etc.), scan linearly for the literal
    // closing tag `</tag>` without parsing script/CSS quotes as HTML attributes.
    if (skipUntilCloseTag) {
      const closeNeedle = `</${skipUntilCloseTag}`;
      const lowerRest = rawHtml.slice(i).toLowerCase();
      let searchPos = 0;
      let matchedEnd = -1;
      while (searchPos < lowerRest.length) {
        const hit = lowerRest.indexOf(closeNeedle, searchPos);
        if (hit === -1) break;
        let k = hit + closeNeedle.length;
        while (k < lowerRest.length && isWhitespace(lowerRest[k])) k += 1;
        if (k < lowerRest.length && lowerRest[k] === '>') {
          matchedEnd = i + k + 1;
          break;
        }
        searchPos = hit + closeNeedle.length;
      }
      if (matchedEnd === -1) {
        i = len;
      } else {
        i = matchedEnd;
        skipUntilCloseTag = null;
      }
      continue;
    }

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
      if (i + 4 >= noCommentCloseFrom) {
        i = len;
        continue;
      }
      const closeIdx = rawHtml.indexOf('-->', i + 4);
      if (closeIdx === -1) {
        noCommentCloseFrom = i + 4;
        i = len;
      } else {
        i = closeIdx + 3;
      }
      continue;
    }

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

    const attrs = [];
    const seenAttrNames = new Set();
    let hasBlankTarget = false;
    let relAttrIdx = -1;
    let aborted = false;
    let unclosedEof = false;

    while (j < len) {
      while (j < len && isWhitespace(rawHtml[j])) j += 1;
      if (j >= len) {
        aborted = true;
        unclosedEof = true;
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
          const noMoreFrom = quote === '"' ? noDoubleQuoteFrom : noSingleQuoteFrom;
          let closeQ = -1;
          if (j < noMoreFrom) {
            closeQ = rawHtml.indexOf(quote, j);
            if (closeQ === -1) {
              if (quote === '"') noDoubleQuoteFrom = j;
              else noSingleQuoteFrom = j;
            }
          }
          if (closeQ === -1) {
            aborted = true;
            unclosedEof = true;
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

      if (!isClosing && !skipUntilCloseTag && ALLOWED_HTML_TAGS.has(tag) && !seenAttrNames.has(attrName)) {
        const sanitizedAttr = sanitizeAttribute(attrName, attrVal);
        if (sanitizedAttr) {
          seenAttrNames.add(attrName);
          if (attrName === 'target' && attrVal.trim().toLowerCase() === '_blank') {
            hasBlankTarget = true;
          } else if (attrName === 'rel') {
            relAttrIdx = attrs.length;
          }
          attrs.push(sanitizedAttr);
        }
      }
    }

    if (aborted) {
      if (!skipUntilCloseTag) {
        if (unclosedEof) {
          // Unclosed tag/quote runs to EOF: escape the remainder in one O(N) slice so we never rescan it.
          out.push(escapeHtml(rawHtml.slice(i)));
          i = len;
        } else {
          // Stray '<' before '>': escape this fragment up to the next '<' in one O(1) advance.
          out.push(escapeHtml(rawHtml.slice(i, j)));
          i = j;
        }
      } else {
        i = unclosedEof ? len : j;
      }
      continue;
    }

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

    // Drop empty <img> tags whose src was missing or rejected so broken images / false Photo badges never persist
    if (!isClosing && tag === 'img' && !seenAttrNames.has('src')) {
      continue;
    }

    if (!isClosing && tag === 'a' && hasBlankTarget) {
      if (relAttrIdx === -1) {
        attrs.push('rel="noopener noreferrer"');
      } else {
        const existingRel = attrs[relAttrIdx].slice(5, -1);
        const tokens = new Set(existingRel.toLowerCase().split(/\s+/).filter(Boolean));
        if (!tokens.has('noopener') || !tokens.has('noreferrer')) {
          tokens.add('noopener');
          tokens.add('noreferrer');
          attrs[relAttrIdx] = `rel="${escapeHtml(Array.from(tokens).join(' '))}"`;
        }
      }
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

/**
 * Convert Nota HTML (both API-generated `<p>/<br>` and browser contentEditable
 * `Line 1<div>Line 2</div><div><br></div><div>Line 3</div>`) into faithful plain text
 * preserving single line breaks and blank-line paragraph breaks for lossless round-tripping.
 */
export function htmlToPlainText(html) {
  if (!html || typeof html !== 'string') return '';
  let text = html;

  // 1. Blank lines inserted by contentEditable (`<div><br></div>`, `<p><br></p>`)
  text = text.replace(/<(div|p)\b[^>]*>\s*<br\s*\/?>\s*<\/\1>/gi, '\u0000PARA\u0000');

  // 2. Table cells and rows so tables extract into readable plain text (`A | B\nC | D`)
  text = text.replace(/<\/t[hd]>\s*<t[hd]\b[^>]*>/gi, ' | ');
  text = text.replace(/<\/tr>\s*<\/?(?:thead|tbody|tfoot)\b[^>]*>\s*(?:<(?:thead|tbody|tfoot)\b[^>]*>\s*)?<tr\b[^>]*>/gi, '\n');
  text = text.replace(/<\/tr>\s*<tr\b[^>]*>/gi, '\n');
  text = text.replace(/<\/tr>/gi, '\n');
  text = text.replace(/<\/?(?:table|caption)\b[^>]*>/gi, '\n\n');
  text = text.replace(/<\/?(?:thead|tbody|tfoot|tr|colgroup|col)\b[^>]*>/gi, '');

  // 3. Adjacent closing+opening div/li/h1-6/blockquote/pre = single newline (NOT paragraph gap!)
  text = text.replace(/<\/(div|li|h[1-6]|blockquote|pre)>\s*<(div|li|h[1-6]|blockquote|pre)\b[^>]*>/gi, '\n');

  // 4. Paragraph boundaries = double newline
  text = text.replace(/<\/p>\s*<p\b[^>]*>/gi, '\n\n');
  text = text.replace(/<p\b[^>]*>/gi, '\n\n');
  text = text.replace(/<\/p>/gi, '\n\n');

  // 5. Opening or closing line-level block next to inline text (`Buy milk<div>Call Sam</div>`) = single newline
  text = text.replace(/<(div|li|h[1-6]|blockquote|pre)\b[^>]*>/gi, '\n');
  text = text.replace(/<\/(div|li|h[1-6]|blockquote|pre)>/gi, '\n');
  text = text.replace(/<hr\s*\/?>/gi, '\n\n');
  text = text.replace(/<br\s*\/?>/gi, '\n');

  // 6. Restore blank-line placeholders
  text = text.replace(/\u0000PARA\u0000/g, '\n\n');

  // 7. Strip remaining inline tags & decode entities
  text = text
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

  return text
    .replace(/\r\n?/g, '\n')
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

/**
 * Normalize any legacy DB blocks (`text` / `drawing`) to canvas blocks before applying API mutations
 * so mixed legacy+canvas notes never hide content in the browser editor.
 */
export function normalizeExistingBlocks(existingBlocks) {
  if (!Array.isArray(existingBlocks)) return [];
  let nextTextY = 0;
  return existingBlocks.map((b, idx) => {
    if (!b || typeof b !== 'object') return b;
    if (b.type === 'text') {
      const y = nextTextY;
      nextTextY += 800;
      return {
        id: b.id || `text-${Date.now()}-${idx}`,
        type: 'canvas-text',
        x: 0,
        y,
        width: 1600,
        height: 800,
        zIndex: 10,
        content: typeof b.content === 'string' ? b.content : '',
        style: b.style && typeof b.style === 'object'
          ? { bold: Boolean(b.style.bold), italic: Boolean(b.style.italic) }
          : { bold: false, italic: false },
      };
    }
    if (b.type === 'drawing') {
      return {
        id: b.id || `drawing-${Date.now()}-${idx}`,
        type: 'canvas-drawing',
        x: 0,
        y: 0,
        width: typeof b.width === 'number' && b.width > 0 ? b.width : 1600,
        height: typeof b.height === 'number' && b.height > 0 ? b.height : 2000,
        zIndex: 5,
        paths: Array.isArray(b.paths) ? b.paths : [],
      };
    }
    return { ...b };
  });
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

/**
 * Strictly accepts documented Nota canvas block types only (`canvas-text`, `canvas-drawing`,
 * `canvas-image`, `audio`). Rejects legacy `text`/`drawing` types so agents cannot create
 * mixed-format notes that hide content in the browser editor.
 */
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

    if (block.type === 'canvas-drawing') {
      return {
        id,
        type: 'canvas-drawing',
        ...parseGeometry(block, idx, { x: 0, y: 0, width: 1600, height: 2000, zIndex: 5 }),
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

    throw new ApiError(
      400,
      'invalid_content',
      `Block ${idx} has unsupported type "${block.type}". Use "canvas-text", "canvas-drawing", "canvas-image", or "audio".`
    );
  });
}

export function applyTextUpdateToBlocks(existingBlocks, { mode, html }) {
  const blocks = normalizeExistingBlocks(existingBlocks);
  const idx = blocks.findIndex(b => b && b.type === 'canvas-text');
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
  const blocks = normalizeExistingBlocks(existingBlocks);
  const idx = blocks.findIndex(b => b && b.type === 'canvas-drawing');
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
  return normalizeExistingBlocks(existingBlocks).filter(b => b && b.type !== 'canvas-drawing');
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
