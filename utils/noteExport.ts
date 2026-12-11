import { CanvasBlock, CanvasTextBlock, ContentBlock, Note } from '../types';
import { sanitizeHtml } from './sanitize';

export type ExportFormat = 'rtf' | 'txt';

const HEADING_FS: Record<string, number> = { H1: 36, H2: 30, H3: 26, H4: 24, H5: 22, H6: 22 };
const INLINE_RTF: Record<string, string> = {
  B: '\\b', STRONG: '\\b', I: '\\i', EM: '\\i', U: '\\ul', S: '\\strike', DEL: '\\strike', STRIKE: '\\strike', CODE: '\\f1\\fs20',
};
const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR']);
const PARA = '\\pard\\plain\\f0\\fs22\\sl264\\slmult1';

export const isEmptyTextHtml = (html: string): boolean =>
  !/<(?:img|hr|table|video|audio|iframe)\b/i.test(html) &&
  html.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/gi, ' ').trim().length === 0;

const getOrderedTextHtml = (note: Pick<Note, 'content'>): string[] =>
  (Array.isArray(note.content) ? (note.content as Array<CanvasBlock | ContentBlock>) : [])
    .map((b, idx) => {
      if (!b || (b.type !== 'canvas-text' && b.type !== 'text') || typeof b.content !== 'string' || isEmptyTextHtml(b.content)) return null;
      const pos = b.type === 'canvas-text' ? (b as CanvasTextBlock) : null;
      return { html: b.content, x: pos?.x ?? 0, y: pos?.y ?? idx * 100, idx };
    })
    .filter((b): b is NonNullable<typeof b> => b !== null)
    .sort((a, b) => a.y - b.y || a.x - b.x || a.idx - b.idx)
    .map(b => b.html);

export const buildExportFilename = (title: string | undefined, ext: ExportFormat): string => {
  const base = (title || '').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 100).trim();
  return `${base || 'Untitled Note'}.${ext}`;
};

const safeUrl = (raw: string): string | null => {
  const t = raw.trim();
  if (!/^(https?:\/\/|mailto:)/i.test(t)) return null;
  try { return new URL(t).href; } catch { return null; }
};

const rtfEsc = (text: string, keepNewlines = false): string => {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 0x5c || c === 0x7b || c === 0x7d) out += `\\${text[i]}`;
    else if (c === 0x0a) out += keepNewlines ? '\\line ' : ' ';
    else if (c === 0x09) out += '\\tab ';
    else if (c === 0x00a0) out += '\\~';
    else if (c >= 0x20 && c <= 0x7e) out += text[i];
    else if (c >= 0x80) out += `\\u${c > 0x7fff ? c - 0x10000 : c}?`;
  }
  return out;
};

const trimLines = (rtf: string): string => rtf.replace(/(?:\\line )+$/, '').trim();

const renderInlineRtf = (nodes: Node[]): string => {
  let out = '';
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      out += rtfEsc((node.textContent || '').replace(/[ \t\r\n\f]+/g, ' '));
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const tag = el.tagName;
      if (tag === 'BR') { out += '\\line '; continue; }
      const inner = renderInlineRtf(Array.from(el.childNodes));
      if (tag === 'A') {
        const url = safeUrl(el.getAttribute('href') || '');
        out += url
          ? `{\\field{\\*\\fldinst{HYPERLINK "${url.replace(/[\\"{}]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}"}}{\\fldrslt{\\ul\\cf1 ${inner.trim() || rtfEsc(url)}}}}`
          : inner;
      } else if (inner) {
        out += INLINE_RTF[tag] ? `{${INLINE_RTF[tag]} ${inner}}` : inner;
      }
    }
  }
  return out;
};

const renderListRtf = (el: Element, depth: number, quoteIndent: number): string => {
  let out = '';
  let n = el.tagName === 'OL' ? ((el as HTMLOListElement).start || 1) : 1;
  const indent = 360 + depth * 360 + quoteIndent;
  for (const li of Array.from(el.children)) {
    if (li.tagName !== 'LI') continue;
    const isTask = li.classList.contains('checklist-item') || li.hasAttribute('data-checked');
    const checked = isTask && li.getAttribute('data-checked') === 'true';
    const marker = isTask ? (checked ? '\\u9745?\\tab ' : '\\u9744?\\tab ') : el.tagName === 'OL' ? `${n}.\\tab ` : '\\u8226?\\tab ';
    n += 1;
    let seg: Node[] = [];
    let marked = false;
    const flush = () => {
      const t = trimLines(renderInlineRtf(seg));
      seg = [];
      if (!t) return;
      const body = checked ? `{\\strike\\cf2 ${t}}` : t;
      out += marked ? `${PARA}\\li${indent}\\sa60 ${body}\\par\n` : `${PARA}\\li${indent}\\fi-300\\tx${indent}\\sa60 ${marker}${body}\\par\n`;
      marked = true;
    };
    for (const node of Array.from(li.childNodes)) {
      if (node.nodeType === Node.ELEMENT_NODE && ((node as Element).tagName === 'UL' || (node as Element).tagName === 'OL')) {
        flush();
        out += renderListRtf(node as Element, depth + 1, quoteIndent);
      } else {
        seg.push(node);
      }
    }
    flush();
  }
  return out;
};

