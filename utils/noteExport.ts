import { CanvasBlock, CanvasTextBlock, ContentBlock, Note, TextBlock } from '../types';

export type ExportFormat = 'rtf' | 'txt';

interface OrderedTextBlock {
  content: string;
  bold: boolean;
  italic: boolean;
}

interface TableGridCell {
  cell: HTMLTableCellElement | null;
  colSpan: number;
  vmerge: 'none' | 'start' | 'continue';
  isHeader: boolean;
  align: 'left' | 'center' | 'right';
}

interface TableGridRow {
  cells: TableGridCell[];
  isHeaderRow: boolean;
}

const DEFAULT_UNTITLED = 'Untitled Note';
const ROW_BAND_PX = 24;
const TABLE_WIDTH_TWIPS = 9360; // 8.5in page minus 1in margins
const MIN_COL_TWIPS = 360;
const BODY_PARA = '\\pard\\plain\\f0\\fs22\\sl264\\slmult1';
const CELL_BORDER = '\\clbrdrt\\brdrs\\brdrw10\\brdrcf2\\clbrdrl\\brdrs\\brdrw10\\brdrcf2\\clbrdrb\\brdrs\\brdrw10\\brdrcf2\\clbrdrr\\brdrs\\brdrw10\\brdrcf2';

const DROP_ELEMENTS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'TEMPLATE', 'SVG', 'MATH']);
const BLOCK_ELEMENTS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'DD', 'DIV', 'DL', 'DT',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
  'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'UL',
]);

const HEADING_RTF: Record<string, { fs: number; sb: number; sa: number; italic?: boolean }> = {
  H1: { fs: 36, sb: 280, sa: 140 },
  H2: { fs: 30, sb: 240, sa: 120 },
  H3: { fs: 26, sb: 200, sa: 100 },
  H4: { fs: 24, sb: 160, sa: 80 },
  H5: { fs: 22, sb: 140, sa: 60 },
  H6: { fs: 22, sb: 120, sa: 60, italic: true },
};

export const isEmptyTextHtml = (html: string): boolean =>
  !/<(?:img|hr|table|video|audio|iframe)\b/i.test(html) &&
  html.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/gi, ' ').trim().length === 0;

/**
 * Returns non-empty text blocks in visual reading order (top-to-bottom, then left-to-right
 * for blocks sharing a visual row band, breaking ties by original array index).
 */
export const getOrderedTextBlocks = (note: Pick<Note, 'content'>): OrderedTextBlock[] => {
  const raw = Array.isArray(note.content) ? (note.content as Array<CanvasBlock | ContentBlock>) : [];
  const items: Array<{ x: number; y: number; idx: number; block: OrderedTextBlock }> = [];

  raw.forEach((b, idx) => {
    if (!b || (b.type !== 'canvas-text' && b.type !== 'text')) return;
    const content = typeof b.content === 'string' ? b.content : '';
    if (isEmptyTextHtml(content)) return;
    const positioned = b.type === 'canvas-text' ? (b as CanvasTextBlock) : null;
    const style = (b as CanvasTextBlock | TextBlock).style;
    items.push({
      x: positioned && Number.isFinite(positioned.x) ? positioned.x : 0,
      y: positioned && Number.isFinite(positioned.y) ? positioned.y : idx * 100,
      idx,
      block: { content, bold: Boolean(style?.bold), italic: Boolean(style?.italic) },
    });
  });

  items.sort((a, b) => a.y - b.y || a.x - b.x || a.idx - b.idx);

  const ordered: OrderedTextBlock[] = [];
  for (let i = 0; i < items.length; ) {
    const rowStartY = items[i].y;
    let j = i + 1;
    while (j < items.length && items[j].y - rowStartY <= ROW_BAND_PX) j += 1;
    const row = items.slice(i, j).sort((a, b) => a.x - b.x || a.y - b.y || a.idx - b.idx);
    for (const entry of row) ordered.push(entry.block);
    i = j;
  }
  return ordered;
};

