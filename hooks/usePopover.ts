import React, { useState, useRef, useEffect, useCallback } from 'react';

interface UsePopoverOptions {
  onPositionUpdate?: (rect: DOMRect) => React.CSSProperties;
}

export const usePopover = (options?: UsePopoverOptions) => {
  const [isOpen, setIsOpen] = useState(false);
  const toggleRef = useRef<HTMLElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const onPositionUpdateRef = useRef(options?.onPositionUpdate);
  onPositionUpdateRef.current = options?.onPositionUpdate;

  const toggle = useCallback(() => setIsOpen(prev => !prev), []);
  const close = useCallback(() => setIsOpen(false), []);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        popoverRef.current && !popoverRef.current.contains(target) &&
        toggleRef.current && !toggleRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerOutside);
    document.addEventListener('touchstart', handlePointerOutside, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerOutside);
      document.removeEventListener('touchstart', handlePointerOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({});

  useEffect(() => {
    if (!isOpen || !onPositionUpdateRef.current) return;

    const updatePos = () => {
      if (toggleRef.current && onPositionUpdateRef.current) {
        setPopoverStyle(onPositionUpdateRef.current(toggleRef.current.getBoundingClientRect()));
      }
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    return () => window.removeEventListener('resize', updatePos);
  }, [isOpen]);

  return { isOpen, toggle, close, toggleRef, popoverRef, popoverStyle, setIsOpen };
};