const renderBlocksRtf = (container: Element, quoteIndent = 0): string => {
  let out = '';
  let inlineBuf: Node[] = [];
  const quote = quoteIndent ? `\\li${quoteIndent}\\cf2` : '';
  const flush = (sa = 80) => {
    const text = trimLines(renderInlineRtf(inlineBuf));
    inlineBuf = [];
    if (text) out += `${PARA}${quote}\\sa${sa} ${text}\\par\n`;
  };

  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType !== Node.ELEMENT_NODE || !BLOCK_TAGS.has((child as Element).tagName)) {
      inlineBuf.push(child);
      continue;
    }
    flush(60);
    const el = child as Element;
    const tag = el.tagName;
    if (HEADING_FS[tag]) {
      const text = renderInlineRtf(Array.from(el.childNodes)).trim();
      if (text) out += `\\pard\\plain\\f0\\fs${HEADING_FS[tag]}\\b\\keepn\\sb200\\sa100 ${text}\\par\n`;
    } else if (tag === 'HR') {
      out += '\\pard\\plain\\sb100\\sa100\\brdrb\\brdrs\\brdrw10\\brdrcf2 \\par\n';
    } else if (tag === 'PRE') {
      const raw = (el.textContent || '').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
      if (raw) out += `\\pard\\plain\\f1\\fs19\\li${240 + quoteIndent}\\sa120 ${rtfEsc(raw, true)}\\par\n`;
    } else if (tag === 'BLOCKQUOTE') {
      out += renderBlocksRtf(el, quoteIndent + 440);
    } else if (tag === 'TABLE') {
      for (const row of Array.from((el as HTMLTableElement).rows || [])) {
        const cells = Array.from(row.cells).map(c => {
          const t = trimLines(renderInlineRtf(Array.from(c.childNodes)));
          return c.tagName === 'TH' && t ? `{\\b ${t}}` : t;
        });
        const tabs = cells.slice(1).map((_, i) => `\\tx${(i + 1) * 2000}`).join('');
        if (cells.length) out += `\\pard\\plain\\f0\\fs20${tabs}\\sa60 ${cells.join('\\tab ')}\\par\n`;
      }
      out += '\\pard\\plain\\f0\\fs22\\sa80 \\par\n';
    } else if (tag === 'UL' || tag === 'OL') {
      out += renderListRtf(el, 0, quoteIndent);
    } else if (Array.from(el.children).some(c => BLOCK_TAGS.has(c.tagName))) {
      out += renderBlocksRtf(el, quoteIndent);
    } else {
      const text = trimLines(renderInlineRtf(Array.from(el.childNodes)));
      out += text ? `${PARA}${quote}\\sa${tag === 'P' ? 120 : 60} ${text}\\par\n` : '\\pard\\plain\\f0\\fs22\\sa60 \\par\n';
    }
  }
  flush(80);
  return out;
};

export const noteToPlainText = (note: Pick<Note, 'title' | 'content'>): string => {
  const title = (note.title || '').trim();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:800px;white-space:normal;';
  document.body.appendChild(host);
  try {
    const sections: string[] = title ? [title] : [];
    for (const html of getOrderedTextHtml(note)) {
      host.innerHTML = sanitizeHtml(html);
      host.querySelectorAll('li').forEach(li => {
        const list = li.parentElement;
        const isTask = li.classList.contains('checklist-item') || li.hasAttribute('data-checked');
        const prefix = isTask
          ? li.getAttribute('data-checked') === 'true' ? '[x] ' : '[ ] '
          : list?.tagName === 'OL'
            ? `${((list as HTMLOListElement).start || 1) + Array.from(list.children).filter(c => c.tagName === 'LI').indexOf(li)}. `
            : '- ';
        li.prepend(document.createTextNode(prefix));
      });
      host.querySelectorAll('a[href]').forEach(a => {
        const url = safeUrl(a.getAttribute('href') || '');
        const label = (a.textContent || '').trim();
        if (url && label && !label.includes(url)) a.append(` (${url})`);
      });
      const text = host.innerText.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
      if (text) sections.push(text);
    }
    return sections.join('\n\n');
  } finally {
    host.remove();
  }
};

export const noteToRtf = (note: Pick<Note, 'title' | 'content'>): string => {
  const title = (note.title || '').trim();
  let body = title ? `\\pard\\plain\\f0\\fs40\\b\\keepn\\sb0\\sa180 ${rtfEsc(title)}\\par\n` : '';
  getOrderedTextHtml(note).forEach((html, idx) => {
    const chunk = renderBlocksRtf(new DOMParser().parseFromString(sanitizeHtml(html), 'text/html').body);
    if (!chunk) return;
    if (idx > 0 && body) body += '\\pard\\plain\\f0\\fs22\\sa80 \\par\n';
    body += chunk;
  });
  return `{\\rtf1\\ansi\\ansicpg1252\\deff0\\nouicompat\n{\\fonttbl{\\f0\\fswiss Arial;}{\\f1\\fmodern Courier New;}}\n{\\colortbl;\\red31\\green95\\blue191;\\red108\\green93\\blue80;}\n\\viewkind4\\uc1\\pard\\plain\\f0\\fs22\n${body.trimEnd()}\n}`;
};

export const downloadNote = (note: Pick<Note, 'title' | 'content'>, format: ExportFormat): string => {
  const filename = buildExportFilename(note.title, format);
  const payload = format === 'rtf' ? noteToRtf(note) : noteToPlainText(note);
  const url = URL.createObjectURL(new Blob([payload], { type: format === 'rtf' ? 'application/rtf' : 'text/plain;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return filename;
};
