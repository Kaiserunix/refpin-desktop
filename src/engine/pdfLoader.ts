import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { NormalizedRect } from '../types/paper';
import { gutterEvidence } from './columnGutters';
import type { TextChar, TextLine } from './types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/** 同一视觉行的基线容差（相对页高） */
const LINE_TOLERANCE = 0.007;
/** 超过该水平间距视为换栏 / 换块（相对页宽） */
const COLUMN_GAP = 0.018;
/** 双栏页里真正跨越中缝的最小间距（CJK 双栏中缝实测约 0.013） */
const MIDLINE_GAP = 0.012;
/** 单栏同字体正文的宽松字距容差（避免 $d_k, d_v$ 等行内公式字距把单栏行撕裂） */
const SINGLE_COL_PROSE_GAP = 0.028;
/** 数学字体名称匹配 */
const MATH_FONT_RE = /(?:CMMI|CMSY|CMEX|MSAM|MSBM|Symbol|Math|MTMI|MTEX|MTSY|EUFM|EUSM|CambriaMath|STIX)/i;
/** CMap PUA、数学字母数字符号块与核心数学运算符（须在 NFKC 之前检测） */
const MATH_OR_PUA_GLYPH_RE =
  /[\uE000-\uF8FF\u2200-\u22FF\u27C0-\u27EF\u2980-\u29FF\u2A00-\u2AFF\u{1D400}-\u{1D7FF}]/u;

/**
 * 归一化康熙部首/兼容汉字与连字（如 sample-zh.pdf），
 * 同时保留 Unicode 上标数字（¹⁴ 等，供引用检测器识别）与中文全角标点。
 */
function normalizePdfText(raw: string): string {
  return raw.replace(/[^\u00B2\u00B3\u00B9\u2070-\u207F\uFF01-\uFF5E\u3000-\u303F]+/g, (segment) =>
    segment.normalize('NFKC'),
  );
}

function getPublicAssetUrl(subpath: string): string {
  const path = import.meta.env.BASE_URL + subpath;
  return typeof document === 'undefined' ? path : new URL(path, document.baseURI).href;
}

type PdfSource = ArrayBuffer | Uint8Array | string;

