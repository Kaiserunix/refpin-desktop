import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import clsx from 'clsx';
import { RefreshCw } from 'lucide-react';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import type { GlossaryMention, InlineCitation, NormalizedRect, ReaderMention } from '../../types/paper';
import { OverlayRichText } from './OverlayRichText';

export interface OverlayBlockViewProps {
  block: TranslatedBlock;
  pageWidth: number;
  pageHeight: number;
  citations: InlineCitation[];
  glossaryMentions?: GlossaryMention[];
  peekOriginal?: boolean;
  pageSurfaceColor?: string;
  onMentionHover?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave?: () => void;
  onMentionClick?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onRetry?: (pageNumber: number, blockId: string) => void;
}

interface FitSolution {
  key: string;
  fontSize: number;
  lineHeight: number;
  tight: boolean;
  clipped: boolean;
}

const MIN_PREFERRED_FS = 8.5;
const MAX_BODY_FS = 16;
const MIN_EMERGENCY_FS = 6.8;
const MIN_PREFERRED_LH = 1.22;
const MAX_PREFERRED_LH = 1.42;
const MIN_EMERGENCY_LH = 1.14;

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

/**
 * Estimates visual width in `em` units: CJK full-width = 1.0em, Latin/digits = 0.54em.
 */
function measureVisualEmUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0x3400 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      units += 1.0;
    } else if (code === 0x20 || code === 0x09 || code === 0x0a) {
      units += 0.28;
    } else if (code >= 0x41 && code <= 0x5a) {
      units += 0.62;
    } else {
      units += 0.54;
    }
  }
  return Math.max(1, units);
}

/**
 * Stage 1: Closed-form analytical estimate from character visual width and slot area.
 */
function estimateStage1Typography(params: {
  visualUnits: number;
  slotW: number;
  slotH: number;
  pageWidth: number;
  origLinePx: number;
  isHeading: boolean;
  isCaption: boolean;
  lineCount: number;
}): { fontSize: number; lineHeight: number } {
  const { visualUnits, slotW, slotH, pageWidth, origLinePx, isHeading, isCaption, lineCount } = params;
  const padX = slotW > 140 ? 2 : 1;
  const availW = Math.max(10, slotW - padX * 2);
  const availH = Math.max(9, slotH - 1);

  const scaleBoost = Math.max(1, pageWidth / 820);
  const maxBodyFs = Number((MAX_BODY_FS * scaleBoost).toFixed(2));
  const naturalFs = isHeading
    ? Math.min(maxBodyFs, Math.max(10.5, origLinePx * 0.78))
    : isCaption
      ? Math.min(Number((13.5 * scaleBoost).toFixed(2)), Math.max(MIN_PREFERRED_FS, origLinePx * 0.72))
      : Math.min(maxBodyFs, Math.max(9.2, origLinePx * 0.74));

  const defaultLh = isHeading ? 1.26 : isCaption ? 1.3 : 1.36;

  const fitsBox = (fs: number, lh: number) => {
    const charsPerLine = Math.max(1, (availW * 0.92) / fs);
    const lines = Math.max(1, Math.ceil(visualUnits / charsPerLine));
    if (isHeading && lineCount === 1 && lines === 1) {
      return fs * lh <= availH * 1.02;
    }
    return lines * fs * lh <= availH;
  };

  if (fitsBox(naturalFs, defaultLh)) {
    const roomyLh = !isHeading && fitsBox(naturalFs, MAX_PREFERRED_LH) ? MAX_PREFERRED_LH : defaultLh;
    return {
      fontSize: Number(naturalFs.toFixed(2)),
      lineHeight: Number(roomyLh.toFixed(2)),
    };
  }

  // Try tightening line-height first inside [1.22, 1.42] before shrinking font size
  for (const lh of [1.32, 1.26, MIN_PREFERRED_LH]) {
    if (fitsBox(naturalFs, lh)) {
      return {
        fontSize: Number(naturalFs.toFixed(2)),
        lineHeight: lh,
      };
    }
  }

  // Binary search within preferred [8.5px, naturalFs] at lineHeight = 1.24 / 1.22
  let lo = MIN_PREFERRED_FS;
  let hi = Math.max(MIN_PREFERRED_FS, naturalFs);
  if (fitsBox(lo, MIN_PREFERRED_LH)) {
    for (let i = 0; i < 6; i += 1) {
      const mid = (lo + hi) / 2;
      if (fitsBox(mid, 1.24)) lo = mid;
      else hi = mid;
    }
    const chosenLh = fitsBox(lo, 1.28) ? 1.28 : fitsBox(lo, 1.24) ? 1.24 : MIN_PREFERRED_LH;
    return {
      fontSize: Number(lo.toFixed(2)),
      lineHeight: chosenLh,
    };
  }

  // Dense/stress fallback: closed-form area bound clamped safely above emergency floor
  const areaEstimate = Math.sqrt((availW * 0.9 * availH) / (visualUnits * MIN_PREFERRED_LH));
  const clamped = Math.max(MIN_EMERGENCY_FS, Math.min(MIN_PREFERRED_FS, areaEstimate));
  return {
    fontSize: Number(clamped.toFixed(2)),
    lineHeight: MIN_PREFERRED_LH,
  };
}

