'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface TooltipProps {
  readonly content: string;
  readonly side?: 'top' | 'bottom';
  readonly className?: string;
  readonly children: ReactNode;
}

/** Top-layer portal tooltip that renders above scroll containers without border clipping. */
export function Tooltip({ content, side = 'top', className = '', children }: TooltipProps) {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; placement: 'top' | 'bottom' }>({
    left: 0,
    top: 0,
    placement: side,
  });

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedTopSpace = rect.top;
    const placement: 'top' | 'bottom' = side === 'top' && estimatedTopSpace < 40 ? 'bottom' : side === 'bottom' && window.innerHeight - rect.bottom < 40 ? 'top' : side;
    const clampedLeft = Math.min(Math.max(rect.left + rect.width / 2, 48), Math.max(48, window.innerWidth - 48));
    setCoords({
      left: clampedLeft,
      top: placement === 'top' ? rect.top - 8 : rect.bottom + 8,
      placement,
    });
  }, [side]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const dismiss = () => setOpen(false);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open, updatePosition]);

  const show = () => {
    updatePosition();
    setOpen(true);
  };
  const hide = () => setOpen(false);

  return (
    <span
      ref={triggerRef}
      className={`inline-flex ${className}`.trim()}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={e => {
        if ((e.target as HTMLElement)?.matches?.(':focus-visible')) show();
      }}
      onBlur={hide}
      onMouseDown={hide}
      onClick={hide}
    >
      {children}
      {open &&
        content &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            role="tooltip"
            data-placement={coords.placement}
            className="ui-portal-tooltip"
            style={{
              left: `${coords.left}px`,
              top: `${coords.top}px`,
            }}
          >
            {content}
          </span>,
          document.body,
        )}
    </span>
  );
}

export default Tooltip;
