import { useEffect, useRef, useState, type PointerEvent, type RefObject, type WheelEvent } from 'react';
import { Crop, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import type { NormalizedRect } from '../../types/paper';

export interface SnipOverlayProps {
  active: boolean;
  pageNumber?: number;
  containerRef?: RefObject<HTMLElement | null>;
  onSnip: (pageNumber: number, rect: NormalizedRect) => void;
  onCancel: () => void;
}

interface DragSelection {
  pageNumber: number;
  pageRect: DOMRect;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function SnipOverlay({
  active,
  pageNumber,
  containerRef,
  onSnip,
  onCancel,
}: SnipOverlayProps) {
  const { t } = useI18n();
  const overlayRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragSelection | null>(null);

  useEffect(() => {
    if (!active) {
      setDrag(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (overlayRef.current?.closest('[data-workspace-stage]')) return;
        e.preventDefault();
        setDrag(null);
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, onCancel]);

  if (!active) return null;

  function findTargetPage(clientX: number, clientY: number): { num: number; rect: DOMRect } | null {
    const scope: ParentNode = containerRef?.current ?? overlayRef.current?.parentElement ?? document;
    if (pageNumber !== undefined) {
      const explicit = scope.querySelector<HTMLElement>(`[data-page="${pageNumber}"]`);
      if (!explicit) return null;
      const rect = explicit.getBoundingClientRect();
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        return { num: pageNumber, rect };
      }
      return null;
    }
    const pages = scope.querySelectorAll<HTMLElement>('[data-page]');
    for (const el of pages) {
      const rect = el.getBoundingClientRect();
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        const num = Number(el.dataset.page);
        if (Number.isFinite(num) && num >= 1) {
          return { num, rect };
        }
      }
    }
    return null;
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest('[data-snip-hud]')) return;
    const hit = findTargetPage(e.clientX, e.clientY);
    if (!hit) return;

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const sx = clamp(e.clientX, hit.rect.left, hit.rect.right);
    const sy = clamp(e.clientY, hit.rect.top, hit.rect.bottom);
    setDrag({
      pageNumber: hit.num,
      pageRect: hit.rect,
      startX: sx,
      startY: sy,
      curX: sx,
      curY: sy,
    });
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!drag) return;
    const cx = clamp(e.clientX, drag.pageRect.left, drag.pageRect.right);
    const cy = clamp(e.clientY, drag.pageRect.top, drag.pageRect.bottom);
    setDrag((prev) => (prev ? { ...prev, curX: cx, curY: cy } : null));
  }

  function finishDrag(e: PointerEvent<HTMLDivElement>) {
    if (!drag) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const cx = clamp(e.clientX, drag.pageRect.left, drag.pageRect.right);
    const cy = clamp(e.clientY, drag.pageRect.top, drag.pageRect.bottom);
    const left = Math.min(drag.startX, cx);
    const top = Math.min(drag.startY, cy);
    const widthPx = Math.abs(cx - drag.startX);
    const heightPx = Math.abs(cy - drag.startY);
    const { pageRect, pageNumber: targetPage } = drag;
    setDrag(null);

    if (pageRect.width <= 0 || pageRect.height <= 0) return;
    const rect: NormalizedRect = {
      x: clamp((left - pageRect.left) / pageRect.width, 0, 1),
      y: clamp((top - pageRect.top) / pageRect.height, 0, 1),
      width: clamp(widthPx / pageRect.width, 0, 1),
      height: clamp(heightPx / pageRect.height, 0, 1),
    };
    if (widthPx >= 10 && heightPx >= 10 && rect.width >= 0.012 && rect.height >= 0.012) {
      onSnip(targetPage, rect);
    }
  }

  function handleWheel(e: WheelEvent<HTMLDivElement>) {
    const scrollTarget = containerRef?.current;
    if (!scrollTarget || drag) return;
    scrollTarget.scrollBy({ top: e.deltaY, left: e.deltaX });
  }

  const overlayRect = overlayRef.current?.getBoundingClientRect();
  const selLeft = drag && overlayRect ? Math.min(drag.startX, drag.curX) - overlayRect.left : 0;
  const selTop = drag && overlayRect ? Math.min(drag.startY, drag.curY) - overlayRect.top : 0;
  const selW = drag ? Math.abs(drag.curX - drag.startX) : 0;
  const selH = drag ? Math.abs(drag.curY - drag.startY) : 0;

  return (
    <div
      ref={overlayRef}
      role="region"
      aria-label={t('snip.selectRegion')}
      data-snip-overlay="true"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={() => setDrag(null)}
      onWheel={handleWheel}
      className="refpin-cursor-crosshair absolute inset-0 z-40 select-none bg-paper-ink/[0.04]"
    >
      <div
        data-snip-hud
        className="pointer-events-auto absolute left-1/2 top-3 z-50 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 rounded-lg border border-paper-goldborder bg-paper-card/95 px-3 py-1.5 text-xs text-paper-ink shadow-float backdrop-blur"
      >
        <Crop className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
        <span className="min-w-0 leading-snug">{t('snip.banner')}</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setDrag(null);
            onCancel();
          }}
          aria-label={t('snip.cancel')}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-paper-border px-2 py-0.5 text-[11px] text-paper-muted transition hover:bg-paper-bg hover:text-paper-ink"
        >
          <X className="h-3 w-3 shrink-0" />
          {t('common.cancel')}
        </button>
      </div>

      {drag && selW > 2 && selH > 2 && (
        <div
          style={{
            left: `${selLeft}px`,
            top: `${selTop}px`,
            width: `${selW}px`,
            height: `${selH}px`,
          }}
          className="snip-selection-box pointer-events-none absolute rounded-[2px]"
        >
          <span
            className={`absolute whitespace-nowrap rounded bg-paper-ink/90 px-1.5 py-0.5 font-mono text-[10px] text-paper-card shadow-sm ${
              overlayRect && selTop + selH + 26 > overlayRect.height ? 'left-1 top-1' : '-bottom-6 left-0'
            }`}
          >
            {t('reader.page', { page: drag.pageNumber })} · {Math.round(selW)} × {Math.round(selH)} px
          </span>
        </div>
      )}
    </div>
  );
}
