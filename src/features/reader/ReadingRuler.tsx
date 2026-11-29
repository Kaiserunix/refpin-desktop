import { useEffect, useRef, type RefObject } from 'react';
import { useI18n } from '../../i18n';
import { usePreferencesStore } from '../../state/preferencesStore';

export interface ReadingRulerProps {
  enabled: boolean;
  containerRef?: RefObject<HTMLElement | null>;
}

const BAND_HEIGHT = 44;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function ReadingRuler({ enabled, containerRef }: ReadingRulerProps) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const topMaskRef = useRef<HTMLDivElement>(null);
  const bandRef = useRef<HTMLDivElement>(null);
  const bottomMaskRef = useRef<HTMLDivElement>(null);
  const yRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const getHost = () => rootRef.current ?? containerRef?.current ?? null;

    const applyY = (nextTop: number) => {
      const host = getHost();
      const hostH = host?.clientHeight || window.innerHeight || 600;
      const clampedTop = clamp(nextTop, 0, Math.max(0, hostH - BAND_HEIGHT));
      yRef.current = clampedTop;

      if (topMaskRef.current) {
        topMaskRef.current.style.height = `${clampedTop}px`;
      }
      if (bandRef.current) {
        bandRef.current.style.transform = `translate3d(0, ${clampedTop}px, 0)`;
      }
      if (bottomMaskRef.current) {
        bottomMaskRef.current.style.top = `${clampedTop + BAND_HEIGHT}px`;
      }
    };

    const host = getHost();
    const initialTop =
      yRef.current !== null
        ? yRef.current
        : Math.round(((host?.clientHeight || window.innerHeight || 600) - BAND_HEIGHT) * 0.36);
    applyY(initialTop);

    const pointerTarget: HTMLElement | Window =
      containerRef?.current?.parentElement ?? containerRef?.current ?? window;

    const onPointerMove = (e: Event) => {
      const pe = e as PointerEvent;
      const box = getHost()?.getBoundingClientRect();
      if (!box) return;
      if (
        pe.clientX < box.left ||
        pe.clientX > box.right ||
        pe.clientY < box.top ||
        pe.clientY > box.bottom
      ) {
        return;
      }
      applyY(pe.clientY - box.top - BAND_HEIGHT / 2);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const step = e.shiftKey ? 48 : 24;
        const current = yRef.current ?? initialTop;
        applyY(current + (e.key === 'ArrowDown' ? step : -step));
      } else if (e.key === 'Escape') {
        if (rootRef.current?.closest('[data-workspace-stage]')) return;
        e.preventDefault();
        usePreferencesStore.getState().setReadingRulerEnabled(false);
      }
    };

    const onResize = () => {
      if (yRef.current !== null) applyY(yRef.current);
    };

    pointerTarget.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      pointerTarget.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [enabled, containerRef]);

  if (!enabled) return null;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      data-reading-ruler="true"
      className="pointer-events-none absolute inset-0 z-30 select-none overflow-hidden"
    >
      <div
        ref={topMaskRef}
        className="reading-ruler-scrim absolute inset-x-0 top-0"
        style={{ height: 0 }}
      />
      <div
        ref={bandRef}
        className="reading-ruler-band absolute inset-x-0 top-0 will-change-transform"
        style={{ height: BAND_HEIGHT }}
      >
        <span className="absolute inset-y-1.5 left-1.5 w-[3px] rounded-full bg-paper-gold/75" />
      </div>
      <div
        ref={bottomMaskRef}
        className="reading-ruler-scrim absolute inset-x-0 bottom-0"
        style={{ top: BAND_HEIGHT }}
      />
      <div className="absolute bottom-3 left-3 rounded-full border border-paper-border/80 bg-paper-card/85 px-2.5 py-1 text-[11px] text-paper-muted shadow-sm backdrop-blur-sm">
        {t('ruler.hint')}
      </div>
    </div>
  );
}
