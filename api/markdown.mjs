const MAX_NEST_DEPTH = 12;
const MAX_TABLE_COLS = 64;
const MAX_TABLE_ROWS = 500;
const MAX_TABLE_CELLS = 10_000;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isWordChar(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code > 127
  );
}

function isDigit(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isSpaceChar(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isSafeLinkUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  return /^(https?:\/\/|mailto:|#)/i.test(trimmed);
}

function isSafeImageUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  return /^(https?:\/\/|data:image\/(png|jpeg|jpg|gif|webp);base64,)/i.test(trimmed);
}

function visualIndent(ws) {
  let count = 0;
  for (let i = 0; i < ws.length; i += 1) {
    count += ws[i] === '\t' ? 2 : 1;
  }
  return count;
}

/**
 * Precompute all backtick runs in `src` in a single O(N) pass, grouped by run length,
 * so closing-tick lookups run in O(1) amortized time even for pathological distinct lengths.
 */
function createBacktickMatcher(src) {
  let runsByLen = null;
  let cursorByLen = null;

  const init = () => {
    runsByLen = new Map();
    cursorByLen = new Map();
    const len = src.length;
    let i = 0;
    while (i < len) {
      if (src[i] === '`') {
        let run = 1;
        while (i + run < len && src[i + run] === '`') run += 1;
        let list = runsByLen.get(run);
        if (!list) {
          list = [];
          runsByLen.set(run, list);
          cursorByLen.set(run, 0);
        }
        list.push(i);
        i += run;
      } else {
        i += 1;
      }
    }
  };

  return (fromIdx, tickCount) => {
    if (!runsByLen) init();
    const list = runsByLen.get(tickCount);
    if (!list || list.length === 0) return -1;
    let lo = cursorByLen.get(tickCount) || 0;
    if (lo > 0 && list[lo - 1] >= fromIdx) {
      // Binary search if caller jumped backwards (e.g. recursive parse on same string)
      let left = 0;
      let right = list.length;
      while (left < right) {
        const mid = (left + right) >> 1;
        if (list[mid] < fromIdx) left = mid + 1;
        else right = mid;
      }
      return left < list.length ? list[left] : -1;
    }
    while (lo < list.length && list[lo] < fromIdx) lo += 1;
    cursorByLen.set(tickCount, lo);
    return lo < list.length ? list[lo] : -1;
  };
}

/**
 * Split a GFM pipe-table row into trimmed cells while respecting backslash-escaped pipes (`\|`,
 * even inside code spans per GFM), backslash parity (`\\|`), escaped backticks, and matched
 * inline code spans. Enforces `maxCells` during tokenization to bound memory/work.
 */
function splitTableRow(rawLine, maxCells = Infinity, truncate = false) {
  let line = rawLine.trim();
  if (line.startsWith('|')) {
    line = line.slice(1);
  }
  // Strip trailing unescaped pipe
  if (line.endsWith('|')) {
    let backslashes = 0;
    for (let k = line.length - 2; k >= 0 && line[k] === '\\'; k -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) {
      line = line.slice(0, -1);
    }
  }

  const cells = [];
  let current = '';
  let inCodeTicks = 0;
  const findCloseTicks = line.includes('`') ? createBacktickMatcher(line) : null;
  let i = 0;

  while (i < line.length) {
    const ch = line[i];

    // Backslash escape handling with parity: `\|` becomes literal `|` even inside code spans;
    // outside code spans `\` before `` ` `` keeps the backtick literal.
    if (ch === '\\') {
      let run = 1;
      while (i + run < line.length && line[i + run] === '\\') run += 1;
      const after = i + run < line.length ? line[i + run] : '';
      if (after === '|' && run % 2 === 1) {
        current += '\\'.repeat(run - 1) + '|';
        i += run + 1;
        continue;
      }
      if (inCodeTicks === 0 && after === '`' && run % 2 === 1) {
        current += line.slice(i, i + run + 1);
        i += run + 1;
        continue;
      }
      current += line.slice(i, i + run);
      i += run;
      continue;
    }

    if (ch === '`') {
      let tickRun = 1;
      while (i + tickRun < line.length && line[i + tickRun] === '`') tickRun += 1;
      if (inCodeTicks === 0) {
        if (findCloseTicks && findCloseTicks(i + tickRun, tickRun) !== -1) {
          inCodeTicks = tickRun;
        }
      } else if (tickRun === inCodeTicks) {
        inCodeTicks = 0;
      }
      current += line.slice(i, i + tickRun);
      i += tickRun;
      continue;
    }

    if (ch === '|' && inCodeTicks === 0) {
      cells.push(current.trim());
      if (truncate && cells.length >= maxCells) return cells;
      if (!truncate && cells.length > maxCells) return null;
      current = '';
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  cells.push(current.trim());
  if (!truncate && cells.length > maxCells) return null;
  return cells;
}

/**
 * Parse a GFM table delimiter row (`| --- | :---: | ---: |`) against a candidate header row.
 * Returns `{ headers, alignments }` or `null` if not a valid table or exceeds column cap.
 */
function parseTableHeader(headerLine, delimiterLine) {
  if (!headerLine || !delimiterLine) return null;
  if (!headerLine.includes('|') || !delimiterLine.includes('-')) return null;

  const trimmedDelim = delimiterLine.trim();
  if (!trimmedDelim.includes('|') && !/^:?-{3,}:?$/.test(trimmedDelim)) return null;

  const headers = splitTableRow(headerLine, MAX_TABLE_COLS);
  if (!headers || headers.length === 0) return null;
  const delims = splitTableRow(delimiterLine, MAX_TABLE_COLS);
  if (!delims || headers.length !== delims.length) return null;

  // Single-column tables must have outer pipes AND at least 3 dashes to avoid colliding with lists/hrs
  if (headers.length === 1) {
    if (!headerLine.trim().startsWith('|') || !trimmedDelim.startsWith('|')) return null;
    if (!/^:?-{3,}:?$/.test(delims[0])) return null;
  }

  const alignments = [];
  for (const d of delims) {
    if (!/^:?-+:?$/.test(d)) return null;
    const left = d.startsWith(':');
    const right = d.endsWith(':');
    if (left && right) alignments.push('center');
    else if (right) alignments.push('right');
    else if (left) alignments.push('left');
    else alignments.push(null);
  }
  return { headers, alignments };
}

function isHorizontalRule(line) {
  return /^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
}

function matchFenceOpen(line) {
  const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*).*$/);
  if (!m) return null;
  // Backtick info strings cannot contain backticks per CommonMark
  if (m[1][0] === '`' && line.slice(line.indexOf(m[1]) + m[1].length).includes('`')) return null;
  return { markerChar: m[1][0], markerLen: m[1].length, lang: m[2] || '' };
}

function isFenceClose(line, markerChar, markerLen) {
  const trimmed = line.trim();
  if (trimmed.length < markerLen) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== markerChar) return false;
  }
  return true;
}

