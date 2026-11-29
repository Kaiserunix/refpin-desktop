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
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  // Capture trigger focus synchronously before `<dialog>` children mount or claim autoFocus
  if (open && !wasOpenRef.current && previousFocusRef.current === null && typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active !== document.documentElement) {
      previousFocusRef.current = active;
    }
  }

  useEffect(() => {
    const dialog = ref.current;
    if (open) {
      wasOpenRef.current = true;
      if (dialog && !dialog.open) {
        dialog.showModal();
      }
      return;
    }
    if (dialog && dialog.open) {
      dialog.close();
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      const activeInDialog =
        document.activeElement instanceof HTMLElement &&
        Boolean(document.activeElement.closest('dialog[open]'));
      if (target && target.isConnected && !activeInDialog) {
        target.focus({ preventScroll: true });
      }
    }
  }, [open]);

  // Restore focus if the modal component itself unmounts while open
  useEffect(() => {
    return () => {
      if (!wasOpenRef.current) return;
      wasOpenRef.current = false;
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      const activeInDialog =
        typeof document !== 'undefined' &&
        document.activeElement instanceof HTMLElement &&
        Boolean(document.activeElement.closest('dialog[open]'));
      if (target && target.isConnected && !activeInDialog) {
        target.focus({ preventScroll: true });
      }
    };
  }, []);

  // Prevent Escape inside an open modal from leaking to underlying workspace keydown listeners
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => {
      dialog.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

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
        event.stopPropagation();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      className={clsx(
        'm-auto rounded-2xl border border-[color:var(--hairline-strong)] bg-[var(--surface-elevated)] p-0 text-paper-ink shadow-[var(--card-shadow-hover)] backdrop-blur-xl backdrop:bg-black/35 backdrop:backdrop-blur-[3px]',
        className,
      )}
    >
      {children}
    </dialog>
  );
}
