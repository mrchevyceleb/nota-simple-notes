import React, { useEffect, useRef } from 'react';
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

  const applyRemoteContent = (el: HTMLDivElement, rawContent: string) => {
    lastCommittedHtmlRef.current = rawContent;
    const sanitized = sanitizeHtml(rawContent);
    if (el.innerHTML === sanitized) return;

    const isFocused = document.activeElement === el;
    const savedOffsets = isFocused ? getTextOffsets(el) : null;
    el.innerHTML = sanitized;
    if (isFocused && savedOffsets) {
      restoreTextOffsets(el, savedOffsets);
    }
  };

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
  }, [block.content]);

  return (
    <div
      ref={(el) => {
        ref.current = el;
        registerRef(block.id, el);
      }}
      contentEditable={isTextToolActive}
      suppressContentEditableWarning
      onMouseDown={(e) => {
        if (isTextToolActive) {
          wasFocusedOnPointerDownRef.current = document.activeElement === ref.current;
          e.stopPropagation();
        }
      }}
      onClick={(e) => {
        if (!isTextToolActive) return;
        e.stopPropagation();

        const targetEl = e.target as HTMLElement | null;

        // Open clickable links inside contentEditable unless the user Alt-clicked to edit or drag-selected text
        const anchor = targetEl?.closest<HTMLAnchorElement>('a[href]');
        if (anchor && !e.altKey) {
          const sel = window.getSelection();
          if (!sel || sel.isCollapsed) {
            const rawHref = anchor.getAttribute('href')?.trim() || '';
            try {
              const parsed = new URL(rawHref, window.location.href);
              if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
                e.preventDefault();
                window.open(parsed.href, '_blank', 'noopener,noreferrer');
                if (!wasFocusedOnPointerDownRef.current) {
                  ref.current?.blur();
                }
                return;
              }
            } catch {
              // Ignore malformed hrefs
            }
          }
        }

        // Toggle markdown checklist checkboxes when clicking the left checkbox gutter
        const checklistItem = targetEl?.closest<HTMLElement>('.checklist-item');
        if (checklistItem && ref.current?.contains(checklistItem)) {
          const rect = checklistItem.getBoundingClientRect();
          if (e.clientX - rect.left <= 36) {
            e.preventDefault();
            const isChecked = checklistItem.getAttribute('data-checked') === 'true';
            checklistItem.setAttribute('data-checked', isChecked ? 'false' : 'true');
            const html = ref.current.innerHTML;
            lastCommittedHtmlRef.current = html;
            pendingRemoteContentRef.current = null;
            onUpdate({ ...block, content: html });
            if (!wasFocusedOnPointerDownRef.current) {
              ref.current.blur();
            }
            return;
          }
        }

        onCaretActivity?.();
      }}
      onFocus={() => {
        onFocus();
        onCaretActivity?.();
      }}
      onBlur={onBlur}
      onKeyUp={() => onCaretActivity?.()}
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
        if (isComposingRef.current) return;
        const html = e.currentTarget.innerHTML;
        if (html === lastCommittedHtmlRef.current) return;
        lastCommittedHtmlRef.current = html;
        pendingRemoteContentRef.current = null;
        onUpdate({ ...block, content: html });
        onCaretActivity?.();
      }}
      data-placeholder="Start typing..."
      data-paper-surface={paperColor === 'yellow' ? 'yellow' : 'default'}
      className={`nota-prose prose prose-stone ${paperColor === 'yellow' ? 'text-charcoal' : 'dark:prose-invert'} prose-img:rounded-xl prose-img:shadow-md prose-img:my-4 w-full max-w-4xl focus:outline-none font-body break-words min-h-[3em] rounded-lg transition-all ${fontSizeClass}
        ${!block.content ? (paperColor === 'yellow' ? 'before:content-[attr(data-placeholder)] before:text-charcoal/35 before:pointer-events-none p-2 border-2 border-dashed border-charcoal/10' : 'before:content-[attr(data-placeholder)] before:text-charcoal/30 dark:before:text-text-dark/40 before:pointer-events-none p-2 border-2 border-dashed border-charcoal/10 dark:border-text-dark/10') : ''}
        ${isTextToolActive ? 'cursor-text' : 'cursor-default'}`}
      style={{ userSelect: 'text' } as React.CSSProperties}
    />
  );
};

export default EditableTextBlock;
