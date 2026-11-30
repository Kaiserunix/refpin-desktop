import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import { TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import clsx from 'clsx';
import { Check, GripVertical, Pin } from 'lucide-react';
import type { RubyTermMode, TermLookupPayload, Theme } from '../../domain/desktop';
import type { SearchMatch } from '../../engine/pageLinesCache';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import { usePreferencesStore } from '../../state/preferencesStore';
import type {
  GlossaryMention,
  Highlight,
  InlineCitation,
  NormalizedRect,
  PageTypographyScale,
  PaperAsset,
  ReaderMention,
} from '../../types/paper';
import { OverlayBlockView } from './OverlayBlockView';

export interface FlashHighlight {
  pageNumber: number;
  rect: NormalizedRect;
  token: number;
}

export interface PdfPageSheetProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  isVisible: boolean;
  pageWidth: number;
  pageHeight: number;
  citations: InlineCitation[];
  glossaryMentions: GlossaryMention[];
  highlights?: Highlight[];
  searchMatches?: SearchMatch[];
  activeMatchId?: string;
  flash?: FlashHighlight | null;
  translatedBlocks?: TranslatedBlock[];
  streamingBlocks?: Record<string, string>;
  showTranslationOverlay: boolean;
  figureRects?: NormalizedRect[];
  pageAssets?: PaperAsset[];
  pinnedAssetKeys?: Set<string>;
  snipMode?: boolean;
  keepFigureColor?: boolean;
  peekOriginal?: boolean;
  rubyTermMode?: RubyTermMode;
  onMentionHover?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave?: () => void;
  onMentionClick?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onTermClick?: (payload: TermLookupPayload, anchor: HTMLElement) => void;
  onHighlightClick?: (highlight: Highlight, anchor: HTMLElement) => void;
  onRetryBlock?: (pageNumber: number, blockId: string) => void;
  onPinAssetToCanvas?: (
    asset: PaperAsset,
    dropClientPos?: { clientX: number; clientY: number },
  ) => void;
  onDragAssetRevealCanvas?: () => void;
  onDragAssetCancel?: () => void;
}

type RgbTuple = [number, number, number];

