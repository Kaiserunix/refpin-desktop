import { useEffect, useRef, type ReactNode } from 'react';
import clsx from 'clsx';

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  titleId?: string;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Native top-layer modal dialog using `<dialog>.showModal()`.
 * Uses `closedby="any"` where supported and a coordinate-based pointerdown/pointerup fallback
 * so text selection drags ending on the backdrop never accidentally dismiss the modal.
 */
export function ModalDialog({
  open,
  onClose,
  titleId,
  ariaLabel,
  className,
  children,
}: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) onClose();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-label={!titleId ? ariaLabel : undefined}
      {...({ closedby: 'any' } as Record<string, string>)}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      className={clsx(
        'm-auto rounded-xl border border-paper-border bg-paper-card p-0 text-paper-ink shadow-float backdrop:bg-black/35',
        className,
      )}
    >
      {children}
    </dialog>
  );
}