export const OverlayBlockView = memo(function OverlayBlockView({
  block,
  pageWidth,
  pageHeight,
  citations,
  peekOriginal = false,
  pageSurfaceColor,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
  onRetry,
}: OverlayBlockViewProps) {
  const { t } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [localPeek, setLocalPeek] = useState(false);

  const slot = block.safeSlotRect ?? block.rect;
  const padLeft = 2;
  const padRight = 3;
  const padTop = block.isCaption ? 0 : 1;
  const padBottom = 1;
  const slotLeft = Math.max(0, slot.x * pageWidth - padLeft);
  const slotTop = Math.max(0, slot.y * pageHeight - padTop);
  const slotW = Math.max(
    12,
    Math.min(pageWidth - slotLeft, slot.width * pageWidth + padLeft + padRight),
  );
  const slotH = Math.max(
    10,
    Math.min(pageHeight - slotTop, slot.height * pageHeight + padTop + padBottom),
  );

  const hasTranslated = Boolean(block.translated);
  const hasErrorOnly = Boolean(block.error && !hasTranslated);
  const hasSegments = Boolean(block.segments?.length);

  // Fallback trailing citation chips when plain translated text lacks structured RichSegment[]
  const trailingCitations = useMemo(() => {
    if (hasSegments || !hasTranslated || !citations.length) return [];
    return citations.filter((cite) => isRectCenterInside(cite.rect, block.rect));
  }, [hasSegments, hasTranslated, citations, block.rect]);

  const visualUnits = useMemo(() => {
    if (block.segments?.length) {
      let total = 0;
      for (const seg of block.segments) {
        if (seg.kind === 'text' || seg.kind === 'math' || seg.kind === 'ruby') {
          total += measureVisualEmUnits(seg.text);
        } else if (seg.kind === 'citation') {
          total += measureVisualEmUnits(seg.label || seg.citation.rawText) * 0.9 + 0.9;
        } else {
          total += measureVisualEmUnits(seg.label || seg.term);
        }
      }
      return Math.max(1, total);
    }
    let total = measureVisualEmUnits(block.translated ?? block.text);
    for (const cite of trailingCitations) {
      total += measureVisualEmUnits(cite.rawText) * 0.9 + 0.9;
    }
    return Math.max(1, total);
  }, [block.segments, block.translated, block.text, trailingCitations]);

  const origLinePx = (block.rect.height * pageHeight) / Math.max(1, block.lineCount);

  const stage1 = useMemo(
    () =>
      estimateStage1Typography({
        visualUnits,
        slotW,
        slotH,
        pageWidth,
        origLinePx,
        isHeading: block.isHeading,
        isCaption: block.isCaption,
        lineCount: block.lineCount,
      }),
    [visualUnits, slotW, slotH, pageWidth, origLinePx, block.isHeading, block.isCaption, block.lineCount],
  );

  const fitKey = `${block.id}|${slotW.toFixed(1)}x${slotH.toFixed(1)}|${(block.translated ?? '').length}|${block.segments?.length ?? 0}|${trailingCitations.length}`;
  const [solvedFit, setSolvedFit] = useState<FitSolution | null>(null);

  // Stage 2: Synchronous DOM layout measurement refinement to guarantee zero clipping/overflow
  useLayoutEffect(() => {
    if (hasErrorOnly || !hasTranslated) return;
    const el = boxRef.current;
    if (!el || el.clientHeight <= 0) return;

    // Temporarily measure in strict constrained slot dimensions even if hovered during zoom
    const prevHeight = el.style.height;
    const prevMaxHeight = el.style.maxHeight;
    const prevOverflow = el.style.overflow;
    const prevFontSize = el.style.fontSize;
    const prevLineHeight = el.style.lineHeight;

    el.style.height = `${slotH}px`;
    el.style.maxHeight = `${slotH}px`;
    el.style.overflow = 'hidden';

    let fs = stage1.fontSize;
    let lh = stage1.lineHeight;
    el.style.fontSize = `${fs}px`;
    el.style.lineHeight = String(lh);

    for (let iter = 0; iter < 10; iter += 1) {
      const overflowY = el.scrollHeight > el.clientHeight + 1;
      const overflowX = el.scrollWidth > el.clientWidth + 1;
      if (!overflowY && !overflowX) break;

      if (overflowY && lh > MIN_PREFERRED_LH) {
        lh = Number(Math.max(MIN_PREFERRED_LH, lh - 0.05).toFixed(2));
        el.style.lineHeight = String(lh);
        if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) break;
      }

      const ratioY = overflowY ? Math.sqrt(el.clientHeight / Math.max(1, el.scrollHeight)) : 1;
      const ratioX = overflowX ? el.clientWidth / Math.max(1, el.scrollWidth) : 1;
      const scaleStep = Math.min(0.95, Math.max(0.76, Math.min(ratioY, ratioX)));
      const nextFs = Number(Math.max(MIN_EMERGENCY_FS, fs * scaleStep).toFixed(2));

      if (nextFs >= fs - 0.05) {
        if (fs > MIN_EMERGENCY_FS) {
          fs = Number(Math.max(MIN_EMERGENCY_FS, fs - 0.35).toFixed(2));
        } else if (lh > MIN_EMERGENCY_LH) {
          lh = Number(Math.max(MIN_EMERGENCY_LH, lh - 0.03).toFixed(2));
        } else {
          break;
        }
      } else {
        fs = nextFs;
        if (fs <= MIN_PREFERRED_FS && lh > MIN_EMERGENCY_LH && overflowY) {
          lh = Number(Math.max(MIN_EMERGENCY_LH, lh - 0.03).toFixed(2));
        }
      }

      el.style.fontSize = `${fs}px`;
      el.style.lineHeight = String(lh);
    }

    const clipped = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    const tight = clipped || fs < 9.5;

    el.style.height = prevHeight;
    el.style.maxHeight = prevMaxHeight;
    el.style.overflow = prevOverflow;
    el.style.fontSize = prevFontSize;
    el.style.lineHeight = prevLineHeight;

    setSolvedFit((prev) => {
      if (
        !prev &&
        Math.abs(fs - stage1.fontSize) < 0.05 &&
        Math.abs(lh - stage1.lineHeight) < 0.01 &&
        tight === (stage1.fontSize < 9.5) &&
        !clipped
      ) {
        return prev;
      }
      if (
        prev &&
        prev.key === fitKey &&
        Math.abs(prev.fontSize - fs) < 0.05 &&
        Math.abs(prev.lineHeight - lh) < 0.01 &&
        prev.tight === tight &&
        prev.clipped === clipped
      ) {
        return prev;
      }
      return { key: fitKey, fontSize: fs, lineHeight: lh, tight, clipped };
    });
  }, [fitKey, hasErrorOnly, hasTranslated, slotH, stage1.fontSize, stage1.lineHeight]);

  const activeFit: FitSolution =
    solvedFit && solvedFit.key === fitKey
      ? solvedFit
      : {
          key: fitKey,
          fontSize: stage1.fontSize,
          lineHeight: stage1.lineHeight,
          tight: stage1.fontSize < 9.5,
          clipped: false,
        };

  const isPeeking = Boolean(peekOriginal || localPeek);
  const canExpand = !isPeeking && !hasErrorOnly && (activeFit.tight || activeFit.clipped);
  const isExpanded = hovered && canExpand;

  if (hasErrorOnly) {
    return (
      <div
        data-overlay-block-id={block.id}
        data-page={block.pageNumber}
        data-overlay-error="true"
        style={{
          left: `${slotLeft}px`,
          top: `${slotTop}px`,
          width: `${slotW}px`,
          height: `${slotH}px`,
          maxHeight: `${slotH}px`,
        }}
        className="pointer-events-none absolute rounded-[3px] border border-dashed border-rose-400/70"
      >
        {onRetry && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRetry(block.pageNumber, block.id);
            }}
            title={block.error || t('translate.retryBlock')}
            aria-label={t('translate.retryBlock')}
            className="pointer-events-auto absolute right-0.5 top-0.5 inline-flex items-center gap-1 rounded border border-rose-400/75 bg-paper-card/95 px-1.5 py-0.5 font-sans text-[10px] font-medium leading-none text-rose-500 shadow-sm transition hover:bg-paper-bg"
          >
            <RefreshCw className="h-2.5 w-2.5 shrink-0" />
            {slotW >= 120 && <span className="truncate">{t('translate.blockError')}</span>}
          </button>
        )}
      </div>
    );
  }

  const displayFontSize = isExpanded ? Math.max(activeFit.fontSize, 11.5) : activeFit.fontSize;
  const displayLineHeight = isExpanded ? Math.max(activeFit.lineHeight, 1.34) : activeFit.lineHeight;
  const padX = slotW > 140 ? 2 : 1;

  const boxStyle: CSSProperties = {
    left: `${slotLeft}px`,
    top: `${slotTop}px`,
    width: `${slotW}px`,
    height: isExpanded ? 'auto' : `${slotH}px`,
    minHeight: isExpanded ? `${slotH}px` : undefined,
    maxHeight: isExpanded ? 'none' : `${slotH}px`,
    paddingLeft: `${padX}px`,
    paddingRight: `${padX}px`,
    fontSize: `${displayFontSize}px`,
    lineHeight: displayLineHeight,
    backgroundColor: isPeeking ? 'transparent' : pageSurfaceColor ?? 'var(--pdf-page-surface)',
  };

  const showControls = !peekOriginal && (hovered || localPeek || Boolean(block.error));

  return (
    <div
      ref={boxRef}
      data-overlay-block-id={block.id}
      data-page={block.pageNumber}
      data-overlay-kind={block.isHeading ? 'heading' : block.isCaption ? 'caption' : 'body'}
      data-overlay-peeking={isPeeking ? 'true' : 'false'}
      data-overlay-overflow={activeFit.clipped ? 'true' : 'false'}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={boxStyle}
      className={clsx(
        'overlay-block group absolute font-serif',
        isPeeking ? 'pointer-events-none select-none' : 'pointer-events-auto select-text',
        isExpanded
          ? 'overlay-block-elevated z-30 overflow-visible rounded-md py-0.5 ring-1 ring-paper-border/90'
          : 'overflow-hidden',
        !isExpanded && hovered && 'z-20',
        isPeeking && 'rounded-[2px] ring-1 ring-dashed ring-paper-gold/60',
        block.isHeading ? 'text-left font-semibold tracking-tight' : 'text-justify',
        block.isCaption && 'text-paper-ink/90',
      )}
    >
      <span
        className={clsx(
          'block transition-opacity duration-150',
          isPeeking && 'pointer-events-none opacity-0',
        )}
      >
        <OverlayRichText
          text={block.translated ?? block.text}
          segments={block.segments}
          onMentionHover={onMentionHover}
          onMentionLeave={onMentionLeave}
          onMentionClick={onMentionClick}
        />
        {trailingCitations.length > 0 && (
          <span className="ml-1 inline-flex flex-wrap items-baseline gap-0.5 align-baseline">
            {trailingCitations.map((cite) => (
              <button
                key={cite.id}
                type="button"
                aria-label={t('peek.showCitation', { name: cite.rawText })}
                onPointerEnter={(e) => onMentionHover?.(cite, e.currentTarget)}
                onPointerLeave={() => onMentionLeave?.()}
                onClick={(e) => {
                  e.stopPropagation();
                  onMentionClick?.(cite, e.currentTarget);
                }}
                className="overlay-citation-chip font-sans"
              >
                {cite.rawText}
              </button>
            ))}
          </span>
        )}
      </span>

      {showControls && (
        <div
          data-overlay-controls
          className="pointer-events-auto absolute right-0.5 top-0.5 z-10 flex items-center gap-0.5"
        >
          {block.error && onRetry && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRetry(block.pageNumber, block.id);
              }}
              title={t('translate.retryBlock')}
              aria-label={t('translate.retryBlock')}
              className="inline-flex h-4 items-center justify-center rounded border border-rose-400/75 bg-paper-card/95 px-1 font-sans text-[9px] leading-none text-rose-500 shadow-sm transition hover:bg-paper-bg"
            >
              <RefreshCw className="h-2.5 w-2.5" />
            </button>
          )}
          <button
            type="button"
            aria-pressed={localPeek}
            aria-label={t('translate.peekOriginal')}
            title={t('translate.peekOriginal')}
            onClick={(e) => {
              e.stopPropagation();
              setLocalPeek((prev) => !prev);
            }}
            className={clsx(
              'inline-flex h-4 items-center justify-center rounded border px-1 font-sans text-[9px] font-medium leading-none shadow-sm transition',
              localPeek
                ? 'border-paper-gold bg-paper-gold text-paper-card'
                : 'border-paper-border/80 bg-paper-card/90 text-paper-muted hover:border-paper-goldborder hover:bg-paper-goldbg hover:text-paper-goldtext',
            )}
          >
            {t('translate.peekButton')}
          </button>
        </div>
      )}
    </div>
  );
});