export const buildExportFilename = (title: string | undefined, ext: ExportFormat): string => {
  const cleaned = (title || '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 100)
    .trim();
  return `${cleaned || DEFAULT_UNTITLED}.${ext}`;
};

const parseHtmlBody = (html: string): HTMLElement => new DOMParser().parseFromString(html, 'text/html').body;
const collapseWs = (text: string): string => text.replace(/[ \t\r\n\f]+/g, ' ');
const trimBlankLines = (text: string): string => text.replace(/^\n+|\n+$/g, '');

const toBookmarkName = (raw: string): string => {
  let decoded = raw.replace(/^#/, '').trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep raw fragment if malformed percent-encoding
  }
  const slug = decoded
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  const ascii = slug.replace(/[^a-z0-9_]/g, '').slice(0, 36);
  if (ascii) return `h_${ascii}`;
  // Deterministic ASCII fallback for non-Latin heading slugs
  let hash = 0;
  for (let i = 0; i < slug.length; i += 1) hash = Math.imul(hash, 31) + slug.charCodeAt(i);
  return slug ? `h_${(hash >>> 0).toString(36)}` : '';
};

const parseLinkHref = (raw: string): { kind: 'external'; href: string } | { kind: 'fragment'; href: string; bookmark: string } | null => {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith('#')) {
    const bookmark = toBookmarkName(trimmed);
    return bookmark ? { kind: 'fragment', href: trimmed, bookmark } : null;
  }
  if (!/^(https?:\/\/|mailto:)/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') return null;
    return { kind: 'external', href: parsed.href };
  } catch {
    return null;
  }
};

const hasBlockChild = (el: Element): boolean =>
  Array.from(el.children).some(child => BLOCK_ELEMENTS.has(child.tagName));

const isBlankBrOnlyElement = (el: Element): boolean => {
  let sawBr = false;
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      if ((child.textContent || '').replace(/\u00a0/g, ' ').trim()) return false;
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      if ((child as Element).tagName === 'BR') sawBr = true;
      else return false;
    }
  }
  return sawBr;
};

const trimTrailingBogusBr = (nodes: Node[]): Node[] => {
  let end = nodes.length;
  while (end > 0 && nodes[end - 1].nodeType === Node.TEXT_NODE && !(nodes[end - 1].textContent || '').trim()) {
    end -= 1;
  }
  if (end > 1 && nodes[end - 1].nodeType === Node.ELEMENT_NODE && (nodes[end - 1] as Element).tagName === 'BR') {
    return nodes.slice(0, end - 1);
  }
  return nodes.slice(0, end);
};

const getCellAlign = (cell: Element): 'left' | 'center' | 'right' => {
  const attr = (cell.getAttribute('align') || (cell as HTMLElement).style?.textAlign || '').toLowerCase().trim();
  return attr === 'center' || attr === 'right' ? attr : 'left';
};

const clampSpan = (val: number | undefined): number =>
  typeof val === 'number' && Number.isFinite(val) && val >= 1 ? Math.min(val, 100) : 1;

const extractTableGrid = (table: Element): { caption: string; rows: TableGridRow[]; maxCols: number } => {
  const caption = table.querySelector(':scope > caption')?.textContent?.trim() || '';
  const nativeRows = Array.from((table as HTMLTableElement).rows || []).filter(r => r.closest('table') === table);
  const rows: TableGridRow[] = [];
  const occupied: Array<{ remaining: number; colSpan: number; isHeader: boolean; align: 'left' | 'center' | 'right' } | undefined> = [];
  let maxCols = 0;

  const consumeOccupied = (target: TableGridCell[], startCol: number): number => {
    let col = startCol;
    while (occupied[col] && occupied[col]!.remaining > 0) {
      const slot = occupied[col]!;
      if (slot.colSpan > 0) {
        target.push({ cell: null, colSpan: slot.colSpan, vmerge: 'continue', isHeader: slot.isHeader, align: slot.align });
        for (let s = 0; s < slot.colSpan; s += 1) {
          if (occupied[col + s]) occupied[col + s]!.remaining -= 1;
        }
        col += slot.colSpan;
      } else {
        slot.remaining -= 1;
        col += 1;
      }
    }
    return col;
  };

  for (const row of nativeRows) {
    const cellEls = Array.from(row.cells || []);
    if (cellEls.length === 0) continue;
    const inThead = row.parentElement?.tagName === 'THEAD';
    const rowCells: TableGridCell[] = [];
    let col = 0;

    for (const cell of cellEls) {
      col = consumeOccupied(rowCells, col);
      const colSpan = clampSpan(cell.colSpan);
      const rowSpan = clampSpan(cell.rowSpan);
      const isHeader = inThead || cell.tagName === 'TH';
      const align = getCellAlign(cell);

      rowCells.push({ cell, colSpan, vmerge: rowSpan > 1 ? 'start' : 'none', isHeader, align });
      if (rowSpan > 1) {
        occupied[col] = { remaining: rowSpan - 1, colSpan, isHeader, align };
        for (let s = 1; s < colSpan; s += 1) {
          occupied[col + s] = { remaining: rowSpan - 1, colSpan: 0, isHeader, align };
        }
      }
      col += colSpan;
    }

    // Emit any remaining vertically merged cells that extend past this row's explicit cells
    for (let c = col; c < occupied.length; ) {
      if (occupied[c] && occupied[c]!.remaining > 0) {
        c = consumeOccupied(rowCells, c);
        col = Math.max(col, c);
      } else {
        c += 1;
      }
    }

    maxCols = Math.max(maxCols, col);
    rows.push({ cells: rowCells, isHeaderRow: inThead || cellEls.every(c => c.tagName === 'TH') });
  }

  return { caption, rows, maxCols };
};