function matchHeading(line) {
  const m = line.match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/);
  if (!m) return null;
  const level = m[1].length;
  let content = (m[2] || '').trim();
  // Strip optional closing ATX hashes (`## Title ##`)
  content = content.replace(/[ \t]+#+[ \t]*$/, '').trim();
  return { level, content };
}

function matchBlockquote(line) {
  const m = line.match(/^[ \t]{0,3}>[ \t]?(.*)$/);
  return m ? m[1] : null;
}

function matchListItem(line) {
  const ul = line.match(/^([ \t]*)([-*+])[ \t]+(.*)$/);
  if (ul) {
    return {
      kind: 'ul',
      indent: visualIndent(ul[1]),
      start: 1,
      content: ul[3],
    };
  }
  const ol = line.match(/^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)$/);
  if (ol) {
    return {
      kind: 'ol',
      indent: visualIndent(ol[1]),
      start: Number(ol[2]),
      content: ol[4],
    };
  }
  return null;
}

function startsBlockAt(lines, idx) {
  const line = lines[idx];
  if (!line || !line.trim()) return false;
  if (matchFenceOpen(line)) return true;
  if (matchHeading(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (matchBlockquote(line) !== null) return true;
  if (matchListItem(line)) return true;
  if (idx + 1 < lines.length && parseTableHeader(line, lines[idx + 1])) return true;
  return false;
}

/**
 * Parse link/image destination `(url "optional title")` starting at `(` index.
 * Supports balanced nested parentheses inside URLs (e.g., Wikipedia links) and `<url>` syntax.
 */
function parseLinkDestination(src, openParenIdx) {
  const len = src.length;
  let i = openParenIdx + 1;
  while (i < len && isSpaceChar(src[i])) i += 1;
  if (i >= len) return null;

  let url = '';
  if (src[i] === '<') {
    const closeAngle = src.indexOf('>', i + 1);
    if (closeAngle === -1 || src.slice(i + 1, closeAngle).includes('\n')) return null;
    url = src.slice(i + 1, closeAngle);
    i = closeAngle + 1;
  } else {
    const start = i;
    let parenDepth = 0;
    while (i < len) {
      const ch = src[i];
      if (ch === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === '(') {
        parenDepth += 1;
        i += 1;
        continue;
      }
      if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth -= 1;
        i += 1;
        continue;
      }
      if (isSpaceChar(ch)) break;
      i += 1;
    }
    url = src.slice(start, i).replace(/\\([()\\])/g, '$1');
  }

  while (i < len && isSpaceChar(src[i])) i += 1;

  // Optional quoted title `"title"` or `'title'`
  if (i < len && (src[i] === '"' || src[i] === "'")) {
    const quote = src[i];
    i += 1;
    while (i < len) {
      if (src[i] === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (src[i] === quote) {
        i += 1;
        break;
      }
      i += 1;
    }
    while (i < len && isSpaceChar(src[i])) i += 1;
  }

  if (i >= len || src[i] !== ')') return null;
  return { url: url.trim(), endIdx: i + 1 };
}

/**
 * Precompute matching `[` -> `]` pairs in a single linear O(N) stack pass,
 * honoring escapes and matched inline code spans so nested brackets never rescan.
 */
function buildBracketPairMap(src, findClosingTicksFn) {
  const map = new Map();
  const stack = [];
  const len = src.length;
  let i = 0;
  while (i < len) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (i + ticks < len && src[i + ticks] === '`') ticks += 1;
      const close = findClosingTicksFn(i + ticks, ticks);
      if (close !== -1) {
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (ch === '[') {
      stack.push(i);
    } else if (ch === ']' && stack.length > 0) {
      map.set(stack.pop(), i);
    }
    i += 1;
  }
  return map;
}

/**
 * Linear-time inline markdown parser.
 * Tracks failed delimiter lookups and precomputes bracket pairs in one pass so unmatched
 * or deeply nested markers never degrade to O(N^2).
 */
function parseInline(src, depth = 0, insideLink = false) {
  if (!src) return '';
  if (depth >= MAX_NEST_DEPTH) return escapeHtml(src);

  const len = src.length;
  const out = [];
  const noCloserFrom = {
    tripleStar: Infinity,
    tripleUnder: Infinity,
    doubleStar: Infinity,
    doubleUnder: Infinity,
    singleStar: Infinity,
    singleUnder: Infinity,
    tilde: Infinity,
    angle: Infinity,
  };
  const findClosingTicksCached = src.includes('`') ? createBacktickMatcher(src) : () => -1;
  let i = 0;

  const bracketPairs = src.includes('[') ? buildBracketPairMap(src, findClosingTicksCached) : null;

  const findDelimCloser = (delim, startIdx, requireWordBoundary, missKey) => {
    if (startIdx >= noCloserFrom[missKey]) return -1;
    const dLen = delim.length;
    const dChar = delim[0];
    let nestedMarkers = 0;
    let pos = startIdx;
    while (pos < len) {
      const chAt = src[pos];
      if (chAt === '\\' && pos + 1 < len) {
        pos += 2;
        continue;
      }
      // Never match a closing emphasis delimiter inside an inline code span
      if (chAt === '`') {
        let ticks = 1;
        while (pos + ticks < len && src[pos + ticks] === '`') ticks += 1;
        const closeTicks = findClosingTicksCached(pos + ticks, ticks);
        pos = closeTicks !== -1 ? closeTicks + ticks : pos + ticks;
        continue;
      }
      if (chAt === dChar) {
        let runLen = 1;
        while (pos + runLen < len && src[pos + runLen] === dChar) runLen += 1;

        const runPrevChar = pos > 0 ? src[pos - 1] : '';
        const runNextChar = pos + runLen < len ? src[pos + runLen] : '';
        const canOpenRun = !isSpaceChar(runNextChar) && runNextChar !== '';
        const canCloseRun = pos > startIdx && !isSpaceChar(runPrevChar);

        // Track nested `***` runs (and any shorter closing runs that consume them)
        // so `*outer ***important** details* tail*` and `*outer ***inner*** tail*` close accurately.
        if (dLen < 3 && runLen === 3 && !canCloseRun && canOpenRun) {
          nestedMarkers += 3;
          pos += runLen;
          continue;
        }
        if (dLen < 3 && nestedMarkers > 0 && canCloseRun && runLen <= 3) {
          nestedMarkers = Math.max(0, nestedMarkers - runLen);
          pos += runLen;
          continue;
        }

        // Single `*`/`_` must never close on a double `**`/`__` run (`*italic **bold** text*`)
        if (dLen === 1 && runLen === 2) {
          pos += runLen;
          continue;
        }
        // Only match exact runs or a trailing 3-char run closing nested bold+italic (`**a *b***` / `*a **b***`)
        if (runLen !== dLen && !(runLen === 3 && (dLen === 1 || dLen === 2))) {
          pos += runLen;
          continue;
        }

        if (runLen === 3 && dLen < 3 && !canCloseRun) {
          pos += runLen;
          continue;
        }

        const candidate = runLen === 3 && dLen < 3 ? pos + (3 - dLen) : pos;
        const prevChar = candidate > 0 ? src[candidate - 1] : '';
        const nextChar = candidate + dLen < len ? src[candidate + dLen] : '';
        const validEdge =
          candidate > startIdx &&
          !isSpaceChar(runPrevChar) &&
          (runLen === 3 && dLen < 3 ? true : prevChar !== dChar);

        if (validEdge) {
          const isNumericMultiply = dLen === 1 && dChar === '*' && isDigit(prevChar) && isDigit(nextChar);
          if (!isNumericMultiply && (!requireWordBoundary || !isWordChar(nextChar))) {
            return candidate;
          }
        }
        pos += runLen;
        continue;
      }
      pos += 1;
    }
    noCloserFrom[missKey] = startIdx;
    return -1;
  };

  while (i < len) {
    const ch = src[i];

    // 1. Backslash escapes for ASCII punctuation
    if (ch === '\\' && i + 1 < len && /[\\`*_{}[\]()#+\-.!|~<>]/.test(src[i + 1])) {
      out.push(escapeHtml(src[i + 1]));
      i += 2;
      continue;
    }

    // 2. Inline code spans (`code` or ``code with ` ``)
    if (ch === '`') {
      let tickCount = 1;
      while (i + tickCount < len && src[i + tickCount] === '`') tickCount += 1;
      const closeIdx = findClosingTicksCached(i + tickCount, tickCount);
      if (closeIdx !== -1) {
        let codeText = src.slice(i + tickCount, closeIdx);
        if (codeText.length >= 2 && codeText.startsWith(' ') && codeText.endsWith(' ') && codeText.trim().length > 0) {
          codeText = codeText.slice(1, -1);
        }
        out.push(`<code>${escapeHtml(codeText)}</code>`);
        i = closeIdx + tickCount;
        continue;
      }
      out.push(escapeHtml(src.slice(i, i + tickCount)));
      i += tickCount;
      continue;
    }

    // 3. Explicit `<br>` / `<br/>` / `<br />` and autolinks `<https://...>` / `<mailto:...>`
    if (ch === '<') {
      const brMatch = src.slice(i, i + 8).match(/^<br\s*\/?>/i);
      if (brMatch) {
        out.push('<br />');
        i += brMatch[0].length;
        continue;
      }
      if (!insideLink && i < noCloserFrom.angle) {
        const closeAngle = src.indexOf('>', i + 1);
        if (closeAngle === -1) {
          noCloserFrom.angle = i;
        } else {
          const inner = src.slice(i + 1, closeAngle);
          if (!/\s/.test(inner) && /^(https?:\/\/|mailto:)/i.test(inner) && isSafeLinkUrl(inner)) {
            const label = inner.replace(/^mailto:/i, '');
            out.push(`<a href="${escapeHtml(inner)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`);
            i = closeAngle + 1;
            continue;
          }
        }
      }
      out.push('&lt;');
      i += 1;
      continue;
    }

    // 4. Images `![alt](url)`
    if (ch === '!' && i + 1 < len && src[i + 1] === '[' && bracketPairs) {
      const closeBracket = bracketPairs.get(i + 1);
      if (closeBracket !== undefined && closeBracket + 1 < len && src[closeBracket + 1] === '(') {
        const dest = parseLinkDestination(src, closeBracket + 1);
        if (dest) {
          const alt = src.slice(i + 2, closeBracket);
          if (isSafeImageUrl(dest.url)) {
            out.push(`<img src="${escapeHtml(dest.url)}" alt="${escapeHtml(alt)}" />`);
          } else {
            out.push(escapeHtml(alt));
          }
          i = dest.endIdx;
          continue;
        }
      }
      out.push('!');
      i += 1;
      continue;
    }

    // 5. Links `[label](url)`
    if (ch === '[' && !insideLink && bracketPairs) {
      const closeBracket = bracketPairs.get(i);
      if (closeBracket !== undefined && closeBracket + 1 < len && src[closeBracket + 1] === '(') {
        const dest = parseLinkDestination(src, closeBracket + 1);
        if (dest) {
          const labelSrc = src.slice(i + 1, closeBracket);
          if (isSafeLinkUrl(dest.url)) {
            const labelHtml = parseInline(labelSrc, depth + 1, true);
            out.push(`<a href="${escapeHtml(dest.url)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`);
            i = dest.endIdx;
            continue;
          }
          // Unsafe URL scheme (e.g. javascript:): strip dangerous href, keep safe text
          out.push(parseInline(labelSrc, depth + 1, true));
          i = dest.endIdx;
          continue;
        }
      }
      out.push('[');
      i += 1;
      continue;
    }

    // 6. Bare `https://` / `http://` autolinks (when not inside an explicit link)
    if (!insideLink && (ch === 'h' || ch === 'H') && (i === 0 || !isWordChar(src[i - 1]))) {
      const prefix = src.slice(i, i + 8).toLowerCase();
      if (prefix.startsWith('https://') || prefix.startsWith('http://')) {
        let uEnd = i + (prefix.startsWith('https://') ? 8 : 7);
        let parenDepth = 0;
        while (uEnd < len) {
          const uc = src[uEnd];
          if (isSpaceChar(uc) || uc === '<' || uc === '>' || uc === '"' || uc === "'" || uc === '[' || uc === ']') {
            break;
          }
          if (uc === '(') {
            parenDepth += 1;
          } else if (uc === ')') {
            if (parenDepth === 0) break;
            parenDepth -= 1;
          }
          uEnd += 1;
        }
        let rawUrl = src.slice(i, uEnd);
        while (rawUrl.length > 0 && /[.,;:!?]$/.test(rawUrl)) {
          rawUrl = rawUrl.slice(0, -1);
        }
        if (rawUrl.length > 8 && isSafeLinkUrl(rawUrl)) {
          out.push(`<a href="${escapeHtml(rawUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rawUrl)}</a>`);
          i += rawUrl.length;
          continue;
        }
      }
    }

    // 7. Strikethrough `~~text~~`
    if (ch === '~' && src[i + 1] === '~' && src[i + 2] !== '~' && i + 2 < len && !isSpaceChar(src[i + 2])) {
      const closeIdx = findDelimCloser('~~', i + 2, false, 'tilde');
      if (closeIdx !== -1) {
        out.push(`<s>${parseInline(src.slice(i + 2, closeIdx), depth + 1, insideLink)}</s>`);
        i = closeIdx + 2;
        continue;
      }
    }

    // 8. Bold+Italic (`***` / `___`), Bold (`**` / `__`), Italic (`*` / `_`)
    if (ch === '*' || ch === '_') {
      const isUnder = ch === '_';
      const prevChar = i > 0 ? src[i - 1] : '';
      const wordStartOk = !isUnder || !isWordChar(prevChar);

      if (wordStartOk) {
        // Triple `***` / `___` (and asymmetric splits like `***important** details*` or `***bold* italic**`)
        if (src[i + 1] === ch && src[i + 2] === ch && src[i + 3] !== ch && i + 3 < len && !isSpaceChar(src[i + 3])) {
          const delim = ch + ch + ch;
          const closeIdx = findDelimCloser(delim, i + 3, isUnder, isUnder ? 'tripleUnder' : 'tripleStar');
          if (closeIdx !== -1) {
            out.push(`<strong><em>${parseInline(src.slice(i + 3, closeIdx), depth + 1, insideLink)}</em></strong>`);
            i = closeIdx + 3;
            continue;
          }
          const singleClose = findDelimCloser(ch, i + 3, isUnder, isUnder ? 'singleUnder' : 'singleStar');
          const doubleClose = findDelimCloser(ch + ch, i + 3, isUnder, isUnder ? 'doubleUnder' : 'doubleStar');
          if (singleClose !== -1 && (doubleClose === -1 || singleClose > doubleClose)) {
            out.push(`<em>${parseInline(src.slice(i + 1, singleClose), depth + 1, insideLink)}</em>`);
            i = singleClose + 1;
            continue;
          }
          if (doubleClose !== -1) {
            out.push(`<strong>${parseInline(src.slice(i + 2, doubleClose), depth + 1, insideLink)}</strong>`);
            i = doubleClose + 2;
            continue;
          }
        }
        // Double `**` / `__`
        if (src[i + 1] === ch && src[i + 2] !== ch && i + 2 < len && !isSpaceChar(src[i + 2])) {
          const delim = ch + ch;
          const closeIdx = findDelimCloser(delim, i + 2, isUnder, isUnder ? 'doubleUnder' : 'doubleStar');
          if (closeIdx !== -1) {
            out.push(`<strong>${parseInline(src.slice(i + 2, closeIdx), depth + 1, insideLink)}</strong>`);
            i = closeIdx + 2;
            continue;
          }
        }
        // Single `*` / `_` (protect digit-adjacent multiplication like `5*3 + 2*4`)
        const isNumericMultiplyStart = !isUnder && isDigit(prevChar) && isDigit(src[i + 1]);
        if (!isNumericMultiplyStart && src[i + 1] !== ch && i + 1 < len && !isSpaceChar(src[i + 1])) {
          const closeIdx = findDelimCloser(ch, i + 1, isUnder, isUnder ? 'singleUnder' : 'singleStar');
          if (closeIdx !== -1) {
            out.push(`<em>${parseInline(src.slice(i + 1, closeIdx), depth + 1, insideLink)}</em>`);
            i = closeIdx + 1;
            continue;
          }
        }
      }
    }

    // Plain character — escape HTML entities
    if (ch === '&') out.push('&amp;');
    else if (ch === '>') out.push('&gt;');
    else if (ch === '"') out.push('&quot;');
    else if (ch === "'") out.push('&#39;');
    else out.push(ch);
    i += 1;
  }

  return out.join('');
}

function renderList(lines, startIdx, baseIndent, listKind, depth) {
  const firstMatch = matchListItem(lines[startIdx]);
  const startNum = firstMatch && listKind === 'ol' ? firstMatch.start : 1;
  const items = [];
  let i = startIdx;

  while (i < lines.length) {
    // Allow at most one blank line between items of the same list
    if (!lines[i].trim()) {
      let nextNonBlank = i + 1;
      while (nextNonBlank < lines.length && !lines[nextNonBlank].trim()) nextNonBlank += 1;
      if (nextNonBlank >= lines.length) break;
      const nextItem = matchListItem(lines[nextNonBlank]);
      if (nextItem && nextItem.indent >= baseIndent && (nextItem.indent > baseIndent || nextItem.kind === listKind)) {
        i = nextNonBlank;
        continue;
      }
      break;
    }

    const m = matchListItem(lines[i]);
    if (!m) break;
    if (m.indent < baseIndent) break;
    if (m.indent === baseIndent && m.kind !== listKind) break;

    if (m.indent > baseIndent + 1) {
      if (items.length === 0) break;
      if (depth < MAX_NEST_DEPTH) {
        const nested = renderList(lines, i, m.indent, m.kind, depth + 1);
        items[items.length - 1].nestedHtml += nested.html;
        i = nested.nextIdx;
        continue;
      }
    }

    let text = m.content;
    let isTask = false;
    let checked = false;
    if (listKind === 'ul') {
      const taskMatch = text.match(/^\[([ xX])\](?:[ \t]+(.*)|)$/);
      if (taskMatch) {
        isTask = true;
        checked = taskMatch[1].toLowerCase() === 'x';
        text = taskMatch[2] || '';
      }
    }

    const textLines = [text];
    i += 1;

    // Collect indented plain continuation lines (stopping at any new list item, blank line, or block)
    while (i < lines.length && lines[i].trim()) {
      const nextList = matchListItem(lines[i]);
      if (nextList) break;
      if (matchFenceOpen(lines[i]) || matchHeading(lines[i]) || isHorizontalRule(lines[i]) || matchBlockquote(lines[i]) !== null) {
        break;
      }
      if (i + 1 < lines.length && parseTableHeader(lines[i], lines[i + 1])) break;
      const leadWs = lines[i].match(/^([ \t]*)/)[1];
      if (visualIndent(leadWs) <= baseIndent) break;
      textLines.push(lines[i].trim());
      i += 1;
    }

    items.push({ textLines, isTask, checked, nestedHtml: '' });
  }

  const allTasks = listKind === 'ul' && items.length > 0 && items.every(it => it.isTask);
  const openTag = listKind === 'ol'
    ? (startNum !== 1 ? `<ol start="${startNum}">` : '<ol>')
    : (allTasks ? '<ul class="nota-checklist">' : '<ul>');

  const body = items.map(it => {
    const inlineHtml = it.textLines.map(l => parseInline(l)).join('<br />');
    if (it.isTask) {
      return `<li class="checklist-item" data-checked="${it.checked ? 'true' : 'false'}">${inlineHtml}${it.nestedHtml}</li>`;
    }
    return `<li>${inlineHtml}${it.nestedHtml}</li>`;
  }).join('');

  return {
    html: `${openTag}${body}</${listKind}>`,
    nextIdx: i,
  };
}

function renderBlocks(lines, depth = 0) {
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 1. Fenced code block
    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !isFenceClose(lines[i], fence.markerChar, fence.markerLen)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      const safeLang = fence.lang.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
      const codeClass = safeLang ? ` class="language-${safeLang}"` : '';
      out.push(`<pre><code${codeClass}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // 2. Horizontal rule (checked before list so `---` or `***` isn't mistaken for list)
    if (isHorizontalRule(line)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    // 3. ATX Heading
    const heading = matchHeading(line);
    if (heading) {
      out.push(`<h${heading.level}>${parseInline(heading.content)}</h${heading.level}>`);
      i += 1;
      continue;
    }

    // 4. GFM Pipe Table (bounded to MAX_TABLE_COLS / MAX_TABLE_ROWS / MAX_TABLE_CELLS)
    if (i + 1 < lines.length) {
      const tableHeader = parseTableHeader(line, lines[i + 1]);
      if (tableHeader) {
        const { headers, alignments } = tableHeader;
        const bodyRows = [];
        const maxRowsForWidth = Math.min(
          MAX_TABLE_ROWS,
          Math.max(0, Math.floor(MAX_TABLE_CELLS / headers.length) - 1)
        );
        i += 2;
        while (i < lines.length && bodyRows.length < maxRowsForWidth) {
          const rowLine = lines[i];
          if (!rowLine.trim() || !rowLine.includes('|')) break;
          if (
            matchFenceOpen(rowLine) ||
            matchHeading(rowLine) ||
            isHorizontalRule(rowLine) ||
            matchBlockquote(rowLine) !== null ||
            matchListItem(rowLine)
          ) {
            break;
          }
          const cells = splitTableRow(rowLine, headers.length, true) || [];
          const normalized = [];
          for (let c = 0; c < headers.length; c += 1) {
            normalized.push(c < cells.length ? cells[c] : '');
          }
          bodyRows.push(normalized);
          i += 1;
        }

        const alignAttr = idx => (alignments[idx] ? ` style="text-align:${alignments[idx]}"` : '');
        const theadHtml = `<thead><tr>${headers.map((cell, idx) => `<th scope="col"${alignAttr(idx)}>${parseInline(cell)}</th>`).join('')}</tr></thead>`;
        const tbodyHtml = bodyRows.length > 0
          ? `<tbody>${bodyRows.map(row => `<tr>${row.map((cell, idx) => `<td${alignAttr(idx)}>${parseInline(cell)}</td>`).join('')}</tr>`).join('')}</tbody>`
          : '';
        out.push(`<div class="nota-table-wrap"><table>${theadHtml}${tbodyHtml}</table></div>`);
        continue;
      }
    }

    // 5. Blockquote
    const bqLine = matchBlockquote(line);
    if (bqLine !== null) {
      const quoteLines = [bqLine];
      i += 1;
      while (i < lines.length) {
        const nextBq = matchBlockquote(lines[i]);
        if (nextBq !== null) {
          quoteLines.push(nextBq);
          i += 1;
          continue;
        }
        break;
      }
      const innerHtml = depth < MAX_NEST_DEPTH
        ? renderBlocks(quoteLines, depth + 1)
        : `<p>${quoteLines.map(l => parseInline(l)).join('<br />')}</p>`;
      out.push(`<blockquote>${innerHtml}</blockquote>`);
      continue;
    }

    // 6. Ordered or Unordered List
    const listItem = matchListItem(line);
    if (listItem) {
      const rendered = renderList(lines, i, listItem.indent, listItem.kind, depth);
      out.push(rendered.html);
      i = rendered.nextIdx;
      continue;
    }

    // 7. Paragraph (stops at blank line or any interrupting block)
    const paraLines = [];
    while (i < lines.length && lines[i].trim()) {
      if (paraLines.length > 0 && startsBlockAt(lines, i)) break;
      const cleaned = lines[i].replace(/(?:[ \t]{2,}|\\)$/, '');
      paraLines.push(cleaned);
      i += 1;
    }
    if (paraLines.length > 0) {
      out.push(`<p>${paraLines.map(l => parseInline(l)).join('<br />')}</p>`);
    }
  }

  return out.join('');
}

/**
 * Heuristic detector for `text` / `append_text` so agents that accidentally pass Markdown
 * into plain-text fields still get clean rich text, while ordinary plain text stays untouched.
 */
export function looksLikeMarkdown(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  const text = raw.replace(/\r\n?/g, '\n');

  // 1. ATX heading (`# Title`, `## Section`)
  if (/^[ \t]{0,3}#{1,6}[ \t]+\S/m.test(text)) return true;

  // 2. Fenced code block (``` or ~~~)
  if (/^[ \t]{0,3}(?:`{3,}|~{3,})/m.test(text)) return true;

  // 3. GFM pipe table (header row + delimiter row)
  if (text.includes('|') && text.includes('-')) {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length - 1; i += 1) {
      if (parseTableHeader(lines[i], lines[i + 1])) return true;
    }
  }

  // 4. Blockquote (`> quote`)
  if (/^[ \t]{0,3}>[ \t]+\S/m.test(text)) return true;

  // 5. Bullet or task list (`- item`, `* item`, `+ item`)
  if (/^[ \t]{0,3}[-*+][ \t]+\S/m.test(text)) return true;

  // 6. Ordered list (`1. First`, consecutive `N.` -> `N+1.`, or repeated non-year markers like `2. Draft\n2. Review`)
  if (/^[ \t]{0,3}1[.)][ \t]+\S/m.test(text)) return true;
  {
    const lines = text.split('\n');
    let prevOrderedNum = null;
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      const m = lines[i].match(/^[ \t]{0,3}(\d{1,9})[.)][ \t]+\S/);
      if (m) {
        const num = Number(m[1]);
        if (
          prevOrderedNum !== null &&
          (num === prevOrderedNum + 1 || (num === prevOrderedNum && num < 1000))
        ) {
          return true;
        }
        prevOrderedNum = num;
      } else {
        prevOrderedNum = null;
      }
    }
  }

  // 7. Horizontal rule (`---`, `***`, `___`)
  if (/^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/m.test(text)) return true;

  // 8. Markdown link or image with safe URL (strictly linear: negated `[` avoids overlapping bracket rescans; also catches empty-alt `![](url)`)
  if (/(?:!\[[^\[\]\n]*\]|\[[^\[\]\n]+\])\(\s*(?:<)?(?:https?:\/\/|mailto:|#|data:image\/)/i.test(text)) return true;

  // 9. Inline bold (`**bold**` or word-bounded `__bold__`)
  if (/\*\*(?![\s*])[^*\n]+?(?<![\s*])\*\*/.test(text)) return true;
  if (/(?:^|[^\w])__(?![\s_])[^_\n]+?(?<![\s_])__(?=$|[^\w])/.test(text)) return true;

  // 10. Inline italic (`*italic*` or `_italic_` at non-word boundaries so `5*3 + 2*4` and `foo_bar_baz` stay plain text)
  if (/(?:^|[\s([{"'\u2014\u2013-])\*(?![\s*])[^*\n]+?(?<![\s*])\*(?=$|[\s.,;:!?)\]}"'\u2014\u2013-])/.test(text)) return true;
  if (/(?:^|[\s([{"'\u2014\u2013-])_(?![\s_])[^_\n]+?(?<![\s_])_(?=$|[\s.,;:!?)\]}"'\u2014\u2013-])/.test(text)) return true;

  // 11. Inline strikethrough (`~~strike~~`)
  if (/~~(?![\s~])[^~\n]+?(?<![\s~])~~/.test(text)) return true;

  // 12. Inline code (paired backticks on the same line)
  if (/`[^`\n]+`/.test(text)) return true;

  return false;
}

/**
 * Convert Markdown into clean Nota rich-text HTML (pure zero-dependency ESM).
 * Callers should still pass the result through `sanitizeHtml` for defense in depth.
 */
export function markdownToHtml(raw) {
  if (typeof raw !== 'string') return '';
  const normalized = raw.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';
  return renderBlocks(normalized.split('\n'), 0);
}
