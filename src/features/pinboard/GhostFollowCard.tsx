import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { currentPageAssets } from '../../engine/backlinks';
import { useI18n } from '../../i18n';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import type { InlineCitation, PaperAsset, PinnedItem } from '../../types/paper';

export interface GhostFollowCardProps {
  currentPage: number;
  citations: InlineCitation[];
  assetsMap: Record<string, PaperAsset>;
  items: PinnedItem[];
  paperKey: string;
  visible: boolean;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  toWorld: (clientX: number, clientY: number) => { x: number; y: number };
  onPinAsset: (asset: PaperAsset, dropPos?: { x: number; y: number }) => void;
  onVisibilityChange?: (shown: boolean) => void;
}

export function GhostFollowCard({
  currentPage,
  citations,
  assetsMap,
  items,
  paperKey,
  visible,
  viewportRef,
  toWorld,
  onPinAsset,
  onVisibilityChange,
}: GhostFollowCardProps) {
  const { t } = useI18n();
  const autoSyncEnabled = usePreferencesStore((s) => s.autoSyncEnabled);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const theme = usePreferencesStore((s) => s.theme);

  const [assetIdx, setAssetIdx] = useState(0);
  const [dismissedPages, setDismissedPages] = useState<ReadonlySet<string>>(() => new Set());
  const previewElRef = useRef<HTMLDivElement | null>(null);

  const pageDismissKey = `${paperKey}:${currentPage}`;

  // Canonical asset.key filtering layered on top of currentPageAssets
  const assets = useMemo(() => {
    const raw = currentPageAssets(currentPage, citations, assetsMap, items);
    if (raw.length === 0) return raw;
    const pinnedKeys = new Set<string>();
    for (const item of items) {
      pinnedKeys.add(item.id);
      if (item.assetKey) pinnedKeys.add(item.assetKey);
    }
    return raw.filter((asset) => !pinnedKeys.has(asset.key));
  }, [currentPage, citations, assetsMap, items]);

  // Reset pager when switching page or paper
  useEffect(() => {
    setAssetIdx(0);
  }, [pageDismissKey]);

  // Clean up any stray floating preview on unmount
  useEffect(
    () => () => {
      previewElRef.current?.remove();
      previewElRef.current = null;
    },
    [],
  );

  const clampedIdx = Math.max(0, Math.min(Math.max(0, assets.length - 1), assetIdx));
  const activeAsset = assets[clampedIdx];
  const isDismissed = dismissedPages.has(pageDismissKey);
  const isShown = Boolean(visible && autoSyncEnabled && !isDismissed && activeAsset);

  useEffect(() => {
    onVisibilityChange?.(isShown);
  }, [isShown, onVisibilityChange]);

  const handleDismiss = () => {
    setDismissedPages((prev) => {
      const next = new Set(prev);
      next.add(pageDismissKey);
      return next;
    });
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !activeAsset) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button')) return;

    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const asset = activeAsset;
    let preview: HTMLDivElement | null = null;

    const cleanupPreview = () => {
      if (preview) {
        preview.remove();
        preview = null;
        previewElRef.current = null;
      }
    };

    const onMove = (m: PointerEvent) => {
      const dist = Math.hypot(m.clientX - startX, m.clientY - startY);
      if (!preview && dist > 8) {
        preview = document.createElement('div');
        preview.className = 'refpin-drag-follow-ghost';
        preview.dataset.ghostDragPreview = 'true';
        preview.textContent = asset.label;
        document.body.appendChild(preview);
        previewElRef.current = preview;
      }
      if (preview) {
        preview.style.transform = `translate3d(${Math.round(m.clientX - 105)}px, ${Math.round(m.clientY - 22)}px, 0)`;
      }
    };

    const onUp = (u: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);

      const hadPreview = Boolean(preview);
      cleanupPreview();

      const vr = viewportRef.current?.getBoundingClientRect();
      const insideCanvas = Boolean(
        vr &&
          vr.width > 0 &&
          vr.height > 0 &&
          u.clientX >= vr.left &&
          u.clientX <= vr.right &&
          u.clientY >= vr.top &&
          u.clientY <= vr.bottom,
      );
      const dragDist = Math.hypot(u.clientX - startX, u.clientY - startY);

      if (insideCanvas && dragDist > 24) {
        const pt = toWorld(u.clientX, u.clientY);
        onPinAsset(asset, { x: Math.round(pt.x - 128), y: Math.round(pt.y - 45) });
      } else if (hadPreview) {
        useOverlayStore.getState().showToast({ key: 'canvas.ghostCancelled' });
      }
    };

    const onCancel = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      cleanupPreview();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  if (!isShown || !activeAsset) {
    return null;
  }

  const useFigureMatte = keepFigureColor && activeAsset.kind === 'figure';
  const showCaption = Boolean(
    activeAsset.caption && activeAsset.caption.trim() !== activeAsset.label.trim(),
  );

  return (
    <div
      data-ghost-follow="true"
      data-ghost-asset-key={activeAsset.key}
      className="refpin-ghost-follow"
      onPointerDown={handlePointerDown}
    >
      <div className="mb-1.5 flex items-center justify-between gap-1.5 text-[10.5px] text-paper-muted">
        <span className="truncate">{t('canvas.ghostMeta', { page: currentPage })}</span>
        <div className="inline-flex shrink-0 items-center gap-1.5">
          {assets.length > 1 && (
            <span
              data-ghost-pager="true"
              className="inline-flex items-center gap-0.5 font-mono text-[10.5px]"
            >
              <button
                type="button"
                data-ghost-prev="true"
                disabled={clampedIdx <= 0}
                onClick={() => setAssetIdx((i) => Math.max(0, i - 1))}
                aria-label={t('canvas.ghostPrev')}
                className="rounded px-1 text-paper-muted transition hover:text-paper-ink disabled:opacity-35"
              >
                ‹
              </button>
              <span data-ghost-count="true">
                {clampedIdx + 1}/{assets.length}
              </span>
              <button
                type="button"
                data-ghost-next="true"
                disabled={clampedIdx >= assets.length - 1}
                onClick={() => setAssetIdx((i) => Math.min(assets.length - 1, i + 1))}
                aria-label={t('canvas.ghostNext')}
                className="rounded px-1 text-paper-muted transition hover:text-paper-ink disabled:opacity-35"
              >
                ›
              </button>
            </span>
          )}
          <button
            type="button"
            data-ghost-dismiss="true"
            onClick={handleDismiss}
            title={t('canvas.ghostDismiss')}
            aria-label={t('canvas.ghostDismiss')}
            className="rounded px-0.5 text-[11px] text-paper-muted transition hover:text-paper-ink"
          >
            ✕
          </button>
        </div>
      </div>

      {activeAsset.imageUrl && (
        <div
          data-figure-matte={useFigureMatte ? 'true' : 'false'}
          className={clsx(
            'mb-1.5 overflow-hidden rounded-md border border-[color:var(--hairline)] p-1',
            useFigureMatte
              ? theme === 'dark'
                ? 'bg-[#e8e3da]'
                : 'bg-[#fbfaf7]'
              : 'bg-paper-bg',
          )}
        >
          <img
            src={activeAsset.imageUrl}
            alt={activeAsset.label}
            draggable={false}
            style={useFigureMatte ? { filter: 'var(--fig-filter)' } : undefined}
            className={clsx(
              'max-h-14 w-full object-contain',
              !useFigureMatte && 'pdf-image',
            )}
          />
        </div>
      )}

      <div className="truncate text-[12px] font-medium text-paper-ink">{activeAsset.label}</div>
      {showCaption && (
        <p className="mt-0.5 mb-2 line-clamp-2 text-[11px] leading-[1.45] text-paper-muted">
          {activeAsset.caption}
        </p>
      )}

      <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px]">
        <span className="truncate text-paper-muted">{t('canvas.ghostHint')}</span>
        <button
          type="button"
          data-ghost-pin="true"
          onClick={() => onPinAsset(activeAsset)}
          className="shrink-0 font-medium text-paper-goldtext hover:underline"
        >
          {t('canvas.ghostPin')}
        </button>
      </div>
    </div>
  );
}