const walkListItem = (
  li: Element,
  onInlineSegment: (nodes: Node[], isFirst: boolean) => boolean,
  onNestedList: (listEl: Element) => void,
  onEmptyItem: () => void
): void => {
  let buf: Node[] = [];
  let emittedMarker = false;
  let sawNested = false;

  const flush = () => {
    if (buf.length === 0) return;
    const nodes = buf;
    buf = [];
    if (onInlineSegment(nodes, !emittedMarker)) emittedMarker = true;
  };

  for (const child of Array.from(li.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && ((child as Element).tagName === 'UL' || (child as Element).tagName === 'OL')) {
      flush();
      sawNested = true;
      onNestedList(child as Element);
    } else {
      buf.push(child);
    }
  }
  flush();
  if (!emittedMarker && !sawNested) onEmptyItem();
};

const getOrderedListStart = (listEl: Element): number => {
  const start = (listEl as HTMLOListElement).start;
  return typeof start === 'number' && Number.isFinite(start) ? start : 1;
};

const startsWithMatchingH1 = (body: HTMLElement | undefined, title: string): boolean => {
  if (!body || !title) return false;
  for (const node of Array.from(body.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      if ((node.textContent || '').trim()) return false;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      return el.tagName === 'H1' && (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase() === title.toLowerCase();
    }
  }
  return false;
};

const getImagePlaceholder = (img: Element): string => {
  const alt = (img.getAttribute('alt') || '').trim();
  return alt && !/^uploaded image$/i.test(alt) ? `[Image: ${alt}]` : '';
};

const getChecklistState = (el: Element): boolean | null =>
  el.classList.contains('checklist-item') || el.hasAttribute('data-checked')
    ? el.getAttribute('data-checked') === 'true'
    : null;

// ============================================================================
// Plain Text (.txt) Export
// ============================================================================

const renderInlineTxt = (nodes: Node[]): string => {
  let out = '';
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      out += collapseWs((node.textContent || '').replace(/\u00a0/g, ' '));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    if (DROP_ELEMENTS.has(el.tagName)) continue;

    if (el.tagName === 'BR') out += '\n';
    else if (el.tagName === 'IMG') out += getImagePlaceholder(el);
    else if (el.tagName === 'A') {
      const link = parseLinkHref(el.getAttribute('href') || '');
      const label = renderInlineTxt(Array.from(el.childNodes)).trim();
      if (link) {
        const displayHref = link.href.replace(/^mailto:/i, '');
        out += !label ? displayHref : label.includes(link.href) || label.includes(displayHref) ? label : `${label} (${link.href})`;
      } else {
        out += label;
      }
    } else if (BLOCK_ELEMENTS.has(el.tagName)) {
      const inner = renderInlineTxt(trimTrailingBogusBr(Array.from(el.childNodes))).trim();
      if (inner) out += (out && !out.endsWith('\n') ? '\n' : '') + inner;
    } else {
      out += renderInlineTxt(Array.from(el.childNodes));
    }
  }
  return out;
};

const cleanInlineTxt = (raw: string): string =>
  raw.split('\n').map(line => line.replace(/[ ]+/g, ' ').trim()).join('\n').trim();

const renderTableTxt = (table: Element): string => {
  const { caption, rows, maxCols } = extractTableGrid(table);
  if (rows.length === 0 || maxCols === 0) return caption;

  const grid = rows.map(row => {
    const cells: string[] = [];
    for (const entry of row.cells) {
      const text = entry.cell
        ? cleanInlineTxt(renderInlineTxt(trimTrailingBogusBr(Array.from(entry.cell.childNodes)))).replace(/\n+/g, ' ')
        : '';
      cells.push(text);
      for (let s = 1; s < entry.colSpan; s += 1) cells.push('');
    }
    return { cells, isHeaderRow: row.isHeaderRow };
  });

  const widths = new Array<number>(maxCols).fill(3);
  for (const row of grid) {
    for (let c = 0; c < maxCols; c += 1) {
      widths[c] = Math.min(40, Math.max(widths[c], (row.cells[c] || '').length));
    }
  }

  const formatRow = (cells: string[]): string =>
    Array.from({ length: maxCols }, (_, c) => (c < maxCols - 1 ? (cells[c] || '').padEnd(widths[c], ' ') : (cells[c] || '')))
      .join(' | ')
      .trimEnd();

  const lines: string[] = caption ? [caption] : [];
  let insertedSep = false;
  grid.forEach((row, idx) => {
    lines.push(formatRow(row.cells));
    if (!insertedSep && row.isHeaderRow && !grid[idx + 1]?.isHeaderRow) {
      lines.push(widths.map(w => '-'.repeat(w)).join(' | '));
      insertedSep = true;
    }
  });
  return lines.join('\n');
};

