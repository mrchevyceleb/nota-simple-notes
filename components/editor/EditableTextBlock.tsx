import React, { useEffect, useRef, useState, useCallback } from 'react';
import { CanvasTextBlock } from '../../types';
import { sanitizeHtml } from '../../utils/sanitize';

interface EditableTextBlockProps {
  block: CanvasTextBlock;
  isTextToolActive: boolean;
  fontSizeClass: string;
  paperColor: 'white' | 'yellow';
  onUpdate: (block: CanvasTextBlock) => void;
  onFocus: () => void;
  onBlur: () => void;
  onCaretActivity?: () => void;
  registerRef: (id: string, el: HTMLDivElement | null) => void;
}

interface ActiveLinkAction {
  href: string;
  label: string;
  target: string;
  isFragment: boolean;
  top: number;
  left: number;
}

const getTextOffsets = (root: HTMLElement): { start: number; end: number } | null => {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;

  const measure = document.createRange();
  measure.selectNodeContents(root);
  measure.setEnd(range.startContainer, range.startOffset);
  const start = measure.toString().length;

  measure.setEnd(range.endContainer, range.endOffset);
  const end = measure.toString().length;
  return { start, end };
};

const restoreTextOffsets = (root: HTMLElement, offsets: { start: number; end: number }) => {
  const selection = window.getSelection();
  if (!selection) return;

  const totalLen = (root.textContent || '').length;
  const startTarget = Math.min(offsets.start, totalLen);
  const endTarget = Math.min(offsets.end, totalLen);

  const locate = (target: number): { node: Node; offset: number } => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let remaining = target;
    let lastNode: Node | null = null;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const len = node.textContent?.length ?? 0;
      if (remaining <= len) return { node, offset: remaining };
      remaining -= len;
      lastNode = node;
    }
    if (lastNode) return { node: lastNode, offset: lastNode.textContent?.length ?? 0 };
    return { node: root, offset: root.childNodes.length };
  };

  const s = locate(startTarget);
  const e = locate(endTarget);
  const range = document.createRange();
  range.setStart(s.node, s.offset);
  range.setEnd(e.node, e.offset);
  selection.removeAllRanges();
  selection.addRange(range);
};

const formatLinkLabel = (rawHref: string): string => {
  if (rawHref.startsWith('#')) return rawHref;
  if (/^mailto:/i.test(rawHref)) return rawHref.replace(/^mailto:/i, '');
  try {
    const parsed = new URL(rawHref, window.location.href);
    return parsed.hostname.replace(/^www\./, '') || rawHref;
  } catch {
    return rawHref;
  }
};

const openSafeLink = (rawHref: string, targetAttr: string) => {
  if (rawHref.startsWith('#')) {
    const targetId = rawHref.slice(1);
    if (targetId) {
      const dest = document.getElementById(targetId);
      dest?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return true;
  }

  try {
    const parsed = new URL(rawHref, window.location.href);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'mailto:') {
      return false;
    }
    if (targetAttr.toLowerCase() === '_self' && parsed.origin === window.location.origin) {
      window.location.assign(parsed.href);
      return true;
    }
    window.open(parsed.href, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    return false;
  }
};

const findCaretAnchor = (root: HTMLElement): HTMLAnchorElement | null => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const node = sel.anchorNode;
  if (!node || !root.contains(node)) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  return el?.closest<HTMLAnchorElement>('a[href]') ?? null;
};

const findCaretChecklistItem = (root: HTMLElement): HTMLElement | null => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const node = sel.anchorNode;
  if (!node || !root.contains(node)) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  const item = el?.closest<HTMLElement>('.checklist-item') ?? null;
  return item && root.contains(item) ? item : null;
};