/** Hash the visible bytes of the input before pdf.js transfers them to its worker. */
export async function computeLegacyFingerprint(source: PdfSource): Promise<string> {
  let bytes: Uint8Array;
  if (typeof source === 'string') {
    bytes = new TextEncoder().encode(`url:${source}`);
  } else {
    bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
    const size = bytes.byteLength;
    if (size > 2 * 1024 * 1024) {
      const chunk = 512 * 1024;
      const middle = Math.floor((size - chunk) / 2);
      const sample = new Uint8Array(8 + 3 * chunk);
      new DataView(sample.buffer).setBigUint64(0, BigInt(size));
      sample.set(bytes.subarray(0, chunk), 8);
      sample.set(bytes.subarray(middle, middle + chunk), 8 + chunk);
      sample.set(bytes.subarray(size - chunk), 8 + 2 * chunk);
      bytes = sample;
    }
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function computePdfFingerprint(source: PdfSource, _fileName?: string): Promise<string> {
  if (typeof source === 'string') return computeLegacyFingerprint(source);
  const digest = await crypto.subtle.digest('SHA-256', source);
  return 'v2-' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function loadReaderPdf(source: PdfSource, fileName: string, signal?: AbortSignal, fingerprintSource = source, verifiedHash?: string) {
  signal?.throwIfAborted();
  const paperHash = verifiedHash ?? await computePdfFingerprint(fingerprintSource, fileName);
  const legacyHash = typeof fingerprintSource === 'string' ? paperHash :
    fingerprintSource.byteLength <= 2 * 1024 * 1024 ? paperHash.slice(3) : await computeLegacyFingerprint(fingerprintSource);
  const doc = await loadPdfDocument(source, signal);
  return { doc, paperHash, legacyHash };
}

export async function loadPdfDocument(
  source: PdfSource,
  signal?: AbortSignal,
): Promise<PDFDocumentProxy> {
  signal?.throwIfAborted();
  const task = pdfjsLib.getDocument({
    ...(typeof source === 'string' ? { url: source } : {
      data: source instanceof Uint8Array ? source : new Uint8Array(source),
    }),
    // 中文论文的 CMap 与标准字体全部走本地静态目录，保证断网与扩展环境均可离线运行
    cMapUrl: getPublicAssetUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: getPublicAssetUrl('standard_fonts/'),
  });
  let onAbort: (() => void) | undefined;
  try {
    if (!signal) return await task.promise;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([task.promise, aborted]);
  } catch (error) {
    await task.destroy().catch(() => {});
    throw error;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

export interface TextBox {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  baseline: number;
  /** OCR 已分词时，可抑制中文词间和括号内的虚假空格。 */
  joinPrevious?: boolean;
  /** NFKC 之前检测到的数学字体、数学符号或 CMap PUA 标记。 */
  hasMathFontOrPua?: boolean;
}

/**
 * 在行聚类之前先用原始 box 判断整页是否双栏。
 * 单栏页的正文 box 往往横跨中缝，不会被误判。
 */
function looksTwoColumn(boxes: TextBox[]): boolean {
  const left: TextBox[] = [];
  const right: TextBox[] = [];

  for (const box of boxes) {
    if (box.width < 0.18) continue;
    const rightEdge = box.x + box.width;
    if (rightEdge <= 0.51) {
      left.push(box);
    } else if (box.x >= 0.49) {
      right.push(box);
    }
  }

  if (left.length < 3 || right.length < 3) return false;

  // 每一栏的行需要共享稳定的左边界，排除单栏页右侧的零散行尾碎片
  const alignedCount = (boxes: TextBox[]) => {
    let best = 0;
    for (const candidate of boxes) {
      let count = 0;
      for (const box of boxes) {
        if (Math.abs(box.x - candidate.x) <= 0.03) count += 1;
      }
      if (count > best) best = count;
    }
    return best;
  };
  if (
    alignedCount(left) < Math.max(3, Math.ceil(left.length * 0.5)) ||
    alignedCount(right) < Math.max(3, Math.ceil(right.length * 0.5))
  ) {
    return false;
  }

  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const gutter =
    median(right.map((box) => box.x)) -
    median(left.map((box) => box.x + box.width));
  if (gutter <= 0 || gutter > 0.08) return false;

  const leftTop = Math.min(...left.map((box) => box.y));
  const leftBottom = Math.max(...left.map((box) => box.y + box.height));
  const rightTop = Math.min(...right.map((box) => box.y));
  const rightBottom = Math.max(...right.map((box) => box.y + box.height));
  const overlap = Math.min(leftBottom, rightBottom) - Math.max(leftTop, rightTop);
  if (overlap <= 0.15) return false;
  return overlap >= Math.min(leftBottom - leftTop, rightBottom - rightTop) * 0.35;
}

function medianNumber(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * TeX CMEX/CMSY radical glyphs (`√`) place their glyph origin at the top vinculum bar,
 * ~0.78×fontHeight above the radicand baseline. Snap each hanging `√` onto its immediate
 * right-adjacent radicand before row clustering so it never gets kidnapped into the line above
 * (e.g., `attention.pdf` p.4 "dimension√ dv" / p.5 "pre-softmax√").
 */
function snapRadicalsToRadicand(boxes: TextBox[]): void {
  for (const rad of boxes) {
    if (rad.text.trim() !== '√') continue;
    const radRight = rad.x + rad.width;
    let best: TextBox | null = null;
    let bestDx = Infinity;
    for (const cand of boxes) {
      if (cand === rad || cand.text.trim() === '√') continue;
      if (cand.x < rad.x + rad.width * 0.4 || cand.x > radRight + 0.008) continue;
      const dy = cand.baseline - rad.baseline;
      if (dy <= rad.height * 0.3 || dy > rad.height * 1.25) continue;
      if (cand.height < rad.height * 0.5 || cand.height > rad.height * 1.5) continue;
      const dx = Math.abs(cand.x - radRight);
      if (dx < bestDx || (Math.abs(dx - bestDx) < 1e-5 && best && cand.baseline < best.baseline)) {
        bestDx = dx;
        best = cand;
      }
    }
    if (best) {
      rad.baseline = best.baseline;
      rad.y = best.y;
      rad.hasMathFontOrPua = true;
    }
  }
}

/** Format a compact sequence of math boxes (fraction num/den or big-op limits) with `_` subscripts. */
function joinInlineMathBoxes(group: TextBox[]): string {
  const ordered = [...group].sort((a, b) => a.x - b.x);
  let out = '';
  let prevWasSub = false;
  for (let i = 0; i < ordered.length; i += 1) {
    const cur = ordered[i];
    const trimmed = cur.text.trim();
    if (!trimmed) continue;
    let isSub = false;
    if (i > 0) {
      const prev = ordered[i - 1];
      const gap = cur.x - (prev.x + prev.width);
      const validSub =
        /^[A-Za-z0-9]{1,8}$/.test(trimmed) || /^[a-z](?:\s+[a-z]){1,3}$/.test(trimmed);
      isSub =
        !prevWasSub &&
        /(?:^|[^A-Za-z0-9_])[A-Za-zα-ωΑ-Ω]$/.test(out) &&
        validSub &&
        gap >= -prev.height * 0.15 &&
        gap < prev.height * 0.3 &&
        cur.height < prev.height * 0.85 &&
        cur.baseline > prev.baseline + prev.height * 0.08;
      if (isSub) {
        out += '_' + trimmed.replace(/\s+/g, '');
      } else {
        const needsSpace =
          gap > 0.0025 && !out.endsWith(' ') && !/^[.,;:!?)\]=+-]/.test(trimmed);
        out += (needsSpace ? ' ' : '') + trimmed;
      }
    } else {
      out += trimmed;
    }
    prevWasSub = isSub;
  }
  return out.trim();
}

function clusterHorizontally(boxes: TextBox[], maxGap = 0.006): TextBox[][] {
  if (!boxes.length) return [];
  const ordered = [...boxes].sort((a, b) => a.x - b.x);
  const spans: TextBox[][] = [[ordered[0]]];
  let spanRight = ordered[0].x + ordered[0].width;
  for (let i = 1; i < ordered.length; i += 1) {
    const box = ordered[i];
    if (box.x - spanRight <= maxGap) {
      spans[spans.length - 1].push(box);
      spanRight = Math.max(spanRight, box.x + box.width);
    } else {
      spans.push([box]);
      spanRight = box.x + box.width;
    }
  }
  return spans;
}

/**
 * Reconstruct inline 2D TeX math constructs embedded inside prose lines before row clustering:
 * 1. Inline stacked fractions (`\tfrac{1}{\sqrt{d_k}}` -> `1/√d_k`) without misclassifying
 *    simultaneous super+subscript variables (`W_i^Q`) or full-size display equations.
 * 2. Inline big operators with stacked limits (e.g., CMEX10 `\sum_{i=1}^{d_k}` encoded as
 *    raised `'P'` + upper `d_k` + lower `i=1` -> `∑_{i=1}^{d_k}`).
 */
function coalesceInlineStackedMath(boxes: TextBox[]): TextBox[] {
  if (boxes.length < 3) return boxes;

  // Build candidate prose host rows from full-size boxes.
  interface HostRow {
    boxes: TextBox[];
    baseline: number;
    height: number;
  }
  const fullBoxes = boxes
    .filter((b) => b.height >= 0.0085)
    .sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const hostRows: HostRow[] = [];
  for (const box of fullBoxes) {
    let matched: HostRow | undefined;
    for (let i = hostRows.length - 1; i >= 0; i -= 1) {
      const row = hostRows[i];
      if (box.baseline - row.baseline > 0.004) break;
      const minH = Math.min(row.height, box.height);
      const maxH = Math.max(row.height, box.height);
      if (Math.abs(box.baseline - row.baseline) <= 0.003 && minH / maxH >= 0.85) {
        matched = row;
        break;
      }
    }
    if (matched) {
      matched.boxes.push(box);
    } else {
      hostRows.push({ boxes: [box], baseline: box.baseline, height: box.height });
    }
  }

  const proseRows = hostRows
    .map((row) => ({
      boxes: row.boxes.sort((a, b) => a.x - b.x),
      baseline: medianNumber(row.boxes.map((b) => b.baseline)),
      height: medianNumber(row.boxes.map((b) => b.height)),
    }))
    .filter((row) => {
      const joined = row.boxes.map((b) => b.text).join(' ');
      if (/^(?:Attention|MultiHead|FFN)\s*\(/.test(joined.trim())) return false;
      const words = joined.match(/[A-Za-z]{2,}/g) ?? [];
      return words.length >= 2;
    });

  if (!proseRows.length) return boxes;

  const consumed = new Set<TextBox>();
  const additions: TextBox[] = [];

  const overlapsHost = (hostBoxes: TextBox[], box: TextBox): boolean =>
    hostBoxes.some(
      (hb) =>
        !consumed.has(hb) &&
        hb !== box &&
        Math.min(hb.x + hb.width, box.x + box.width) - Math.max(hb.x, box.x) > 0.001,
    );

  for (const row of proseRows) {
    const { baseline: hostBase, height: hostH, boxes: hostBoxes } = row;
    const hostSet = new Set(hostBoxes);

    // Pass A: Inline big operator (CMEX10 raised 'P'/'Q' or Unicode '∑'/'∏') with upper + lower limits
    for (const op of boxes) {
      if (consumed.has(op) || hostSet.has(op)) continue;
      const opTxt = op.text.trim();
      if (opTxt !== 'P' && opTxt !== 'Q' && opTxt !== '∑' && opTxt !== '∏') continue;
      if (opTxt === 'P' || opTxt === 'Q') {
        const upShift = hostBase - op.baseline;
        if (upShift < hostH * 0.35 || upShift > hostH * 1.15) continue;
        if (Math.abs(op.height - hostH) > hostH * 0.25) continue;
      } else if (Math.abs(op.baseline - hostBase) > hostH * 0.9) {
        continue;
      }
      if (overlapsHost(hostBoxes, op)) continue;
      const nearHost = hostBoxes.some(
        (hb) =>
          !consumed.has(hb) &&
          Math.max(0, Math.max(hb.x - (op.x + op.width), op.x - (hb.x + hb.width))) <= 0.06,
      );
      if (!nearHost) continue;

      const opRight = op.x + op.width;
      // Never cross past the next full-size host box to the right of `op` (e.g. `q` in `∑_{i=1}^{d_k} q_i k_i`)
      let nextHostX = Infinity;
      for (const hb of hostBoxes) {
        if (!consumed.has(hb) && hb.x > opRight - 0.002 && hb.x < nextHostX) {
          nextHostX = hb.x;
        }
      }
      const maxLimitX = Math.min(opRight + 0.038, nextHostX - 0.0005);
      const upper: TextBox[] = [];
      const lower: TextBox[] = [];
      for (const b of boxes) {
        if (b === op || consumed.has(b) || hostSet.has(b)) continue;
        if (b.height >= hostH * 0.88) continue;
        if (b.x < op.x - 0.003 || b.x >= maxLimitX || b.x + b.width > nextHostX + 0.001) continue;
        if (b.baseline < hostBase - hostH * 1.05 || b.baseline > hostBase + hostH * 1.05) continue;
        if (overlapsHost(hostBoxes, b)) continue;
        if (b.baseline < hostBase - hostH * 0.15) upper.push(b);
        else if (b.baseline > hostBase + hostH * 0.08) lower.push(b);
      }

      if (upper.length > 0 && lower.length > 0) {
        const upText = joinInlineMathBoxes(upper);
        const loText = joinInlineMathBoxes(lower);
        if (upText && loText) {
          const all = [op, ...upper, ...lower];
          const minX = Math.min(...all.map((b) => b.x));
          const maxR = Math.max(...all.map((b) => b.x + b.width));
          const sym = opTxt === 'Q' || opTxt === '∏' ? '∏' : '∑';
          const loPart = loText.length > 1 ? `_{${loText}}` : `_${loText}`;
          const upPart = upText.length > 1 ? `^{${upText}}` : `^${upText}`;
          for (const b of all) consumed.add(b);
          const merged: TextBox = {
            text: `${sym}${loPart}${upPart}`,
            x: minX,
            y: hostBase - hostH,
            width: maxR - minX,
            height: hostH,
            baseline: hostBase,
            hasMathFontOrPua: true,
          };
          additions.push(merged);
          hostBoxes.push(merged);
          hostBoxes.sort((a, b) => a.x - b.x);
          hostSet.add(merged);
        }
      }
    }

    // Pass B: Inline stacked fractions (small \scriptstyle numerator directly over denominator)
    const upperCands: TextBox[] = [];
    const lowerCands: TextBox[] = [];
    for (const b of boxes) {
      if (consumed.has(b) || hostSet.has(b)) continue;
      if (b.height >= hostH * 0.88) continue;
      if (overlapsHost(hostBoxes, b)) continue;
      if (b.baseline >= hostBase - hostH * 0.95 && b.baseline < hostBase - hostH * 0.18) {
        upperCands.push(b);
      } else if (b.baseline > hostBase + hostH * 0.18 && b.baseline <= hostBase + hostH * 1.05) {
        lowerCands.push(b);
      }
    }
    if (!upperCands.length || !lowerCands.length) continue;

    const upSpans = clusterHorizontally(upperCands, 0.006);
    const loSpans = clusterHorizontally(lowerCands, 0.006);
    const usedLo = new Set<number>();

    for (const upSpan of upSpans) {
      const upLeft = Math.min(...upSpan.map((b) => b.x));
      const upRight = Math.max(...upSpan.map((b) => b.x + b.width));
      const upW = upRight - upLeft;
      if (upW > 0.06) continue;

      let bestLoIdx = -1;
      let bestOverlap = 0;
      for (let j = 0; j < loSpans.length; j += 1) {
        if (usedLo.has(j)) continue;
        const loSpan = loSpans[j];
        const loLeft = Math.min(...loSpan.map((b) => b.x));
        const loRight = Math.max(...loSpan.map((b) => b.x + b.width));
        const loW = loRight - loLeft;
        if (loW > 0.06) continue;
        const overlapX = Math.min(upRight, loRight) - Math.max(upLeft, loLeft);
        if (overlapX < Math.max(0.002, 0.35 * Math.min(upW, loW))) continue;
        if (overlapX > bestOverlap) {
          bestOverlap = overlapX;
          bestLoIdx = j;
        }
      }
      if (bestLoIdx < 0) continue;

      const loSpan = loSpans[bestLoIdx];
      const all = [...upSpan, ...loSpan];
      const minX = Math.min(...all.map((b) => b.x));
      const maxR = Math.max(...all.map((b) => b.x + b.width));
      if (maxR - minX > 0.075) continue;

      // Require inline proximity to this host prose row
      const nearHost = hostBoxes.some(
        (hb) =>
          !consumed.has(hb) &&
          Math.max(0, Math.max(hb.x - maxR, minX - (hb.x + hb.width))) <= 0.035,
      );
      if (!nearHost) continue;

      // Guard against simultaneous super+subscript attached to a preceding math variable (e.g. W_i^Q)
      let leftHost: TextBox | null = null;
      let leftGap = Infinity;
      for (const hb of hostBoxes) {
        if (consumed.has(hb)) continue;
        const g = minX - (hb.x + hb.width);
        if (g >= -0.002 && g < leftGap) {
          leftGap = g;
          leftHost = hb;
        }
      }
      if (
        leftHost &&
        leftGap < 0.0025 &&
        leftHost.text.trim().length <= 3 &&
        /[A-Za-zα-ωΑ-Ω)\]]$/.test(leftHost.text.trim())
      ) {
        continue;
      }

      const loMinBase = Math.min(...loSpan.map((b) => b.baseline));
      const hasRadical = loSpan.some((b) => b.text.includes('√'));
      if (!hasRadical && loMinBase < hostBase + hostH * 0.3) continue;

      const numText = joinInlineMathBoxes(upSpan);
      const denText = joinInlineMathBoxes(loSpan);
      if (!numText || !denText) continue;
      if (!/[A-Za-z0-9α-ωΑ-Ω√]/.test(numText) || !/[A-Za-z0-9α-ωΑ-Ω√]/.test(denText)) continue;

      usedLo.add(bestLoIdx);
      for (const b of all) consumed.add(b);
      additions.push({
        text: `${numText}/${denText}`,
        x: minX,
        y: hostBase - hostH,
        width: maxR - minX,
        height: hostH,
        baseline: hostBase,
        hasMathFontOrPua: true,
      });
    }
  }

  if (!consumed.size) return boxes;
  return boxes.filter((b) => !consumed.has(b)).concat(additions);
}

const NARROW_GLYPH_RE = /^[ilI1tfjr.,:;!|'`]$/;
const WIDE_GLYPH_RE = /^[MWmw@%]$/;
const CJK_FULLWIDTH_GLYPH_RE =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]$/u;

export function estimateGlyphWidthWeight(ch: string): number {
  if (!ch) return 0.92;
  if (ch === ' ' || ch === '\u00A0' || ch === '\t') return 0.42;
  if (NARROW_GLYPH_RE.test(ch)) return 0.44;
  if (WIDE_GLYPH_RE.test(ch)) return 1.35;
  if (CJK_FULLWIDTH_GLYPH_RE.test(ch)) return 1.55;
  if (/^[A-Z]$/.test(ch)) return 1.12;
  return 0.92;
}

function textLineFromBoxes(boxes: TextBox[], pageNumber: number): TextLine | null {
  const chars: TextChar[] = [];
  let text = '';
  let prevWasLoweredSub = false;

  boxes.forEach((box, boxIndex) => {
    let isLoweredSub = false;
    if (boxIndex > 0) {
      const prev = boxes[boxIndex - 1];
      const gap = box.x - (prev.x + prev.width);
      // A separately positioned superscript can have a small tracking gap
      // without having a word space before it.
      const raisedNumber = /^\d/.test(box.text) && gap < prev.height * 0.4 &&
        box.height < prev.height * 0.8 && box.baseline < prev.baseline - prev.height * 0.12;

      const trimmedBox = box.text.trim();
      const prevEndsSingleMathLetter = /(?:^|[^A-Za-z0-9_])[A-Za-zα-ωΑ-Ω]$/.test(text);
      const validSubToken =
        /^[A-Za-z0-9]{1,8}$/.test(trimmedBox) || /^[a-z](?:\s+[a-z]){1,3}$/.test(trimmedBox);
      isLoweredSub =
        !prevWasLoweredSub &&
        prevEndsSingleMathLetter &&
        validSubToken &&
        gap >= -prev.height * 0.15 &&
        gap < prev.height * 0.25 &&
        box.height < prev.height * 0.84 &&
        box.baseline > prev.baseline + prev.height * 0.08;

      const tightMathPunct =
        Boolean(prev.hasMathFontOrPua) &&
        /^[.,;:!?)\]]/.test(box.text) &&
        gap < prev.height * 0.45;

      const subExitToLetter =
        prevWasLoweredSub &&
        /^[A-Za-zα-ωΑ-Ω]/.test(box.text) &&
        box.height > prev.height * 1.15 &&
        gap >= 0;

      if (isLoweredSub) {
        const subRect: NormalizedRect = {
          x: box.x,
          y: box.y,
          width: 0,
          height: box.height,
        };
        text += '_';
        chars.push({ ch: '_', rect: subRect, fontHeight: box.height, baselineY: box.baseline });
      } else if (
        subExitToLetter ||
        (!box.joinPrevious && !raisedNumber && !tightMathPunct && gap > 0.0015 && !text.endsWith(' ') && !box.text.startsWith(' '))
      ) {
        const spaceRect: NormalizedRect = {
          x: prev.x + prev.width,
          y: box.y,
          width: Math.max(0, Math.min(gap, 0.01)),
          height: box.height,
        };
        text += ' ';
        chars.push({ ch: ' ', rect: spaceRect });
      }
    }

    const emitText = isLoweredSub ? box.text.trim().replace(/\s+/g, '') : box.text;
    const glyphs = Array.from(emitText);
    const weights = glyphs.map(estimateGlyphWidthWeight);
    const totalWeight = weights.reduce((sum, w) => sum + w, 0) || Math.max(1, glyphs.length);
    let cursorX = box.x;
    glyphs.forEach((ch, index) => {
      const charWidth = box.width * (weights[index] / totalWeight);
      const rect: NormalizedRect = {
        x: cursorX,
        y: box.y,
        width: charWidth,
        height: box.height,
      };
      cursorX += charWidth;
      text += ch;
      // RegExp indices use UTF-16 offsets, even when a glyph is a surrogate pair.
      for (let i = 0; i < ch.length; i += 1) {
        chars.push({ ch: ch[i], rect, fontHeight: box.height, baselineY: box.baseline });
      }
    });
    prevWasLoweredSub = isLoweredSub;
  });

  if (!text.trim() || chars.length === 0) return null;

  const first = chars[0].rect;
  let rect = first;
  for (const char of chars) {
    const right = Math.max(rect.x + rect.width, char.rect.x + char.rect.width);
    const bottom = Math.max(rect.y + rect.height, char.rect.y + char.rect.height);
    rect = {
      x: Math.min(rect.x, char.rect.x),
      y: Math.min(rect.y, char.rect.y),
      width: right - Math.min(rect.x, char.rect.x),
      height: bottom - Math.min(rect.y, char.rect.y),
    };
  }

  const centerX = rect.x + rect.width / 2;
  const column: TextLine['column'] =
    rect.width > 0.62 ? 'full' : centerX < 0.5 ? 'left' : 'right';
  const hasMathFontOrPua = boxes.some((box) => Boolean(box.hasMathFontOrPua));

  return {
    pageNumber,
    text,
    rect,
    baseline: rect.y,
    column,
    chars,
    hasMathFontOrPua,
  };
}

/** OCR 和原生文本层共用的行内分栏及字符坐标转换。 */
export function textLinesFromRow(boxes: TextBox[], pageNumber: number, twoColumnPage = false, gutters: number[] = []): TextLine[] {
  if (!boxes.length) return [];
  let rowBoxes = boxes;
  if (boxes.length >= 3) {
    const working = boxes.map((b) => ({ ...b }));
    snapRadicalsToRadicand(working);
    rowBoxes = coalesceInlineStackedMath(working);
  }
  rowBoxes.sort((a, b) => a.x - b.x);
  const lines: TextLine[] = [];
  let start = 0;
  const flush = (end: number) => {
    const line = textLineFromBoxes(rowBoxes.slice(start, end), pageNumber);
    if (line) lines.push(line);
    start = end;
  };
  for (let i = 1; i < rowBoxes.length; i++) {
    const prev = rowBoxes[i - 1], current = rowBoxes[i];
    const gap = current.x - (prev.x + prev.width);
    const maxH = Math.max(prev.height, current.height, 1e-6);
    const minH = Math.min(prev.height, current.height);
    const fontRatio = minH / maxH;
    const baselineDiff = Math.abs(current.baseline - prev.baseline);

    // 保留紧贴正文的引用上标数字（如 "Evidence14"）
    const raisedNumber =
      /^\d/.test(current.text) &&
      gap < prev.height * 0.4 &&
      current.height < prev.height * 0.8 &&
      current.baseline < prev.baseline - prev.height * 0.12;

    // 拆分非上标坐标轴刻度粘连（如 "detectors-0.4"、"price0.25"），但绝不拆分行内数学运算符（如 W_i^K ∈ ℝ）
    const isAxisTickToken = /^[-+−]?\d/.test(current.text.trim());
    const axisTickSplit =
      !raisedNumber &&
      isAxisTickToken &&
      ((fontRatio < 0.85 && gap > Math.max(0.008, prev.height * 0.65)) ||
        (baselineDiff > 0.28 * maxH && gap > 0.006));

    const sameFontProse = fontRatio >= 0.88 && baselineDiff <= maxH * 0.2;
    const baseThreshold = Math.max(COLUMN_GAP, prev.height * 1.6);
    const bridgesCenterGutter = prev.x + prev.width <= 0.498 && current.x >= 0.495;
    const bridgesMidlineCols =
      prev.x + prev.width <= 0.505 &&
      current.x >= 0.485 &&
      prev.width >= 0.08 &&
      current.width >= 0.08;
    // 单栏宽容字距仅用于行内数学变量/短记号（如 $d_k, d_v$），绝不跨中缝桥接两栏或合并表格列
    const hasShortMathToken = Math.min(prev.width, current.width) < 0.055;
    const threshold =
      !twoColumnPage && sameFontProse && hasShortMathToken && !bridgesCenterGutter && !bridgesMidlineCols
        ? Math.max(SINGLE_COL_PROSE_GAP, baseThreshold)
        : baseThreshold;
    // 双栏页的窄中缝（以及半页图文页的中缝）也可能小于常规阈值。
    const crossesMidline =
      (twoColumnPage && prev.x + prev.width < 0.5 && current.x > 0.49 && gap > MIDLINE_GAP) ||
      (bridgesMidlineCols && gap > Math.max(MIDLINE_GAP, 0.015)) ||
      (bridgesCenterGutter && gap > Math.max(COLUMN_GAP, 0.02));
    const crossesGutter = gap > 0.004 && gutters.some(x => prev.x + prev.width <= x && current.x >= x);
    if (crossesGutter || axisTickSplit || gap > threshold || crossesMidline) flush(i);
  }
  flush(rowBoxes.length);
  return lines;
}

/**
 * 提取一页的视觉文本行。
 * 关键：pdf.js 会把 “Fig.” “2” “[” “14” “]” 拆成多个 TextItem，
 * 这里按基线聚类 + 大间距断栏 + 字符级矩形，保证正则能整段匹配。
 */
export function removeMarginNoise(boxes: TextBox[]): TextBox[] {
  const numbers = boxes.filter(b => b.x < 0.14 && b.width < 0.044 && /^\d{1,4}$/.test(b.text.trim())).sort((a,b) => a.y-b.y);
  const marked = new Set<TextBox>();
  let sequence: TextBox[] = [];
  for (const b of numbers) {
    const last = sequence.at(-1);
    if (last && (Math.abs(b.x-last.x) > 0.015 || +b.text !== +last.text+1)) sequence = [];
    sequence.push(b);
    if (sequence.length === 3) sequence.forEach(item => marked.add(item));
    else if (sequence.length > 3) marked.add(b);
  }
  return boxes.filter(b => !marked.has(b) &&
    !(b.x < 0.07 && /^arxiv\s*:\s*\d{4}\.\d{4,5}/i.test(b.text.trim())) &&
    !/^[_─━]{3,}$/.test(b.text.trim()));
}

export async function extractPageLines(
  page: PDFPageProxy,
  pageNumber: number,
): Promise<TextLine[]> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const styles = (content as { styles?: Record<string, { fontFamily?: string }> }).styles;
  const boxes: TextBox[] = [];

  for (const raw of content.items) {
    if (!('str' in raw)) continue;
    const item = raw;
    if (!item.str || !item.str.trim()) continue;

    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    // 过滤 90° 侧边 arXiv 水印、旋转坐标轴标签与热力图斜体标注
    if (Math.abs(tx[1]) > 0.15 * Math.max(1e-6, Math.abs(tx[0]))) continue;

    const fontName = 'fontName' in item && typeof item.fontName === 'string' ? item.fontName : '';
    const fontFamily = fontName && styles?.[fontName]?.fontFamily ? styles[fontName].fontFamily : '';
    const hasMathFontOrPua =
      MATH_OR_PUA_GLYPH_RE.test(item.str) ||
      MATH_FONT_RE.test(fontName) ||
      MATH_FONT_RE.test(fontFamily);

    const normalized = normalizePdfText(item.str);
    if (!normalized.trim()) continue;

    const fontHeight = Math.hypot(tx[2], tx[3]) || item.height || 8;
    const left = tx[4];
    const baselineY = tx[5] / viewport.height;

    boxes.push({
      text: normalized,
      x: left / viewport.width,
      y: baselineY - fontHeight / viewport.height,
      width: (item.width * viewport.scale) / viewport.width,
      height: fontHeight / viewport.height,
      baseline: baselineY,
      hasMathFontOrPua,
    });
  }

  const filtered = removeMarginNoise(boxes);
  if (filtered.length === 0) return [];

  // Re-attach hanging TeX radicals (`√`) to their radicands and coalesce inline stacked
  // fractions (`1/√d_k`) / big-op limits (`∑_{i=1}^{d_k}`) before row clustering.
  snapRadicalsToRadicand(filtered);
  const processedBoxes = coalesceInlineStackedMath(filtered);

  // Group on glyph tops as before: raised small type can share a body line
  // even when its true baseline is well above that line's baseline.
  processedBoxes.sort((a, b) => a.y - b.y || a.x - b.x);
  const twoColumnPage = looksTwoColumn(processedBoxes);

  // 1) 按基线与字号兼容性聚类成“同一视觉行”，避免上一行下标掉进下一行正文
  interface RowGroup {
    boxes: TextBox[];
    top: number;
    height: number;
    baseline: number;
  }
  const groups: RowGroup[] = [];
  for (const box of processedBoxes) {
    let bestIdx = -1;
    let bestBaselineDiff = Infinity;
    for (let i = groups.length - 1; i >= 0; i -= 1) {
      const group = groups[i];
      if (group.top < box.y - Math.max(LINE_TOLERANCE * 1.6, group.height * 0.85)) break;

      const topDiff = Math.abs(group.top - box.y);
      const baseDiff = Math.abs(group.baseline - box.baseline);
      const maxH = Math.max(group.height, box.height, 1e-6);
      const minH = Math.min(group.height, box.height);

      let compatible = false;
      if (minH / maxH >= 0.85) {
        compatible = topDiff <= LINE_TOLERANCE && baseDiff <= Math.max(LINE_TOLERANCE, maxH * 0.55);
      } else if (box.height < group.height * 0.85) {
        // 小字号上标或下标：允许归入其宿主行
        const withinSubTop =
          box.y >= group.top - group.height * 0.35 &&
          box.y <= group.top + Math.max(LINE_TOLERANCE * 1.35, group.height * 0.72);
        const withinSubBase =
          box.baseline >= group.baseline - group.height * 0.65 &&
          box.baseline <= group.baseline + group.height * 0.42;
        compatible = (topDiff <= LINE_TOLERANCE || withinSubTop) && withinSubBase;
      } else {
        // 先出现的小字号上标（如 Evidence14 中 y 稍小的 "14"）与随后到达的正文基线兼容
        const withinHostBase =
          group.baseline >= box.baseline - box.height * 0.65 &&
          group.baseline <= box.baseline + box.height * 0.42;
        compatible = topDiff <= LINE_TOLERANCE && withinHostBase;
      }

      if (compatible) {
        // 禁止把垂直堆叠的上下两行（例如图底 x 轴标签 "layer index" 与下方图注 "Figure 7."）聚入同一视觉行
        const verticallyStacked = group.boxes.some((existing) => {
          const overlapX =
            Math.min(existing.x + existing.width, box.x + box.width) -
            Math.max(existing.x, box.x);
          if (overlapX <= 0.006) return false;
          const pairMaxH = Math.max(existing.height, box.height, 1e-6);
          return Math.abs(existing.baseline - box.baseline) > pairMaxH * 0.42;
        });
        if (verticallyStacked) compatible = false;
      }

      if (compatible && baseDiff < bestBaselineDiff) {
        bestBaselineDiff = baseDiff;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      const group = groups[bestIdx];
      group.boxes.push(box);
      if (box.height > group.height * 1.12) {
        group.top = box.y;
        group.height = box.height;
        group.baseline = box.baseline;
      }
    } else {
      groups.push({ boxes: [box], top: box.y, height: box.height, baseline: box.baseline });
    }
  }

  // 2) 同一行内按水平大间距断成不同栏 / 文本块
  // Join word-sized runs before voting. Text-layer exporters often split each
  // body line at every word even when the surrounding layout is regular.
  const samples = groups.flatMap(({ boxes }) => {
    const fragments: { text: string; rect: { x: number; y: number; width: number } }[] = [];
    for (const b of boxes.sort((a,b) => a.x-b.x)) {
      const last = fragments.at(-1);
      if (last && b.x - (last.rect.x + last.rect.width) < 0.006) {
        last.text += ' ' + b.text;
        last.rect.width = Math.max(last.rect.width, b.x + b.width - last.rect.x);
      } else fragments.push({ text: b.text, rect: { x:b.x, y:b.y, width:b.width } });
    }
    return fragments;
  });
  const evidence = gutterEvidence(samples);
  const lines = groups.flatMap(group => {
    const gutters = evidence.filter(g => group.top >= g.top - 0.008 && group.top <= g.bottom + 0.008).map(g => g.x);
    return textLinesFromRow(group.boxes, pageNumber, twoColumnPage, gutters);
  });

  return lines.sort((a, b) => a.baseline - b.baseline || a.rect.x - b.rect.x);
}
