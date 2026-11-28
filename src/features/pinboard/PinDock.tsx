import { useMemo, useRef } from 'react';
import clsx from 'clsx';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpRight,
  ArrowUpToLine,
  ChevronDown,
  Eraser,
  Pin,
  RotateCcw,
  X,
} from 'lucide-react';
import { currentPageAssets } from '../../engine/backlinks';
import { useI18n } from '../../i18n';
import { pinTitle } from '../../i18n/pinTitle';
import { useLayoutStore } from '../../state/layoutStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import type { InlineCitation, NormalizedRect, PaperAsset, PinnedItem } from '../../types/paper';

interface PinDockProps {
  currentPage: number;
  citations: InlineCitation[];
  assetsMap: Record<string, PaperAsset>;
  items: PinnedItem[];
  onPinAsset: (asset: PaperAsset) => void;
  onUnpin: (id: string) => void;
  onToggleCollapse: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onJump: (pageNumber: number, rect?: NormalizedRect) => void;
  onExpandCrop: (id: string, direction: 'up' | 'down') => void;
  onResetCrop: (id: string) => void;
  onClear: () => void;
}

export function PinDock({
  currentPage,
  citations,
  assetsMap,
  items,
  onPinAsset,
  onUnpin,
  onToggleCollapse,
  onMove,
  onJump,
  onExpandCrop,
  onResetCrop,
  onClear,
}: PinDockProps) {
  const { t } = useI18n();
  const dockWidth = useLayoutStore((s) => s.dockWidth);
  const dockCollapsed = useLayoutStore((s) => s.dockCollapsed);
  const commitDockWidth = useLayoutStore((s) => s.commitDockWidth);
  const autoSync = usePreferencesStore((s) => s.autoSyncEnabled);
  const setAutoSync = usePreferencesStore((s) => s.setAutoSyncEnabled);

  const asideRef = useRef<HTMLElement>(null);
  const synced = useMemo(
    () => (autoSync ? currentPageAssets(currentPage, citations, assetsMap, items) : []),
    [autoSync, currentPage, citations, assetsMap, items],
  );

  if (dockCollapsed) return null;

  /** Zero-rerender pointer resize: mutates DOM width during drag and commits once on pointerup. */
  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startW = asideRef.current?.offsetWidth ?? dockWidth;
    let latestW = startW;

    const onMove = (e: PointerEvent) => {
      latestW = Math.min(620, Math.max(240, Math.round(startW + (startX - e.clientX))));
      if (asideRef.current) asideRef.current.style.width = `${latestW}px`;
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      commitDockWidth(latestW);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  return (
    <aside
      ref={asideRef}
      style={{ width: dockWidth }}
      className="relative flex h-full min-h-0 shrink-0 flex-col border-l border-paper-border bg-paper-bg"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整钉板宽度"
        onPointerDown={handleResizePointerDown}
        className="group absolute -left-1.5 top-0 z-20 flex h-full w-3 cursor-col-resize items-center justify-center"
      >
        <span className="h-10 w-1 rounded-full bg-paper-muted/50 opacity-0 transition group-hover:bg-paper-gold group-hover:opacity-100" />
      </div>

      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-paper-border px-3">
        <Pin className="h-3.5 w-3.5 text-paper-gold" />
        <span className="text-xs font-semibold text-paper-ink">
          对照钉板 <span className="font-mono text-paper-muted">({items.length})</span>
        </span>
        {items.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            title="清空钉板"
            className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-paper-muted hover:bg-paper-card hover:text-paper-gold"
          >
            <Eraser className="h-3 w-3" />
            清空
          </button>
        )}
      </div>

      <section className="shrink-0 border-b border-paper-border bg-paper-bg/70">
        <div className="flex h-8 items-center gap-2 px-3">
          <span className="text-[11px] font-medium text-paper-ink">本页引用伴读</span>
          <span className="rounded border border-paper-border bg-paper-card px-1 font-mono text-[11px]">
            {synced.length}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={autoSync}
            aria-label="本页引用伴读"
            onClick={() => setAutoSync(!autoSync)}
            className={clsx(
              'ml-auto flex h-4 w-7 items-center rounded-full px-0.5 transition',
              autoSync ? 'bg-paper-gold' : 'bg-paper-muted',
            )}
          >
            <span
              className={clsx(
                'h-3 w-3 rounded-full bg-paper-card transition-transform',
                autoSync && 'translate-x-3',
              )}
            />
          </button>
        </div>
        {autoSync && synced.length > 0 && (
          <div className="max-h-40 space-y-1.5 overflow-y-auto px-2.5 pb-2">
            {synced.map((asset) => (
              <div
                key={asset.key}
                className="flex items-center gap-2 rounded-md border border-paper-border bg-paper-card p-1.5"
              >
                {asset.imageUrl && (
                  <img
                    src={asset.imageUrl}
                    alt={asset.label}
                    className="pdf-image h-9 w-12 shrink-0 rounded border border-paper-border bg-paper-bg object-contain"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-paper-ink">{asset.label}</p>
                  <button
                    type="button"
                    onClick={() => onJump(asset.pageNumber, asset.cropRect)}
                    className="inline-flex items-center gap-0.5 font-mono text-[11px] text-paper-muted hover:text-paper-gold"
                  >
                    P.{asset.pageNumber}
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => onPinAsset(asset)}
                  className="rounded bg-paper-gold px-2 py-1 text-[11px] font-medium text-paper-card"
                >
                  钉住
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-dashed border-paper-border bg-paper-card text-paper-muted">
              <Pin className="h-4 w-4" />
            </span>
            <p className="mt-2.5 text-xs font-medium text-paper-ink">钉板还是空的</p>
            <p className="mt-1 text-xs leading-relaxed text-paper-muted">
              悬停或点击正文中的 Fig. / Table / Eq. / [ref]，可将图表钉在此处并排对照。
            </p>
          </div>
        ) : (
          items.map((item) => (
            <article
              key={item.id}
              className="group overflow-hidden rounded-xl border border-paper-border bg-paper-card shadow-paper transition hover:border-paper-goldborder"
            >
              <div className="flex items-center gap-1.5 px-2.5 py-2">
                <span className="shrink-0 rounded bg-paper-goldbg px-1.5 py-0.5 text-[10px] font-semibold uppercase text-paper-goldtext">
                  {t(`kind.${item.kind}`)}
                </span>
                <button
                  type="button"
                  onClick={() => onJump(item.pageNumber, item.cropRect)}
                  className="min-w-0 flex-1 truncate text-left text-xs font-medium text-paper-ink hover:text-paper-gold"
                >
                  {pinTitle(item)}
                </button>
                <span className="font-mono text-[11px] text-paper-muted">P.{item.pageNumber}</span>
                <button
                  type="button"
                  onClick={() => onMove(item.id, -1)}
                  className="rounded p-0.5 text-paper-muted opacity-0 hover:text-paper-ink group-hover:opacity-100"
                  aria-label="上移"
                >
                  <ArrowUp className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onMove(item.id, 1)}
                  className="rounded p-0.5 text-paper-muted opacity-0 hover:text-paper-ink group-hover:opacity-100"
                  aria-label="下移"
                >
                  <ArrowDown className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onToggleCollapse(item.id)}
                  className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
                  aria-label="折叠"
                >
                  <ChevronDown
                    className={clsx('h-3.5 w-3.5 transition-transform', item.collapsed && '-rotate-90')}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => onUnpin(item.id)}
                  className="rounded p-0.5 text-paper-muted hover:text-paper-gold"
                  aria-label="移除"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {!item.collapsed && (
                <div className="px-2.5 pb-2.5">
                  {item.imageUrl ? (
                    <div className="group/img relative overflow-hidden rounded-lg border border-paper-border bg-paper-bg">
                      <img
                        src={item.imageUrl}
                        alt={pinTitle(item)}
                        className="pdf-image max-h-[320px] w-full object-contain"
                      />
                      {item.cropRect && (
                        <div className="absolute inset-x-1.5 bottom-1.5 flex justify-center gap-1 opacity-0 transition group-hover/img:opacity-100">
                          <button
                            type="button"
                            onClick={() => onExpandCrop(item.id, 'up')}
                            className="inline-flex items-center gap-0.5 rounded bg-paper-card/95 px-1.5 py-0.5 text-[11px] text-paper-ink shadow-sm"
                          >
                            <ArrowUpToLine className="h-2.5 w-2.5" /> 上扩
                          </button>
                          <button
                            type="button"
                            onClick={() => onExpandCrop(item.id, 'down')}
                            className="inline-flex items-center gap-0.5 rounded bg-paper-card/95 px-1.5 py-0.5 text-[11px] text-paper-ink shadow-sm"
                          >
                            <ArrowDownToLine className="h-2.5 w-2.5" /> 下扩
                          </button>
                          {item.originalCropRect && (
                            <button
                              type="button"
                              onClick={() => onResetCrop(item.id)}
                              className="inline-flex items-center gap-0.5 rounded bg-paper-goldbg/95 px-1.5 py-0.5 text-[11px] text-paper-goldtext shadow-sm"
                            >
                              <RotateCcw className="h-2.5 w-2.5" /> 还原
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ) : item.reference ? (
                    <div className="rounded-lg bg-paper-bg p-2 text-xs text-paper-muted">
                      <p className="font-medium text-paper-ink">{item.reference.title}</p>
                      <p className="mt-1 line-clamp-3 text-[11px]">{item.reference.rawText}</p>
                    </div>
                  ) : item.textPreview ? (
                    <div className="rounded-lg bg-paper-bg p-2 text-xs text-paper-muted">
                      <p className="font-medium text-paper-ink">{item.subtitle}</p>
                      <p className="mt-1 line-clamp-3 text-[11px]">{item.textPreview}</p>
                    </div>
                  ) : null}

                  {item.imageUrl && item.subtitle && (
                    <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-paper-muted">
                      {item.subtitle}
                    </p>
                  )}
                </div>
              )}
            </article>
          ))
        )}
      </div>
    </aside>
  );
}
