import type {
  GlossaryMention,
  InlineCitation,
  NormalizedRect,
  RefRange,
  RichSegment,
} from '../../src/types/paper';
import type { TranslatedBlock } from '../../src/engine/pdfParagraphs';

export interface GoldenZoneEntry {
  id: string;
  label: string;
  rect: NormalizedRect;
  assetKey?: string;
  mustBeTranslated?: boolean;
  mustNotBeCaption?: boolean;
  notes?: string;
}

export interface GoldenPageSpec {
  pageWidth: number;
  pageHeight: number;
  isTwoCol: boolean;
  notes?: string;
  figures: GoldenZoneEntry[];
  charts: GoldenZoneEntry[];
  tables: GoldenZoneEntry[];
  equations: GoldenZoneEntry[];
  captions: GoldenZoneEntry[];
  excludedProseGuards: GoldenZoneEntry[];
  refStartY?: number;
  forbiddenLabelLeaks?: string[];
}

export interface GoldenZonesFile {
  schemaVersion: number;
  description?: string;
  generatedAt?: string;
  pageCount: number;
  papers: Record<
    string,
    {
      paperId: string;
      expectedTwoCol: boolean;
      pages: Record<string, GoldenPageSpec>;
    }
  >;
}

export interface ProseLineSample {
  rect: NormalizedRect;
  text: string;
  isCaption?: boolean;
  isHeading?: boolean;
}

export interface CaptionTarget {
  key: string;
  rect: NormalizedRect;
  text: string;
}

export interface ThemeProofMetrics {
  theme: 'light' | 'sepia' | 'dark';
  chartPixelMaePct: number;
  seamDeltaE: number;
  wcagContrast: number;
  domOverflowCount: number;
  domBlockCount: number;
  minFontPx: number;
}

export interface PaperProofSummary {
  paperId: string;
  meanChartPixelMaePct: number;
  maxChartPixelMaePct: number;
  meanSeamDeltaE: number;
  minWcagContrast: number;
  domOverflowCount: number;
  domBlockCount: number;
  minFontPx: number;
  themes?: ThemeProofMetrics[];
}

export interface StaticThemeAudit {
  hasCalibratedSurfaceVar: boolean;
  hasKeepFigureColorBlit: boolean;
  maxSeamDeltaE: number;
  minWcagContrast: number;
}

export interface PageEvalInput {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  isTwoColExpected: boolean;
  isTwoColPredicted?: boolean;
  blocks: TranslatedBlock[];
  /** Non-caption figure/chart zones from golden-zones.json + independent opList graphics */
  figureZones: NormalizedRect[];
  /** Table body + display equation + algorithm zones from golden-zones.json + independent detector */
  structZones: NormalizedRect[];
  /** Ground-truth caption boxes that must be translated */
  captionTargets: CaptionTarget[];
  /** Body prose lines (outside refRange, figures, charts, tables, equations) */
  bodyProseLines: ProseLineSample[];
  /** Explicit prose regions that must remain translatable (e.g. resnet p4 right col) */
  excludedProseGuards: GoldenZoneEntry[];
  /** Forbidden internal chart/table/stamp labels that must not leak into blocks */
  forbiddenLabelLeaks: string[];
  /** Citations detected on this page (outside refRange) */
  citations: InlineCitation[];
  /** Glossary mentions detected on this page (outside refRange) */
  glossaryMentions: GlossaryMention[];
  /** Reference section range for bibliography leak check */
  refRange?: RefRange | null;
  /** Showcase page refStartY override if any */
  goldenRefStartY?: number;
  /** Pre-computed stress translations at 1.25x (parallel to blocks array) */
  stressTranslatedTexts?: string[];
  /** Whether overlay uses safeSlotRect + 2-stage auto-fit */
  hasAutoFit?: boolean;
}

export interface PaperEvalInput {
  paperId: string;
  title: string;
  domain: string;
  pages: PageEvalInput[];
  proofSummary?: PaperProofSummary | null;
  staticThemeAudit?: StaticThemeAudit;
}

export interface MetricBreakdown {
  M1: number;
  M2: number;
  M3: number;
  M4: number;
  M5: number;
  M6: number;
  S_total: number;
}

export interface PaperScoreReport {
  paperId: string;
  title: string;
  domain: string;
  pagesEvaluated: number;
  totalBlocks: number;
  metrics: MetricBreakdown;
  details: {
    m1: {
      figZoneCount: number;
      figZoneArea: number;
      figOverlapArea: number;
      figOverlapRatio: number;
      chartLabelLeaks: number;
      forbiddenLeakHits: number;
    };
    m2: {
      structZoneCount: number;
      structZoneArea: number;
      structOverlapArea: number;
      structOverlapRatio: number;
      cellOrEqLeaks: number;
    };
    m3: {
      m3Normal108: number;
      m3Stress125: number;
      collisionRateNormal: number;
      collisionRateStress: number;
      clipRateNormal: number;
      clipRateStress: number;
      gutterCrossRate: number;
    };
    m4: {
      proseRecall: number;
      proseGuardRecall: number;
      captionRecall: number;
      kendallTau: number;
      refLeakBlocks: number;
      refLeakRatio: number;
      falseCaptionCount: number;
    };
    m5: {
      citationTotal: number;
      citationInlineRecall: number;
      citationDedupDrops: number;
      glossaryTotal: number;
      glossaryRecall: number;
      mathRetention: number;
    };
    m6: {
      source: 'cdp-proof' | 'static-estimate';
      chartPixelMaePct: number;
      seamDeltaE: number;
      minWcagContrast: number;
      minFontPx: number;
    };
  };
  passed: boolean;
}

export interface CorpusScoreSummary {
  mean: MetricBreakdown;
  minPaperScore: number;
  minPaperId: string;
  maxChartPixelMaePct: number | null;
  gates: {
    meanScoreTarget: number;
    minPaperTarget: number;
    chartPixelMaeMaxPct: number;
    meanPassed: boolean;
    minPaperPassed: boolean;
    pixelMaePassed: boolean;
    allPassed: boolean;
  };
  papers: PaperScoreReport[];
}

