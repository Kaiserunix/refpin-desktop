import clsx from 'clsx';
import { useI18n } from '../../i18n';
import { pinTitle } from '../../i18n/pinTitle';
import type { PinnedItem } from '../../types/paper';

export interface StickyCornerDockProps {
  items: PinnedItem[];
  keepFigureColor: boolean;
  onJump: (item: PinnedItem) => void;
  onUnstick: (item: PinnedItem) => void;
  onOpenLightbox?: (item: PinnedItem) => void;
}

export function StickyCornerDock({
  items,
  keepFigureColor,
  onJump,
  onUnstick,
  onOpenLightbox,
}: StickyCornerDockProps) {
  const { t } = useI18n();

  if (items.length === 0) {
    return null;
  }

  return (
    <div
      data-sticky-corner="true"
      aria-label={t('canvas.stickyEnabled')}
      className="refpin-sticky-corner"
    >
      {items.map((item) => {
        const displayTitle = pinTitle(item);
        const formulaOrText =
          item.kind === 'note'
            ? item.noteText
            : item.textPreview ||
              item.reference?.title ||
              item.reference?.rawText ||
              (item.kind === 'equation' ? item.subtitle : undefined);

        return (
          <article
            key={item.id}
            data-sticky-card-id={item.id}
            className="refpin-sticky-chip-card"
          >
            <div className="flex items-center justify-between gap-2 text-[10.5px] text-paper-muted">
              <span className="truncate font-mono">
                {item.pageNumber > 0
                  ? t('canvas.stickyBadge', { page: item.pageNumber })
                  : t('canvas.stickyEnabled')}
              </span>
              <span className="inline-flex shrink-0 items-center gap-2">
                {item.kind !== 'note' && item.pageNumber > 0 && (
                  <button
                    type="button"
                    data-sticky-jump={item.id}
                    onClick={() => onJump(item)}
                    className="text-[color:var(--paper-ink-2)] transition hover:text-paper-ink"
                  >
                    {t('canvas.stickyJump')}
                  </button>
                )}
                <button
                  type="button"
                  data-sticky-unstick={item.id}
                  onClick={() => onUnstick(item)}
                  className="font-medium text-paper-gold transition hover:underline"
                >
                  {t('canvas.stickyUnstick')}
                </button>
              </span>
            </div>

            {item.imageUrl ? (
              <div
                className={clsx(
                  'my-1.5 max-h-[76px] overflow-hidden rounded-[6px] border border-[color:var(--hairline)] p-1',
                  keepFigureColor ? 'bg-[#fbfaf7]' : 'bg-paper-bg',
                )}
              >
                <img
                  src={item.imageUrl}
                  alt={displayTitle}
                  draggable={false}
                  onClick={() => onOpenLightbox?.(item)}
                  style={keepFigureColor ? { filter: 'var(--fig-filter)' } : undefined}
                  className={clsx(
                    'max-h-[66px] w-full object-contain',
                    onOpenLightbox && 'cursor-zoom-in',
                    !keepFigureColor && 'pdf-image',
                  )}
                />
              </div>
            ) : formulaOrText ? (
              <div
                className={clsx(
                  'my-1.5 max-h-[76px] overflow-hidden rounded-[6px] bg-[color:var(--hover-wash)] px-2 py-1.5 text-[11.5px] text-paper-ink',
                  item.kind === 'equation' && 'text-center font-serif text-[12px]',
                )}
              >
                <p className="line-clamp-3 leading-snug">{formulaOrText}</p>
              </div>
            ) : null}

            <div className="truncate text-[11.5px] font-medium text-paper-ink">
              {displayTitle}
            </div>
          </article>
        );
      })}
    </div>
  );
}