const EditableTextBlock: React.FC<EditableTextBlockProps> = ({
  block,
  isTextToolActive,
  fontSizeClass,
  paperColor,
  onUpdate,
  onFocus,
  onBlur,
  onCaretActivity,
  registerRef,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const lastCommittedHtmlRef = useRef<string | null>(null);
  const isComposingRef = useRef(false);
  const pendingRemoteContentRef = useRef<string | null>(null);
  const wasFocusedOnPointerDownRef = useRef(false);
  const lastPointerTypeRef = useRef<string>('mouse');
  const [activeLink, setActiveLink] = useState<ActiveLinkAction | null>(null);

  const commitDomHtml = useCallback((el: HTMLDivElement) => {
    if (isComposingRef.current) return;
    const html = el.innerHTML;
    if (html === lastCommittedHtmlRef.current) return;
    lastCommittedHtmlRef.current = html;
    pendingRemoteContentRef.current = null;
    onUpdate({ ...block, content: html });
  }, [block, onUpdate]);

  const applyRemoteContent = useCallback((el: HTMLDivElement, rawContent: string) => {
    lastCommittedHtmlRef.current = rawContent;
    const sanitized = sanitizeHtml(rawContent);
    if (el.innerHTML === sanitized) return;

    const isFocused = document.activeElement === el;
    const savedOffsets = isFocused ? getTextOffsets(el) : null;
    el.innerHTML = sanitized;
    if (isFocused && savedOffsets) {
      restoreTextOffsets(el, savedOffsets);
    }
  }, []);

  const syncLinkActionFromAnchor = useCallback((anchor: HTMLAnchorElement | null) => {
    const root = ref.current;
    if (!anchor || !root || !root.contains(anchor)) {
      setActiveLink(null);
      return;
    }
    const rawHref = (anchor.getAttribute('href') || '').trim();
    if (!rawHref) {
      setActiveLink(null);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    setActiveLink({
      href: rawHref,
      label: formatLinkLabel(rawHref),
      target: anchor.getAttribute('target') || '_blank',
      isFragment: rawHref.startsWith('#'),
      top: Math.max(0, rect.top - rootRect.top - 42),
      left: Math.max(0, Math.min(rect.left - rootRect.left, Math.max(0, rootRect.width - 210))),
    });
  }, []);

  const toggleChecklistItem = useCallback((item: HTMLElement) => {
    const el = ref.current;
    if (!el || isComposingRef.current || pendingRemoteContentRef.current !== null) return;
    const isChecked = item.getAttribute('data-checked') === 'true';
    const next = isChecked ? 'false' : 'true';
    item.setAttribute('data-checked', next);
    item.setAttribute('aria-checked', next);
    commitDomHtml(el);
  }, [commitDomHtml]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (block.content === lastCommittedHtmlRef.current) return;
    if (isComposingRef.current) {
      pendingRemoteContentRef.current = block.content;
      return;
    }
    pendingRemoteContentRef.current = null;
    applyRemoteContent(el, block.content);
  }, [block.content, applyRemoteContent]);

  return (
    <div className="relative w-full max-w-4xl">
      {activeLink && isTextToolActive && (
        <div
          className="nota-link-pill absolute z-30 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold animate-fade-in"
          style={{ top: `${activeLink.top}px`, left: `${activeLink.left}px` }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openSafeLink(activeLink.href, activeLink.target);
              setActiveLink(null);
            }}
            className="inline-flex items-center gap-1 text-accent dark:text-accent-dark hover:underline max-w-[180px] truncate cursor-pointer"
            title={`Open ${activeLink.href}`}
          >
            <span>{activeLink.isFragment ? 'Jump' : 'Open'}</span>
            <span className="truncate opacity-80">{activeLink.label}</span>
            <span aria-hidden="true">↗</span>
          </button>
        </div>
      )}

      <div
        ref={(el) => {
          ref.current = el;
          registerRef(block.id, el);
        }}
        contentEditable={isTextToolActive}
        suppressContentEditableWarning
        onPointerDown={(e) => {
          if (isTextToolActive) {
            lastPointerTypeRef.current = e.pointerType || 'mouse';
            wasFocusedOnPointerDownRef.current = document.activeElement === ref.current;
          }
        }}
        onMouseDown={(e) => {
          if (isTextToolActive) {
            e.stopPropagation();
          }
        }}
        onClick={(e) => {
          if (!isTextToolActive) return;
          e.stopPropagation();

          const targetEl = e.target as HTMLElement | null;

          // Handle clickable links:
          // - Desktop click (non-Alt, collapsed selection) or touch tap when reading (unfocused): open directly.
          // - Touch tap while already focused (editing) or Alt+click on desktop: keep caret in link for editing & show floating Open pill.
          const anchor = targetEl?.closest<HTMLAnchorElement>('a[href]');
          if (anchor && ref.current?.contains(anchor)) {
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed) {
              const rawHref = (anchor.getAttribute('href') || '').trim();
              const targetAttr = anchor.getAttribute('target') || '_blank';
              const isTouchWhileEditing = lastPointerTypeRef.current === 'touch' && wasFocusedOnPointerDownRef.current;

              if (e.altKey || (isTouchWhileEditing && !e.metaKey && !e.ctrlKey)) {
                syncLinkActionFromAnchor(anchor);
                onCaretActivity?.();
                return;
              }

              if (openSafeLink(rawHref, targetAttr)) {
                e.preventDefault();
                setActiveLink(null);
                if (!wasFocusedOnPointerDownRef.current) {
                  ref.current?.blur();
                }
                return;
              }
            }
          }

          // Toggle markdown checklist checkboxes only when clicking inside the checkbox gutter (strictly clear of editable text)
          const checklistItem = targetEl?.closest<HTMLElement>('.checklist-item');
          if (checklistItem && ref.current?.contains(checklistItem)) {
            const rect = checklistItem.getBoundingClientRect();
            const computedPad = parseFloat(window.getComputedStyle(checklistItem).paddingLeft);
            const gutterMaxX = Number.isFinite(computedPad) && computedPad > 0 ? computedPad * 0.85 : 28;
            if (e.clientX - rect.left < gutterMaxX) {
              e.preventDefault();
              toggleChecklistItem(checklistItem);
              if (!wasFocusedOnPointerDownRef.current) {
                ref.current.blur();
              }
              return;
            }
          }

          setActiveLink(null);
          onCaretActivity?.();
        }}
        onKeyDown={(e) => {
          if (!isTextToolActive || !ref.current) return;
          // Keyboard toggle for checklist items (Ctrl+Enter / Cmd+Enter)
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            const checklistItem = findCaretChecklistItem(ref.current);
            if (checklistItem) {
              e.preventDefault();
              toggleChecklistItem(checklistItem);
            }
          }
        }}
        onFocus={() => {
          onFocus();
          onCaretActivity?.();
        }}
        onBlur={() => {
          setActiveLink(null);
          onBlur();
        }}
        onKeyUp={() => {
          if (ref.current) {
            syncLinkActionFromAnchor(findCaretAnchor(ref.current));
          }
          onCaretActivity?.();
        }}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          isComposingRef.current = false;
          const html = e.currentTarget.innerHTML;
          if (html !== lastCommittedHtmlRef.current) {
            pendingRemoteContentRef.current = null;
            lastCommittedHtmlRef.current = html;
            onUpdate({ ...block, content: html });
          } else if (pendingRemoteContentRef.current !== null) {
            const deferred = pendingRemoteContentRef.current;
            pendingRemoteContentRef.current = null;
            applyRemoteContent(e.currentTarget, deferred);
          }
          onCaretActivity?.();
        }}
        onInput={(e) => {
          commitDomHtml(e.currentTarget);
          onCaretActivity?.();
        }}
        data-placeholder="Start typing..."
        data-paper-surface={paperColor === 'yellow' ? 'yellow' : 'default'}
        className={`nota-prose prose prose-stone ${paperColor === 'yellow' ? 'text-charcoal' : 'dark:prose-invert'} prose-img:rounded-xl prose-img:shadow-md prose-img:my-4 w-full max-w-4xl focus:outline-none font-body break-words min-h-[3em] rounded-lg transition-all ${fontSizeClass}
          ${!block.content ? (paperColor === 'yellow' ? 'before:content-[attr(data-placeholder)] before:text-charcoal/35 before:pointer-events-none p-2 border-2 border-dashed border-charcoal/10' : 'before:content-[attr(data-placeholder)] before:text-charcoal/30 dark:before:text-text-dark/40 before:pointer-events-none p-2 border-2 border-dashed border-charcoal/10 dark:border-text-dark/10') : ''}
          ${isTextToolActive ? 'cursor-text' : 'cursor-default'}`}
        style={{ userSelect: 'text' } as React.CSSProperties}
      />
    </div>
  );
};

export default EditableTextBlock;