export const METRIC_WEIGHTS = {
  M1: 0.3,
  M2: 0.2,
  M3: 0.15,
  M4: 0.15,
  M5: 0.1,
  M6: 0.1,
} as const;

export const SHIP_GATES = {
  meanScore: 95.0,
  minPaperScore: 92.0,
  M1: 98.0,
  M2: 96.0,
  M3: 97.0,
  M4: 93.0,
  M5: 92.0,
  M6: 92.0,
  chartPixelMaeMaxPct: 0.1,
} as const;

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function rectArea(r: NormalizedRect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

export function intersectRect(a: NormalizedRect, b: NormalizedRect): NormalizedRect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function overlapArea(a: NormalizedRect, b: NormalizedRect): number {
  const inter = intersectRect(a, b);
  return inter ? inter.width * inter.height : 0;
}

export function isCenterInside(inner: NormalizedRect, outer: NormalizedRect, margin = 0.004): boolean {
  const cx = inner.x + inner.width / 2;
  const cy = inner.y + inner.height / 2;
  return (
    cx >= outer.x - margin &&
    cx <= outer.x + outer.width + margin &&
    cy >= outer.y - margin &&
    cy <= outer.y + outer.height + margin
  );
}

/**
 * Exact 2D area of the union of axis-aligned rectangles via vertical sweep-line.
 * Prevents double-counting overlapping zones or overlapping blocks.
 */
export function unionRectsArea(rects: NormalizedRect[]): number {
  const valid = rects.filter((r) => r.width > 1e-9 && r.height > 1e-9);
  if (valid.length === 0) return 0;
  if (valid.length === 1) return rectArea(valid[0]);

  const xs = Array.from(
    new Set(valid.flatMap((r) => [r.x, r.x + r.width])),
  ).sort((a, b) => a - b);

  let totalArea = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    const dx = x1 - x0;
    if (dx <= 1e-12) continue;

    const intervals: Array<[number, number]> = [];
    for (const r of valid) {
      if (r.x <= x0 + 1e-12 && r.x + r.width >= x1 - 1e-12) {
        intervals.push([r.y, r.y + r.height]);
      }
    }
    if (intervals.length === 0) continue;
    intervals.sort((a, b) => a[0] - b[0]);

    let mergedY = 0;
    let curStart = intervals[0][0];
    let curEnd = intervals[0][1];
    for (let k = 1; k < intervals.length; k++) {
      const [s, e] = intervals[k];
      if (s <= curEnd) {
        if (e > curEnd) curEnd = e;
      } else {
        mergedY += curEnd - curStart;
        curStart = s;
        curEnd = e;
      }
    }
    mergedY += curEnd - curStart;
    totalArea += dx * mergedY;
  }
  return totalArea;
}

/**
 * Exact area of (union of set A) ∩ (union of set B).
 */
export function intersectionUnionArea(aRects: NormalizedRect[], bRects: NormalizedRect[]): number {
  if (aRects.length === 0 || bRects.length === 0) return 0;
  const clipped: NormalizedRect[] = [];
  for (const a of aRects) {
    for (const b of bRects) {
      const inter = intersectRect(a, b);
      if (inter) clipped.push(inter);
    }
  }
  return unionRectsArea(clipped);
}

/**
 * Compute Kendall's tau-a rank correlation for an ordering of unique items against canonical [0, 1, ..., n-1].
 */
export function computeKendallTau(ranks: number[]): number {
  const n = ranks.length;
  if (n <= 1) return 1;
  let concordant = 0;
  let discordant = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (ranks[i] < ranks[j]) concordant++;
      else if (ranks[i] > ranks[j]) discordant++;
    }
  }
  const totalPairs = (n * (n - 1)) / 2;
  return totalPairs > 0 ? (concordant - discordant) / totalPairs : 1;
}

/**
 * Canonical academic reading order comparator for blocks on a single page.
 */
export function canonicalBlockOrder(blocks: TranslatedBlock[], isTwoCol: boolean): TranslatedBlock[] {
  const copy = [...blocks];
  if (!isTwoCol) {
    return copy.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  }
  const colKind = (b: TranslatedBlock): 'full' | 'left' | 'right' => {
    if (b.column) return b.column;
    if (b.rect.width > 0.52) return 'full';
    return b.rect.x + b.rect.width / 2 < 0.5 ? 'left' : 'right';
  };
  // Split page into vertical bands separated by full-width elements
  const fulls = copy
    .filter((b) => colKind(b) === 'full')
    .sort((a, b) => a.rect.y - b.rect.y);
  const cols = copy.filter((b) => colKind(b) !== 'full');
  const result: TranslatedBlock[] = [];
  let bandTop = -Infinity;
  const emitBand = (top: number, bottom: number) => {
    const inBand = cols.filter((b) => {
      const cy = b.rect.y + b.rect.height / 2;
      return cy >= top && cy < bottom;
    });
    const lefts = inBand
      .filter((b) => colKind(b) === 'left')
      .sort((a, b) => a.rect.y - b.rect.y);
    const rights = inBand
      .filter((b) => colKind(b) === 'right')
      .sort((a, b) => a.rect.y - b.rect.y);
    result.push(...lefts, ...rights);
  };
  for (const f of fulls) {
    emitBand(bandTop, f.rect.y);
    result.push(f);
    bandTop = f.rect.y + f.rect.height;
  }
  emitBand(bandTop, Infinity);
  return result;
}

/**
 * Measure visual em-width of translated text (CJK ~1.0em, Latin/digits ~0.54em, spaces ~0.28em).
 */
export function estimateTextVisualEms(text: string): number {
  let ems = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      ems += 1.0;
    } else if (/\s/.test(ch)) {
      ems += 0.28;
    } else {
      ems += 0.54;
    }
  }
  return ems;
}

export interface SimulatedOverlayBox {
  renderedRect: NormalizedRect;
  clipped: boolean;
  fontPx: number;
  neededHeightPx: number;
  slotHeightPx: number;
}

