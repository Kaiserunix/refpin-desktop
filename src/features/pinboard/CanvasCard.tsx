import { memo, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import type { Theme } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { pinTitle } from '../../i18n/pinTitle';
import { buildFallbackBibtex, getCachedScholarMetadata } from '../../services/scholarLookup';
import type { CrossCardAccent } from '../../state/crossCanvasStore';
import { useOverlayStore } from '../../state/overlayStore';
import { DEFAULT_CANVAS_CARD_WIDTH, DEFAULT_CANVAS_NOTE_WIDTH } from '../../state/tabsStore';
import type { CanvasPortSide, CanvasScope, PinnedItem } from '../../types/paper';

export const MIN_CARD_WIDTH = 200;
export const MAX_CARD_WIDTH = 460;

export type CanvasCardItem = PinnedItem & {
  sourceFileName?: string;
  accent?: CrossCardAccent;
  sourcePaperHash?: string | null;
  sourceTabId?: string | null;
  canvasHeight?: number;
};

export interface CanvasCardProps {
  item: CanvasCardItem;
  x: number;
  y: number;
  width: number;
  zIndex: number;
  scope: CanvasScope;
  theme?: Theme;
  selected: boolean;
  keepFigureColor: boolean;
  isFreshNote?: boolean;
  getViewportScale: () => number;
  onCardPointerDown: (
    event: React.PointerEvent<HTMLElement>,
    item: CanvasCardItem,
    cardEl: HTMLElement,
  ) => void;
  onPortPointerDown: (
    event: React.PointerEvent<HTMLSpanElement>,
    cardId: string,
    port: CanvasPortSide,
  ) => void;
  onLiveGeometry: (cardId: string, x: number, y: number, width: number) => void;
  onResizeCommit: (cardId: string, width: number, x: number) => void;
  onRename: (cardId: string, nextTitle: string) => void;
  onUpdateNote: (cardId: string, nextText: string) => void;
  onAutoReclaimEmptyNote: (cardId: string) => void;
  onNoteBlur?: (cardId: string) => void;
  onJump: (item: CanvasCardItem) => void;
  onExplain: (item: CanvasCardItem) => void;
  onOpenCardMenu: (anchorEl: HTMLButtonElement, item: CanvasCardItem) => void;
}

const PORT_SIDES: readonly CanvasPortSide[] = ['t', 'r', 'b', 'l'];

function canExplainCard(item: PinnedItem): boolean {
  return item.kind !== 'reference' && item.kind !== 'glossary' && item.kind !== 'note';
}

function clampCardWidth(value: number): number {
  return Math.min(MAX_CARD_WIDTH, Math.max(MIN_CARD_WIDTH, Math.round(value)));
}

export const CanvasCard = memo(function CanvasCard({
  item,
  x,
  y,
  width,
  zIndex,
  scope,
  theme = 'light',
  selected,
  keepFigureColor,
  isFreshNote = false,
  getViewportScale,
  onCardPointerDown,
  onPortPointerDown,
  onLiveGeometry,
  onResizeCommit,
  onRename,
  onUpdateNote,
  onAutoReclaimEmptyNote,
  onNoteBlur,
  onJump,
  onExplain,
  onOpenCardMenu,
}: CanvasCardProps) {
  const { t } = useI18n();
  const cardRef = useRef<HTMLElement | null>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<number>();
  const renameCancelledRef = useRef(false);

  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [copiedBibtex, setCopiedBibtex] = useState(false);

  const displayTitle = pinTitle(item);
  const explainable = canExplainCard(item);
  const refMeta = item.reference ? getCachedScholarMetadata(item.reference) : undefined;
  const shortPaperName = (item.sourceFileName || item.paperTitle || '').replace(/\.pdf$/i, '');
  const useFigureMatte = keepFigureColor && item.kind === 'figure';
  const normalizedTitle = displayTitle.trim();
  const trimmedTextPreview = item.textPreview?.trim() ?? '';
  const trimmedSubtitle = item.subtitle?.trim() ?? '';
  const showTextPreview = Boolean(trimmedTextPreview && trimmedTextPreview !== normalizedTitle);
  const showSubtitle = Boolean(
    trimmedSubtitle &&
      trimmedSubtitle !== normalizedTitle &&
      (!showTextPreview || trimmedSubtitle !== trimmedTextPreview),
  );

  useEffect(
    () => () => {
      window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (isFreshNote && item.kind === 'note' && !item.collapsed) {
      noteTextareaRef.current?.focus();
    }
  }, [isFreshNote, item.kind, item.collapsed]);

  const openLightbox = () => {
    if (!item.imageUrl) return;
    useOverlayStore.getState().setLightboxItem({
      imageUrl: item.imageUrl,
      title: displayTitle,
      subtitle: item.subtitle,
      pageNumber: item.pageNumber,
      kind: item.kind,
    });
  };

  const handleCopyBibtex = async () => {
    if (!item.reference) return;
    const bibtex = refMeta?.bibtex || buildFallbackBibtex(item.reference);
    try {
      await navigator.clipboard.writeText(bibtex);
      setCopiedBibtex(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedBibtex(false), 1800);
      useOverlayStore.getState().showToast({ key: 'reference.bibtexCopied' });
    } catch {
      useOverlayStore.getState().showToast({ key: 'copy.failed' });
    }
  };

  const startRename = () => {
    renameCancelledRef.current = false;
    setDraftTitle(displayTitle);
    setEditingTitle(true);
  };

  const commitRename = (rawValue: string) => {
    if (renameCancelledRef.current) return;
    const trimmed = rawValue.trim();
    setEditingTitle(false);
    if (trimmed && trimmed !== displayTitle) {
      onRename(item.id, trimmed);
    }
  };

  /** Direct-DOM 60fps width resize; commits to Zustand once on pointerup. */
  const handleResizePointerDown = (
    event: React.PointerEvent<HTMLDivElement>,
    side: 'left' | 'right',
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const cardEl = cardRef.current;
    if (!cardEl) return;

    const startClientX = event.clientX;
    const startW = width;
    const startX = x;
    let latestW = startW;
    let latestX = startX;

    const onMove = (m: PointerEvent) => {
      const scale = Math.max(0.1, getViewportScale());
      const dxWorld = (m.clientX - startClientX) / scale;
      if (side === 'right') {
        latestW = clampCardWidth(startW + dxWorld);
        latestX = startX;
      } else {
        latestW = clampCardWidth(startW - dxWorld);
        latestX = Math.round(startX + (startW - latestW));
      }
      cardEl.style.width = `${latestW}px`;
      cardEl.style.left = `${latestX}px`;
      onLiveGeometry(item.id, latestX, y, latestW);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (latestW !== startW || latestX !== startX) {
        onResizeCommit(item.id, latestW, latestX);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleResizeDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const defaultWidth =
      item.kind === 'note' ? DEFAULT_CANVAS_NOTE_WIDTH : DEFAULT_CANVAS_CARD_WIDTH;
    if (cardRef.current) {
      cardRef.current.style.width = `${defaultWidth}px`;
    }
    onResizeCommit(item.id, defaultWidth, x);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, a, [data-port], [data-resize-handle]')) {
      return;
    }
    if (cardRef.current) {
      onCardPointerDown(event, item, cardRef.current);
    }
  };

  return (
    <article
      ref={cardRef}
      data-card-id={item.id}
      data-card-kind={item.kind}
      data-selected={selected ? 'true' : 'false'}
      data-collapsed={item.collapsed ? 'true' : 'false'}
      style={{
        position: 'absolute',
        left: x,
        top: y,
        width,
        zIndex,
      }}
      onPointerDown={handlePointerDown}
      className={clsx(
        'pin-card-surface refpin-pin-card',
        item.kind === 'note' && 'refpin-note-card',
        selected && 'selected',
      )}
    >
      {/* Inverse-scaled top-right hover / selected action micro-pill */}
      <div
        className="refpin-card-hover-tools"
        data-card-tools={item.id}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {item.kind !== 'note' && item.pageNumber > 0 && (
          <button
            type="button"
            data-card-jump={item.id}
            onClick={() => onJump(item)}
            title={t('pin.jumpHint')}
          >
            {t('canvas.cardJump', { page: item.pageNumber })}
          </button>
        )}

        {item.imageUrl ? (
          <button
            type="button"
            data-card-lightbox={item.id}
            onClick={openLightbox}
            title={t('lightbox.openHint')}
          >
            {t('canvas.cardLightbox')}
          </button>
        ) : item.kind === 'reference' && item.reference ? (
          <button
            type="button"
            data-card-bibtex={item.id}
            onClick={() => void handleCopyBibtex()}
            aria-label={t('reference.copyBibtex')}
            title={t('reference.copyBibtex')}
          >
            {copiedBibtex ? t('common.copied') : 'BibTeX'}
          </button>
        ) : null}

        {explainable && (
          <button
            type="button"
            data-card-ai={item.id}
            onClick={() => onExplain(item)}
            title={t('explain.assetAction')}
          >
            {t('canvas.cardAi')}
          </button>
        )}

        <button
          type="button"
          data-card-more={item.id}
          aria-haspopup="menu"
          aria-label={t('canvas.cardMore')}
          title={t('canvas.cardMore')}
          onClick={(e) => onOpenCardMenu(e.currentTarget, item)}
        >
          ⋯
        </button>
      </div>

      {/* Card body preview (hidden when collapsed) */}
      {!item.collapsed && (
        <>
          {item.imageUrl ? (
            <div
              data-figure-matte={useFigureMatte ? 'true' : 'false'}
              className={clsx(
                'mb-2.5 overflow-hidden rounded-[7px] border border-[color:var(--hairline)] p-2',
                useFigureMatte
                  ? theme === 'dark'
                    ? 'bg-[#e8e3da]'
                    : 'bg-[#fbfaf7]'
                  : 'bg-paper-bg',
              )}
              onDoubleClick={(e) => {
                e.stopPropagation();
                openLightbox();
              }}
            >
              <img
                src={item.imageUrl}
                alt={displayTitle}
                draggable={false}
                style={useFigureMatte ? { filter: 'var(--fig-filter)' } : undefined}
                className={clsx(
                  'max-h-[240px] w-full object-contain',
                  !useFigureMatte && 'pdf-image',
                )}
              />
            </div>
          ) : item.previewStatus === 'restoring' ? (
            <div className="mb-2.5 rounded-[7px] bg-[color:var(--hover-wash)] px-2.5 py-2 text-[11px] text-paper-muted">
              {t('pin.restoring')}
            </div>
          ) : item.previewStatus === 'unavailable' ? (
            <div className="mb-2.5 rounded-[7px] bg-[color:var(--hover-wash)] px-2.5 py-2 text-[11px] text-paper-muted">
              {t('pin.unavailable')}
            </div>
          ) : item.kind === 'equation' && (showTextPreview || showSubtitle) ? (
            <div className="mb-2.5 rounded-[7px] bg-[color:var(--hover-wash)] px-2.5 py-3 text-center font-serif text-[13.5px] leading-snug text-paper-ink">
              {showTextPreview ? item.textPreview : item.subtitle}
            </div>
          ) : item.reference ? (
            <div className="mb-2.5 rounded-[7px] bg-[color:var(--hover-wash)] px-2.5 py-2 text-[11px] leading-relaxed text-[color:var(--paper-ink-2)]">
              {(refMeta?.venue || refMeta?.year || refMeta?.citedByCount !== undefined) && (
                <div className="mb-1 flex flex-wrap items-center gap-1 text-[10px]">
                  {refMeta?.venue && (
                    <span className="rounded bg-paper-card px-1.5 py-0.5 text-paper-ink">
                      {refMeta.venue}
                    </span>
                  )}
                  {refMeta?.year && (
                    <span className="rounded bg-paper-card px-1.5 py-0.5 font-mono text-paper-muted">
                      {refMeta.year}
                    </span>
                  )}
                  {refMeta?.citedByCount !== undefined && (
                    <span className="rounded bg-paper-goldbg px-1.5 py-0.5 text-paper-goldtext">
                      {t('scholar.cited', { count: refMeta.citedByCount })}
                    </span>
                  )}
                </div>
              )}
              <p className="line-clamp-3">{item.reference.rawText}</p>
            </div>
          ) : item.kind !== 'note' && showTextPreview ? (
            <div className="mb-2.5 rounded-[7px] bg-[color:var(--hover-wash)] px-2.5 py-2 text-[11.5px] leading-relaxed text-[color:var(--paper-ink-2)]">
              <p className="line-clamp-4">{item.textPreview}</p>
            </div>
          ) : null}
        </>
      )}

      {/* Title & quiet meta row */}
      <div className="flex items-baseline justify-between gap-2">
        {editingTitle ? (
          <input
            type="text"
            autoFocus
            data-card-rename-input={item.id}
            value={draftTitle}
            aria-label={t('pin.renameHint')}
            onPointerDown={(e) => e.stopPropagation()}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={() => commitRename(draftTitle)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitRename(draftTitle);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                renameCancelledRef.current = true;
                setEditingTitle(false);
              }
            }}
            className="min-w-0 flex-1 rounded bg-[color:var(--hover-wash)] px-1 py-0.5 text-[12px] font-medium leading-[1.4] text-paper-ink outline-none"
          />
        ) : (
          <div
            data-card-title={item.id}
            title={t('pin.renameHint')}
            onDoubleClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              startRename();
            }}
            className="min-w-0 flex-1 truncate text-[12px] font-medium leading-[1.4] text-paper-ink"
          >
            {scope === 'cross' && item.kind !== 'note' && (
              <span
                aria-hidden="true"
                className={clsx(
                  'mr-1.5 inline-block h-[5px] w-[5px] rounded-full align-middle',
                  item.accent === 'teal' ? 'bg-[color:var(--teal)]' : 'bg-paper-gold',
                )}
              />
            )}
            {displayTitle}
          </div>
        )}

        {item.kind !== 'note' &&
          (scope === 'cross'
            ? (shortPaperName || item.pageNumber > 0) && (
                <span
                  data-card-cross-meta={item.id}
                  title={
                    shortPaperName && item.pageNumber > 0
                      ? `${shortPaperName} · p.${item.pageNumber}`
                      : shortPaperName || `p.${item.pageNumber}`
                  }
                  className="inline-flex min-w-0 max-w-[132px] shrink-0 items-baseline gap-1 font-mono text-[10.5px] text-paper-muted"
                >
                  {shortPaperName && <span className="min-w-0 truncate">{shortPaperName}</span>}
                  {shortPaperName && item.pageNumber > 0 && (
                    <span aria-hidden="true" className="shrink-0 text-[color:var(--paper-faint)]">
                      ·
                    </span>
                  )}
                  {item.pageNumber > 0 && (
                    <span className="shrink-0 whitespace-nowrap">p.{item.pageNumber}</span>
                  )}
                </span>
              )
            : item.pageNumber > 0 && (
                <span
                  data-card-page-meta={item.id}
                  className="shrink-0 whitespace-nowrap font-mono text-[10.5px] text-paper-muted"
                >
                  p.{item.pageNumber}
                </span>
              ))}
      </div>

      {/* Note textarea or quiet subtitle description */}
      {!item.collapsed &&
        (item.kind === 'note' ? (
          <textarea
            ref={noteTextareaRef}
            data-note-textarea={item.id}
            value={item.noteText ?? ''}
            placeholder={t('canvas.notePlaceholder')}
            aria-label={t('canvas.noteAriaLabel')}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => onUpdateNote(item.id, e.target.value)}
            onBlur={() => {
              if (isFreshNote && !(item.noteText ?? '').trim()) {
                onAutoReclaimEmptyNote(item.id);
              } else {
                onNoteBlur?.(item.id);
              }
            }}
            className="refpin-note-area"
          />
        ) : showSubtitle && item.kind !== 'equation' ? (
          <p
            data-card-subtitle={item.id}
            className="mt-1 line-clamp-2 text-[11.5px] leading-[1.55] text-[color:var(--paper-ink-2)]"
          >
            {item.subtitle}
          </p>
        ) : null)}

      {/* Selected edge resize handles (split top/bottom segments clear of center port notch; dblclick resets) */}
      {selected && (
        <>
          <div
            data-resize-handle="left"
            data-resize-segment="top"
            data-resize-card={item.id}
            onPointerDown={(e) => handleResizePointerDown(e, 'left')}
            onDoubleClick={handleResizeDoubleClick}
            className="refpin-card-resize-handle left top-seg"
            aria-hidden="true"
          />
          <div
            data-resize-handle="left"
            data-resize-segment="bottom"
            data-resize-card={item.id}
            onPointerDown={(e) => handleResizePointerDown(e, 'left')}
            onDoubleClick={handleResizeDoubleClick}
            className="refpin-card-resize-handle left bottom-seg"
            aria-hidden="true"
          />
          <div
            data-resize-handle="right"
            data-resize-segment="top"
            data-resize-card={item.id}
            onPointerDown={(e) => handleResizePointerDown(e, 'right')}
            onDoubleClick={handleResizeDoubleClick}
            className="refpin-card-resize-handle right top-seg"
            aria-hidden="true"
          />
          <div
            data-resize-handle="right"
            data-resize-segment="bottom"
            data-resize-card={item.id}
            onPointerDown={(e) => handleResizePointerDown(e, 'right')}
            onDoubleClick={handleResizeDoubleClick}
            className="refpin-card-resize-handle right bottom-seg"
            aria-hidden="true"
          />
        </>
      )}

      {/* 4-side connection ports (8px visual dot + 22px invisible hit halo) */}
      {PORT_SIDES.map((side) => (
        <span
          key={side}
          data-port={side}
          data-port-card={item.id}
          className={clsx('refpin-port', side)}
          onPointerDown={(e) => {
            e.stopPropagation();
            onPortPointerDown(e, item.id, side);
          }}
        />
      ))}
    </article>
  );
});
