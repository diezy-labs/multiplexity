'use client';
import { createContext, useEffect, useRef, useId, useState } from 'react';
import { IconButton } from './ui';

export const DialogPortalContext = createContext<HTMLElement | null>(null);

export default function Dialog({
  title,
  onClose,
  children,
  className = 'max-w-lg',
  dismissible = true,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  dismissible?: boolean;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    dismissibleRef.current = dismissible;
  }, [dismissible]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    setPortalTarget(dialog);
    // Captured before showModal moves focus; React unmounts the dialog on close, so the browser's own restore does not run.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (!dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }

    const handleCancel = (e: Event) => {
      if (!dismissibleRef.current) e.preventDefault();
    };
    const handleClose = () => {
      if (!dismissibleRef.current && typeof dialog.showModal === 'function') {
        dialog.showModal();
        return;
      }
      dialog.returnValue = '';
      closeRef.current();
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);

    // Fallback light-dismiss when closedby="any" is unsupported (e.g. Safari)
    let cleanupBackdrop: (() => void) | undefined;
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = outside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (dismissibleRef.current && pressedOutside && outside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      cleanupBackdrop = () => {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      cleanupBackdrop?.();
      if (dialog.open && typeof dialog.close === 'function') {
        dialog.close();
      }
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={titleId}
      {...({ closedby: dismissible ? 'any' : 'none' } as Record<string, string>)}
      className={`ui-dialog m-auto w-[calc(100%-2rem)] ${className} max-h-[90dvh] overflow-y-auto rounded-2xl p-5`}
    >
      <DialogPortalContext.Provider value={portalTarget}>
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 id={titleId} className="text-base font-semibold tracking-tight">
            {title}
          </h2>
          <IconButton
            icon="x"
            size="sm"
            variant="ghost"
            ariaLabel="Close"
            disabled={!dismissible}
            onClick={() => {
              if (dismissible) dialogRef.current?.close();
            }}
            className="text-[var(--ui-text-muted)]"
          />
        </div>
        {children}
      </DialogPortalContext.Provider>
    </dialog>
  );
}