/**
 * Simulate rendered DOM bounding box & auto-fit behavior of an overlay block.
 * - With `hasAutoFit` (W2 `safeSlotRect` + W4 2-stage auto-fit): steps font size
 *   down to 8.5px (lineHeight 1.22) and hard-clamps rendered height to `safeSlotRect`.
 * - Without `hasAutoFit` (Wave 0 baseline `PdfPageSheet.tsx`): uses fixed formula
 *   with unbounded `minHeight`, causing downward bleed into neighbors/figures!
 */
export function simulateOverlayBox(
  block: TranslatedBlock,
  translatedText: string,
  pageWidth: number,
  pageHeight: number,
  hasAutoFit: boolean,
): SimulatedOverlayBox {
  const scale = 1.25;
  const pw = pageWidth * scale;
  const ph = pageHeight * scale;
  const slot = block.safeSlotRect ?? block.rect;
  const boxW = Math.max(24, slot.width * pw);
  const slotH = Math.max(12, slot.height * ph);
  const avgLinePx = (block.rect.height * ph) / Math.max(1, block.lineCount);

  const ems = Math.max(1, estimateTextVisualEms(translatedText));
  const usableW = Math.max(16, boxW - 4);

  const heightAt = (fontPx: number, lineHeight: number) => {
    const charsPerLine = Math.max(2, usableW / fontPx);
    // Include small 1.04 wrap safety factor for word/punctuation line breaks
    const lines = Math.max(1, Math.ceil((ems * 1.04) / charsPerLine));
    return lines * fontPx * lineHeight + 2;
  };

  if (hasAutoFit) {
    const maxFont = block.isHeading ? 18 : block.isCaption ? 12.5 : 14.5;
    const minFont = block.isHeading ? 9.5 : 8.5;
    const startFont = Math.min(maxFont, Math.max(minFont, avgLinePx * 0.74));
    let chosenFont = startFont;
    let chosenLH = block.isHeading ? 1.26 : 1.36;
    let needed = heightAt(chosenFont, chosenLH);

    // Stage 2 iterative fit refinement matching OverlayBlockView
    while (needed > slotH + 1 && chosenFont > minFont + 0.05) {
      chosenFont = Math.max(minFont, chosenFont - 0.5);
      chosenLH = Math.max(1.22, chosenLH - 0.02);
      needed = heightAt(chosenFont, chosenLH);
    }
    const clipped = needed > slotH + 1.5;
    return {
      renderedRect: {
        x: slot.x,
        y: slot.y,
        width: slot.width,
        height: slot.height,
      },
      clipped,
      fontPx: round2(chosenFont),
      neededHeightPx: round2(needed),
      slotHeightPx: round2(slotH),
    };
  }

  // Wave-0 baseline PdfPageSheet.tsx fixed font formula & unbounded minHeight
  const baseFont = block.isHeading
    ? Math.min(20, Math.max(10.5, avgLinePx * 0.78))
    : block.isCaption
      ? Math.min(13, Math.max(8.5, avgLinePx * 0.72))
      : Math.min(15, Math.max(9, avgLinePx * 0.74));
  const baseLH = block.isHeading ? 1.28 : 1.38;
  const needed = heightAt(baseFont, baseLH);
  const actualH = Math.max(slotH, needed);
  const clipped = needed > slotH + 1.5;

  return {
    renderedRect: {
      x: block.rect.x,
      y: block.rect.y,
      width: block.rect.width,
      height: Math.min(1 - block.rect.y, actualH / ph),
    },
    clipped,
    fontPx: round2(baseFont),
    neededHeightPx: round2(needed),
    slotHeightPx: round2(slotH),
  };
}

/**
 * Extract key inline numeric/math tokens (numbers with decimals/exponents/percents, math vars)
 * to measure M5 inline math/numeric retention.
 */
export function extractInlineMathNumericTokens(text: string): string[] {
  const tokens = new Set<string>();
  const matches = text.match(/(?:\b\d+(?:\.\d+)?%?(?:×10\^?-?\d+)?\b|[α-ωΑ-ΩΔΣΠΩλθσμρτφψ]|O\([^)]{1,14}\))/g);
  if (matches) {
    for (const m of matches) {
      if (m.length >= 2 || /[α-ωΑ-ΩΔΣΠΩλθσμρτφψ]/.test(m)) {
        tokens.add(m);
      }
    }
  }
  return Array.from(tokens);
}

/**
 * Compute deterministic, structure-preserving scholarly EN→ZH text calibrated to visual expansion factor.
 * Preserves [[C0]] / [[G0]] / [[M0]] anchors verbatim and retains numeric/math tokens.
 */
export function deterministicTranslateText(source: string, stressFactor = 1.08): string {
  const tokens: string[] = [];
  const placeholderText = source.replace(
    /(\[\[[CGM]\d+\]\]|\[\d+(?:[,\s–-]+\d+)*\]|\b\d+(?:\.\d+)?%?\b|[α-ωΑ-ΩΔΣΠΩλθσμρτφψ]|O\([^)]{1,14}\))/g,
    (m) => {
      const idx = tokens.length;
      tokens.push(m);
      return `\u0000T${idx}\u0000`;
    },
  );

  // Calibrate CJK character count so visual em width equals source visual em width * stressFactor * 0.62
  // (Real EN->ZH translations are visually ~0.62-0.78x of English width at 1.0x, and ~0.85-0.95x at 1.25x verbose stress)
  const sourceEms = estimateTextVisualEms(source);
  const preservedEms = tokens.reduce((sum, tok) => sum + estimateTextVisualEms(tok), 0);
  const targetCjkEms = Math.max(4, Math.round((sourceEms * 0.62 * stressFactor) - preservedEms));

  const phrase = '学术译文段落内容保留术语与引用结构并保持版面整洁清晰';
  const parts = placeholderText.split(/(\u0000T\d+\u0000)/);
  const plainSegments = parts.filter((p) => !/^\u0000T\d+\u0000$/.test(p));
  const totalPlainLen = Math.max(1, plainSegments.reduce((s, p) => s + p.trim().length, 0));

  let cursor = 0;
  let out = '';
  for (const part of parts) {
    const tokMatch = part.match(/^\u0000T(\d+)\u0000$/);
    if (tokMatch) {
      out += tokens[Number(tokMatch[1])];
    } else if (part.trim().length > 0) {
      const share = Math.max(1, Math.round((part.trim().length / totalPlainLen) * targetCjkEms));
      for (let i = 0; i < share; i++) {
        out += phrase[(cursor + i) % phrase.length];
      }
      cursor += share;
    }
  }
  return out.trim() || '译文';
}

