import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import clsx from 'clsx';
import { RefreshCw } from 'lucide-react';
import type { RubyTermMode, TermLookupPayload } from '../../domain/desktop';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import { resolveTermDisplayStyle } from '../../services/termDefinitions';
import type {
  GlossaryMention,
  InlineCitation,
  NormalizedRect,
  PageTypographyScale,
  ReaderMention,
} from '../../types/paper';
import { OverlayRichText } from './OverlayRichText';

export interface OverlayBlockViewProps {
  block: TranslatedBlock;
  streamingText?: string;
  pageWidth: number;
  pageHeight: number;
  maxBottom?: number;
  citations: InlineCitation[];
  glossaryMentions?: GlossaryMention[];
  peekOriginal?: boolean;
  pageSurfaceColor?: string;
  pageTypoScale?: PageTypographyScale;
  rubyTermMode?: RubyTermMode;
  onMentionHover?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave?: () => void;
  onMentionClick?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onTermClick?: (payload: TermLookupPayload, anchor: HTMLElement) => void;
  onRetry?: (pageNumber: number, blockId: string) => void;
}

export type OverlayBlockKind = 'heading' | 'caption' | 'footnote' | 'body';

interface FitSolution {
  key: string;
  fontSize: number;
  lineHeight: number;
  paddingTop: number;
  rubySuppressed: boolean;
  tight: boolean;
  clipped: boolean;
}

const MIN_PREFERRED_FS = 8.5;
const MAX_BODY_FS = 16;
const MIN_EMERGENCY_FS = 6.8;
const MIN_PREFERRED_LH = 1.22;
const MIN_EMERGENCY_LH = 1.14;
const MIN_RUBY_LH = 1.38;
const MIN_RUBY_TIGHT_LH = 1.32;
const MIN_RUBY_EMERGENCY_LH = 1.22;
const MAX_RUBY_PAD_TOP = 7;
const ULTRA_TIGHT_RUBY_SLOT_H = 20;

const HAS_HAN_RE = /\p{Script=Han}/u;
const HAS_LATIN_RE = /[A-Za-z]/;
const FOOTNOTE_PREFIX_RE = /^(?:[⁰¹²³⁴⁵⁶⁷⁸⁹]+|[*†‡§])\s*\S/;

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function detectOverlayBlockKind(
  block: TranslatedBlock,
  origLinePx: number,
  pageTypoScale?: PageTypographyScale,
): OverlayBlockKind {
  if (block.isHeading) return 'heading';
  if (block.isCaption) return 'caption';
  // Page-1 display titles (e.g. centered paper title above authors) may not always carry `isHeading`
  if (
    block.pageNumber === 1 &&
    block.lineCount <= 2 &&
    block.rect.y < 0.36 &&
    Boolean(pageTypoScale && pageTypoScale.medianBodyLinePx > 0) &&
    origLinePx >= pageTypoScale!.medianBodyLinePx * 1.32 &&
    block.text.trim().length <= 160
  ) {
    return 'heading';
  }
  const nearBottom = block.rect.y >= 0.76;
  if (nearBottom) {
    const raw = (block.translated ?? block.text).trim();
    const src = block.text.trim();
    const smallerThanBody =
      Boolean(pageTypoScale && pageTypoScale.medianBodyLinePx > 0) &&
      origLinePx <= pageTypoScale!.medianBodyLinePx * 0.86;
    if (FOOTNOTE_PREFIX_RE.test(raw) || FOOTNOTE_PREFIX_RE.test(src) || smallerThanBody) {
      return 'footnote';
    }
  }
  return 'body';
}