const renderListTxt = (listEl: Element, ordered: boolean, depth: number): string => {
  const indent = '  '.repeat(depth);
  let counter = ordered ? getOrderedListStart(listEl) : 1;
  const lines: string[] = [];

  for (const child of Array.from(listEl.children)) {
    if (child.tagName !== 'LI') continue;
    const checked = getChecklistState(child);
    const marker = checked !== null ? (checked ? '[x] ' : '[ ] ') : ordered ? `${counter}. ` : '- ';
    const pad = ' '.repeat(indent.length + marker.length);
    counter += 1;

    walkListItem(
      child,
      (nodes, isFirst) => {
        const text = cleanInlineTxt(renderInlineTxt(trimTrailingBogusBr(nodes)));
        if (!text) return false;
        const [first, ...rest] = text.split('\n');
        lines.push(`${isFirst ? `${indent}${marker}` : pad}${first}`);
        for (const extra of rest) lines.push(`${pad}${extra}`);
        return true;
      },
      nested => {
        const sub = renderListTxt(nested, nested.tagName === 'OL', depth + 1);
        if (sub) lines.push(sub);
      },
      () => lines.push(`${indent}${marker}`.trimEnd())
    );
  }
  return lines.join('\n');
};

const renderBlocksTxt = (container: Element, listDepth = 0): string => {
  const parts: Array<{ text: string; kind: 'para' | 'line' | 'blank' }> = [];
  let inlineBuf: Node[] = [];

  const flushInline = () => {
    if (inlineBuf.length === 0) return;
    const text = cleanInlineTxt(renderInlineTxt(trimTrailingBogusBr(inlineBuf)));
    inlineBuf = [];
    if (text) parts.push({ text, kind: 'line' });
  };

  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) { inlineBuf.push(child); continue; }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as Element;
    if (DROP_ELEMENTS.has(el.tagName)) continue;
    if (!BLOCK_ELEMENTS.has(el.tagName)) { inlineBuf.push(el); continue; }

    flushInline();
    const tag = el.tagName;
    if (tag === 'HR') {
      parts.push({ text: '---', kind: 'para' });
    } else if (tag === 'PRE') {
      const raw = trimBlankLines((el.textContent || '').replace(/\r\n?/g, '\n'));
      if (raw) parts.push({ text: raw, kind: 'para' });
    } else if (tag === 'TABLE') {
      const t = renderTableTxt(el);
      if (t) parts.push({ text: t, kind: 'para' });
    } else if (tag === 'BLOCKQUOTE') {
      const inner = trimBlankLines(renderBlocksTxt(el, listDepth));
      if (inner) parts.push({ text: inner.split('\n').map(l => (l ? `> ${l}` : '>')).join('\n'), kind: 'para' });
    } else if (tag === 'UL' || tag === 'OL') {
      const list = renderListTxt(el, tag === 'OL', listDepth);
      if (list) parts.push({ text: list, kind: 'para' });
    } else if (/^H[1-6]$/.test(tag)) {
      const text = cleanInlineTxt(renderInlineTxt(trimTrailingBogusBr(Array.from(el.childNodes))));
      if (text) parts.push({ text, kind: 'para' });
    } else if (tag === 'P' || tag === 'DIV') {
      const checked = tag === 'DIV' ? getChecklistState(el) : null;
      if (checked !== null) {
        const text = cleanInlineTxt(renderInlineTxt(trimTrailingBogusBr(Array.from(el.childNodes))));
        if (text) parts.push({ text: `${checked ? '[x]' : '[ ]'} ${text}`, kind: 'line' });
      } else if (isBlankBrOnlyElement(el)) {
        parts.push({ text: '', kind: 'blank' });
      } else if (hasBlockChild(el)) {
        const inner = trimBlankLines(renderBlocksTxt(el, listDepth));
        if (inner) parts.push({ text: inner, kind: 'para' });
      } else {
        const text = cleanInlineTxt(renderInlineTxt(trimTrailingBogusBr(Array.from(el.childNodes))));
        if (text) parts.push({ text, kind: tag === 'P' ? 'para' : 'line' });
      }
    } else {
      const inner = trimBlankLines(renderBlocksTxt(el, listDepth));
      if (inner) parts.push({ text: inner, kind: 'para' });
    }
  }
  flushInline();

  let result = '';
  let prevKind: 'para' | 'line' | 'blank' | null = null;
  for (const part of parts) {
    if (part.kind === 'blank') {
      if (result && !result.endsWith('\n\n')) result += result.endsWith('\n') ? '\n' : '\n\n';
    } else if (!result || prevKind === 'blank') {
      result += part.text;
    } else {
      result += (prevKind === 'line' && part.kind === 'line' ? '\n' : '\n\n') + part.text;
    }
    prevKind = part.kind;
  }
  return result;
};