function isInsideRef(pageNumber: number, y: number, refRange?: RefRange | null, goldenRefStartY?: number): boolean {
  if (typeof goldenRefStartY === 'number' && y >= goldenRefStartY) return true;
  if (!refRange) return false;
  if (pageNumber < refRange.startPage || pageNumber > refRange.endPage) return false;
  if (pageNumber === refRange.startPage && y < refRange.startY) return false;
  if (pageNumber === refRange.endPage && y > refRange.endY) return false;
  return true;
}

function looksLikeEquationText(text: string): boolean {
  const t = text.trim();
  if (t.length > 260) return false;
  const nonSpace = t.replace(/\s+/g, '');
  if (!nonSpace) return false;
  const endsWithEqNum = /\(\d{1,3}(?:\.\d+)?\)\s*$/.test(t);
  const eqCount = (t.match(/=/g) || []).length;
  const mathSymbols = (t.match(/[=<>≤≥≈≠±×÷∑∫∏√∂∇∞∈∀∃→←↔λθασβγμνρτφψωΔΣΠΩ^_{}|]/g) || []).length;
  const words = t.split(/\s+/).filter((w) => /^[A-Za-z]{3,}$/.test(w));
  if (endsWithEqNum && (eqCount >= 1 || mathSymbols >= 2) && words.length <= 16) return true;
  if (eqCount >= 1 && mathSymbols / nonSpace.length > 0.08 && words.length <= 10) return true;
  return false;
}

/**
 * Compute WCAG 2.1 relative contrast ratio between two sRGB triples (0..255).
 */