function resolveCanonicalTypography(params: {
  overlayKind: OverlayBlockKind;
  pageNumber: number;
  pageWidth: number;
  origLinePx: number;
  pageTypoScale?: PageTypographyScale;
}): { fontSize: number; lineHeight: number } {
  const { overlayKind, pageNumber, pageWidth, origLinePx, pageTypoScale } = params;
  const scaleBoost = Math.max(1, pageWidth / 820);
  const maxBodyFs = round2(MAX_BODY_FS * scaleBoost);

  if (pageTypoScale) {
    if (overlayKind === 'heading') {
      const isDisplayTitle =
        pageNumber === 1 &&
        pageTypoScale.medianBodyLinePx > 0 &&
        origLinePx > pageTypoScale.medianBodyLinePx * 1.45;
      const headingFs = isDisplayTitle
        ? round2(Math.min(round2(20 * scaleBoost), Math.max(pageTypoScale.headingFs, origLinePx * 0.72)))
        : pageTypoScale.headingFs;
      return { fontSize: headingFs, lineHeight: pageTypoScale.headingLh };
    }
    if (overlayKind === 'caption') {
      return { fontSize: pageTypoScale.captionFs, lineHeight: pageTypoScale.captionLh };
    }
    if (overlayKind === 'footnote') {
      return { fontSize: pageTypoScale.footnoteFs, lineHeight: pageTypoScale.footnoteLh };
    }
    return { fontSize: pageTypoScale.bodyFs, lineHeight: pageTypoScale.bodyLh };
  }

  // Standalone fallback when rendered outside PdfPageSheet without pageTypoScale
  if (overlayKind === 'heading') {
    return {
      fontSize: round2(Math.min(maxBodyFs, Math.max(10.5, origLinePx * 0.78))),
      lineHeight: 1.28,
    };
  }
  if (overlayKind === 'caption') {
    return {
      fontSize: round2(Math.min(round2(13.5 * scaleBoost), Math.max(8.8, origLinePx * 0.72))),
      lineHeight: 1.32,
    };
  }
  if (overlayKind === 'footnote') {
    return {
      fontSize: round2(Math.min(round2(12.5 * scaleBoost), Math.max(MIN_PREFERRED_FS, origLinePx * 0.7))),
      lineHeight: 1.28,
    };
  }
  return {
    fontSize: round2(Math.min(maxBodyFs, Math.max(9.5, origLinePx * 0.74))),
    lineHeight: 1.38,
  };
}

function isActiveRubySegment(base: string, ruby?: string): ruby is string {
  const trimmedBase = base.trim();
  const trimmedRuby = ruby?.trim() ?? '';
  if (!trimmedBase || !trimmedRuby) return false;
  if (!HAS_HAN_RE.test(trimmedBase)) return false;
  if (!HAS_LATIN_RE.test(trimmedRuby)) return false;
  return trimmedBase.toLowerCase() !== trimmedRuby.toLowerCase();
}

function computeInitialRubyPadTop(fs: number): number {
  return Math.min(5, Math.max(2, Math.round(fs * 0.28)));
}

/**
 * Returns how many pixels the highest visible <rt> sits closer than 0.5px to the
 * block's top edge (0 means >= 0.5px clearance inside the block; > 1.0 means minRtTop < blockTop - 0.5).
 */
function measureRubyTopDeficit(el: HTMLElement): number {
  const rtNodes = el.querySelectorAll<HTMLElement>('.overlay-ruby-rt');
  if (rtNodes.length === 0) return 0;
  const blockTop = el.getBoundingClientRect().top;
  let minRtTop = Infinity;
  for (let i = 0; i < rtNodes.length; i += 1) {
    const rect = rtNodes[i].getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) continue;
    if (rect.top < minRtTop) minRtTop = rect.top;
  }
  if (!Number.isFinite(minRtTop)) return 0;
  const clearance = minRtTop - blockTop;
  return clearance < 0.5 ? 0.5 - clearance : 0;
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
 * Stage 1: Page-uniform canonical typography with analytical overflow shrinkage ONLY when needed.
 */
