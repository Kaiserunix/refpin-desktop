import { useCallback, useEffect, useId, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  Check,
  Copy,
  Maximize2,
  Palette,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { useOverlayStore, type LightboxPayload } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { ModalDialog } from '../../ui/ModalDialog';

export interface FigureLightboxDialogProps {
  item?: LightboxPayload | null;
  onClose?: () => void;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.5;
const ZOOM_STEP = 0.25;

const NON_FIGURE_TITLE_RE =
  /^(?:tab(?:le|\.)?|表|eq(?:uation|\.)?|式|公式|sec(?:tion|\.)?|§|第\s*[\dIVX]+\s*节|alg(?:orithm|\.)?|算法|thm\.?|theorem|lem\.?|lemma|prop(?:osition|\.)?|def(?:inition|\.)?|cor(?:ollary|\.)?|定理|引理|命题|定义|推论)\b/i;

function isFigureLightboxItem(item: LightboxPayload): boolean {
  if (item.kind !== undefined) {
    return item.kind === 'figure';
  }
  const title = item.title?.trim() ?? '';
  if (!title) return false;
  if (NON_FIGURE_TITLE_RE.test(title)) return false;
  return /^(?:fig(?:ure|\.)?|图|chart|diagram|plot|photo|image)/i.test(title);
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

async function copyImageUrlToClipboard(imageUrl: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Clipboard image API unavailable');
  }
  const response = await fetch(imageUrl);
  const blob = await response.blob();
  if (blob.type === 'image/png') {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return;
  }
  const image = new Image();
  const objectUrl = URL.createObjectURL(blob);
  try {
    image.src = objectUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, image.naturalWidth);
    canvas.height = Math.max(1, image.naturalHeight);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(image, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) throw new Error('PNG encoding failed');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function FigureLightboxDialog({ item: propItem, onClose }: FigureLightboxDialogProps) {
  const { t } = useI18n();
  const titleId = useId();

  const storeItem = useOverlayStore((s) => s.lightboxItem);
  const setStoreItem = useOverlayStore((s) => s.setLightboxItem);
  const showToast = useOverlayStore((s) => s.showToast);

  const theme = usePreferencesStore((s) => s.theme);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const setKeepFigureColor = usePreferencesStore((s) => s.setKeepFigureColor);

  const activeItem = propItem !== undefined ? propItem : storeItem;
  const open = Boolean(activeItem);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [copiedImage, setCopiedImage] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const transformRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const copyTimerRef = useRef<number>();
  zoomRef.current = zoom;
  panRef.current = pan;

  const handleClose = useCallback(() => {
    onClose?.();
    if (propItem === undefined) {
      setStoreItem(null);
    }
  }, [onClose, propItem, setStoreItem]);

  const resetView = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    zoomRef.current = 1;
    panRef.current = { x: 0, y: 0 };
  }, []);

  const applyZoom = useCallback((nextZoom: number) => {
    const clamped = clampZoom(nextZoom);
    zoomRef.current = clamped;
    setZoom(clamped);
    if (clamped <= 1 && Math.abs(panRef.current.x) < 1 && Math.abs(panRef.current.y) < 1) {
      setPan({ x: 0, y: 0 });
    }
  }, []);

  const zoomIn = useCallback(() => {
    applyZoom(zoomRef.current + ZOOM_STEP);
  }, [applyZoom]);

  const zoomOut = useCallback(() => {
    applyZoom(zoomRef.current - ZOOM_STEP);
  }, [applyZoom]);

  // Reset zoom and pan whenever a new image opens
  useEffect(() => {
    resetView();
    setCopiedImage(false);
  }, [activeItem?.imageUrl, resetView]);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  // Non-passive mouse wheel zoom centered around the cursor position
  useEffect(() => {
    const stage = stageRef.current;
    if (!open || !stage) return;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const prevZoom = zoomRef.current;
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextZoom = clampZoom(prevZoom * factor);
      if (nextZoom === prevZoom) return;

      const rect = stage.getBoundingClientRect();
      const cursorX = event.clientX - (rect.left + rect.width / 2);
      const cursorY = event.clientY - (rect.top + rect.height / 2);
      const ratio = nextZoom / prevZoom;
      const nextPan = {
        x: Math.round(cursorX - (cursorX - panRef.current.x) * ratio),
        y: Math.round(cursorY - (cursorY - panRef.current.y) * ratio),
      };
      zoomRef.current = nextZoom;
      panRef.current = nextPan;
      setZoom(nextZoom);
      setPan(nextPan);
    };

    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [open]);

  // Keyboard zoom shortcuts (+, -, 0) while lightbox is open
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        zoomIn();
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        zoomOut();
      } else if (event.key === '0') {
        event.preventDefault();
        resetView();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, zoomIn, zoomOut, resetView]);

  // Direct-DOM drag-to-pan for 60fps interaction, committing pan state once on pointerup
  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    setDragging(true);

    const startX = event.clientX;
    const startY = event.clientY;
    const basePan = { ...panRef.current };
    let latestPan = { ...basePan };

    const onMove = (e: PointerEvent) => {
      latestPan = {
        x: Math.round(basePan.x + (e.clientX - startX)),
        y: Math.round(basePan.y + (e.clientY - startY)),
      };
      panRef.current = latestPan;
      if (transformRef.current) {
        transformRef.current.style.transform = `translate3d(${latestPan.x}px, ${latestPan.y}px, 0) scale(${zoomRef.current})`;
      }
    };

    const onEnd = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onEnd);
      target.removeEventListener('pointercancel', onEnd);
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
      setDragging(false);
      setPan(latestPan);
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onEnd);
    target.addEventListener('pointercancel', onEnd);
  };

  const handleCopyImage = async () => {
    if (!activeItem?.imageUrl) return;
    try {
      await copyImageUrlToClipboard(activeItem.imageUrl);
      setCopiedImage(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedImage(false), 1800);
      showToast({ key: 'common.copied' });
    } catch {
      showToast({ key: 'copy.failed' });
    }
  };

  const zoomPercent = Math.round(zoom * 100);
  const isFigure = activeItem ? isFigureLightboxItem(activeItem) : false;
  const useFigureMatte = keepFigureColor && isFigure;
  const canCopyImage =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.clipboard?.write) &&
    typeof ClipboardItem !== 'undefined';

  return (
    <ModalDialog
      open={open}
      onClose={handleClose}
      titleId={titleId}
      ariaLabel={t('lightbox.title')}
      className="flex h-[min(90vh,860px)] w-[min(92vw,1160px)] max-w-none flex-col overflow-hidden backdrop:bg-black/50"
    >
      {activeItem && (
        <>
          <header
            onDoubleClick={resetView}
            className="flex shrink-0 items-center gap-2 border-b border-[color:var(--hairline)] px-4 py-2.5 select-none"
          >
            <Maximize2 className="h-4 w-4 shrink-0 text-paper-gold" />
            <h2
              id={titleId}
              className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight text-paper-ink"
            >
              {activeItem.title || t('lightbox.title')}
            </h2>

            {activeItem.pageNumber > 0 && (
              <span className="shrink-0 rounded-md bg-[var(--hover-wash)] px-2 py-0.5 font-mono text-[11px] text-paper-muted">
                {t('reader.page', { page: activeItem.pageNumber })}
              </span>
            )}

            {theme !== 'light' && isFigure && (
              <button
                type="button"
                onClick={() => setKeepFigureColor(!keepFigureColor)}
                title={t('theme.keepFigureColorHint')}
                aria-pressed={keepFigureColor}
                className={clsx(
                  'inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition-colors',
                  keepFigureColor
                    ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] text-paper-goldtext'
                    : 'border-[color:var(--hairline)] bg-transparent text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                )}
              >
                <Palette className="h-3.5 w-3.5" />
                {t('theme.original')}
              </button>
            )}

            <div className="flex shrink-0 items-center gap-0.5 rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] p-0.5">
              <button
                type="button"
                onClick={zoomOut}
                disabled={zoom <= MIN_ZOOM}
                title={t('reader.zoomOut')}
                aria-label={t('reader.zoomOut')}
                className="rounded-md p-1 text-paper-ink transition-colors hover:bg-paper-card/80 disabled:opacity-35"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={resetView}
                title={t('reader.resetView')}
                className="min-w-[46px] rounded-md px-1.5 py-0.5 text-center font-mono text-[11px] font-medium text-paper-ink transition-colors hover:bg-paper-card/80"
              >
                {t('lightbox.zoomPercent', { percent: zoomPercent })}
              </button>
              <button
                type="button"
                onClick={zoomIn}
                disabled={zoom >= MAX_ZOOM}
                title={t('reader.zoomIn')}
                aria-label={t('reader.zoomIn')}
                className="rounded-md p-1 text-paper-ink transition-colors hover:bg-paper-card/80 disabled:opacity-35"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={resetView}
              title={t('reader.resetView')}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1 text-xs text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('lightbox.fit')}
            </button>

            {canCopyImage && (
              <button
                type="button"
                onClick={() => void handleCopyImage()}
                title={t('lightbox.copyImage')}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1 text-xs text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
              >
                {copiedImage ? (
                  <Check className="h-3.5 w-3.5 text-paper-gold" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedImage ? t('common.copied') : t('lightbox.copyImage')}
              </button>
            )}

            <button
              type="button"
              onClick={handleClose}
              title={t('common.close')}
              aria-label={t('common.close')}
              className="rounded-lg p-1.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          <div
            ref={stageRef}
            onPointerDown={handleStagePointerDown}
            onDoubleClick={resetView}
            className={clsx(
              'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--canvas-bg)] p-4 select-none touch-none',
              dragging ? 'refpin-cursor-grabbing' : 'refpin-cursor-grab',
            )}
          >
            <div
              ref={transformRef}
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
              className={clsx(
                'flex max-h-full max-w-full items-center justify-center will-change-transform',
                !dragging && 'transition-transform duration-100 ease-out',
              )}
            >
              <div
                data-figure-matte={useFigureMatte ? 'true' : 'false'}
                className={clsx(
                  'overflow-hidden rounded-lg border border-[color:var(--hairline)] p-1.5 shadow-[var(--paper-shadow)]',
                  useFigureMatte
                    ? theme === 'dark'
                      ? 'bg-[#e8e3da]'
                      : 'bg-[#fbfaf7]'
                    : 'bg-paper-bg',
                )}
              >
                <img
                  src={activeItem.imageUrl}
                  alt={activeItem.title || t('lightbox.title')}
                  draggable={false}
                  style={useFigureMatte ? { filter: 'var(--fig-filter)' } : undefined}
                  className={clsx(
                    'block max-h-[calc(90vh-172px)] max-w-[calc(92vw-76px)] rounded object-contain',
                    !useFigureMatte && 'pdf-image',
                  )}
                />
              </div>
            </div>
          </div>

          <footer className="flex shrink-0 flex-col gap-1 border-t border-[color:var(--hairline)] px-4 py-2.5">
            {activeItem.subtitle && (
              <p className="line-clamp-2 text-xs leading-relaxed text-[var(--paper-ink-2)]">
                {activeItem.subtitle}
              </p>
            )}
            <p className="text-[11px] text-paper-muted">{t('lightbox.help')}</p>
          </footer>
        </>
      )}
    </ModalDialog>
  );
}