export function wcagContrastRatio(rgb1: [number, number, number], rgb2: [number, number, number]): number {
  const lum = ([r, g, b]: [number, number, number]) => {
    const ch = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const l1 = lum(rgb1);
  const l2 = lum(rgb2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return round2((lighter + 0.05) / (darker + 0.05));
}

/**
 * Approximate CIE76 Delta-E between two sRGB colors for paper-surface seam evaluation.
 */
export function srgbDeltaE(rgb1: [number, number, number], rgb2: [number, number, number]): number {
  const toLab = ([r, g, b]: [number, number, number]): [number, number, number] => {
    const lin = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    const x = (lin[0] * 0.4124564 + lin[1] * 0.3575761 + lin[2] * 0.1804375) / 0.95047;
    const y = (lin[0] * 0.2126729 + lin[1] * 0.7151522 + lin[2] * 0.072175) / 1.0;
    const z = (lin[0] * 0.0193339 + lin[1] * 0.119192 + lin[2] * 0.9503041) / 1.08883;
    const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const fx = f(x);
    const fy = f(y);
    const fz = f(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  };
  const [L1, a1, b1] = toLab(rgb1);
  const [L2, a2, b2] = toLab(rgb2);
  return round2(Math.hypot(L1 - L2, a1 - a2, b1 - b2));
}

function countInteractiveCitationsInSegments(segments: RichSegment[]): number {
  let n = 0;
  for (const s of segments) {
    if (s.kind === 'citation') n++;
  }
  return n;
}

function countInteractiveGlossaryInSegments(segments: RichSegment[]): number {
  let n = 0;
  for (const s of segments) {
    if (s.kind === 'glossary') n++;
  }
  return n;
}

/**
 * Score a single benchmark paper across all 6 voted orthogonal metrics (M1-M6).
 */
export function scorePaper(input: PaperEvalInput): PaperScoreReport {
  let totalBlocks = 0;

  // M1 accumulators
  let figZoneCount = 0;
  let figZoneArea = 0;
  let figOverlapArea = 0;
  let chartLabelLeaks = 0;
  let forbiddenLeakHits = 0;

  // M2 accumulators
  let structZoneCount = 0;
  let structZoneArea = 0;
  let structOverlapArea = 0;
  let cellOrEqLeaks = 0;

  // M3 accumulators
  let m3TotalBlocks = 0;
  let collisionCountNormal = 0;
  let collisionCountStress = 0;
  let clipCountNormal = 0;
  let clipCountStress = 0;
  let gutterCrossCount = 0;
  let minFontPxObserved = 14;

  // M4 accumulators
  let totalProseLines = 0;
  let coveredProseLines = 0;
  let totalProseGuards = 0;
  let coveredProseGuards = 0;
  let totalCaptions = 0;
  let coveredCaptions = 0;
  let falseCaptionCount = 0;
  let refLeakBlocks = 0;
  const pageTaus: number[] = [];

  // M5 accumulators
  let citationTotal = 0;
  let citationCredit = 0;
  let citationDedupDrops = 0;
  let glossaryTotal = 0;
  let glossaryCovered = 0;
  let mathTokensTotal = 0;
  let mathTokensKept = 0;

  for (const page of input.pages) {
    const blocks = page.blocks;
    totalBlocks += blocks.length;

    const autoFit =
      page.hasAutoFit ?? blocks.some((b) => Boolean(b.safeSlotRect));

    // Simulate rendered rects at 1.08x (normal) and 1.25x (verbose stress)
    const normalBoxes = blocks.map((b) => {
      const tr = b.translated ?? deterministicTranslateText(b.text, 1.08);
      return simulateOverlayBox(b, tr, page.pageWidth, page.pageHeight, autoFit);
    });
    const stressBoxes = blocks.map((b, i) => {
      const tr =
        page.stressTranslatedTexts?.[i] ??
        deterministicTranslateText(b.text, 1.25);
      return simulateOverlayBox(b, tr, page.pageWidth, page.pageHeight, autoFit);
    });

    for (const box of normalBoxes) {
      if (box.fontPx < minFontPxObserved) minFontPxObserved = box.fontPx;
    }

    // Non-caption block rendered rects for visual occlusion checks (M1 & M2)
    // Caption blocks are checked too if they intrude into figure/table body
    const renderedRects = normalBoxes.map((box) => box.renderedRect);
    const nonCaptionRendered = blocks
      .map((b, i) => ({ block: b, rect: renderedRects[i] }))
      .filter(({ block }) => !block.isCaption);

    // ---- M1 & M2: Figure/Chart & Table/Equation Zero-Occlusion (deduplicated per block) ----
    const leakedFigBlockIds = new Set<string>();
    const leakedStructBlockIds = new Set<string>();

    if (page.figureZones.length > 0) {
      figZoneCount += page.figureZones.length;
      figZoneArea += unionRectsArea(page.figureZones);
      figOverlapArea += intersectionUnionArea(
        nonCaptionRendered.map((x) => x.rect),
        page.figureZones,
      );

      for (const { block, rect } of nonCaptionRendered) {
        const bArea = Math.max(1e-6, rectArea(rect));
        const inter = intersectionUnionArea([rect], page.figureZones);
        if (inter / bArea >= 0.45 && block.text.length <= 240) {
          leakedFigBlockIds.add(block.id);
        }
      }
    }

    if (page.structZones.length > 0) {
      structZoneCount += page.structZones.length;
      structZoneArea += unionRectsArea(page.structZones);
      structOverlapArea += intersectionUnionArea(
        nonCaptionRendered.map((x) => x.rect),
        page.structZones,
      );

      for (const { block, rect } of nonCaptionRendered) {
        const bArea = Math.max(1e-6, rectArea(rect));
        const inter = intersectionUnionArea([rect], page.structZones);
        if (inter / bArea >= 0.25) {
          leakedStructBlockIds.add(block.id);
        }
      }
    } else {
      // Even on non-showcase pages without explicit struct zones, penalize raw display equations covered
      for (const { block } of nonCaptionRendered) {
        if (looksLikeEquationText(block.text)) {
          leakedStructBlockIds.add(block.id);
          structZoneCount++;
          structZoneArea += rectArea(block.rect);
          structOverlapArea += rectArea(block.rect);
        }
      }
    }

    // Route explicit forbidden label leaks to M1 (fig/chart/stamp) vs M2 (table/eq) without double-counting
    // Skip captions and explicitly required prose guards so legitimate translated prose/captions mentioning a model/metric name aren't falsely flagged
    if (page.forbiddenLabelLeaks.length > 0) {
      const proseGuardRects = page.excludedProseGuards
        .filter((g) => g.mustBeTranslated !== false)
        .map((g) => g.rect);
      const leakCandidates = blocks.filter((b) => {
        if (b.isCaption) return false;
        if (proseGuardRects.length > 0) {
          const bArea = Math.max(1e-6, rectArea(b.rect));
          if (intersectionUnionArea([b.rect], proseGuardRects) / bArea >= 0.45) {
            return false;
          }
        }
        return true;
      });
      const allProtectedZones = [...page.figureZones, ...page.structZones];
      const isNearAnyProtectedZone = (rect: NormalizedRect) =>
        allProtectedZones.some(
          (z) =>
            rect.x - 0.03 <= z.x + z.width &&
            rect.x + rect.width + 0.03 >= z.x &&
            rect.y - 0.03 <= z.y + z.height &&
            rect.y + rect.height + 0.03 >= z.y,
        );
      for (const leakPattern of page.forbiddenLabelLeaks) {
        const needle = leakPattern.toLowerCase();
        const hitBlock = leakCandidates.find((b) => {
          const textLower = b.text.toLowerCase();
          if (needle === 'method') {
            return b.text.trim().toLowerCase() === 'method';
          }
          if (!textLower.includes(needle)) return false;
          // Far outside every protected zone on the page, ignore lowercase mentions inside multi-sentence body prose
          // (e.g., Attention p6 Section 4 prose "computational complexity per layer" vs Table 1 header "Complexity per Layer")
          if (!isNearAnyProtectedZone(b.rect) && b.text.length >= 60 && !b.text.includes(leakPattern)) {
            return false;
          }
          return true;
        });
        if (!hitBlock) continue;
        forbiddenLeakHits++;
        const bArea = Math.max(1e-6, rectArea(hitBlock.rect));
        const hitsStruct =
          page.structZones.length > 0 &&
          intersectionUnionArea([hitBlock.rect], page.structZones) / bArea >= 0.15;
        const hitsFig =
          page.figureZones.length > 0 &&
          intersectionUnionArea([hitBlock.rect], page.figureZones) / bArea >= 0.15;
        if (hitsStruct && !hitsFig) {
          leakedStructBlockIds.add(hitBlock.id);
        } else {
          leakedFigBlockIds.add(hitBlock.id);
        }
      }
    }

    chartLabelLeaks += leakedFigBlockIds.size;
    cellOrEqLeaks += leakedStructBlockIds.size;

    // ---- M3: Overlay Fit, Zero-Overflow & Zero-Collision ----
    m3TotalBlocks += blocks.length;
    const countCollisions = (boxes: SimulatedOverlayBox[]) => {
      const collided = new Set<number>();
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i].renderedRect;
          const b = boxes[j].renderedRect;
          const inter = overlapArea(a, b);
          const minA = Math.min(rectArea(a), rectArea(b));
          if (minA > 1e-6 && inter / minA > 0.05) {
            collided.add(i);
            collided.add(j);
          }
        }
      }
      return collided.size;
    };
    collisionCountNormal += countCollisions(normalBoxes);
    collisionCountStress += countCollisions(stressBoxes);
    clipCountNormal += normalBoxes.filter((b) => b.clipped).length;
    clipCountStress += stressBoxes.filter((b) => b.clipped).length;

    for (const block of blocks) {
      const illegalTwoColCross =
        page.isTwoColExpected &&
        !block.isHeading &&
        !block.isCaption &&
        block.rect.x < 0.43 &&
        block.rect.x + block.rect.width > 0.57 &&
        !(page.pageNumber === 1 && block.rect.y < 0.3);
      const giantMegaBlock = block.rect.height > 0.42 && block.lineCount >= 26;
      if (illegalTwoColCross || giantMegaBlock) {
        gutterCrossCount++;
      }
    }

    // ---- M4: Prose & Caption Coverage + Kendall-tau + Ref Leakage ----
    const nonRefBlocks = blocks.filter(
      (b) => !isInsideRef(page.pageNumber, b.rect.y + b.rect.height / 2, page.refRange, page.goldenRefStartY),
    );
    refLeakBlocks += blocks.length - nonRefBlocks.length;

    for (const line of page.bodyProseLines) {
      totalProseLines++;
      const lArea = Math.max(1e-6, rectArea(line.rect));
      const covered = nonRefBlocks.some(
        (b) => overlapArea(line.rect, b.rect) / lArea >= 0.3,
      );
      if (covered) coveredProseLines++;
    }

    for (const guard of page.excludedProseGuards) {
      if (guard.mustBeTranslated === false) continue;
      totalProseGuards++;
      const gArea = Math.max(1e-6, rectArea(guard.rect));
      const inter = intersectionUnionArea(
        nonRefBlocks.map((b) => b.rect),
        [guard.rect],
      );
      if (inter / gArea >= 0.35) coveredProseGuards++;
      if (guard.mustNotBeCaption) {
        const falselyCaptioned = nonRefBlocks.some(
          (b) => b.isCaption && overlapArea(b.rect, guard.rect) / Math.max(1e-6, rectArea(b.rect)) >= 0.3,
        );
        if (falselyCaptioned) falseCaptionCount++;
      }
    }

    for (const cap of page.captionTargets) {
      totalCaptions++;
      const cArea = Math.max(1e-6, rectArea(cap.rect));
      const inter = intersectionUnionArea(
        nonRefBlocks.filter((b) => b.isCaption).map((b) => b.rect),
        [cap.rect],
      );
      if (inter / cArea >= 0.3) coveredCaptions++;
    }

    if (nonRefBlocks.length >= 2) {
      const canonical = canonicalBlockOrder(nonRefBlocks, page.isTwoColExpected);
      const idToRank = new Map<string, number>();
      canonical.forEach((b, idx) => idToRank.set(b.id, idx));
      const emittedRanks = nonRefBlocks.map((b) => idToRank.get(b.id) ?? 0);
      pageTaus.push(computeKendallTau(emittedRanks));
    } else {
      pageTaus.push(1);
    }

    // ---- M5: Citation, Math & Glossary Preservation ----
    const activeCitations = page.citations.filter(
      (c) => !isInsideRef(page.pageNumber, c.rect.y + c.rect.height / 2, page.refRange, page.goldenRefStartY),
    );
    const activeGlossary = page.glossaryMentions.filter(
      (g) => !isInsideRef(page.pageNumber, g.rect.y + g.rect.height / 2, page.refRange, page.goldenRefStartY),
    );

    citationTotal += activeCitations.length;
    glossaryTotal += activeGlossary.length;

    // Citations outside blocks remain directly clickable on the hotspot layer
    const coveredCitationIds = new Set<string>();
    const coveredGlossaryIds = new Set<string>();

    for (const block of blocks) {
      const inBlockCites = activeCitations.filter((c) => isCenterInside(c.rect, block.rect));
      for (const c of inBlockCites) coveredCitationIds.add(c.id);

      const inBlockGloss = activeGlossary.filter((g) => isCenterInside(g.rect, block.rect));
      for (const g of inBlockGloss) coveredGlossaryIds.add(g.id);

      const hasRichSegments = Array.isArray(block.segments) && block.segments.length > 0;
      if (hasRichSegments) {
        const segCites = countInteractiveCitationsInSegments(block.segments!);
        const segGloss = countInteractiveGlossaryInSegments(block.segments!);
        const retainedCites = Math.min(inBlockCites.length, segCites);
        citationCredit += retainedCites;
        citationDedupDrops += Math.max(0, inBlockCites.length - segCites);
        glossaryCovered += Math.min(inBlockGloss.length, segGloss);
      } else {
        // Wave 0 fallback: trailing deduplicated chips lose inline position (0.25 credit) and drop duplicates;
        // glossary mentions inside blocks are 100% lost (0 credit).
        const seen = new Set<string>();
        for (const c of inBlockCites) {
          const key = c.targetKeys.join(',') || c.rawText;
          if (seen.has(key)) {
            citationDedupDrops++;
          } else {
            seen.add(key);
            citationCredit += 0.25;
          }
        }
      }

      // Inline math / numeric retention inside translated text
      const mathToks = extractInlineMathNumericTokens(block.text);
      const trText = block.translated ?? deterministicTranslateText(block.text, 1.08);
      for (const tok of mathToks) {
        mathTokensTotal++;
        if (trText.includes(tok)) mathTokensKept++;
      }
    }

    // Mentions not covered by any overlay block stay interactive on the PDF hotspot layer
    citationCredit += activeCitations.length - coveredCitationIds.size;
    glossaryCovered += activeGlossary.length - coveredGlossaryIds.size;
  }

  // ---- Aggregate M1 ----
  const figOverlapRatio = figZoneArea > 1e-6 ? figOverlapArea / figZoneArea : 0;
  const m1Raw =
    figZoneCount > 0 || chartLabelLeaks > 0
      ? 100 * clamp01(1 - 5 * figOverlapRatio - 0.5 * (chartLabelLeaks / Math.max(1, figZoneCount)))
      : 100;

  // ---- Aggregate M2 ----
  const structOverlapRatio = structZoneArea > 1e-6 ? structOverlapArea / structZoneArea : 0;
  const m2Raw =
    structZoneCount > 0
      ? 100 * clamp01(1 - 4 * structOverlapRatio - 0.5 * (cellOrEqLeaks / Math.max(1, structZoneCount)))
      : 100;

  // ---- Aggregate M3 (combined 1.08x normal + 1.25x verbose stress) ----
  const denomM3 = Math.max(1, m3TotalBlocks);
  const collisionRateNormal = collisionCountNormal / denomM3;
  const collisionRateStress = collisionCountStress / denomM3;
  const clipRateNormal = clipCountNormal / denomM3;
  const clipRateStress = clipCountStress / denomM3;
  const gutterCrossRate = gutterCrossCount / denomM3;

  const m3Normal108 = 100 * clamp01(1 - collisionRateNormal - clipRateNormal - gutterCrossRate);
  const m3Stress125 = 100 * clamp01(1 - collisionRateStress - clipRateStress - gutterCrossRate);
  const m3Raw = 0.5 * m3Normal108 + 0.5 * m3Stress125;

  // ---- Aggregate M4 ----
  const rawProseRecall = totalProseLines > 0 ? coveredProseLines / totalProseLines : 1;
  const proseGuardRecall = totalProseGuards > 0 ? coveredProseGuards / totalProseGuards : 1;
  const proseRecall =
    totalProseGuards > 0 ? 0.7 * rawProseRecall + 0.3 * proseGuardRecall : rawProseRecall;
  const captionRecall =
    totalCaptions > 0
      ? clamp01((coveredCaptions - 0.5 * falseCaptionCount) / totalCaptions)
      : 1;
  const kendallTau =
    pageTaus.length > 0 ? pageTaus.reduce((a, b) => a + b, 0) / pageTaus.length : 1;
  const refLeakRatio = totalBlocks > 0 ? refLeakBlocks / totalBlocks : 0;
  const m4Base = 0.6 * proseRecall + 0.25 * captionRecall + 0.15 * Math.max(0, kendallTau);
  const m4Raw = 100 * clamp01(m4Base * (1 - 0.8 * refLeakRatio));

  // ---- Aggregate M5 ----
  const citationInlineRecall = citationTotal > 0 ? clamp01(citationCredit / citationTotal) : 1;
  const glossaryRecall = glossaryTotal > 0 ? clamp01(glossaryCovered / glossaryTotal) : 1;
  const mathRetention = mathTokensTotal > 0 ? clamp01(mathTokensKept / mathTokensTotal) : 1;
  const m5Raw = 100 * clamp01(0.5 * citationInlineRecall + 0.25 * glossaryRecall + 0.25 * mathRetention);

  // ---- Aggregate M6 ----
  let m6Source: 'cdp-proof' | 'static-estimate' = 'static-estimate';
  let chartPixelMaePct = 0;
  let seamDeltaE = 0;
  let minWcagContrast = 12;
  let minFontPx = minFontPxObserved;

  if (input.proofSummary) {
    m6Source = 'cdp-proof';
    chartPixelMaePct = input.proofSummary.maxChartPixelMaePct;
    seamDeltaE = input.proofSummary.meanSeamDeltaE;
    minWcagContrast = input.proofSummary.minWcagContrast;
    minFontPx = input.proofSummary.minFontPx;
  } else {
    const audit = input.staticThemeAudit;
    // Estimate pixel MAE from unshielded chart/struct overlap + missing dark-mode figure blit
    const geomMaePct = (figOverlapRatio * 0.65 + structOverlapRatio * 0.35) * 100;
    const darkBlitPenaltyPct = audit && !audit.hasKeepFigureColorBlit ? 4.5 : 0;
    chartPixelMaePct = round2(geomMaePct + darkBlitPenaltyPct);
    seamDeltaE = audit ? audit.maxSeamDeltaE : 3.5;
    minWcagContrast = audit ? audit.minWcagContrast : 11.0;
  }

  const pixelIntegrityScore =
    chartPixelMaePct <= SHIP_GATES.chartPixelMaeMaxPct
      ? 1
      : clamp01(1 - chartPixelMaePct / 10);
  const seamScore = seamDeltaE <= 1.5 ? 1 : clamp01(1 - (seamDeltaE - 1.5) / 8);
  const contrastOk = minWcagContrast >= 7 ? 1 : clamp01(minWcagContrast / 7);
  const fontOk = minFontPx >= 8.5 ? 1 : clamp01(minFontPx / 8.5);
  const readabilityScore = 0.7 * contrastOk + 0.3 * fontOk;
  const m6Raw = 100 * clamp01(0.5 * pixelIntegrityScore + 0.25 * seamScore + 0.25 * readabilityScore);

  const metrics: MetricBreakdown = {
    M1: round2(m1Raw),
    M2: round2(m2Raw),
    M3: round2(m3Raw),
    M4: round2(m4Raw),
    M5: round2(m5Raw),
    M6: round2(m6Raw),
    S_total: round2(
      METRIC_WEIGHTS.M1 * m1Raw +
        METRIC_WEIGHTS.M2 * m2Raw +
        METRIC_WEIGHTS.M3 * m3Raw +
        METRIC_WEIGHTS.M4 * m4Raw +
        METRIC_WEIGHTS.M5 * m5Raw +
        METRIC_WEIGHTS.M6 * m6Raw,
    ),
  };

  return {
    paperId: input.paperId,
    title: input.title,
    domain: input.domain,
    pagesEvaluated: input.pages.length,
    totalBlocks,
    metrics,
    details: {
      m1: {
        figZoneCount,
        figZoneArea: round2(figZoneArea),
        figOverlapArea: round2(figOverlapArea),
        figOverlapRatio: round2(figOverlapRatio * 100),
        chartLabelLeaks,
        forbiddenLeakHits,
      },
      m2: {
        structZoneCount,
        structZoneArea: round2(structZoneArea),
        structOverlapArea: round2(structOverlapArea),
        structOverlapRatio: round2(structOverlapRatio * 100),
        cellOrEqLeaks,
      },
      m3: {
        m3Normal108: round2(m3Normal108),
        m3Stress125: round2(m3Stress125),
        collisionRateNormal: round2(collisionRateNormal * 100),
        collisionRateStress: round2(collisionRateStress * 100),
        clipRateNormal: round2(clipRateNormal * 100),
        clipRateStress: round2(clipRateStress * 100),
        gutterCrossRate: round2(gutterCrossRate * 100),
      },
      m4: {
        proseRecall: round2(proseRecall * 100),
        proseGuardRecall: round2(proseGuardRecall * 100),
        captionRecall: round2(captionRecall * 100),
        kendallTau: round2(kendallTau),
        refLeakBlocks,
        refLeakRatio: round2(refLeakRatio * 100),
        falseCaptionCount,
      },
      m5: {
        citationTotal,
        citationInlineRecall: round2(citationInlineRecall * 100),
        citationDedupDrops,
        glossaryTotal,
        glossaryRecall: round2(glossaryRecall * 100),
        mathRetention: round2(mathRetention * 100),
      },
      m6: {
        source: m6Source,
        chartPixelMaePct: round2(chartPixelMaePct),
        seamDeltaE: round2(seamDeltaE),
        minWcagContrast: round2(minWcagContrast),
        minFontPx: round2(minFontPx),
      },
    },
    passed: metrics.S_total >= SHIP_GATES.minPaperScore,
  };
}