function estimateStage1Typography(params: {
  visualUnits: number;
  rubyCount: number;
  slotW: number;
  slotH: number;
  targetFs: number;
  targetLh: number;
  isHeading: boolean;
  lineCount: number;
}): { fontSize: number; lineHeight: number; paddingTop: number } {
  const { visualUnits, rubyCount, slotW, slotH, targetFs, targetLh, isHeading, lineCount } = params;
  const hasRuby = rubyCount > 0;
  const padX = slotW > 140 ? 2 : 1;
  const availW = Math.max(10, slotW - padX * 2);

  const naturalFs = targetFs;
  const defaultLh = targetLh;

  const fitsBox = (fs: number, lh: number) => {
    const internalPadTop = hasRuby ? computeInitialRubyPadTop(fs) : 0;
    const availH = Math.max(9, slotH - 1 - internalPadTop);
    const charsPerLine = Math.max(1, (availW * 0.94) / fs);
    const lines = Math.max(1, Math.ceil(visualUnits / charsPerLine));
    if (!hasRuby && isHeading && lineCount === 1 && lines === 1) {
      return fs * lh <= availH * 1.02;
    }
    const rubyLines = hasRuby ? Math.min(lines, rubyCount) : 0;
    const rubyLineExtra = hasRuby
      ? Math.max(0, fs * 1.04 + Math.max(6.5, fs * 0.46) * 1.02 - fs * lh)
      : 0;
    return lines * fs * lh + rubyLines * rubyLineExtra <= availH;
  };

  // Lock non-overflowing blocks strictly to canonical page-uniform (targetFs, targetLh)
  if (fitsBox(naturalFs, defaultLh)) {
    const finalFs = round2(naturalFs);
    return {
      fontSize: finalFs,
      lineHeight: round2(defaultLh),
      paddingTop: hasRuby ? computeInitialRubyPadTop(finalFs) : 0,
    };
  }

  // Try tightening line-height first inside preferred bounds before shrinking font size
  const lhSteps = hasRuby
    ? [Math.min(defaultLh, MIN_RUBY_LH), MIN_RUBY_TIGHT_LH]
    : [1.32, 1.26, MIN_PREFERRED_LH];
  for (const lh of lhSteps) {
    if (lh >= defaultLh) continue;
    if (fitsBox(naturalFs, lh)) {
      const finalFs = round2(naturalFs);
      return {
        fontSize: finalFs,
        lineHeight: round2(lh),
        paddingTop: hasRuby ? computeInitialRubyPadTop(finalFs) : 0,
      };
    }
  }

  // Binary search within preferred [8.5px, naturalFs]
  let lo = MIN_PREFERRED_FS;
  let hi = Math.max(MIN_PREFERRED_FS, naturalFs);
  const searchFloorLh = hasRuby ? MIN_RUBY_TIGHT_LH : MIN_PREFERRED_LH;
  const searchMidLh = hasRuby ? MIN_RUBY_TIGHT_LH : 1.24;
  if (fitsBox(lo, searchFloorLh)) {
    for (let i = 0; i < 6; i += 1) {
      const mid = (lo + hi) / 2;
      if (fitsBox(mid, searchMidLh)) lo = mid;
      else hi = mid;
    }
    const finalFs = round2(lo);
    const chosenLh = hasRuby
      ? fitsBox(lo, defaultLh)
        ? round2(defaultLh)
        : MIN_RUBY_TIGHT_LH
      : fitsBox(lo, 1.28)
        ? 1.28
        : fitsBox(lo, 1.24)
          ? 1.24
          : MIN_PREFERRED_LH;
    return {
      fontSize: finalFs,
      lineHeight: chosenLh,
      paddingTop: hasRuby ? computeInitialRubyPadTop(finalFs) : 0,
    };
  }

  // Dense/stress fallback: closed-form area bound clamped safely above emergency floor
  const fallbackLh = hasRuby ? MIN_RUBY_TIGHT_LH : MIN_PREFERRED_LH;
  const fallbackAvailH = Math.max(9, slotH - 1 - (hasRuby ? 2 : 0));
  const areaEstimate = Math.sqrt((availW * 0.9 * fallbackAvailH) / (visualUnits * fallbackLh));
  const clamped = Math.max(MIN_EMERGENCY_FS, Math.min(MIN_PREFERRED_FS, areaEstimate));
  const finalFs = round2(clamped);
  return {
    fontSize: finalFs,
    lineHeight: fallbackLh,
    paddingTop: hasRuby ? computeInitialRubyPadTop(finalFs) : 0,
  };
}