function overlayStyle(rect: NormalizedRect): CSSProperties {
  return {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.width * 100}%`,
    height: `${rect.height * 100}%`,
  };
}

function isRectCenterInside(inner: NormalizedRect, outer: NormalizedRect): boolean {
  const cx = inner.x + inner.width / 2;
  const cy = inner.y + inner.height / 2;
  return (
    cx >= outer.x - 0.004 &&
    cx <= outer.x + outer.width + 0.004 &&
    cy >= outer.y - 0.004 &&
    cy <= outer.y + outer.height + 0.004
  );
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function computeMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

const FOOTNOTE_PREFIX_RE = /^(?:[⁰¹²³⁴⁵⁶⁷⁸⁹]+|[*†‡§])\s*\S/;

function isLikelyFootnoteBlock(b: TranslatedBlock): boolean {
  if (b.isHeading || b.isCaption || b.rect.y < 0.76) return false;
  return (
    FOOTNOTE_PREFIX_RE.test((b.translated ?? '').trim()) ||
    FOOTNOTE_PREFIX_RE.test(b.text.trim())
  );
}

/**
 * Computes a single uniform typographic scale for an entire PDF page from its
 * median body line height so every non-overflowing body paragraph shares the
 * exact same `bodyFs` & `bodyLh` (zero ransom-note font bouncing).
 */
export function computePageTypographyScale(
  blocks: readonly TranslatedBlock[],
  pageWidth: number,
  pageHeight: number,
): PageTypographyScale {
  const translatedPool = blocks.filter((b) => Boolean(b.translated));
  const pool = translatedPool.length > 0 ? translatedPool : blocks;

  const primaryBody = pool.filter(
    (b) => !b.isHeading && !b.isCaption && !isLikelyFootnoteBlock(b) && b.lineCount >= 2,
  );
  const fallbackBody =
    primaryBody.length > 0
      ? primaryBody
      : pool.filter((b) => !b.isHeading && !b.isCaption && !isLikelyFootnoteBlock(b));
  const nonHeading = fallbackBody.length > 0 ? fallbackBody : pool.filter((b) => !b.isHeading);
  const candidates = nonHeading.length > 0 ? nonHeading : pool;

  const lineHeights = candidates
    .map((b) => (b.rect.height * pageHeight) / Math.max(1, b.lineCount))
    .filter((v) => Number.isFinite(v) && v > 0);

  const medianBodyLinePx =
    lineHeights.length > 0
      ? computeMedian(lineHeights)
      : Math.max(12, pageHeight * 0.0155);

  const scaleBoost = Math.max(1, pageWidth / 820);
  const maxBodyFs = 16 * scaleBoost;
  const bodyFs = round2(Math.max(9.5, Math.min(maxBodyFs, round2(medianBodyLinePx * 0.74))));
  const bodyLh = 1.38;
  const headingFs = round2(bodyFs * 1.16);
  const headingLh = 1.28;
  const captionFs = round2(Math.max(8.8, round2(bodyFs * 0.88)));
  const captionLh = 1.32;
  const footnoteFs = round2(Math.max(8.5, round2(bodyFs * 0.84)));
  const footnoteLh = 1.28;

  return {
    bodyFs,
    bodyLh,
    headingFs,
    headingLh,
    captionFs,
    captionLh,
    footnoteFs,
    footnoteLh,
    medianBodyLinePx: round2(medianBodyLinePx),
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, width, height, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Computes exact CSS filter output for a sampled non-white paper RGB across Light, Sepia, and Dark.
 */
function transformPaperRgbForTheme(rgb: RgbTuple, theme: Theme): string {
  const [r0, g0, b0] = rgb.map((v) => v / 255);
  if (theme === 'light') {
    return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  }
  if (theme === 'sepia') {
    // Matches CSS: brightness(0.94) sepia(0.16) contrast(0.96)
    const br = clamp01(r0 * 0.94);
    const bg = clamp01(g0 * 0.94);
    const bb = clamp01(b0 * 0.94);
    const s = 0.16;
    const sr = clamp01(
      br * (0.393 + 0.607 * (1 - s)) + bg * (0.769 - 0.769 * (1 - s)) + bb * (0.189 - 0.189 * (1 - s)),
    );
    const sg = clamp01(
      br * (0.349 - 0.349 * (1 - s)) + bg * (0.686 + 0.314 * (1 - s)) + bb * (0.168 - 0.168 * (1 - s)),
    );
    const sb = clamp01(
      br * (0.272 - 0.272 * (1 - s)) + bg * (0.534 - 0.534 * (1 - s)) + bb * (0.131 + 0.869 * (1 - s)),
    );
    const cr = Math.round(clamp01(0.96 * (sr - 0.5) + 0.5) * 255);
    const cg = Math.round(clamp01(0.96 * (sg - 0.5) + 0.5) * 255);
    const cb = Math.round(clamp01(0.96 * (sb - 0.5) + 0.5) * 255);
    return `rgb(${cr}, ${cg}, ${cb})`;
  }
  // Matches CSS: invert(0.88) hue-rotate(180deg) contrast(0.95)
  const invR = r0 * 0.12 + (1 - r0) * 0.88;
  const invG = g0 * 0.12 + (1 - g0) * 0.88;
  const invB = b0 * 0.12 + (1 - b0) * 0.88;
  // W3C hue-rotate(180deg) linear sRGB matrix
  const hr = clamp01(-0.574 * invR + 1.43 * invG + 0.144 * invB);
  const hg = clamp01(0.426 * invR + 0.43 * invG + 0.144 * invB);
  const hb = clamp01(0.426 * invR + 1.43 * invG - 0.856 * invB);
  const cr = Math.round(clamp01(0.95 * (hr - 0.5) + 0.5) * 255);
  const cg = Math.round(clamp01(0.95 * (hg - 0.5) + 0.5) * 255);
  const cb = Math.round(clamp01(0.95 * (hb - 0.5) + 0.5) * 255);
  return `rgb(${cr}, ${cg}, ${cb})`;
}

/**
 * Samples the 4 outer corners of an unfiltered PDF canvas. Returns an RGB tuple ONLY when
 * all 4 corners agree on a uniform non-white paper tint; standard white paper returns null
 * so blocks use `var(--pdf-page-surface)` directly with zero theme-switch latency.
 */
function sampleNonWhitePageSurface(canvas: HTMLCanvasElement): RgbTuple | null {
  if (canvas.width < 24 || canvas.height < 24) return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const inset = Math.min(8, Math.floor(Math.min(canvas.width, canvas.height) * 0.02));
  const coords: Array<[number, number]> = [
    [inset, inset],
    [canvas.width - 1 - inset, inset],
    [inset, canvas.height - 1 - inset],
    [canvas.width - 1 - inset, canvas.height - 1 - inset],
  ];
  try {
    const samples: RgbTuple[] = coords.map(([x, y]) => {
      const data = ctx.getImageData(x, y, 1, 1).data;
      return [data[0], data[1], data[2]];
    });
    const avg: RgbTuple = [
      Math.round(samples.reduce((s, p) => s + p[0], 0) / 4),
      Math.round(samples.reduce((s, p) => s + p[1], 0) / 4),
      Math.round(samples.reduce((s, p) => s + p[2], 0) / 4),
    ];
    // Near-white standard PDF paper -> defer to exact CSS --pdf-page-surface
    if (avg[0] >= 246 && avg[1] >= 246 && avg[2] >= 246) return null;
    const uniform = samples.every(
      (p) =>
        Math.abs(p[0] - avg[0]) <= 8 &&
        Math.abs(p[1] - avg[1]) <= 8 &&
        Math.abs(p[2] - avg[2]) <= 8,
    );
    return uniform ? avg : null;
  } catch {
    return null;
  }
}

/**
 * Defensive obstacle guard when a block lacks an explicit `safeSlotRect` while `figureRects` exist.
 */
function guardBlockAgainstFigures(
  block: TranslatedBlock,
  figureRects?: NormalizedRect[],
): TranslatedBlock {
  if (block.safeSlotRect || !figureRects?.length) return block;
  let { x, y, width, height } = block.rect;
  let bottom = y + height;
  let modified = false;

  for (const fig of figureRects) {
    const overlapX = Math.min(x + width, fig.x + fig.width) - Math.max(x, fig.x);
    if (overlapX <= 0.02) continue;
    const figBottom = fig.y + fig.height;
    const overlapY = Math.min(bottom, figBottom) - Math.max(y, fig.y);
    if (overlapY <= 0.001) continue;

    // Trim the shallower colliding edge while preserving legible height
    if (y < fig.y && fig.y - y >= 0.015) {
      bottom = Math.min(bottom, Math.max(y + 0.015, fig.y - 0.003));
      modified = true;
    } else if (bottom > figBottom && bottom - figBottom >= 0.015) {
      y = Math.max(y, Math.min(bottom - 0.015, figBottom + 0.003));
      modified = true;
    }
  }

  if (!modified) return block;
  return {
    ...block,
    safeSlotRect: {
      x: clamp01(x),
      y: clamp01(y),
      width: clamp01(width),
      height: Math.max(0.012, clamp01(bottom - y)),
    },
  };
}

export const PdfPageSheet = memo(function PdfPageSheet({
  pdfDoc,
  pageNumber,
  scale,
  isVisible,
  pageWidth,
  pageHeight,
  citations,
  glossaryMentions,
  highlights,
  searchMatches,
  activeMatchId,
  flash,
  translatedBlocks,
  streamingBlocks,
  showTranslationOverlay,
  figureRects,
  pageAssets,
  pinnedAssetKeys,
  snipMode = false,
  keepFigureColor,
  peekOriginal = false,
  rubyTermMode,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
  onTermClick,
  onHighlightClick,
  onRetryBlock,
  onPinAssetToCanvas,
  onDragAssetRevealCanvas,
  onDragAssetCancel,
}: PdfPageSheetProps) {
  const { t } = useI18n();
  const theme = usePreferencesStore((s) => s.theme);
  const prefKeepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const prefRubyTermMode = usePreferencesStore((s) => s.translateProfile.rubyTermMode ?? 'smart');
  const effectiveKeepFigureColor = keepFigureColor ?? prefKeepFigureColor;
  const effectiveRubyTermMode = rubyTermMode ?? prefRubyTermMode;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const figCanvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const hotspotsRef = useRef<HTMLDivElement>(null);
  const highlightsRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLElement | null>(null);
  const hoveredAssetRef = useRef<string | null>(null);
  const draggingAssetRef = useRef<string | null>(null);
  const suppressHandleClickRef = useRef(false);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const pressRef = useRef<{ x: number; y: number; mention?: ReaderMention; dragged: boolean } | null>(
    null,
  );
  const renderedDocRef = useRef<PDFDocumentProxy | null>(null);
  const renderedKeyRef = useRef<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const [rawPaperRgb, setRawPaperRgb] = useState<RgbTuple | null>(null);
  const [hoveredAssetKey, setHoveredAssetKey] = useState<string | null>(null);
  const [draggingAssetKey, setDraggingAssetKey] = useState<string | null>(null);

  useEffect(() => () => {
    activeDragCleanupRef.current?.();
  }, []);

  const activeTranslatedBlocks = useMemo(() => {
    if (!showTranslationOverlay || !translatedBlocks?.length) return [];
    return translatedBlocks
      .filter((b) => Boolean(b.translated || b.error || (b.blockHash && streamingBlocks?.[b.blockHash])))
      .map((b) => guardBlockAgainstFigures(b, figureRects));
  }, [showTranslationOverlay, translatedBlocks, streamingBlocks, figureRects]);

  const pageTypoScale = useMemo(
    () =>
      activeTranslatedBlocks.length > 0
        ? computePageTypographyScale(activeTranslatedBlocks, pageWidth, pageHeight)
        : undefined,
    [activeTranslatedBlocks, pageWidth, pageHeight],
  );

  // Keep non-overlaid mentions (captions, equations, un-translated or errored blocks) interactive
  const mentions = useMemo(() => {
    const all: ReaderMention[] = [...citations, ...glossaryMentions];
    if (!activeTranslatedBlocks.length) return all;
    return all.filter(
      (m) =>
        !activeTranslatedBlocks.some(
          (b) => Boolean(b.translated) && isRectCenterInside(m.rect, b.safeSlotRect ?? b.rect),
        ),
    );
  }, [citations, glossaryMentions, activeTranslatedBlocks]);

  const pageSurfaceColor = useMemo(
    () => (rawPaperRgb ? transformPaperRgbForTheme(rawPaperRgb, theme) : undefined),
    [rawPaperRgb, theme],
  );

  const hasFigureGuards = Boolean(figureRects?.length);
  const shouldBlitFigures = Boolean(
    isVisible &&
      rendered &&
      (theme === 'dark' || theme === 'sepia') &&
      effectiveKeepFigureColor &&
      hasFigureGuards,
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const textLayerEl = textRef.current;
    if (!canvas || !textLayerEl || !isVisible) return;

    let cancelled = false;
    let renderTask: RenderTask | undefined;
    let textTask: TextLayer | undefined;
    const nextKey = `${pageNumber}@${scale}`;

    async function draw(target: HTMLCanvasElement, layer: HTMLDivElement) {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      if (renderedDocRef.current !== pdfDoc || renderedKeyRef.current !== nextKey) {
        setRendered(false);
        renderedDocRef.current = null;
        renderedKeyRef.current = null;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        target.width = Math.ceil(viewport.width * dpr);
        target.height = Math.ceil(viewport.height * dpr);
        const ctx = target.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        renderTask = page.render({
          canvasContext: ctx,
          viewport,
          transform: [target.width / viewport.width, 0, 0, target.height / viewport.height, 0, 0],
        });
        await renderTask.promise;
        if (cancelled) return;
        renderedDocRef.current = pdfDoc;
        renderedKeyRef.current = nextKey;
        setRawPaperRgb(sampleNonWhitePageSurface(target));
      }
      setRendered(true);
      textTask = new TextLayer({
        textContentSource: page.streamTextContent(),
        container: layer,
        viewport,
      });
      await textTask.render();
    }

    void draw(canvas, textLayerEl).catch(() => {});
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textTask?.cancel();
      textLayerEl.replaceChildren();
    };
  }, [pdfDoc, pageNumber, scale, isVisible]);

  // Lossless <0.2ms true-color figure blit from unfiltered raw mainCanvas buffer onto non-filtered overlay canvas
  useEffect(() => {
    const mainCanvas = canvasRef.current;
    const figCanvas = figCanvasRef.current;
    if (!mainCanvas || !figCanvas) return;

    if (!shouldBlitFigures || mainCanvas.width <= 0 || mainCanvas.height <= 0) {
      if (figCanvas.width !== 0 || figCanvas.height !== 0) {
        figCanvas.width = 0;
        figCanvas.height = 0;
      }
      return;
    }

    const cw = mainCanvas.width;
    const ch = mainCanvas.height;
    if (figCanvas.width !== cw || figCanvas.height !== ch) {
      figCanvas.width = cw;
      figCanvas.height = ch;
    }

    const ctx = figCanvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);

    const dpr = Math.max(1, cw / Math.max(1, pageWidth));
    const cornerRadius = 6 * dpr;
    const strokeWidth = Math.max(1, dpr);
    const strokeInset = strokeWidth / 2;
    const padX = Math.round(3 * dpr);
    const padTop = Math.round(2 * dpr);
    const padBottom = Math.round(2 * dpr);
    const borderColor =
      theme === 'dark' ? 'rgba(255, 255, 255, 0.11)' : 'rgba(41, 35, 30, 0.09)';

    for (const rect of figureRects ?? []) {
      const sx = Math.max(0, Math.floor(rect.x * cw) - padX);
      const sy = Math.max(0, Math.floor(rect.y * ch) - padTop);
      const ex = Math.min(cw, Math.ceil((rect.x + rect.width) * cw) + padX);
      const ey = Math.min(ch, Math.ceil((rect.y + rect.height) * ch) + padBottom);
      const sw = ex - sx;
      const sh = ey - sy;
      if (sw <= 1 || sh <= 1) continue;

      const radius = Math.min(cornerRadius, sw / 4, sh / 4);
      ctx.save();
      drawRoundedRectPath(ctx, sx, sy, sw, sh, radius);
      ctx.clip();
      ctx.drawImage(mainCanvas, sx, sy, sw, sh, sx, sy, sw, sh);
      ctx.restore();

      if (sw > strokeWidth * 2 && sh > strokeWidth * 2) {
        ctx.save();
        drawRoundedRectPath(
          ctx,
          sx + strokeInset,
          sy + strokeInset,
          sw - strokeWidth,
          sh - strokeWidth,
          Math.max(0, radius - strokeInset),
        );
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = strokeWidth;
        ctx.stroke();
        ctx.restore();
      }
    }
  }, [shouldBlitFigures, figureRects, scale, pageWidth, pageHeight, theme]);

  // Free offscreen canvas buffers to keep memory flat on 100+ page papers
  useEffect(() => {
    const canvas = canvasRef.current;
    const figCanvas = figCanvasRef.current;
    if (!canvas || !isVisible) {
      setRendered(false);
      return;
    }
    return () => {
      canvas.width = 0;
      canvas.height = 0;
      if (figCanvas) {
        figCanvas.width = 0;
        figCanvas.height = 0;
      }
      renderedDocRef.current = null;
      renderedKeyRef.current = null;
      hoverRef.current = null;
      pressRef.current = null;
    };
  }, [isVisible]);

  function mentionAt(event: { clientX: number; clientY: number; currentTarget: HTMLElement }) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    return mentions.findIndex(
      ({ rect }) =>
        x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height,
    );
  }

  function highlightAt(event: { clientX: number; clientY: number; currentTarget: HTMLElement }) {
    if (!highlights?.length) return null;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    for (const item of highlights) {
      for (let i = 0; i < item.rects.length; i += 1) {
        const rect = item.rects[i];
        if (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height) {
          const anchor = highlightsRef.current?.querySelector<HTMLElement>(
            `[data-highlight-span="${item.id}-${i}"]`,
          );
          return { highlight: item, anchor: anchor ?? event.currentTarget };
        }
      }
    }
    return null;
  }

  function leaveMention() {
    if (hoverRef.current) {
      delete hoverRef.current.dataset.hovered;
      onMentionLeave?.();
    }
    hoverRef.current = null;
  }

  function setHoveredAsset(nextKey: string | null) {
    if (hoveredAssetRef.current === nextKey) return;
    hoveredAssetRef.current = nextKey;
    setHoveredAssetKey(nextKey);
  }

  function assetAt(event: { clientX: number; clientY: number; currentTarget: HTMLElement }): PaperAsset | null {
    if (!pageAssets?.length || snipMode || !onPinAssetToCanvas) return null;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    let best: PaperAsset | null = null;
    let bestArea = Infinity;
    for (const asset of pageAssets) {
      const r = asset.cropRect;
      const padX = 0.012;
      const padY = 0.016;
      if (
        x >= r.x - padX &&
        x <= r.x + r.width + padX &&
        y >= r.y - padY &&
        y <= r.y + r.height + padY
      ) {
        const area = r.width * r.height;
        if (area < bestArea) {
          best = asset;
          bestArea = area;
        }
      }
    }
    return best;
  }

  function startAssetDrag(e: PointerEvent<HTMLButtonElement>, asset: PaperAsset) {
    if (e.button !== 0 || !onPinAssetToCanvas) return;
    e.preventDefault();
    e.stopPropagation();

    activeDragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    let revealedCanvas = false;
    let ghostEl: HTMLDivElement | null = null;
    let hintEl: HTMLDivElement | null = null;
    let activeCanvasEl: HTMLElement | null = null;

    const clearCanvasDropState = () => {
      if (activeCanvasEl) {
        delete activeCanvasEl.dataset.canvasDropActive;
        activeCanvasEl = null;
      }
    };

    const findCanvasUnderPoint = (clientX: number, clientY: number): HTMLElement | null => {
      const el = document.querySelector<HTMLElement>('[data-canvas-viewport="true"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (
        r.width > 0 &&
        r.height > 0 &&
        clientX >= r.left &&
        clientX <= r.right &&
        clientY >= r.top &&
        clientY <= r.bottom
      ) {
        return el;
      }
      return null;
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      clearCanvasDropState();
      if (ghostEl) {
        ghostEl.remove();
        ghostEl = null;
      }
      hintEl = null;
      document.body.style.cursor = '';
      draggingAssetRef.current = null;
      setDraggingAssetKey(null);
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null;
      }
    };
    activeDragCleanupRef.current = cleanup;

    const createGhost = () => {
      const box = document.createElement('div');
      box.className = 'refpin-pdf-drag-ghost';
      box.dataset.pdfAssetDragGhost = 'true';
      if (
        asset.imageUrl &&
        (asset.imageUrl.startsWith('data:image/') || asset.imageUrl.startsWith('blob:'))
      ) {
        const img = document.createElement('img');
        img.src = asset.imageUrl;
        img.alt = '';
        img.className =
          'mb-1.5 max-h-[76px] w-full rounded bg-white/95 object-contain p-0.5 ring-1 ring-black/[0.06]';
        box.appendChild(img);
      }
      const title = document.createElement('div');
      title.className = 'truncate text-[11.5px] font-medium';
      title.textContent = asset.label;
      box.appendChild(title);

      const hint = document.createElement('div');
      hint.className = 'mt-0.5 text-[10px] opacity-75';
      hint.textContent = t('assetDrag.ghostMoveHint');
      box.appendChild(hint);

      document.body.appendChild(box);
      ghostEl = box;
      hintEl = hint;
    };

    const onMove = (m: globalThis.PointerEvent) => {
      const dist = Math.hypot(m.clientX - startX, m.clientY - startY);
      if (!dragging && dist > 8) {
        dragging = true;
        draggingAssetRef.current = asset.key;
        setDraggingAssetKey(asset.key);
        document.body.style.cursor = 'grabbing';
        createGhost();
      }
      if (!dragging || !ghostEl) return;

      ghostEl.style.transform = `translate3d(${Math.round(m.clientX - 112)}px, ${Math.round(m.clientY - 26)}px, 0)`;

      if (!revealedCanvas && (m.clientX - startX > 28 || dist > 40)) {
        revealedCanvas = true;
        onDragAssetRevealCanvas?.();
      }

      const canvasEl = findCanvasUnderPoint(m.clientX, m.clientY);
      if (canvasEl) {
        if (activeCanvasEl && activeCanvasEl !== canvasEl) {
          delete activeCanvasEl.dataset.canvasDropActive;
        }
        activeCanvasEl = canvasEl;
        canvasEl.dataset.canvasDropActive = 'true';
        ghostEl.dataset.overCanvas = 'true';
        if (hintEl) hintEl.textContent = t('assetDrag.ghostDropHint');
      } else {
        clearCanvasDropState();
        delete ghostEl.dataset.overCanvas;
        if (hintEl) hintEl.textContent = t('assetDrag.ghostMoveHint');
      }
    };

    const onUp = (u: globalThis.PointerEvent) => {
      const wasDragging = dragging;
      const dropTarget = wasDragging ? findCanvasUnderPoint(u.clientX, u.clientY) : null;
      cleanup();
      suppressHandleClickRef.current = true;
      window.setTimeout(() => {
        suppressHandleClickRef.current = false;
      }, 0);

      if (!wasDragging) {
        onPinAssetToCanvas(asset);
        return;
      }
      if (dropTarget) {
        onPinAssetToCanvas(asset, { clientX: u.clientX, clientY: u.clientY });
      } else {
        onDragAssetCancel?.();
      }
    };

    const onCancel = () => {
      const wasDragging = dragging;
      cleanup();
      if (wasDragging) {
        onDragAssetCancel?.();
      }
    };

    const onKeyDown = (ke: globalThis.KeyboardEvent) => {
      if (ke.key === 'Escape') {
        ke.preventDefault();
        ke.stopPropagation();
        onCancel();
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!rendered) return;
    if (event.buttons) {
      const press = pressRef.current;
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4) {
        press.dragged = true;
      }
      leaveMention();
      if (!draggingAssetRef.current) setHoveredAsset(null);
      return;
    }
    if (window.getSelection()?.toString().trim()) {
      setHoveredAsset(null);
      return leaveMention();
    }
    const hitAsset = assetAt(event);
    setHoveredAsset(hitAsset?.key ?? null);

    const index = mentionAt(event);
    const anchor = hotspotsRef.current?.children[index] as HTMLElement | undefined;
    if (!anchor) return leaveMention();
    if (anchor !== hoverRef.current) {
      if (hoverRef.current) delete hoverRef.current.dataset.hovered;
      hoverRef.current = anchor;
      anchor.dataset.hovered = '';
      onMentionHover?.(mentions[index], anchor);
    }
  }

  return (
    <div
      data-page={pageNumber}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => {
        if (pressRef.current) pressRef.current.dragged = true;
        leaveMention();
        if (!draggingAssetRef.current) setHoveredAsset(null);
      }}
      onPointerDown={(event) => {
        if (!rendered || event.button !== 0) return;
        leaveMention();
        const index = mentionAt(event);
        pressRef.current = {
          x: event.clientX,
          y: event.clientY,
          mention: mentions[index],
          dragged: false,
        };
      }}
      onClick={(event) => {
        const press = pressRef.current;
        pressRef.current = null;
        if (
          !press ||
          press.dragged ||
          window.getSelection()?.toString().trim() ||
          Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4
        ) {
          return;
        }
        if (press.mention) {
          const index = mentionAt(event);
          const anchor = hotspotsRef.current?.children[index];
          if (anchor instanceof HTMLElement && mentions[index] === press.mention) {
            onMentionClick?.(press.mention, anchor);
            return;
          }
        }
        if (onHighlightClick) {
          const hit = highlightAt(event);
          if (hit) {
            onHighlightClick(hit.highlight, hit.anchor);
          }
        }
      }}
      className={clsx(
        'pdf-page-surface isolate relative mx-auto shrink-0 rounded-sm shadow-paper ring-1 ring-black/[0.04]',
        activeTranslatedBlocks.length > 0 ? 'overflow-visible' : 'overflow-hidden',
      )}
      style={{ width: pageWidth, height: pageHeight, '--scale-factor': scale } as CSSProperties}
    >
      {isVisible && !rendered && <div className="absolute inset-0 animate-pulse bg-paper-bg" />}

      <canvas
        ref={canvasRef}
        width={0}
        height={0}
        className="pdf-image block h-full w-full select-none"
      />

      {/* Lossless matte rounded true-color figure blit layer (active identically in off/overlay for Dark/Sepia) */}
      <canvas
        ref={figCanvasRef}
        width={0}
        height={0}
        aria-hidden="true"
        data-figure-guard={hasFigureGuards ? 'true' : undefined}
        data-figure-blit-active={shouldBlitFigures ? 'true' : 'false'}
        className={clsx(
          'pdf-figure-matte-canvas pointer-events-none absolute inset-0 z-[2] h-full w-full select-none',
          !shouldBlitFigures && 'hidden',
        )}
      />

      {/* Keep .textLayer active & selectable everywhere outside translated OverlayBlockView rects */}
      {isVisible && <div ref={textRef} className="textLayer z-[4]" />}

      {isVisible &&
        searchMatches?.map((match) => (
          <div
            key={match.id}
            aria-hidden="true"
            style={overlayStyle(match.rect)}
            className={clsx(
              'pointer-events-none absolute z-[5] rounded-sm',
              match.id === activeMatchId
                ? 'bg-paper-gold/40 ring-2 ring-paper-gold'
                : 'bg-paper-gold/25',
            )}
          />
        ))}

      {isVisible && rendered && activeTranslatedBlocks.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-[8]">
          {activeTranslatedBlocks.map((block) => (
            <OverlayBlockView
              key={block.id}
              block={block}
              streamingText={block.blockHash ? streamingBlocks?.[block.blockHash] : undefined}
              pageWidth={pageWidth}
              pageHeight={pageHeight}
              citations={citations}
              glossaryMentions={glossaryMentions}
              peekOriginal={peekOriginal}
              pageSurfaceColor={pageSurfaceColor}
              pageTypoScale={pageTypoScale}
              rubyTermMode={effectiveRubyTermMode}
              onMentionHover={onMentionHover}
              onMentionLeave={onMentionLeave}
              onMentionClick={onMentionClick}
              onTermClick={onTermClick}
              onRetry={onRetryBlock}
            />
          ))}
        </div>
      )}

      {/* User highlights remain crisp & visible in BOTH normal and overlay modes */}
      {isVisible && highlights && highlights.length > 0 && (
        <div
          ref={highlightsRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[9] select-none"
        >
          {highlights.map((item) =>
            item.rects.map((rect, i) => (
              <span
                key={`${item.id}-${i}`}
                data-highlight-id={item.id}
                data-highlight-span={`${item.id}-${i}`}
                data-ink={item.color}
                className="pdf-highlight absolute rounded-[2px]"
                style={overlayStyle(rect)}
              />
            )),
          )}
        </div>
      )}

      {isVisible && rendered && (
        <div ref={hotspotsRef} className="pointer-events-none absolute inset-0 z-10 select-none">
          {mentions.map((mention) => (
            <button
              key={mention.id}
              type="button"
              aria-label={t('term' in mention ? 'peek.showDefinition' : 'peek.showCitation', {
                name: mention.rawText,
              })}
              className={`absolute border-b p-0 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-paper-gold ${
                'term' in mention
                  ? 'border-dotted border-paper-muted/60 bg-transparent data-[hovered]:border-paper-gold data-[hovered]:bg-paper-gold/10'
                  : 'rounded-[3px] border-dashed border-paper-gold/70 bg-paper-gold/[0.13] data-[hovered]:bg-paper-gold/30'
              }`}
              style={overlayStyle(mention.rect)}
              onFocus={(e) => onMentionHover?.(mention, e.currentTarget)}
              onBlur={() => onMentionLeave?.()}
              onClick={(e) => {
                e.stopPropagation();
                onMentionClick?.(mention, e.currentTarget);
              }}
            />
          ))}
        </div>
      )}

      {isVisible && rendered && !snipMode && onPinAssetToCanvas && pageAssets && pageAssets.length > 0 && (
        <div
          data-page-asset-handles="true"
          className="pointer-events-none absolute inset-0 z-[15] select-none"
        >
          {pageAssets.map((asset) => {
            const isActive = hoveredAssetKey === asset.key || draggingAssetKey === asset.key;
            const isPinned = Boolean(pinnedAssetKeys?.has(asset.key));
            const topPct = Math.max(0.5, Math.min(92, asset.cropRect.y * 100 + 0.8));
            const rightPct = Math.max(1, Math.min(92, (1 - (asset.cropRect.x + asset.cropRect.width)) * 100 + 0.8));
            return (
              <div key={asset.key}>
                {isActive && (
                  <div
                    aria-hidden="true"
                    data-asset-hover-frame={asset.key}
                    className="refpin-figure-drag-outline absolute"
                    style={overlayStyle(asset.cropRect)}
                  />
                )}
                <button
                  type="button"
                  data-pdf-asset-drag-handle={asset.key}
                  data-visible={isActive ? 'true' : undefined}
                  data-dragging={draggingAssetKey === asset.key ? 'true' : undefined}
                  aria-label={t('assetDrag.handleAria', { label: asset.label })}
                  title={t('assetDrag.handleAria', { label: asset.label })}
                  style={{ top: `${topPct}%`, right: `${rightPct}%` }}
                  className="refpin-figure-drag-handle absolute inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium leading-none focus:outline-none focus-visible:ring-2 focus-visible:ring-paper-gold"
                  onPointerEnter={() => setHoveredAsset(asset.key)}
                  onPointerDown={(e) => startAssetDrag(e, asset)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (suppressHandleClickRef.current) return;
                    onPinAssetToCanvas(asset);
                  }}
                >
                  <GripVertical className="h-3 w-3 opacity-65" aria-hidden="true" />
                  {isPinned ? (
                    <Check className="h-3 w-3 text-paper-gold" aria-hidden="true" />
                  ) : (
                    <Pin className="h-3 w-3 text-paper-gold" aria-hidden="true" />
                  )}
                  <span>
                    {isPinned ? t('assetDrag.pinnedReposition') : t('assetDrag.dragToCanvas')}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}

      {flash && flash.pageNumber === pageNumber && (
        <div
          key={flash.token}
          className="citation-flash pointer-events-none absolute z-20 rounded-[4px] bg-paper-gold/30 ring-2 ring-paper-gold/40"
          style={overlayStyle(flash.rect)}
        />
      )}

      <span className="pointer-events-none absolute bottom-2 right-3 z-20 select-none font-mono text-[11px] tracking-wider text-paper-muted">
        {pageNumber}
      </span>
    </div>
  );
});