/**
 * Aggregate per-paper reports into the 5-paper release gate summary.
 */
export function summarizeCorpusScores(papers: PaperScoreReport[]): CorpusScoreSummary {
  const n = Math.max(1, papers.length);
  const avg = (sel: (p: PaperScoreReport) => number) =>
    round2(papers.reduce((s, p) => s + sel(p), 0) / n);

  const mean: MetricBreakdown = {
    M1: avg((p) => p.metrics.M1),
    M2: avg((p) => p.metrics.M2),
    M3: avg((p) => p.metrics.M3),
    M4: avg((p) => p.metrics.M4),
    M5: avg((p) => p.metrics.M5),
    M6: avg((p) => p.metrics.M6),
    S_total: avg((p) => p.metrics.S_total),
  };

  let minPaper = papers[0];
  for (const p of papers) {
    if (!minPaper || p.metrics.S_total < minPaper.metrics.S_total) {
      minPaper = p;
    }
  }
  const minPaperScore = minPaper ? minPaper.metrics.S_total : 0;
  const minPaperId = minPaper ? minPaper.paperId : 'none';

  const proofPapers = papers.filter((p) => p.details.m6.source === 'cdp-proof');
  const maxChartPixelMaePct =
    proofPapers.length > 0
      ? round2(Math.max(...proofPapers.map((p) => p.details.m6.chartPixelMaePct)))
      : null;

  const meanPassed = mean.S_total >= SHIP_GATES.meanScore;
  const minPaperPassed = minPaperScore >= SHIP_GATES.minPaperScore;
  const pixelMaePassed =
    maxChartPixelMaePct === null || maxChartPixelMaePct <= SHIP_GATES.chartPixelMaeMaxPct;

  return {
    mean,
    minPaperScore,
    minPaperId,
    maxChartPixelMaePct,
    gates: {
      meanScoreTarget: SHIP_GATES.meanScore,
      minPaperTarget: SHIP_GATES.minPaperScore,
      chartPixelMaeMaxPct: SHIP_GATES.chartPixelMaeMaxPct,
      meanPassed,
      minPaperPassed,
      pixelMaePassed,
      allPassed: meanPassed && minPaperPassed && pixelMaePassed,
    },
    papers,
  };
}