export const OverlayBlockView = memo(function OverlayBlockView({
  block,
  streamingText,
  pageWidth,
  pageHeight,
  maxBottom,
  citations,
  peekOriginal = false,
  pageSurfaceColor,
  pageTypoScale,
  rubyTermMode = 'smart',
  onMentionHover,
  onMentionLeave,
  onMentionClick,
  onTermClick,
  onRetry,
}: OverlayBlockViewProps) {
  const { t } = useI18n();
  const boxRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [localPeek, setLocalPeek] = useState(false);

  const origLinePx = (block.rect.height * pageHeight) / Math.max(1, block.lineCount);
  const overlayKind = useMemo(
    () => detectOverlayBlockKind(block, origLinePx, pageTypoScale),
    [block, origLinePx, pageTypoScale],
  );
  const isEffectiveHeading = overlayKind === 'heading';
  const isCenteredHeading =
    isEffectiveHeading &&
    block.pageNumber === 1 &&
    block.rect.x >= 0.14 &&
    Math.abs(block.rect.x + block.rect.width / 2 - 0.5) <= 0.09;

  const slot = block.safeSlotRect ?? block.rect;
  // Anchor centered page-1 titles horizontally to symmetric block.rect rather than right-expanded safeSlotRect
  const horizRect = isCenteredHeading ? block.rect : slot;
  const padLeft = 2;
  const padRight = isCenteredHeading ? 2 : 3;
  const padTop = block.isCaption ? 0 : 1;
  const padBottom = block.isCaption ? 1 : 3;
  const slotLeft = Math.max(0, horizRect.x * pageWidth - padLeft);
  const slotTop = Math.max(0, slot.y * pageHeight - padTop);
  const slotW = Math.max(
    12,
    Math.min(pageWidth - slotLeft, horizRect.width * pageWidth + padLeft + padRight),
  );
  const maxAllowedBottom =
    maxBottom !== undefined ? Math.min(pageHeight, maxBottom) : pageHeight;
  const rawBottom = slotTop + slot.height * pageHeight + padTop + padBottom;
  const slotH = Math.max(10, Math.min(maxAllowedBottom, rawBottom) - slotTop);

  const isStreaming = Boolean(streamingText && streamingText.length > 0);
  const displayText = isStreaming ? streamingText! : (block.translated ?? block.text);
  const hasTranslated = Boolean(block.translated || isStreaming);
  const hasErrorOnly = Boolean(block.error && !hasTranslated);
  const hasSegments = Boolean(!isStreaming && block.segments?.length);

  // Fallback trailing citation chips when plain translated text lacks structured RichSegment[]
  const trailingCitations = useMemo(() => {
    if (hasSegments || !hasTranslated || !citations.length) return [];
    return citations.filter((cite) => isRectCenterInside(cite.rect, block.rect));
  }, [hasSegments, hasTranslated, citations, block.rect]);

  const { visualUnits, mathUnits, rubyCount, citationCount, rubySignature } = useMemo(() => {
    if (!isStreaming && block.segments?.length) {
      let total = 0;
      let mathTotal = 0;
      let count = 0;
      let citeCount = 0;
      let rtChars = 0;
      for (const seg of block.segments) {
        if (seg.kind === 'ruby') {
          const baseUnits = measureVisualEmUnits(seg.text);
          const style = resolveTermDisplayStyle({
            baseZh: seg.text,
            enRuby: seg.ruby,
            mode: rubyTermMode,
            isHeading: isEffectiveHeading,
          });
          if (style === 'ruby' && isActiveRubySegment(seg.text, seg.ruby)) {
            count += 1;
            rtChars += seg.ruby.length;
            total += Math.max(baseUnits, measureVisualEmUnits(seg.ruby) * 0.46 + 0.1) + 0.04;
          } else {
            total += baseUnits;
          }
        } else if (seg.kind === 'glossary') {
          const label = seg.label || seg.term;
          const baseUnits = measureVisualEmUnits(label);
          const style = resolveTermDisplayStyle({
            baseZh: label,
            enRuby: seg.ruby,
            mode: rubyTermMode,
            isHeading: isEffectiveHeading,
          });
          if (style === 'ruby' && isActiveRubySegment(label, seg.ruby)) {
            count += 1;
            rtChars += seg.ruby.length;
            total += Math.max(baseUnits, measureVisualEmUnits(seg.ruby) * 0.46 + 0.1) + 0.04;
          } else {
            total += baseUnits;
          }
        } else if (seg.kind === 'math') {
          const units = measureVisualEmUnits(seg.text);
          total += units;
          mathTotal += units;
        } else if (seg.kind === 'text') {
          total += measureVisualEmUnits(seg.text);
        } else if (seg.kind === 'citation') {
          citeCount += 1;
          total += measureVisualEmUnits(seg.label || seg.citation.rawText) * 0.9 + 0.9;
        }
      }
      return {
        visualUnits: Math.max(1, total),
        mathUnits: mathTotal,
        rubyCount: count,
        citationCount: citeCount,
        rubySignature: `${rubyTermMode}:${count}:${rtChars}`,
      };
    }
    let total = measureVisualEmUnits(displayText) + (isStreaming ? 0.6 : 0);
    for (const cite of trailingCitations) {
      total += measureVisualEmUnits(cite.rawText) * 0.9 + 0.9;
    }
    return {
      visualUnits: Math.max(1, total),
      mathUnits: 0,
      rubyCount: 0,
      citationCount: trailingCitations.length,
      rubySignature: `${rubyTermMode}:0:0`,
    };
  }, [
    isStreaming,
    displayText,
    block.segments,
    isEffectiveHeading,
    rubyTermMode,
    trailingCitations,
  ]);

  const isShortMathBridge =
    overlayKind === 'body' &&
    mathUnits > 0 &&
    (visualUnits < 24 || mathUnits / Math.max(1, visualUnits) > 0.42);
  const isSingleLineMath = !isEffectiveHeading && block.lineCount === 1 && mathUnits > 0;

  const hasRuby = rubyCount > 0;
  const hasRubyWithCitations = hasRuby && citationCount > 0;
  const canonicalTarget = useMemo(
    () =>
      resolveCanonicalTypography({
        overlayKind,
        pageNumber: block.pageNumber,
        pageWidth,
        origLinePx,
        pageTypoScale,
      }),
    [overlayKind, block.pageNumber, pageWidth, origLinePx, pageTypoScale],
  );

  const stage1 = useMemo(
    () =>
      estimateStage1Typography({
        visualUnits,
        rubyCount,
        slotW,
        slotH,
        targetFs: canonicalTarget.fontSize,
        targetLh: canonicalTarget.lineHeight,
        isHeading: isEffectiveHeading,
        lineCount: block.lineCount,
      }),
    [
      visualUnits,
      rubyCount,
      slotW,
      slotH,
      canonicalTarget.fontSize,
      canonicalTarget.lineHeight,
      isEffectiveHeading,
      block.lineCount,
    ],
  );

  const streamFitBucket = isStreaming ? Math.floor((streamingText?.length ?? 0) / 18) : -1;
  const fitKey = `${block.id}|${slotW.toFixed(1)}x${slotH.toFixed(1)}|${(block.translated ?? '').length}|s${streamFitBucket}|${block.segments?.length ?? 0}|${rubySignature}|${trailingCitations.length}|${canonicalTarget.fontSize.toFixed(2)}@${canonicalTarget.lineHeight.toFixed(2)}`;
  const [solvedFit, setSolvedFit] = useState<FitSolution | null>(null);

  // Stage 2: Synchronous DOM layout measurement refinement to guarantee zero clipping/overflow
  // Starts at canonicalTarget when pageTypoScale is active so non-overflowing body paragraphs lock to identical bodyFs & bodyLh.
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
    const prevPaddingTop = el.style.paddingTop;
    const prevRubySuppressed = el.getAttribute('data-ruby-suppressed');
    const hadElevated = el.classList.contains('overlay-block-elevated');

    if (hadElevated) {
      el.classList.remove('overlay-block-elevated');
    }
    el.removeAttribute('data-ruby-suppressed');
    el.style.height = `${slotH}px`;
    el.style.maxHeight = `${slotH}px`;
    el.style.overflow = 'hidden';

    let fs = pageTypoScale ? canonicalTarget.fontSize : stage1.fontSize;
    let lh = pageTypoScale ? canonicalTarget.lineHeight : stage1.lineHeight;
    let internalPadTop = hasRuby ? computeInitialRubyPadTop(fs) : 0;
    let rubySuppressed = false;

    el.style.paddingTop = `${internalPadTop}px`;
    el.style.fontSize = `${fs}px`;
    el.style.lineHeight = String(lh);

    const loopMinPrefLh = hasRuby
      ? MIN_RUBY_TIGHT_LH
      : isSingleLineMath
        ? MIN_EMERGENCY_LH
        : MIN_PREFERRED_LH;
    const loopMinEmergLh = hasRuby ? MIN_RUBY_EMERGENCY_LH : MIN_EMERGENCY_LH;
    const maxIters = hasRuby ? 14 : 10;

    for (let iter = 0; iter < maxIters; iter += 1) {
      let topDeficit = hasRuby ? measureRubyTopDeficit(el) : 0;
      if (topDeficit > 0 && internalPadTop < MAX_RUBY_PAD_TOP) {
        internalPadTop = Math.min(
          MAX_RUBY_PAD_TOP,
          internalPadTop + Math.max(1, Math.ceil(topDeficit)),
        );
        el.style.paddingTop = `${internalPadTop}px`;
        topDeficit = measureRubyTopDeficit(el);
      }

      const overflowY = el.scrollHeight > el.clientHeight + 1;
      const overflowX = el.scrollWidth > el.clientWidth + 1;
      if (!overflowY && !overflowX && topDeficit <= 0) break;

      if (!overflowY && !overflowX && topDeficit > 0) {
        if (fs > MIN_EMERGENCY_FS) {
          fs = round2(Math.max(MIN_EMERGENCY_FS, fs - 0.5));
          el.style.fontSize = `${fs}px`;
          continue;
        }
        break;
      }

      if (overflowY && lh > loopMinPrefLh) {
        lh = round2(Math.max(loopMinPrefLh, lh - 0.05));
        el.style.lineHeight = String(lh);
        if (
          el.scrollHeight <= el.clientHeight + 1 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          (!hasRuby || measureRubyTopDeficit(el) <= 0)
        ) {
          break;
        }
      }

      const ratioY = overflowY ? Math.sqrt(el.clientHeight / Math.max(1, el.scrollHeight)) : 1;
      const ratioX = overflowX ? el.clientWidth / Math.max(1, el.scrollWidth) : 1;
      const scaleStep = Math.min(0.95, Math.max(0.76, Math.min(ratioY, ratioX)));
      const nextFs = round2(Math.max(MIN_EMERGENCY_FS, fs * scaleStep));

      if (nextFs >= fs - 0.05) {
        if (fs > MIN_EMERGENCY_FS) {
          fs = round2(Math.max(MIN_EMERGENCY_FS, fs - 0.35));
        } else if (lh > loopMinEmergLh) {
          lh = round2(Math.max(loopMinEmergLh, lh - 0.03));
        } else {
          break;
        }
      } else {
        fs = nextFs;
        if (fs <= MIN_PREFERRED_FS && lh > loopMinEmergLh && overflowY) {
          lh = round2(Math.max(loopMinEmergLh, lh - 0.03));
        }
      }

      el.style.fontSize = `${fs}px`;
      el.style.lineHeight = String(lh);
    }

    // If still overflowing with excess top padding after fs stepped down, safely trim paddingTop
    while (hasRuby && el.scrollHeight > el.clientHeight + 1 && internalPadTop > 1) {
      const candidatePad = internalPadTop - 1;
      el.style.paddingTop = `${candidatePad}px`;
      if (measureRubyTopDeficit(el) <= 1.0) {
        internalPadTop = candidatePad;
      } else {
        el.style.paddingTop = `${internalPadTop}px`;
        break;
      }
    }

    let topClipped = hasRuby ? measureRubyTopDeficit(el) > 1.0 : false;
    let overflowAny = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;

    // Ultra-tight slot emergency fallback: suppress ruby when slotH < 20 and either still clipped
    // or fitting ruby crushed fontSize well below canonical body typography (e.g. LIGO p.3 p3-left-5).
    if (
      hasRuby &&
      slotH < ULTRA_TIGHT_RUBY_SLOT_H &&
      (overflowAny || topClipped || fs < canonicalTarget.fontSize * 0.78)
    ) {
      rubySuppressed = true;
      el.setAttribute('data-ruby-suppressed', 'true');
      internalPadTop = 0;
      el.style.paddingTop = '0px';
      fs = round2(Math.min(canonicalTarget.fontSize, Math.max(MIN_EMERGENCY_FS, slotH * 0.72)));
      lh = MIN_PREFERRED_LH;
      el.style.fontSize = `${fs}px`;
      el.style.lineHeight = String(lh);

      for (let iter = 0; iter < 8; iter += 1) {
        const oY = el.scrollHeight > el.clientHeight + 1;
        const oX = el.scrollWidth > el.clientWidth + 1;
        if (!oY && !oX) break;
        if (fs > MIN_EMERGENCY_FS) {
          fs = round2(Math.max(MIN_EMERGENCY_FS, fs - 0.35));
        } else if (lh > MIN_EMERGENCY_LH) {
          lh = round2(Math.max(MIN_EMERGENCY_LH, lh - 0.03));
        } else {
          break;
        }
        el.style.fontSize = `${fs}px`;
        el.style.lineHeight = String(lh);
      }

      topClipped = false;
      overflowAny = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    }

    const clipped = overflowAny || topClipped;
    const tight = clipped || rubySuppressed || fs < 9.5;

    el.style.height = prevHeight;
    el.style.maxHeight = prevMaxHeight;
    el.style.overflow = prevOverflow;
    el.style.fontSize = prevFontSize;
    el.style.lineHeight = prevLineHeight;
    el.style.paddingTop = prevPaddingTop;
    if (prevRubySuppressed === null) {
      el.removeAttribute('data-ruby-suppressed');
    } else {
      el.setAttribute('data-ruby-suppressed', prevRubySuppressed);
    }
    if (hadElevated) {
      el.classList.add('overlay-block-elevated');
    }

    setSolvedFit((prev) => {
      if (
        !prev &&
        Math.abs(fs - stage1.fontSize) < 0.05 &&
        Math.abs(lh - stage1.lineHeight) < 0.01 &&
        internalPadTop === stage1.paddingTop &&
        !rubySuppressed &&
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
        prev.paddingTop === internalPadTop &&
        prev.rubySuppressed === rubySuppressed &&
        prev.tight === tight &&
        prev.clipped === clipped
      ) {
        return prev;
      }
      return {
        key: fitKey,
        fontSize: fs,
        lineHeight: lh,
        paddingTop: internalPadTop,
        rubySuppressed,
        tight,
        clipped,
      };
    });
  }, [
    fitKey,
    hasErrorOnly,
    hasTranslated,
    hasRuby,
    isSingleLineMath,
    slotH,
    pageTypoScale,
    canonicalTarget.fontSize,
    canonicalTarget.lineHeight,
    stage1.fontSize,
    stage1.lineHeight,
    stage1.paddingTop,
  ]);

  const blockContext = useMemo(
    () => ({
      pageNumber: block.pageNumber,
      blockId: block.id,
      rect: block.rect,
      sourceText: block.text,
      translatedText: block.translated ?? block.text,
    }),
    [block.pageNumber, block.id, block.rect, block.text, block.translated],
  );

  const activeFit: FitSolution =
    solvedFit && solvedFit.key === fitKey
      ? solvedFit
      : {
          key: fitKey,
          fontSize: stage1.fontSize,
          lineHeight: stage1.lineHeight,
          paddingTop: stage1.paddingTop,
          rubySuppressed: false,
          tight: stage1.fontSize < 9.5,
          clipped: false,
        };

  const isPeeking = Boolean(peekOriginal || localPeek);
  const canExpand =
    !isPeeking && !hasErrorOnly && (activeFit.tight || activeFit.clipped || activeFit.rubySuppressed);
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
  const displayLineHeight = isExpanded
    ? Math.max(activeFit.lineHeight, hasRuby ? 1.56 : 1.34)
    : activeFit.lineHeight;
  const displayPaddingTop = isExpanded
    ? Math.max(activeFit.paddingTop, hasRuby ? 5 : 2)
    : activeFit.paddingTop;
  const padX = slotW > 140 ? 2 : 1;

  const boxStyle: CSSProperties = {
    left: `${slotLeft}px`,
    top: `${slotTop}px`,
    width: `${slotW}px`,
    height: isExpanded ? 'auto' : `${slotH}px`,
    minHeight: isExpanded ? `${slotH}px` : undefined,
    maxHeight: isExpanded ? 'none' : `${slotH}px`,
    paddingTop: displayPaddingTop > 0 ? `${displayPaddingTop}px` : undefined,
    paddingLeft: `${padX}px`,
    paddingRight: `${padX}px`,
    fontSize: `${displayFontSize}px`,
    lineHeight: displayLineHeight,
    backgroundColor: isPeeking ? 'transparent' : pageSurfaceColor ?? 'var(--pdf-page-surface)',
  };

  const showControls = !peekOriginal && (hovered || localPeek || Boolean(block.error));
  const controlsPositionClass =
    pageWidth - (slotLeft + slotW) >= 38
      ? 'left-full top-0 pl-0.5'
      : slotTop >= 20
        ? 'bottom-full right-0 pb-0.5'
        : 'top-full right-0 pt-0.5';

  return (
    <div
      ref={boxRef}
      data-overlay-block-id={block.id}
      data-page={block.pageNumber}
      data-overlay-kind={overlayKind}
      data-centered={isCenteredHeading ? 'true' : undefined}
      data-align-left={isShortMathBridge ? 'true' : undefined}
      data-body-fs={String(pageTypoScale?.bodyFs ?? activeFit.fontSize)}
      data-overlay-peeking={isPeeking ? 'true' : 'false'}
      data-overlay-overflow={activeFit.clipped ? 'true' : 'false'}
      data-ruby-suppressed={activeFit.rubySuppressed ? 'true' : undefined}
      data-ruby-citation-guard={hasRubyWithCitations ? 'true' : undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={boxStyle}
      className={clsx(
        'overlay-block group absolute font-serif',
        isPeeking ? 'pointer-events-none select-none' : 'pointer-events-auto select-text',
        isExpanded
          ? 'overlay-block-elevated z-30 overflow-visible rounded-md py-0.5 ring-1 ring-paper-border/90'
          : showControls
            ? 'z-20 overflow-visible'
            : 'overflow-hidden',
        isPeeking && 'rounded-[2px] ring-1 ring-dashed ring-paper-gold/60',
        overlayKind === 'heading'
          ? 'text-left font-semibold tracking-tight'
          : isShortMathBridge
            ? 'text-left'
            : 'text-justify',
        overlayKind === 'caption' && 'text-paper-ink/90',
        overlayKind === 'footnote' && 'text-paper-ink/85',
        hasRubyWithCitations &&
          '[&_.overlay-citation-chip]:text-[0.78em] [&_.overlay-citation-chip]:leading-none [&_.overlay-citation-chip]:align-[0.16em] [&_.overlay-citation-chip]:py-0 [&_.overlay-ruby-rt]:text-[max(6px,0.44em)] [&_.overlay-ruby-rt]:relative [&_.overlay-ruby-rt]:top-[0.26em]',
      )}
    >
      <span
        className={clsx(
          'block transition-opacity duration-150',
          isPeeking && 'pointer-events-none opacity-0',
        )}
      >
        <OverlayRichText
          text={displayText}
          segments={isStreaming ? undefined : block.segments}
          rubyTermMode={rubyTermMode}
          isHeading={isEffectiveHeading}
          blockContext={blockContext}
          onMentionHover={onMentionHover}
          onMentionLeave={onMentionLeave}
          onMentionClick={onMentionClick}
          onTermClick={onTermClick}
        />
        {isStreaming && <span className="refpin-stream-caret" aria-hidden="true" />}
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
          className={clsx(
            'pointer-events-auto absolute z-30 flex items-center gap-0.5 whitespace-nowrap',
            controlsPositionClass,
          )}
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
              className="inline-flex h-4 shrink-0 items-center justify-center whitespace-nowrap rounded border border-rose-400/75 bg-paper-card/95 px-1 font-sans text-[9px] leading-none text-rose-500 shadow-sm transition hover:bg-paper-bg"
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
              'inline-flex h-4 shrink-0 items-center justify-center whitespace-nowrap rounded border px-1 font-sans text-[9px] font-medium leading-none shadow-sm transition',
              localPeek
                ? 'border-[var(--amber-line)] bg-paper-goldbg text-paper-goldtext'
                : 'border-[var(--hairline-strong)] bg-[var(--surface-elevated)] text-paper-muted backdrop-blur-sm hover:border-[var(--amber-line)] hover:bg-paper-goldbg hover:text-paper-goldtext',
            )}
          >
            {t('translate.peekButton')}
          </button>
        </div>
      )}
    </div>
  );
});
