import { useState, useEffect, useRef } from 'react';

export interface VisualViewportState {
  viewportHeight: number | null;
  offsetTop: number;
  isKeyboardOpen: boolean;
}

const isEditableFocused = (): boolean => {
  if (typeof document === 'undefined') return false;
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.isContentEditable
  );
};

/**
 * Tracks the live visual viewport on mobile browsers (iOS Safari + Android Chrome)
 * so fixed/flex editors resize cleanly above the on-screen keyboard and never hide
 * the bottom toolbar or active typing line.
 */
export const useVisualViewport = (enabled: boolean): VisualViewportState => {
  const maxHeightRef = useRef<{ width: number; height: number }>({
    width: typeof window !== 'undefined' ? window.innerWidth : 0,
    height: typeof window !== 'undefined' ? (window.visualViewport?.height ?? window.innerHeight) : 0,
  });

  const [state, setState] = useState<VisualViewportState>(() => ({
    viewportHeight: null,
    offsetTop: 0,
    isKeyboardOpen: false,
  }));

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      setState({ viewportHeight: null, offsetTop: 0, isKeyboardOpen: false });
      return;
    }

    const vv = window.visualViewport;

    const update = () => {
      const width = Math.round(vv ? vv.width : window.innerWidth);
      const height = Math.round(vv ? vv.height : window.innerHeight);
      const offsetTop = Math.max(0, Math.round(vv ? vv.offsetTop : 0));

      // Reset max-height baseline on orientation / width changes
      if (Math.abs(width - maxHeightRef.current.width) > 40) {
        maxHeightRef.current = { width, height };
      } else if (height > maxHeightRef.current.height) {
        maxHeightRef.current.height = height;
      }

      const layoutDiff = window.innerHeight - height;
      const baselineDiff = maxHeightRef.current.height - height;
      const isKeyboardOpen =
        layoutDiff > 100 ||
        (baselineDiff > 120 && isEditableFocused());

      setState(prev => {
        const nextHeight = vv ? height : null;
        if (
          prev.viewportHeight === nextHeight &&
          prev.offsetTop === offsetTop &&
          prev.isKeyboardOpen === isKeyboardOpen
        ) {
          return prev;
        }
        return {
          viewportHeight: nextHeight,
          offsetTop,
          isKeyboardOpen,
        };
      });
    };

    update();

    const handleFocusChange = () => {
      // Allow browser keyboard animation / visualViewport settle
      window.requestAnimationFrame(update);
      window.setTimeout(update, 180);
    };

    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    document.addEventListener('focusin', handleFocusChange);
    document.addEventListener('focusout', handleFocusChange);

    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('focusin', handleFocusChange);
      document.removeEventListener('focusout', handleFocusChange);
    };
  }, [enabled]);

  return state;
};

/**
 * Ensures the active text caret/selection stays comfortably visible inside a scrollable
 * editor container, above any bottom toolbar and virtual keyboard.
 */
export const scrollCaretIntoView = (
  scrollContainer: HTMLElement | null,
  bottomMargin = 44,
  topMargin = 24
): void => {
  if (!scrollContainer || typeof window === 'undefined') return;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;

  const range = selection.getRangeAt(0);
  if (!scrollContainer.contains(range.startContainer)) return;

  let caretRect = range.getBoundingClientRect();

  // Collapsed ranges on empty lines (e.g. <div><br></div>) often report 0x0 rect.
  if (caretRect.width === 0 && caretRect.height === 0) {
    const rects = range.getClientRects();
    if (rects.length > 0) {
      caretRect = rects[rects.length - 1];
    } else {
      const containerEl =
        range.startContainer.nodeType === Node.ELEMENT_NODE
          ? (range.startContainer as HTMLElement)
          : range.startContainer.parentElement;
      if (containerEl) {
        const elRect = containerEl.getBoundingClientRect();
        caretRect = new DOMRect(elRect.left, elRect.bottom - 24, 2, 24);
      }
    }
  }

  if (caretRect.height === 0 && caretRect.top === 0) return;

  const containerRect = scrollContainer.getBoundingClientRect();
  const maxMargin = Math.max(4, Math.floor(containerRect.height * 0.18));
  const effBottom = Math.min(bottomMargin, maxMargin);
  const effTop = Math.min(topMargin, maxMargin);
  const visibleBottom = containerRect.bottom - effBottom;
  const visibleTop = containerRect.top + effTop;

  if (caretRect.bottom > visibleBottom) {
    scrollContainer.scrollTop += Math.ceil(caretRect.bottom - visibleBottom);
  } else if (caretRect.top < visibleTop) {
    scrollContainer.scrollTop -= Math.ceil(visibleTop - caretRect.top);
  }
};