/**
 * Format a clean Markdown scorecard table for terminal output and report persistence.
 */
export function formatMarkdownScorecard(summary: CorpusScoreSummary): string {
  const rows = summary.papers.map((p) => {
    const m = p.metrics;
    const status = p.passed ? 'PASS' : 'FAIL';
    return `| \`${p.paperId}\` | ${p.pagesEvaluated} | ${m.M1.toFixed(1)} | ${m.M2.toFixed(1)} | ${m.M3.toFixed(1)} (${p.details.m3.m3Normal108.toFixed(0)}/${p.details.m3.m3Stress125.toFixed(0)}) | ${m.M4.toFixed(1)} | ${m.M5.toFixed(1)} | ${m.M6.toFixed(1)} | **${m.S_total.toFixed(2)}** | ${status} |`;
  });

  const m = summary.mean;
  const gateStatus = summary.gates.allPassed ? 'PASS' : 'FAIL';
  const pixelNote =
    summary.maxChartPixelMaePct === null
      ? 'N/A (static estimate — run `pnpm eval:proof` for CDP pixel MAE)'
      : `${summary.maxChartPixelMaePct.toFixed(3)}% (gate <= ${summary.gates.chartPixelMaeMaxPct}%)`;

  return [
    '# RefPin Desktop — 5-Paper Immersive Translation Scorecard',
    '',
    '| Paper | Pages | M1 Fig/Chart (30%) | M2 Tab/Eq (20%) | M3 Fit 1.08x/1.25x (15%) | M4 Prose/Cap (15%) | M5 Cite/Math/Gloss (10%) | M6 Theme/Pixel (10%) | **S_total** | Gate |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |',
    ...rows,
    `| **Mean (5 papers)** | **${summary.papers.reduce((s, p) => s + p.pagesEvaluated, 0)}** | **${m.M1.toFixed(1)}** | **${m.M2.toFixed(1)}** | **${m.M3.toFixed(1)}** | **${m.M4.toFixed(1)}** | **${m.M5.toFixed(1)}** | **${m.M6.toFixed(1)}** | **${m.S_total.toFixed(2)}** | **${gateStatus}** |`,
    '',
    `- **Ship Gate**: mean \`S_total >= ${summary.gates.meanScoreTarget.toFixed(1)}\` (${summary.gates.meanPassed ? 'PASS' : 'FAIL'}: \`${m.S_total.toFixed(2)}\`), min paper \`>= ${summary.gates.minPaperTarget.toFixed(1)}\` (${summary.gates.minPaperPassed ? 'PASS' : 'FAIL'}: \`${summary.minPaperId}=${summary.minPaperScore.toFixed(2)}\`), \`ChartPixelMAE\`: ${pixelNote}`,
    '',
  ].join('\n');
}