export const noteToPlainText = (note: Pick<Note, 'title' | 'content'>): string => {
  const title = (note.title || '').trim();
  const parsedBodies = getOrderedTextBlocks(note).map(b => parseHtmlBody(b.content));
  const sections: string[] = [];
  if (title && !startsWithMatchingH1(parsedBodies[0], title)) sections.push(title);
  for (const body of parsedBodies) {
    const txt = trimBlankLines(renderBlocksTxt(body));
    if (txt) sections.push(txt);
  }
  return sections.join('\n\n');
};

// ============================================================================
// Rich Text Format (.rtf) Export
// ============================================================================

const escapeRtfText = (text: string, preserveNewlines = false): string => {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x5c) out += '\\\\';
    else if (code === 0x7b) out += '\\{';
    else if (code === 0x7d) out += '\\}';
    else if (code === 0x0a) out += preserveNewlines ? '\\line ' : ' ';
    else if (code === 0x0d) continue;
    else if (code === 0x09) out += '\\tab ';
    else if (code === 0x00a0) out += '\\~';
    else if (code >= 0x20 && code <= 0x7e) out += text[i];
    else if (code >= 0x80) out += `\\u${code > 0x7fff ? code - 0x10000 : code}?`;
  }
  return out;
};

const encodeRtfUrl = (href: string): string =>
  href
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\"{}]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
    .replace(/[^\x20-\x7e]/g, ch => encodeURIComponent(ch));

