import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { Check, Copy, Trash2, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useOverlayStore } from '../../state/overlayStore';
import type { Highlight } from '../../types/paper';
import {
  HIGHLIGHT_PALETTE,
  clampFloatingPosition,
  type FloatingPosition,
  type HighlightColor,
} from '../../utils/highlights';

export interface HighlightPopoverProps {
  highlight: Highlight | null;
  anchorEl: HTMLElement | null;
  onSave: (id: string, color: Highlight['color'], note?: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export function HighlightPopover({
  highlight,
  anchorEl,
  onSave,
  onDelete,
  onClose,
}: HighlightPopoverProps) {
  const { t } = useI18n();
  const popoverRef = useRef<HTMLDivElement>(null);

  const [color, setColor] = useState<HighlightColor>(highlight?.color ?? 'amber');
  const [note, setNote] = useState(highlight?.note ?? '');
  const [copied, setCopied] = useState(false);
  const [pos, setPos] = useState<FloatingPosition>({ left: 0, top: 0, placement: 'below' });

  useEffect(() => {
    if (!highlight) return;
    setColor(highlight.color);
    setNote(highlight.note ?? '');
    setCopied(false);
  }, [highlight?.id, highlight?.color, highlight?.note, highlight?.updatedAt]);

  const recalcPosition = useCallback(() => {
    if (!highlight || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const el = popoverRef.current;
    const width = el?.offsetWidth || 320;
    const height = el?.offsetHeight || 240;
    setPos(
      clampFloatingPosition(
        {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
        width,
        height,
        {
          preferredPlacement: 'below',
          margin: 12,
          gap: 8,
        },
      ),
    );
  }, [anchorEl, highlight]);

  useLayoutEffect(() => {
    if (!highlight || !anchorEl) return;
    recalcPosition();
    const el = popoverRef.current;
    const obs =
      el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recalcPosition) : null;
    if (el && obs) obs.observe(el);
    window.addEventListener('resize', recalcPosition);
    window.addEventListener('scroll', recalcPosition, { capture: true, passive: true });
    return () => {
      obs?.disconnect();
      window.removeEventListener('resize', recalcPosition);
      window.removeEventListener('scroll', recalcPosition, true);
    };
  }, [anchorEl, highlight, recalcPosition]);

  useEffect(() => {
    if (!highlight || !anchorEl) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (popoverRef.current?.contains(event.target)) return;
      onClose();
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [anchorEl, highlight, onClose]);

  if (!highlight || !anchorEl || typeof document === 'undefined') return null;

  const handleSave = (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = note.trim();
    onSave(highlight.id, color, trimmed || undefined);
    onClose();
  };

  const handleCopyQuote = async () => {
    try {
      await navigator.clipboard.writeText(highlight.text);
      setCopied(true);
      useOverlayStore.getState().showToast(t('common.copied'));
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      useOverlayStore.getState().showToast(t('copy.failed'));
    }
  };

  const handleDelete = () => {
    const prevToastId = useOverlayStore.getState().toast?.id;
    onDelete(highlight.id);
    if (useOverlayStore.getState().toast?.id === prevToastId) {
      useOverlayStore.getState().showToast(t('highlight.deleted'));
    }
    onClose();
  };

  return createPortal(
    <div
      ref={popoverRef}
      data-highlight-popover
      role="dialog"
      aria-label={t('highlight.edit')}
      style={{ left: pos.left, top: pos.top, width: 320 }}
      className="animate-fade-in-up fixed z-50 max-w-[calc(100vw-24px)] rounded-xl border border-paper-border bg-paper-card text-xs text-paper-ink shadow-float"
    >
      <div className="flex items-center gap-2 border-b border-paper-border bg-paper-bg/60 px-3 py-2">
        <span
          data-ink={color}
          aria-hidden="true"
          className="highlight-swatch h-2.5 w-2.5 shrink-0 rounded-full"
        />
        <span className="truncate font-semibold text-paper-ink">{t('highlight.edit')}</span>
        <span className="ml-auto font-mono text-[11px] text-paper-muted">
          {t('reader.page', { page: highlight.pageNumber })}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="rounded p-0.5 text-paper-muted hover:bg-paper-card hover:text-paper-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <form onSubmit={handleSave} className="space-y-3 p-3">
        <div className="relative rounded-lg border border-paper-border bg-paper-bg/70 p-2 pr-8">
          <p className="line-clamp-3 select-text text-[11px] leading-relaxed text-paper-ink">
            {highlight.text}
          </p>
          <button
            type="button"
            onClick={() => void handleCopyQuote()}
            title={t('copy.clean')}
            aria-label={t('copy.clean')}
            className="absolute right-1.5 top-1.5 rounded p-1 text-paper-muted hover:bg-paper-card hover:text-paper-ink"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-paper-gold" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-paper-muted">
            {t('highlight.colors')}
          </span>
          <div className="flex items-center gap-1.5" role="group" aria-label={t('highlight.colors')}>
            {HIGHLIGHT_PALETTE.map((spec) => (
              <button
                key={spec.color}
                type="button"
                data-ink={spec.color}
                aria-label={t(spec.labelKey)}
                aria-pressed={color === spec.color}
                title={t(spec.labelKey)}
                onClick={() => setColor(spec.color)}
                className={clsx(
                  'highlight-swatch flex h-5 w-5 items-center justify-center rounded-full transition-transform hover:scale-110',
                  color === spec.color &&
                    'ring-2 ring-paper-ink ring-offset-1 ring-offset-paper-card',
                )}
              >
                {color === spec.color && <Check className="h-3 w-3 text-paper-ink" />}
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="text-[11px] font-medium text-paper-muted">{t('highlight.note')}</span>
          <textarea
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                handleSave();
              }
            }}
            placeholder={t('selection.notePlaceholder')}
            className="mt-1 w-full resize-y rounded-lg border border-paper-border bg-paper-bg px-2.5 py-1.5 text-xs leading-relaxed text-paper-ink outline-none placeholder:text-paper-muted focus:border-paper-gold"
          />
        </label>

        <div className="flex items-center justify-between gap-2 border-t border-paper-border pt-2.5">
          <button
            type="button"
            onClick={handleDelete}
            title={t('highlight.delete')}
            aria-label={t('highlight.delete')}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium text-paper-muted transition hover:bg-rose-500/15 hover:text-rose-500"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t('common.remove')}</span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-paper-border px-2.5 py-1.5 text-[11px] text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="rounded-lg bg-paper-ink px-3 py-1.5 text-[11px] font-medium text-paper-card transition hover:opacity-90"
            >
              {t('highlight.save')}
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}
