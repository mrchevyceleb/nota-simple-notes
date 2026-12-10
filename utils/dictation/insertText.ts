const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TD', 'TH', 'TR', 'UL', 'OL']);
const NO_SPACE_BEFORE = /^[\s.,!?;:)\]}'"’”]/;
const NO_SPACE_AFTER = /[\s([{'"‘“/-]$/;

function findBlockScope(node: Node, root: HTMLElement): Node {
  let cur: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((cur as Element).tagName)) return cur;
    cur = cur.parentNode;
  }
  return root;
}

function textAroundBreak(frag: DocumentFragment, fromEnd: boolean): string {
  const brs = frag.querySelectorAll('br');
  if (!brs.length) return (frag.textContent || '').replace(/\u200B/g, '');
  let out = '';
  if (fromEnd) {
    for (let cur: ChildNode | null = brs[brs.length - 1].nextSibling; cur; cur = cur.nextSibling) out += cur.textContent || '';
  } else {
    for (let cur: ChildNode | null = frag.firstChild; cur && cur !== brs[0]; cur = cur.nextSibling) out += cur.textContent || '';
  }
  return out.replace(/\u200B/g, '');
}

export function applySmartSpacing(rawText: string, charBefore: string, charAfter: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  const lead = Boolean(charBefore) && !NO_SPACE_AFTER.test(charBefore) && !NO_SPACE_BEFORE.test(trimmed);
  const trail = Boolean(charAfter) && !NO_SPACE_BEFORE.test(charAfter) && !NO_SPACE_AFTER.test(trimmed);
  return `${lead ? ' ' : ''}${trimmed}${trail ? ' ' : ''}`;
}

export function insertTextIntoEditable(el: HTMLElement, range: Range, rawText: string): Range | null {
  const beforeRange = document.createRange();
  beforeRange.setStart(findBlockScope(range.startContainer, el), 0);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const afterRange = document.createRange();
  afterRange.selectNodeContents(findBlockScope(range.endContainer, el));
  afterRange.setStart(range.endContainer, range.endOffset);

  const text = applySmartSpacing(rawText, textAroundBreak(beforeRange.cloneContents(), true).slice(-1), textAroundBreak(afterRange.cloneContents(), false).slice(0, 1));
  if (!text) return null;

  const sel = window.getSelection();
  if (el.isContentEditable && sel) {
    el.focus({ preventScroll: true });
    sel.removeAllRanges();
    sel.addRange(range);
    const prevHtml = el.innerHTML;
    try {
      if (document.execCommand('insertText', false, text) && el.innerHTML !== prevHtml && sel.rangeCount > 0) {
        return sel.getRangeAt(0).cloneRange();
      }
    } catch {}
  }

  range.deleteContents();
  const frag = document.createDocumentFragment();
  let last: Node | null = null;
  text.split('\n').forEach((line, i) => {
    if (i > 0) { const br = document.createElement('br'); frag.appendChild(br); last = br; }
    if (line) { const tn = document.createTextNode(line); frag.appendChild(tn); last = tn; }
  });
  range.insertNode(frag);
  const next = document.createRange();
  if (last?.nodeType === Node.TEXT_NODE) next.setStart(last, last.textContent?.length ?? 0);
  else if (last) next.setStartAfter(last);
  else { next.selectNodeContents(el); next.collapse(false); }
  next.collapse(true);
  if (el.isContentEditable && sel) { sel.removeAllRanges(); sel.addRange(next); }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return next;
}

export const escapePlainTextToHtml = (t: string): string =>
  t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