const parseCssColor = (raw: string): [number, number, number] | null => {
  const val = raw.trim().toLowerCase();
  const hex6 = val.match(/^#([0-9a-f]{6})$/);
  if (hex6) {
    const n = Number.parseInt(hex6[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const hex3 = val.match(/^#([0-9a-f]{3})$/);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map(c => Number.parseInt(c + c, 16));
    return [r, g, b];
  }
  const rgb = val.match(/^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/);
  if (rgb && !(rgb[4] !== undefined && Number.parseFloat(rgb[4]) === 0)) {
    const clamp = (s: string) => Math.max(0, Math.min(255, Number.parseInt(s, 10)));
    return [clamp(rgb[1]), clamp(rgb[2]), clamp(rgb[3])];
  }
  return null;
};

const wrapStyle = (prefix: string, content: string): string => (prefix && content ? `{${prefix}${content}}` : content);

class RtfBuilder {
  private colors: Array<[number, number, number]> = [
    [31, 95, 191],   // 1: hyperlink blue
    [108, 93, 80],   // 2: muted stone (borders, quotes, hr)
    [242, 236, 225], // 3: subtle warm table header fill
  ];
  private colorMap = new Map<string, number>([['31,95,191', 1], ['108,93,80', 2], ['242,236,225', 3]]);
  private usedBookmarks = new Set<string>();

  registerColor(rgb: [number, number, number]): number {
    const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
    const existing = this.colorMap.get(key);
    if (existing !== undefined) return existing;
    const idx = this.colors.length + 1;
    this.colors.push(rgb);
    this.colorMap.set(key, idx);
    return idx;
  }

  private getStylePrefix(el: Element, includeTagSemantics = true): string {
    const tag = el.tagName;
    let prefix = '';
    if (includeTagSemantics) {
      if (tag === 'B' || tag === 'STRONG') prefix += '\\b ';
      else if (tag === 'I' || tag === 'EM') prefix += '\\i ';
      else if (tag === 'U') prefix += '\\ul ';
      else if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') prefix += '\\strike ';
      else if (tag === 'SUB') prefix += '\\sub ';
      else if (tag === 'SUP') prefix += '\\super ';
      else if (tag === 'CODE') prefix += '\\f1\\fs20 ';
    }

    if (el.getAttribute('style')) {
      const style = (el as HTMLElement).style;
      const fw = style.fontWeight?.toLowerCase().trim();
      if (fw === 'bold' || fw === 'bolder' || (fw && Number.parseInt(fw, 10) >= 600)) prefix += '\\b ';
      else if (fw === 'normal' || (fw && Number.parseInt(fw, 10) <= 400)) prefix += '\\b0 ';

      const fs = style.fontStyle?.toLowerCase().trim();
      if (fs === 'italic' || fs === 'oblique') prefix += '\\i ';
      else if (fs === 'normal') prefix += '\\i0 ';

      const td = `${style.textDecoration || ''} ${style.textDecorationLine || ''}`.toLowerCase();
      if (td.includes('underline')) prefix += '\\ul ';
      if (td.includes('line-through')) prefix += '\\strike ';

      const color = style.color ? parseCssColor(style.color) : null;
      if (color) prefix += `\\cf${this.registerColor(color)} `;
    }

    if (tag === 'FONT') {
      const rgb = parseCssColor(el.getAttribute('color') || '');
      if (rgb) prefix += `\\cf${this.registerColor(rgb)} `;
    }
    return prefix;
  }

  renderInline(nodes: Node[], trimEdges = false): string {
    let raw = '';
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        raw += escapeRtfText(collapseWs(node.textContent || ''));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const el = node as Element;
      if (DROP_ELEMENTS.has(el.tagName)) continue;

      if (el.tagName === 'BR') { raw += '\\line '; continue; }
      if (el.tagName === 'IMG') {
        const label = getImagePlaceholder(el);
        if (label) raw += `{\\i\\cf2 ${escapeRtfText(label)}}`;
        continue;
      }
      if (el.tagName === 'A') {
        const link = parseLinkHref(el.getAttribute('href') || '');
        const inner = this.renderInline(Array.from(el.childNodes));
        if (link) {
          const label = inner.trim() || escapeRtfText(link.href.replace(/^mailto:/i, ''));
          const fldinst =
            link.kind === 'fragment'
              ? `HYPERLINK \\\\l "${link.bookmark}"`
              : `HYPERLINK "${encodeRtfUrl(link.href)}"`;
          raw += `{\\field{\\*\\fldinst{${fldinst}}}{\\fldrslt{\\ul\\cf1 ${label}}}}`;
        } else {
          raw += inner;
        }
        continue;
      }
      if (BLOCK_ELEMENTS.has(el.tagName)) {
        const inner = wrapStyle(this.getStylePrefix(el, false), this.renderInline(trimTrailingBogusBr(Array.from(el.childNodes)), true));
        if (inner) raw += (raw && !raw.endsWith('\\line ') ? '\\line ' : '') + inner;
        continue;
      }

      const inner = this.renderInline(Array.from(el.childNodes));
      if (inner) raw += wrapStyle(this.getStylePrefix(el, true), inner);
    }
    return trimEdges ? raw.replace(/^ +| +$/g, '') : raw;
  }

  private renderCellContent(cell: Element, inheritedStyle: string): string {
    const cellStyle = `${inheritedStyle}${this.getStylePrefix(cell, false)}`;
    const parts: string[] = [];
    let inlineBuf: Node[] = [];

    const flush = () => {
      if (inlineBuf.length === 0) return;
      const rendered = wrapStyle(cellStyle, this.renderInline(trimTrailingBogusBr(inlineBuf), true));
      inlineBuf = [];
      if (rendered) parts.push(rendered);
    };

    for (const child of Array.from(cell.childNodes)) {
      if (child.nodeType === Node.ELEMENT_NODE && BLOCK_ELEMENTS.has((child as Element).tagName)) {
        flush();
        const childEl = child as Element;
        const sub = this.renderCellContent(childEl, cellStyle);
        if (sub) parts.push(childEl.tagName === 'LI' ? `\\u8226? ${sub}` : sub);
      } else {
        inlineBuf.push(child);
      }
    }
    flush();
    return parts.join('\\line ');
  }

  private renderTable(table: Element, inheritedStyle: string): string {
    const { caption, rows, maxCols } = extractTableGrid(table);
    let out = caption ? `\\pard\\plain\\f0\\fs22\\b\\cf2\\sb120\\sa60 ${escapeRtfText(caption)}\\par\n` : '';
    if (rows.length === 0 || maxCols === 0) return out;

    const tableStyle = `${inheritedStyle}${this.getStylePrefix(table, false)}`;
    const totalWidth = Math.max(TABLE_WIDTH_TWIPS, maxCols * MIN_COL_TWIPS);

    for (const row of rows) {
      let rowDef = '\\trowd\\trgaph108\\trleft0';
      let colCursor = 0;
      for (const entry of row.cells) {
        colCursor += entry.colSpan;
        const rightTwips = Math.round((colCursor / maxCols) * totalWidth);
        const vmerge = entry.vmerge === 'start' ? '\\clvmgf' : entry.vmerge === 'continue' ? '\\clvmrg' : '';
        rowDef += `${vmerge}${CELL_BORDER}${entry.isHeader ? '\\clcbpat3' : ''}\\cellx${rightTwips}`;
      }
      out += `${rowDef}\n`;
      for (const entry of row.cells) {
        const alignCmd = entry.align === 'center' ? '\\qc' : entry.align === 'right' ? '\\qr' : '\\ql';
        const content = entry.cell ? this.renderCellContent(entry.cell, tableStyle) : '';
        out += `\\pard\\intbl\\plain\\f0\\fs20${alignCmd}\\sb40\\sa40 ${entry.isHeader && content ? `{\\b ${content}}` : content}\\cell\n`;
      }
      out += '\\row\n';
    }
    return `${out}\\pard\\plain\\f0\\fs22\\sa120\\par\n`;
  }

  private renderList(listEl: Element, ordered: boolean, depth: number, quoteDepth: number, inheritedStyle: string): string {
    let out = '';
    let counter = ordered ? getOrderedListStart(listEl) : 1;
    const listStyle = `${inheritedStyle}${this.getStylePrefix(listEl, false)}`;
    const baseIndent = 360 + depth * 360 + quoteDepth * 360;
    const bullet = depth === 0 ? '\\u8226?' : depth === 1 ? '\\u9702?' : '\\u9642?';
    const quoteProps = quoteDepth > 0 ? '\\brdrl\\brdrs\\brdrw30\\brsp120\\brdrcf2' : '';

    for (const child of Array.from(listEl.children)) {
      if (child.tagName !== 'LI') continue;
      const itemStyle = `${listStyle}${this.getStylePrefix(child, false)}`;
      const checked = getChecklistState(child);
      const hanging = ordered || checked !== null ? 360 : 240;
      const marker =
        checked !== null ? (checked ? '\\u9745?\\tab ' : '\\u9744?\\tab ') : ordered ? `${counter}.\\tab ` : `${bullet}\\tab `;
      counter += 1;

      walkListItem(
        child,
        (nodes, isFirst) => {
          const rendered = wrapStyle(itemStyle, this.renderInline(trimTrailingBogusBr(nodes), true));
          if (!rendered) return false;
          const body = checked ? `{\\strike\\cf2 ${rendered}}` : rendered;
          out += isFirst
            ? `${BODY_PARA}\\li${baseIndent}\\fi-${hanging}\\tx${baseIndent}\\sa80${quoteProps} ${marker}${body}\\par\n`
            : `${BODY_PARA}\\li${baseIndent}\\sa80${quoteProps} ${body}\\par\n`;
          return true;
        },
        nested => {
          out += this.renderList(nested, nested.tagName === 'OL', depth + 1, quoteDepth, itemStyle);
        },
        () => {
          out += `${BODY_PARA}\\li${baseIndent}\\fi-${hanging}\\tx${baseIndent}\\sa80${quoteProps} ${marker}\\par\n`;
        }
      );
    }
    return out;
  }

  renderBlocks(container: Element, quoteDepth = 0, inheritedStyle = ''): string {
    const quotePrefix = quoteDepth > 0 ? `\\li${quoteDepth * 440}\\ri240\\brdrl\\brdrs\\brdrw30\\brsp120\\brdrcf2\\cf2` : '';
    let out = '';
    let inlineBuf: Node[] = [];

    const flushInline = (sa = 80) => {
      if (inlineBuf.length === 0) return;
      const rendered = wrapStyle(inheritedStyle, this.renderInline(trimTrailingBogusBr(inlineBuf), true));
      inlineBuf = [];
      if (rendered) out += `${BODY_PARA}${quotePrefix}\\sa${sa} ${rendered}\\par\n`;
    };

    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) { inlineBuf.push(child); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (DROP_ELEMENTS.has(el.tagName)) continue;
      if (!BLOCK_ELEMENTS.has(el.tagName)) { inlineBuf.push(el); continue; }

      flushInline(60);
      const tag = el.tagName;
      const elStyle = `${inheritedStyle}${this.getStylePrefix(el, false)}`;

      if (tag === 'HR') {
        out += '\\pard\\plain\\sb120\\sa140\\brdrb\\brdrs\\brdrw10\\brdrcf2 \\par\n';
      } else if (tag === 'PRE') {
        const raw = trimBlankLines((el.textContent || '').replace(/\r\n?/g, '\n'));
        if (raw) out += `\\pard\\plain\\f1\\fs19\\li${240 + quoteDepth * 360}\\ri240\\sb100\\sa140 ${wrapStyle(elStyle, escapeRtfText(raw, true))}\\par\n`;
      } else if (tag === 'TABLE') {
        out += this.renderTable(el, inheritedStyle);
      } else if (tag === 'BLOCKQUOTE') {
        out += this.renderBlocks(el, quoteDepth + 1, elStyle);
      } else if (tag === 'UL' || tag === 'OL') {
        out += this.renderList(el, tag === 'OL', 0, quoteDepth, inheritedStyle);
      } else if (HEADING_RTF[tag]) {
        const spec = HEADING_RTF[tag];
        const rendered = wrapStyle(elStyle, this.renderInline(trimTrailingBogusBr(Array.from(el.childNodes)), true));
        if (rendered) {
          const bkmk = toBookmarkName(el.textContent || '');
          const wrapped =
            bkmk && !this.usedBookmarks.has(bkmk)
              ? (this.usedBookmarks.add(bkmk), `{\\*\\bkmkstart ${bkmk}}${rendered}{\\*\\bkmkend ${bkmk}}`)
              : rendered;
          out += `\\pard\\plain\\f0\\fs${spec.fs}\\b${spec.italic ? '\\i' : ''}\\keepn\\sb${spec.sb}\\sa${spec.sa}${quotePrefix} ${wrapped}\\par\n`;
        }
      } else if (tag === 'P' || tag === 'DIV') {
        const checked = tag === 'DIV' ? getChecklistState(el) : null;
        if (checked !== null) {
          const rendered = wrapStyle(elStyle, this.renderInline(trimTrailingBogusBr(Array.from(el.childNodes)), true));
          if (rendered) {
            const marker = checked ? '\\u9745?\\tab ' : '\\u9744?\\tab ';
            const body = checked ? `{\\strike\\cf2 ${rendered}}` : rendered;
            const checkIndent = 360 + quoteDepth * 360;
            out += `${BODY_PARA}\\li${checkIndent}\\fi-360\\tx${checkIndent}\\sa80${quotePrefix} ${marker}${body}\\par\n`;
          }
        } else if (isBlankBrOnlyElement(el)) {
          out += `${BODY_PARA}\\sa${tag === 'P' ? 80 : 60} \\par\n`;
        } else if (hasBlockChild(el)) {
          out += this.renderBlocks(el, quoteDepth, elStyle);
        } else {
          const rendered = wrapStyle(elStyle, this.renderInline(trimTrailingBogusBr(Array.from(el.childNodes)), true));
          if (rendered) out += `${BODY_PARA}${quotePrefix}\\sa${tag === 'P' ? 140 : 60} ${rendered}\\par\n`;
        }
      } else {
        out += this.renderBlocks(el, quoteDepth, elStyle);
      }
    }
    flushInline(80);
    return out;
  }

  build(bodyRtf: string): string {
    const colorTable = `;${this.colors.map(([r, g, b]) => `\\red${r}\\green${g}\\blue${b};`).join('')}`;
    return [
      '{\\rtf1\\ansi\\ansicpg1252\\deff0\\nouicompat',
      '{\\fonttbl{\\f0\\fswiss\\fcharset0 Arial;}{\\f1\\fmodern\\fcharset0 Courier New;}}',
      `{\\colortbl${colorTable}}`,
      '\\viewkind4\\uc1\\pard\\plain\\f0\\fs22\\sl276\\slmult1',
      bodyRtf.trimEnd(),
      '}',
    ].join('\n');
  }
}

export const noteToRtf = (note: Pick<Note, 'title' | 'content'>): string => {
  const builder = new RtfBuilder();
  const title = (note.title || '').trim();
  const parsed = getOrderedTextBlocks(note).map(block => ({ block, body: parseHtmlBody(block.content) }));

  let bodyRtf = '';
  if (title && !startsWithMatchingH1(parsed[0]?.body, title)) {
    bodyRtf += `\\pard\\plain\\f0\\fs40\\b\\keepn\\sb0\\sa180 ${escapeRtfText(title)}\\par\n`;
  }

  let emittedBlockCount = 0;
  for (const { block, body } of parsed) {
    const baseStyle = `${block.bold ? '\\b ' : ''}${block.italic ? '\\i ' : ''}`;
    const blockRtf = builder.renderBlocks(body, 0, baseStyle);
    if (!blockRtf) continue;
    if (emittedBlockCount > 0) bodyRtf += `${BODY_PARA}\\sa100 \\par\n`;
    bodyRtf += blockRtf;
    emittedBlockCount += 1;
  }
  return builder.build(bodyRtf);
};

export const downloadNote = (note: Pick<Note, 'title' | 'content'>, format: ExportFormat): string => {
  const filename = buildExportFilename(note.title, format);
  const payload = format === 'rtf' ? noteToRtf(note) : noteToPlainText(note);
  const blob = new Blob([payload], { type: format === 'rtf' ? 'application/rtf' : 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();

  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return filename;
};
