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
  registerCommit?: (id: string, commit: (() => void) | null) => void;
}

interface ActiveLinkAction {
  href: string;
  label: string;
  isFragment: boolean;
  top: number;
  left: number;
}

export const getTextOffsets = (root: HTMLElement): { start: number; end: number } | null => {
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

export const restoreTextOffsets = (root: HTMLElement, offsets: { start: number; end: number }) => {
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

const slugifyHeading = (text: string): string =>
  text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');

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

const openSafeLink = (rawHref: string, targetAttr: string, root: HTMLElement | null): boolean => {
  if (rawHref.startsWith('#')) {
    if (!root) return false;
    let fragment = rawHref.slice(1).trim();
    try {
      fragment = decodeURIComponent(fragment);
    } catch {
      // Keep raw fragment if malformed percent-encoding
    }
    if (!fragment) return false;
    const normalized = slugifyHeading(fragment);
    const noteScope = root.closest<HTMLElement>('[data-editor-scroller]') || root;
    const headings = Array.from(noteScope.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'));
    const match = headings.find(h => slugifyHeading(h.textContent || '') === normalized);
    if (!match) return false;
    match.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
  registerCommit,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const pillButtonRef = useRef<HTMLButtonElement | null>(null);
  const activeAnchorRef = useRef<HTMLAnchorElement | null>(null);
  const lastCommittedHtmlRef = useRef<string | null>(null);
  const isComposingRef = useRef(false);
  const pendingRemoteContentRef = useRef<string | null>(null);
  const wasFocusedOnPointerDownRef = useRef(false);
  const lastPointerTypeRef = useRef<string>('mouse');
  const [activeLink, setActiveLink] = useState<ActiveLinkAction | null>(null);
  const [liveStatus, setLiveStatus] = useState<string>('');

  const clearActiveLink = useCallback(() => {
    activeAnchorRef.current = null;
    setActiveLink(null);
  }, []);

  const commitDomHtml = useCallback((el: HTMLDivElement) => {
    if (isComposingRef.current) return;
    const html = el.innerHTML;
    if (html === lastCommittedHtmlRef.current) return;
    lastCommittedHtmlRef.current = html;
    pendingRemoteContentRef.current = null;
    onUpdate({ ...block, content: html });
  }, [block, onUpdate]);

  useEffect(() => {
    if (!registerCommit) return;
    registerCommit(block.id, () => {
      if (ref.current) commitDomHtml(ref.current);
    });
    return () => registerCommit(block.id, null);
  }, [block.id, commitDomHtml, registerCommit]);

  const applyRemoteContent = useCallback((el: HTMLDivElement, rawContent: string) => {
    lastCommittedHtmlRef.current = rawContent;
    const sanitized = sanitizeHtml(rawContent);
    if (el.innerHTML === sanitized) return;

    const isFocused = document.activeElement === el;
    const savedOffsets = isFocused ? getTextOffsets(el) : null;
    el.innerHTML = sanitized;
    if (activeAnchorRef.current && !el.contains(activeAnchorRef.current)) {
      activeAnchorRef.current = null;
      setActiveLink(null);
    }
    if (isFocused && savedOffsets) {
      restoreTextOffsets(el, savedOffsets);
    }
  }, []);

  const syncLinkActionFromAnchor = useCallback((anchor: HTMLAnchorElement | null) => {
    const root = ref.current;
    if (!anchor || !root || !root.contains(anchor)) {
      clearActiveLink();
      return;
    }
    const rawHref = (anchor.getAttribute('href') || '').trim();
    if (!rawHref) {
      clearActiveLink();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    // Hide the pill if the anchor scrolled horizontally outside its scrollable wrapper
    const tableWrap = anchor.closest<HTMLElement>('.nota-table-wrap');
    if (tableWrap) {
      const wrapRect = tableWrap.getBoundingClientRect();
      if (rect.right <= wrapRect.left || rect.left >= wrapRect.right) {
        clearActiveLink();
        return;
      }
    }
    // Flip pill below the link whenever headroom under the sticky editor toolbar is tight
    const scroller = root.closest<HTMLElement>('[data-editor-scroller]');
    const visibleTop = scroller ? scroller.getBoundingClientRect().top : 0;
    const spaceAbove = rect.top - visibleTop;
    const top = spaceAbove < 52
      ? rect.bottom - rootRect.top + 8
      : Math.max(0, rect.top - rootRect.top - 40);

    activeAnchorRef.current = anchor;
    setActiveLink({
      href: rawHref,
      label: formatLinkLabel(rawHref),
      isFragment: rawHref.startsWith('#'),
      top,
      left: Math.max(0, Math.min(rect.left - rootRect.left, Math.max(0, rootRect.width - 210))),
    });
  }, [clearActiveLink]);

  const toggleChecklistItem = useCallback((item: HTMLElement): boolean => {
    const el = ref.current;
    if (!el || isComposingRef.current || pendingRemoteContentRef.current !== null) return false;
    const isChecked = item.getAttribute('data-checked') === 'true';
    const next = isChecked ? 'false' : 'true';
    item.setAttribute('data-checked', next);
    item.setAttribute('role', 'checkbox');
    item.setAttribute('aria-checked', next);
    const label = (item.textContent || '').trim().slice(0, 80);
    setLiveStatus(`${next === 'true' ? 'Checked' : 'Unchecked'}${label ? `: ${label}` : ' item'}`);
    commitDomHtml(el);
    return true;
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

  // Keep the floating link pill aligned (or dismissed) if a wide table or editor scrolls
  useEffect(() => {
    if (!activeLink) return;
    const handleScroll = () => {
      const anchor = activeAnchorRef.current;
      if (!anchor || !ref.current?.contains(anchor)) {
        clearActiveLink();
        return;
      }
      syncLinkActionFromAnchor(anchor);
    };
    const root = ref.current;
    root?.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleScroll);
    return () => {
      root?.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll);
    };
  }, [activeLink, clearActiveLink, syncLinkActionFromAnchor]);

  return (
    <div
      ref={containerRef}
      className="relative w-full max-w-4xl"
      onBlur={(e) => {
        const nextFocus = e.relatedTarget as Node | null;
        if (nextFocus && containerRef.current?.contains(nextFocus)) return;
        clearActiveLink();
        onBlur();
      }}
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveStatus}
      </div>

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

              if (openSafeLink(rawHref, targetAttr, ref.current)) {
                e.preventDefault();
                clearActiveLink();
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
              if (!isComposingRef.current && pendingRemoteContentRef.current === null) {
                e.preventDefault();
                toggleChecklistItem(checklistItem);
                if (!wasFocusedOnPointerDownRef.current) {
                  ref.current.blur();
                }
              }
              return;
            }
          }

          clearActiveLink();
          onCaretActivity?.();
        }}
        onKeyDown={(e) => {
          if (!isTextToolActive || !ref.current) return;
          if (e.key === 'Escape' && activeLink) {
            e.preventDefault();
            clearActiveLink();
            return;
          }
          // Move focus directly to the floating link pill on Tab even when scrollable code blocks follow in the note
          if (e.key === 'Tab' && !e.shiftKey && activeLink && pillButtonRef.current) {
            e.preventDefault();
            pillButtonRef.current.focus();
            return;
          }
          // Keyboard toggle for checklist items (Ctrl+Enter / Cmd+Enter), only when not composing or deferring remote content
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            if (isComposingRef.current || pendingRemoteContentRef.current !== null) return;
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
          if (activeAnchorRef.current) {
            syncLinkActionFromAnchor(activeAnchorRef.current);
          }
          onCaretActivity?.();
        }}
        data-placeholder="Start typing..."
        data-paper-surface={paperColor === 'yellow' ? 'yellow' : 'default'}
        className={`nota-prose prose prose-stone ${paperColor === 'yellow' ? 'text-charcoal' : 'dark:prose-invert'} prose-img:rounded-xl prose-img:shadow-md prose-img:my-4 w-full max-w-4xl focus:outline-none font-body break-words min-h-[3em] rounded-lg transition-all ${fontSizeClass}
          ${!block.content ? (paperColor === 'yellow' ? 'before:content-[attr(data-placeholder)] before:text-charcoal/35 before:pointer-events-none p-2 border-2 border-dashed border-charcoal/10' : 'before:content-[attr(data-placeholder)] before:text-charcoal/30 dark:before:text-text-dark/40 before:pointer-events-none p-2 border-2 border-dashed border-charcoal/10 dark:border-text-dark/10') : ''}
          ${isTextToolActive ? 'cursor-text' : 'cursor-default'}`}
        style={{ userSelect: 'text' } as React.CSSProperties}
      />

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
            ref={pillButtonRef}
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const isKeyboardActivation = e.detail === 0;
              const liveAnchor = activeAnchorRef.current;
              if (!liveAnchor || !ref.current?.contains(liveAnchor)) {
                clearActiveLink();
                if (isKeyboardActivation) ref.current?.focus();
                return;
              }
              const liveHref = (liveAnchor.getAttribute('href') || '').trim();
              const liveTarget = liveAnchor.getAttribute('target') || '_blank';
              if (liveHref) {
                openSafeLink(liveHref, liveTarget, ref.current);
              }
              clearActiveLink();
              if (isKeyboardActivation) {
                ref.current?.focus();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                clearActiveLink();
                ref.current?.focus();
              } else if (e.key === 'Tab' && e.shiftKey) {
                e.preventDefault();
                ref.current?.focus();
              }
            }}
            className="inline-flex items-center gap-1 text-accent dark:text-accent-dark hover:underline focus-visible:outline-2 focus-visible:outline-accent max-w-[180px] truncate cursor-pointer rounded-full"
            title={`Open ${activeLink.href}`}
          >
            <span>{activeLink.isFragment ? 'Jump' : 'Open'}</span>
            <span className="truncate opacity-80">{activeLink.label}</span>
            <span aria-hidden="true">↗</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default EditableTextBlock;
