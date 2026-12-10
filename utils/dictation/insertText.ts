const BLOCK_TAGS = new Set([
  'DIV', 'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'BLOCKQUOTE', 'PRE', 'TD', 'TH', 'TR', 'UL', 'OL',
]);

const NO_SPACE_BEFORE_RE = /^[\s.,!?;:)\]}'"’”]/;
const NO_SPACE_AFTER_RE = /[\s([{'"‘“/-]$/;

function findBlockScope(node: Node, root: HTMLElement): Node {
  let cur: Node | null = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((cur as Element).tagName)) {
      return cur;
    }
    cur = cur.parentNode;
  }
  return root;
}

function getNeighborChars(root: HTMLElement, range: Range): { before: string; after: string } {
  const startScope = findBlockScope(range.startContainer, root);
  const endScope = findBlockScope(range.endContainer, root);

  const beforeRange = document.createRange();
  beforeRange.setStart(startScope, 0);
  beforeRange.setEnd(range.startContainer, range.startOffset);

  // If a <br> precedes the cursor inside the same block, only inspect text after that <br>.
  const beforeFrag = beforeRange.cloneContents();
  const lastBr = Array.from(beforeFrag.querySelectorAll('br')).pop();
  let beforeText = '';
  if (lastBr) {
    let cur: ChildNode | null = lastBr.nextSibling;
    while (cur) {
      beforeText += cur.textContent || '';
      cur = cur.nextSibling;
    }
  } else {
    beforeText = beforeFrag.textContent || '';
  }

  const afterRange = document.createRange();
  afterRange.selectNodeContents(endScope);
  afterRange.setStart(range.endContainer, range.endOffset);

  const afterFrag = afterRange.cloneContents();
  const firstBr = afterFrag.querySelector('br');
  let afterText = '';
  if (firstBr) {
    let cur: ChildNode | null = afterFrag.firstChild;
    while (cur && cur !== firstBr) {
      afterText += cur.textContent || '';
      cur = cur.nextSibling;
    }
  } else {
    afterText = afterFrag.textContent || '';
  }

  const cleanBefore = beforeText.replace(/\u200B/g, '');
  const cleanAfter = afterText.replace(/\u200B/g, '');
  return {
    before: cleanBefore.slice(-1),
    after: cleanAfter.slice(0, 1),
  };
}

export function applySmartSpacing(rawText: string, charBefore: string, charAfter: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  const needsLeading =
    Boolean(charBefore)
    && !NO_SPACE_AFTER_RE.test(charBefore)
    && !NO_SPACE_BEFORE_RE.test(trimmed);

  const needsTrailing =
    Boolean(charAfter)
    && !NO_SPACE_BEFORE_RE.test(charAfter)
    && !NO_SPACE_AFTER_RE.test(trimmed);

  return `${needsLeading ? ' ' : ''}${trimmed}${needsTrailing ? ' ' : ''}`;
}

export function insertTextIntoEditable(
  el: HTMLElement,
  range: Range,
  rawText: string
): Range | null {
  const { before, after } = getNeighborChars(el, range);
  const textToInsert = applySmartSpacing(rawText, before, after);
  if (!textToInsert) return null;

  const selection = window.getSelection();
  if (el.isContentEditable && selection) {
    el.focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);

    const beforeHtml = el.innerHTML;
    try {
      const ok = document.execCommand('insertText', false, textToInsert);
      if (ok && el.innerHTML !== beforeHtml && selection.rangeCount > 0) {
        return selection.getRangeAt(0).cloneRange();
      }
    } catch {
      // Fall through to direct DOM insertion below.
    }
  }

  // Deterministic DOM fallback (works even if execCommand is unavailable or element is temporarily non-editable).
  range.deleteContents();
  const lines = textToInsert.split('\n');
  const fragment = document.createDocumentFragment();
  let lastInserted: Node | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) {
      const br = document.createElement('br');
      fragment.appendChild(br);
      lastInserted = br;
    }
    if (lines[i].length > 0) {
      const textNode = document.createTextNode(lines[i]);
      fragment.appendChild(textNode);
      lastInserted = textNode;
    }
  }

  range.insertNode(fragment);
  const nextRange = document.createRange();
  if (lastInserted) {
    if (lastInserted.nodeType === Node.TEXT_NODE) {
      nextRange.setStart(lastInserted, lastInserted.textContent?.length ?? 0);
    } else {
      nextRange.setStartAfter(lastInserted);
    }
  } else {
    nextRange.selectNodeContents(el);
    nextRange.collapse(false);
  }
  nextRange.collapse(true);

  if (el.isContentEditable && selection) {
    selection.removeAllRanges();
    selection.addRange(nextRange);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));

  return nextRange;
}

export function escapePlainTextToHtml(rawText: string): string {
  return rawText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');
}
