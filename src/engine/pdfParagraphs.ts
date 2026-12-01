import { pageFrontMatter } from './frontMatter';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  NormalizedRect,
  PageLayoutZones,
  PaperAsset,
  ProtectedZone,
  RefRange,
  RichSegment,
} from '../types/paper';
import { columnGutters, columnRuns } from './columnGutters';
import { parseCaptionLabel, parseStructureHeading } from './captionLabel';
import {
  collectPageCaptions,
  detectPageLayoutZones,
  ensureDocLayoutPrior,
  isSkipProtectedZoneKind,
  type PageCaptionSpan,
} from './layoutZones';
import { extractPageLines } from './pdfLoader';
import type { TextLine } from './types';
import { isInsideRefRange } from './utils';

export interface PdfParagraphBlock {
  id: string;
  pageNumber: number;
  text: string;
  rect: NormalizedRect;
  lineCount: number;
  blockRole?: 'title' | 'author' | 'heading' | 'footnote' | 'body' | 'caption';
  isHeading: boolean;
  isCaption: boolean;
  safeSlotRect?: NormalizedRect;
  column?: 'left' | 'right' | 'full';
}

export interface TranslatedBlock extends PdfParagraphBlock {
  blockHash?: string;
  translated?: string;
  segments?: RichSegment[];
  error?: string;
}

export interface ExtractPageBlocksOptions {
  docIsTwoCol?: boolean;
  refRange?: RefRange | null;
  layoutZones?: PageLayoutZones;
  zonesByPage?: Record<number, PageLayoutZones>;
  lines?: TextLine[];
  assetsMap?: Record<string, PaperAsset>;
}

type ParagraphLine = Pick<TextLine, 'text' | 'rect'> &
  Partial<Pick<TextLine, 'hasMathFontOrPua' | 'chars'>>;

const SLOT_CLEARANCE = 0.003;
const MAX_BODY_LINES = 22;
const SOFT_BODY_LINES = 16;
const SUPER_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';

function toSuperscriptDigits(digits: string): string {
  return digits.replace(/\d/g, (d) => SUPER_DIGITS[Number(d)] ?? d);
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Use glyph-level `fontHeight` / `baselineY` metrics (when present on `line.chars`) to:
 * 1. Convert genuinely raised footnote/unit superscript digits after words (`gradients4.` -> `gradients⁴.`,
 *    `competitions1.` -> `competitions¹.`, `error3.` -> `error³.`) and footnote definition prefixes
 *    (`4To illustrate` -> `⁴ To illustrate`) into Unicode superscript digits while leaving normal-baseline
 *    identifiers (`conv3`, `val1`, `p05`, `L1`, `H1`) untouched.
 * 2. Idempotently insert `_` for lowered single-letter math subscripts (`d` + lowered `k` -> `d_k`,
 *    `d` + lowered `model` -> `d_model`, `q` + lowered `i` -> `q_i`, `W` + lowered `1` -> `W_1`).
 */
function formatLineWithGlyphMetrics(line: ParagraphLine): string {
  const raw = line.text;
  const chars = line.chars;
  if (!chars || chars.length !== raw.length) return raw.trim();

  const bodyLetters = chars.filter(
    (c) => /\p{L}/u.test(c.ch) && c.fontHeight !== undefined && c.baselineY !== undefined,
  );
  if (bodyLetters.length === 0) return raw.trim();

  const bodyFh = medianOf(bodyLetters.map((c) => c.fontHeight!));
  const bodyBase = medianOf(bodyLetters.map((c) => c.baselineY!));
  if (bodyFh <= 0) return raw.trim();

  const isRaisedDigit = (idx: number): boolean => {
    const c = chars[idx];
    if (!c || !/^\d$/.test(c.ch)) return false;
    if (c.fontHeight === undefined || c.baselineY === undefined) return false;
    return c.fontHeight < bodyFh * 0.82 && c.baselineY < bodyBase - bodyFh * 0.12;
  };

  const isLoweredSub = (idx: number): boolean => {
    const c = chars[idx];
    if (!c || !/^[A-Za-z0-9]$/.test(c.ch)) return false;
    if (c.fontHeight === undefined || c.baselineY === undefined) return false;
    return c.fontHeight < bodyFh * 0.84 && c.baselineY > bodyBase + bodyFh * 0.08;
  };

  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    // 1) Footnote definition prefix at line start (e.g. "4To illustrate" -> "⁴ To illustrate")
    if (out.trim().length === 0 && isRaisedDigit(i)) {
      let end = i + 1;
      while (end < raw.length && end - i < 2 && isRaisedDigit(end)) end += 1;
      let afterWs = end;
      while (afterWs < raw.length && raw[afterWs] === ' ') afterWs += 1;
      if (afterWs < raw.length && /[A-Za-z\u4e00-\u9fa5]/.test(raw[afterWs])) {
        out += `${toSuperscriptDigits(raw.slice(i, end))} `;
        i = afterWs - 1;
        continue;
      }
    }

    // 2) Raised superscript digits attached after a prose/unit word (e.g. "gradients4." -> "gradients⁴.")
    if (isRaisedDigit(i)) {
      let end = i + 1;
      while (end < raw.length && end - i < 3 && isRaisedDigit(end)) end += 1;
      const after = raw.slice(end);
      const afterOk = !/^[A-Za-z0-9_]/.test(after);
      const precededByWord =
        /(?:[A-Za-z\u4e00-\u9fa5]{2,}[.,;:!?'’”")\]]?|[⁰¹²³⁴⁵⁶⁷⁸⁹][,–-])$/.test(out);
      if (afterOk && precededByWord) {
        out += toSuperscriptDigits(raw.slice(i, end));
        i = end - 1;
        continue;
      }
    }

    // 3) Idempotent lowered single-letter math subscript repair (when not already underscore-normalized)
    if (isLoweredSub(i) && /(?:^|[^A-Za-z0-9_])[A-Za-zα-ωΑ-Ω]$/.test(out)) {
      const prevChar = i > 0 ? chars[i - 1] : undefined;
      const gap = prevChar
        ? chars[i].rect.x - (prevChar.rect.x + prevChar.rect.width)
        : 0;
      const prevNotLowered =
        !prevChar || (prevChar.baselineY ?? bodyBase) <= bodyBase + bodyFh * 0.08;
      if (prevNotLowered && gap >= -bodyFh * 0.15 && gap < bodyFh * 0.25) {
        let end = i + 1;
        while (end < raw.length && end - i < 8 && isLoweredSub(end)) end += 1;
        out += `_${raw.slice(i, end)}`;
        if (
          end < raw.length &&
          /^[A-Za-zα-ωΑ-Ω]$/.test(raw[end]) &&
          (chars[end].fontHeight ?? bodyFh) >= bodyFh * 0.88
        ) {
          out += ' ';
        }
        i = end - 1;
        continue;
      }
    }

    out += raw[i];
  }

  return out.trim();
}

function rectArea(r: NormalizedRect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

function overlapArea(a: NormalizedRect, b: NormalizedRect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function horizontalOverlap(a: NormalizedRect, b: NormalizedRect): number {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
}

export function mergeLinesToText(lines: ParagraphLine[]): string {
  let acc = '';
  for (const line of lines) {
    const t = formatLineWithGlyphMetrics(line);
    if (!t) continue;
    if (!acc) {
      acc = t;
    } else if (/[A-Za-z]-$/.test(acc) && /^[a-z]/.test(t)) {
      const compound = /(?:\bself|\bwell|\bcross|\bstate-of-the|\b\w+-[a-z]+)-$/i.test(acc);
      acc = (compound || /^[a-z]+-[A-Za-z]/.test(t) ? acc : acc.slice(0, -1)) + t;
    } else if (/[\u4e00-\u9fa5]$/.test(acc) && /^[\u4e00-\u9fa5]/.test(t)) {
      acc += t;
    } else {
      acc += ` ${t}`;
    }
  }
  return acc
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\u2212/g, '-')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uE000-\uF8FF\uFFFD]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function unionRects(lines: ParagraphLine[]): NormalizedRect {
  let left = 1;
  let top = 1;
  let right = 0;
  let bottom = 0;
  for (const l of lines) {
    left = Math.min(left, l.rect.x);
    top = Math.min(top, l.rect.y);
    right = Math.max(right, l.rect.x + l.rect.width);
    bottom = Math.max(bottom, l.rect.y + l.rect.height);
  }
  return {
    x: Math.max(0, left),
    y: Math.max(0, top),
    width: Math.min(1 - Math.max(0, left), Math.max(0.01, right - left)),
    height: Math.min(1 - Math.max(0, top), Math.max(0.01, bottom - top)),
  };
}

function looksLikePageNoise(text: string, y: number): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.length <= 3 && /^\d+$/.test(trimmed)) return true;
  if (y < 0.048 || y > 0.955) {
    if (trimmed.length < 72) return true;
  }
  return false;
}

const NUMBERED_HEADING_RE =
  /^(?:\d{1,2}(?:\.\d{1,2})*\.?\s+[A-Z\u4e00-\u9fa5]|[A-Z](?:\.\d+)+\.?\s+[A-Z\u4e00-\u9fa5]|[A-Z]\.\s+[A-Z][a-z]|(?:XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)\.\s+[A-Z\u4e00-\u9fa5])/;
const NAMED_HEADING_RE =
  /^(?:(?:[IVX]+\.?\s+)?(?:Abstract|Introduction|Conclusion|Conclusions|Discussion|Related Work|Background|Methods?|Methodology|Experiments?|Results?|Evaluation|Limitations|Acknowledgments?|Acknowledgements?|References|Appendix(?:\s+[A-Z0-9.]+)?|Supplementary(?:\s+[A-Z][a-zA-Z]+)*|ABSTRACT|INTRODUCTION|CONCLUSION|CONCLUSIONS|DISCUSSION|RELATED WORK|BACKGROUND|METHODS?|METHODOLOGY|EXPERIMENTS?|RESULTS?|EVALUATION|LIMITATIONS|ACKNOWLEDGMENTS?|ACKNOWLEDGEMENTS?|REFERENCES|APPENDIX)|(?:摘要|引言|绪论|相关工作|背景|方法|实验|结果|讨论|结论|局限性|致谢|参考文献|附录))(?:\s*[:：])?$/;

/**
 * 严格区分大小写的章节标题识别：
 * - 修复原先末尾 `\b` 导致 `"3.4 Embeddings"` 失败的问题；
 * - 拒绝小写表头 `"method"` 与句中 `"background equivalent..."`。
 */
export function isHeadingText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 100) return false;
  if (/[,;，；]$/.test(trimmed)) return false;
  if (/^(?:Theorem|Lemma|Algorithm|Proposition|Corollary)\s+\d/.test(trimmed) && parseStructureHeading(trimmed)) return true;
  if (NAMED_HEADING_RE.test(trimmed)) return true;
  if (NUMBERED_HEADING_RE.test(trimmed)) {
    // 排除像 "10.5% accuracy was observed." 这类句末带句号的完整正文句
    if (/[.!?。！？]$/.test(trimmed) && trimmed.split(/\s+/).length > 8) return false;
    return true;
  }
  return false;
}

export function isCaptionText(text: string): boolean {
  const trimmed = text.trim();
  if (parseCaptionLabel(trimmed) !== null) return true;
  return /^(?:Algorithm\s*\d+|算法\s*\d+)(?:\s*[:：.．—–-]|\s+[A-Z\u4e00-\u9fa5])/.test(trimmed);
}

/** 识别超大型合作组作者名单（如 LIGO p11-13）与编号机构清单（p14-16）。 */
const CONSORTIUM_AUTHOR_PAIR_RE = /\b[A-Z]\.\s+(?:[A-Z]\.\s+)?[A-Z][\p{L}'’\-]+,\s*\d{1,3}\b/gu;
const AFFILIATION_LINE_RE =
  /^\d{1,3}\s*(?:[A-Z\u00C0-\u024F][\p{L}'’\-]+(?:,\s*)?){1,8}.*(?:University|Institute|Observatory|Laboratory|Department|Center|Centre|College|School|Academy|National|Max Planck|Max-Planck|INFN|CNRS|LIGO|NASA|CERN|Council|Hospital|Faculty|Laboratoire|Università|Nikhef|USA|Germany|Italy|France|United Kingdom|UK|Japan|Australia|Poland|Spain|Canada|India|China|Korea|Brazil|Russia|Netherlands|Belgium|Switzerland|Hungary|Sweden)\b/u;

function isConsortiumAuthorOrAffiliationBlock(text: string, lines: ParagraphLine[], pageNumber: number): boolean {
  if (pageNumber <= 1) return false;
  const authorPairs = text.match(CONSORTIUM_AUTHOR_PAIR_RE);
  if (authorPairs && authorPairs.length >= 6) return true;
  const affHits = lines.filter((l) => AFFILIATION_LINE_RE.test(l.text.trim())).length;
  if (affHits >= 2 && affHits / Math.max(1, lines.length) >= 0.45) return true;
  return false;
}

function isAffiliationRosterPage(lines: TextLine[], pageNumber: number): boolean {
  if (pageNumber <= 1 || lines.length < 4) return false;
  const affHits = lines.filter((l) => AFFILIATION_LINE_RE.test(l.text.trim())).length;
  if (affHits >= 4 && affHits / lines.length >= 0.35) return true;
  const authorLineHits = lines.filter((l) => {
    const m = l.text.match(CONSORTIUM_AUTHOR_PAIR_RE);
    return m !== null && m.length >= 1;
  }).length;
  return authorLineHits >= 12 && (authorLineHits + affHits) / lines.length >= 0.45;
}

interface OverlaySkipContext {
  colLeft?: number;
  hasProtectedZones?: boolean;
  insideProtectedZone?: boolean;
}

/**
 * 过滤插图内标注文字、纯数学公式行、数据表格行，避免原位译文盖住图表和公式；
 * 同时在处于所有保护区之外且左对齐正文栏边界时，挽救合法短正文行（如 "the matrix of outputs as:"）。
 */
function shouldSkipBlockForOverlay(
  text: string,
  rect: NormalizedRect,
  lineCount: number,
  isHeading: boolean,
  isCaption: boolean,
  pageNumber: number,
  ctx?: OverlaySkipContext,
): boolean {
  if (isCaption) return false;
  if (ctx?.insideProtectedZone) return true;
  if (isHeading) return false;

  // 第 1 页顶部标题允许覆盖
  if (pageNumber === 1 && rect.y < 0.24 && text.length >= 16) return false;

  const nonSpace = text.replace(/\s+/g, '');
  if (nonSpace.length < 8) return true;

  const words = text.split(/\s+/).filter((w) => /[A-Za-z\u4e00-\u9fa5]{2,}/.test(w));
  const letters = (nonSpace.match(/[A-Za-z\u4e00-\u9fa5]/g) || []).length;
  const digits = (nonSpace.match(/\d/g) || []).length;
  const mathOps = (nonSpace.match(/[=<>+\-*/^_{}|∑∫∏√≈≠≤≥∈∀∃→←λθασβγμ]/g) || []).length;

  const letterRatio = letters / nonSpace.length;
  const digitRatio = digits / nonSpace.length;
  const mathRatio = mathOps / nonSpace.length;

  // 独立公式行（通常含等号/运算符比例高且英文单词少）
  if (lineCount <= 2 && (mathRatio > 0.14 || (letterRatio < 0.48 && words.length < 6))) {
    return true;
  }

  // 数据表格行（数字比例高）
  if (digitRatio > 0.3 && words.length < 8) return true;
  if (letterRatio < 0.42) return true;

  // 当保护区已启用，挽救左对齐正文栏边界上的合法短正文行与 Nature 无编号小节标题
  const alignedWithMargin =
    ctx?.colLeft !== undefined && Math.abs(rect.x - ctx.colLeft) <= 0.025;
  const isRescuableBodyLine =
    ctx?.hasProtectedZones &&
    alignedWithMargin &&
    text.length >= 12 &&
    words.length >= 2 &&
    letterRatio >= 0.52 &&
    mathRatio <= 0.12 &&
    digitRatio <= 0.3;

  if (isRescuableBodyLine) return false;

  // 过短的孤立单行极可能是插图内部节点标签（如 "Multi-Head", "Add & Norm", "Nx"）或公式编号
  if (lineCount === 1 && text.length < 28) return true;
  if (rect.width < 0.16 && lineCount <= 2) return true;

  return false;
}

interface GroupInternalOptions {
  column?: 'left' | 'right' | 'full';
  hasProtectedZones?: boolean;
  skipZones?: ProtectedZone[];
  captionLines?: Set<ParagraphLine>;
}

function estimateColumnMetrics(lines: ParagraphLine[]) {
  const body = lines.filter((l) => l.rect.y > 0.05 && l.rect.y < 0.94 && l.rect.width >= 0.14);
  const xs = body.map((l) => l.rect.x).sort((a, b) => a - b);
  const widths = body.map((l) => l.rect.width).sort((a, b) => a - b);
  const colLeft = xs.length ? xs[Math.floor(xs.length * 0.25)] : undefined;
  const colWidth = widths.length ? widths[Math.floor(widths.length * 0.8)] : 0.4;

  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const g = lines[i].rect.y - (lines[i - 1].rect.y + lines[i - 1].rect.height);
    if (g > 0.0005 && g < 0.015) gaps.push(g);
  }
  gaps.sort((a, b) => a - b);
  const medianGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
  return { colLeft, colWidth, medianGap };
}

export function groupParagraphBlocks(
  lines: ParagraphLine[],
  pageNumber: number,
  prefix: string,
  forExplanation = false,
  internalOpts?: GroupInternalOptions,
): PdfParagraphBlock[] {
  const blocks: PdfParagraphBlock[] = [];
  if (lines.length === 0) return blocks;

  // 解释使用已有的阅读顺序（含 OCR），翻译层传入的是单栏原始文本行。
  const sorted = forExplanation ? lines : [...lines].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const { colLeft, colWidth, medianGap } = estimateColumnMetrics(sorted);
  const skipZones = internalOpts?.skipZones ?? [];
  const captionLines = internalOpts?.captionLines;
  const columnTag = internalOpts?.column;

  let bucket: ParagraphLine[] = [];
  let bucketIsCaption = false;
  let idx = 0;

  const flush = () => {
    if (bucket.length === 0) return;
    const currentLines = bucket;
    const wasCaptionBucket = bucketIsCaption;
    const text = mergeLinesToText(currentLines);
    const rect = unionRects(currentLines);
    const lineCount = currentLines.length;
    bucket = [];
    bucketIsCaption = false;

    if (!text) return;
    if (!forExplanation && isConsortiumAuthorOrAffiliationBlock(text, currentLines, pageNumber)) {
      return;
    }

    const bArea = Math.max(1e-6, rectArea(rect));
    const insideProtectedZone = skipZones.some(
      (z) => overlapArea(rect, z.rect) / bArea > 0.25,
    );
    const caption = wasCaptionBucket || isCaptionText(text);
    const heading =
      !caption &&
      !insideProtectedZone &&
      isHeadingText(text);

    if (
      !forExplanation &&
      shouldSkipBlockForOverlay(text, rect, lineCount, heading, caption, pageNumber, {
        colLeft,
        hasProtectedZones: internalOpts?.hasProtectedZones,
        insideProtectedZone,
      })
    ) {
      return;
    }

    idx += 1;
    blocks.push({
      id: `p${pageNumber}-${prefix}-${idx}`,
      pageNumber,
      text,
      rect,
      lineCount,
      blockRole: caption ? 'caption' : heading ? 'heading' : 'body',
      isHeading: heading,
      isCaption: caption,
      ...(columnTag ? { column: columnTag } : {}),
    });
  };

  for (const line of sorted) {
    if (looksLikePageNoise(line.text, line.rect.y)) continue;

    const lineIsMarkedCaption = Boolean(captionLines?.has(line));

    if (bucket.length === 0) {
      bucket.push(line);
      bucketIsCaption = lineIsMarkedCaption || isCaptionText(line.text.trim());
      continue;
    }

    const prev = bucket[bucket.length - 1];
    const avgHeight = Math.max(prev.rect.height, line.rect.height, 0.011);
    const gap = line.rect.y - (prev.rect.y + prev.rect.height);
    const lineText = line.text.trim();
    const prevText = prev.text.trim();
    const prevEndedSentence = /[.!?。！？"”’)\]]$/.test(prevText);

    // 若已精确标记同一 caption 的连续行，绝不中途拆碎（保护 PRL/Bio 长图注）
    if (bucketIsCaption && lineIsMarkedCaption && !isCaptionText(lineText)) {
      if (gap <= Math.max(0.018, avgHeight * 1.25) && bucket.length < MAX_BODY_LINES) {
        bucket.push(line);
        continue;
      }
    }

    const heightJump =
      Math.abs(line.rect.height - prev.rect.height) > Math.min(line.rect.height, prev.rect.height) * 0.32;

    // \parskip=0pt 首行缩进切段（>= 0.009）：修复 ResNet p10 等 38 行巨块
    const firstLineIndent =
      !bucketIsCaption &&
      prevEndedSentence &&
      ((colLeft !== undefined &&
        line.rect.x - colLeft >= 0.009 &&
        prev.rect.x - colLeft < 0.007) ||
        line.rect.x - prev.rect.x >= 0.009);

    // 自适应段间距（如 CVPR \vspace 0.5em 段前小留白）
    const paragraphGapJump =
      !bucketIsCaption &&
      medianGap > 0 &&
      prevEndedSentence &&
      gap > Math.max(medianGap * 1.48, medianGap + 0.0038);

    // 句末短行 + 新行回左边界（处理无缩进无段距的齐头分段，如 topological-pk p23）
    const prevEndedShort =
      !bucketIsCaption &&
      /[.!?。！？"”’]$/.test(prevText) &&
      ((prev.rect.width < Math.max(line.rect.width, 0.32) * 0.72 && gap > avgHeight * 0.28) ||
        (colWidth >= 0.32 &&
          prev.rect.width < colWidth * 0.72 &&
          colLeft !== undefined &&
          Math.abs(line.rect.x - colLeft) <= 0.015));

    // 正文折行产生的 "Table 1. ERCOT..." 不打断当前段落
    const isWrappedCaptionFalsePositive =
      !bucketIsCaption &&
      isCaptionText(lineText) &&
      !lineIsMarkedCaption &&
      gap <= avgHeight * 0.55 &&
      !heightJump &&
      !/[.!?。！？:]$/.test(prevText);

    const startsListItem = /^(?:[•●▪◦]|[-–]|\d{1,3}[)]|\([a-z\d]{1,3}\)|\d{1,3}\.)\s+\S/.test(lineText);
    const startsSpecial = startsListItem ||
      (!isWrappedCaptionFalsePositive && (isCaptionText(lineText) || lineIsMarkedCaption)) ||
      (!bucketIsCaption && isHeadingText(lineText));
    const prevWasSpecial = bucket.length === 1 && !bucketIsCaption && isHeadingText(prevText);
    const captionBoundary = bucketIsCaption !== lineIsMarkedCaption && captionLines !== undefined;
    const xDisjoint =
      line.rect.x > prev.rect.x + prev.rect.width + 0.02 ||
      prev.rect.x > line.rect.x + line.rect.width + 0.02;

    // 巨块安全上限（16 行后遇句末切分，硬上限 22 行）
    const hitSizeCap =
      !bucketIsCaption &&
      ((bucket.length >= SOFT_BODY_LINES && prevEndedSentence) || bucket.length >= MAX_BODY_LINES);

    // 底部脚注行首（如 "4To illustrate..."）与上方正文切分
    const startsFootnote =
      !bucketIsCaption &&
      line.rect.y > 0.72 &&
      (gap > avgHeight * 0.45 || line.rect.height < prev.rect.height * 0.91) &&
      /^(?:\d{1,2}\s*[A-Z]|[¹²³⁴⁵⁶⁷⁸⁹*†‡]\s*\p{L})/u.test(lineText);

    if (
      (forExplanation && line.rect.y + avgHeight * 0.5 < prev.rect.y) ||
      gap > avgHeight * 0.85 ||
      heightJump ||
      firstLineIndent ||
      paragraphGapJump ||
      prevEndedShort ||
      startsSpecial ||
      prevWasSpecial ||
      captionBoundary ||
      xDisjoint ||
      hitSizeCap ||
      startsFootnote
    ) {
      flush();
    }

    bucket.push(line);
    if (bucket.length === 1) {
      bucketIsCaption = lineIsMarkedCaption || (!isWrappedCaptionFalsePositive && isCaptionText(lineText));
    }
  }

  flush();
  return blocks;
}

/**
 * 为每个段落块计算严格不向下越界侵入下一段落或图表/表格/公式保护区的 safeSlotRect。
 */
export function attachSafeSlotRects(
  blocks: PdfParagraphBlock[],
  protectedZones: ProtectedZone[],
  extraObstacleLines: ParagraphLine[] = [],
): PdfParagraphBlock[] {
  const obstacleZones = protectedZones.filter((z) => isSkipProtectedZoneKind(z.kind));

  // Estimate column right edges so 1-line headings get full horizontal room within their column
  const colRight = { left: 0.485, right: 0.91, full: 0.85 };
  for (const b of blocks) {
    const r = b.rect.x + b.rect.width;
    if (b.column === 'left' && r <= 0.51) colRight.left = Math.max(colRight.left, r);
    else if (b.column === 'right' && r <= 0.96) colRight.right = Math.max(colRight.right, r);
    else if (b.column === 'full' && r <= 0.96) colRight.full = Math.max(colRight.full, r);
  }

  for (const block of blocks) {
    const bBottom = block.rect.y + block.rect.height;
    let slotWidth = block.rect.width;

    // Give single-line headings clean horizontal room inside their own column when unobstructed
    if (block.column && block.isHeading && block.lineCount === 1) {
      const targetRight =
        block.column === 'left'
          ? Math.min(0.495, colRight.left)
          : block.column === 'right'
            ? Math.min(0.95, colRight.right)
            : Math.min(0.92, colRight.full);
      let maxRight = Math.max(block.rect.x + block.rect.width, targetRight);
      const yOverlap = (r: NormalizedRect) =>
        r.y < bBottom + 0.004 && r.y + r.height > block.rect.y - 0.004;
      for (const other of blocks) {
        if (other === block || !yOverlap(other.rect)) continue;
        if (other.rect.x >= block.rect.x + block.rect.width - 0.005) {
          maxRight = Math.min(maxRight, other.rect.x - SLOT_CLEARANCE);
        }
      }
      for (const zone of obstacleZones) {
        if (!yOverlap(zone.rect)) continue;
        if (zone.rect.x >= block.rect.x + block.rect.width - 0.005) {
          maxRight = Math.min(maxRight, zone.rect.x - SLOT_CLEARANCE);
        }
      }
      slotWidth = Math.max(block.rect.width, Math.min(1 - block.rect.x, maxRight - block.rect.x));
    }

    const probeRect: NormalizedRect = {
      x: block.rect.x,
      y: block.rect.y,
      width: slotWidth,
      height: block.rect.height,
    };

    // Cap downward slack to a realistic inter-paragraph gap (~0.032) so blocks can use
    // adjacent whitespace up to nextObstacleY - SLOT_CLEARANCE without stretching to y=0.972
    const maxSlack = Math.min(0.032, Math.max(0.014, block.rect.height * 0.4));
    let nextObstacleY = Math.min(0.975, bBottom + maxSlack + SLOT_CLEARANCE);

    for (const other of blocks) {
      if (other === block) continue;
      if (other.rect.y < bBottom - 0.004) continue;
      if (horizontalOverlap(probeRect, other.rect) <= 0.008) continue;
      if (other.rect.y < nextObstacleY) nextObstacleY = other.rect.y;
    }

    for (const zone of obstacleZones) {
      if (zone.rect.y < bBottom - 0.004) continue;
      if (horizontalOverlap(probeRect, zone.rect) <= 0.008) continue;
      if (zone.rect.y < nextObstacleY) nextObstacleY = zone.rect.y;
    }

    for (const line of extraObstacleLines) {
      if (line.rect.y < bBottom - 0.004) continue;
      if (horizontalOverlap(probeRect, line.rect) <= 0.008) continue;
      if (line.rect.y < nextObstacleY) nextObstacleY = line.rect.y;
    }

    const targetBottom = nextObstacleY - SLOT_CLEARANCE;
    const clampedBottom =
      targetBottom >= bBottom
        ? Math.min(bBottom + maxSlack, targetBottom)
        : bBottom <= nextObstacleY
          ? bBottom
          : Math.max(block.rect.y + 0.01, nextObstacleY - 0.001);

    block.safeSlotRect = {
      x: block.rect.x,
      y: block.rect.y,
      width: slotWidth,
      height: Math.max(0.01, Math.min(1 - block.rect.y, clampedBottom - block.rect.y)),
    };
  }

  return blocks;
}

function isLineInProtectedZone(line: TextLine, skipZones: ProtectedZone[]): boolean {
  const area = Math.max(1e-6, rectArea(line.rect));
  const cx = line.rect.x + line.rect.width / 2;
  const cy = line.rect.y + line.rect.height / 2;
  for (const zone of skipZones) {
    if (overlapArea(line.rect, zone.rect) / area > 0.3) return true;
    if (
      cx >= zone.rect.x - 0.002 &&
      cx <= zone.rect.x + zone.rect.width + 0.002 &&
      cy >= zone.rect.y - 0.002 &&
      cy <= zone.rect.y + zone.rect.height + 0.002
    ) {
      return true;
    }
  }
  return false;
}

function isSpanningFullLine(line: TextLine): boolean {
  if (line.rect.width > 0.56 || line.column === 'full') return true;
  const center = line.rect.x + line.rect.width / 2;
  return (
    Math.abs(center - 0.5) < 0.08 &&
    line.rect.x < 0.42 &&
    line.rect.x + line.rect.width > 0.58
  );
}

/**
 * 提取单页 PDF 可原位覆盖翻译的正文段落块（带精确归一化坐标与 safeSlotRect），
 * 自动避开插图、图表、表格、独立公式、参考文献区与合作组作者名单，保留原始论文版面。
 */
export async function extractPdfPageBlocks(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  signal?: AbortSignal,
  opts?: ExtractPageBlocksOptions,
): Promise<PdfParagraphBlock[]> {
  signal?.throwIfAborted();

  // 无需等待 parsePaper 完成：按需拉取 WeakMap 缓存的极速文档先验
  const needPrior = opts?.docIsTwoCol === undefined || opts?.refRange === undefined;
  const prior = needPrior ? await ensureDocLayoutPrior(pdfDoc) : undefined;
  signal?.throwIfAborted();

  const effectiveRefRange =
    opts?.refRange !== undefined
      ? opts.refRange
      : prior?.refRange ?? prior?.unheadedRefRange ?? null;
  const docIsTwoCol = opts?.docIsTwoCol ?? prior?.isTwoCol;

  const page = await pdfDoc.getPage(pageNumber);
  signal?.throwIfAborted();

  const lines =
    opts?.lines ??
    prior?.linesByPage[pageNumber] ??
    (await extractPageLines(page, pageNumber));
  signal?.throwIfAborted();
  if (lines.length === 0) return [];

  // 整页编号机构名录（如 LIGO p14-16）直接跳过
  if (isAffiliationRosterPage(lines, pageNumber)) return [];

  const layoutZones =
    opts?.layoutZones ??
    opts?.zonesByPage?.[pageNumber] ??
    (await detectPageLayoutZones(page, lines, {
      docIsTwoCol,
      refRange: effectiveRefRange,
      assetsMap: opts?.assetsMap,
      captions: prior?.captionsByPage[pageNumber],
    }));
  signal?.throwIfAborted();

  const skipZones = layoutZones.zones.filter((z) => isSkipProtectedZoneKind(z.kind));
  // Only reuse prior.captionsByPage when `lines` came from prior.linesByPage (object-identity safety!)
  const captions: PageCaptionSpan[] =
    !opts?.lines && prior?.captionsByPage[pageNumber]
      ? prior.captionsByPage[pageNumber]
      : collectPageCaptions(lines, pageNumber, layoutZones.isTwoCol, effectiveRefRange);
  const captionLineSet = new Set<ParagraphLine>(captions.flatMap((c) => c.lines));

  // 过滤参考文献区间（含紧贴文献区上方的独立 References 标题）+ 图表/表格/公式/页眉页脚保护区（图注行强制保留）
  const frontMatter = pageFrontMatter(lines, pageNumber);
  const frontLines = new Set(frontMatter.flatMap(group => group.lines));
  const activeLines = lines.filter((line) => {
    if (frontLines.has(line)) return false;
    const cy = line.rect.y + line.rect.height / 2;
    if (isInsideRefRange(pageNumber, cy, effectiveRefRange ?? undefined)) return false;
    if (
      effectiveRefRange &&
      pageNumber === effectiveRefRange.startPage &&
      cy >= effectiveRefRange.startY - 0.04 &&
      /^(?:\d+(?:\.\d+)*\.?\s+)?(?:references|bibliography|参考文献)\s*$/i.test(line.text.trim())
    ) {
      return false;
    }
    if (captionLineSet.has(line)) return true;
    return !isLineInProtectedZone(line, skipZones);
  });

  if (!activeLines.length && !frontMatter.length) return [];

  const commonOpts: GroupInternalOptions = {
    hasProtectedZones: true,
    skipZones,
    captionLines: captionLineSet,
  };

  let blocks: PdfParagraphBlock[];
  const gutters = columnGutters(lines);
  if (gutters.length === 2 || (gutters.length === 1 && (!layoutZones.isTwoCol || Math.abs(gutters[0] - 0.5) > 0.035))) {
    blocks = columnRuns(activeLines, gutters).flatMap((run, i) =>
      groupParagraphBlocks(run.lines, pageNumber, `col${run.column}-band${i}`, false, commonOpts));
  } else if (!layoutZones.isTwoCol) {
    blocks = groupParagraphBlocks(activeLines, pageNumber, 'all', false, {
      ...commonOpts,
      column: 'full',
    });
  } else {
    // 按通栏行（标题、跨栏图注）切分纵向带，保持双栏自然阅读顺序且不跨图合并
    const sorted = [...activeLines].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
    const fullLines = sorted.filter(isSpanningFullLine);
    const colLines = sorted.filter((l) => !isSpanningFullLine(l));
    const leftLines = colLines.filter((l) => l.rect.x + l.rect.width / 2 < 0.5);
    const rightLines = colLines.filter((l) => l.rect.x + l.rect.width / 2 >= 0.5);

    if (fullLines.length === 0) {
      blocks = [
        ...groupParagraphBlocks(leftLines, pageNumber, 'left', false, { ...commonOpts, column: 'left' }),
        ...groupParagraphBlocks(rightLines, pageNumber, 'right', false, { ...commonOpts, column: 'right' }),
      ];
    } else {
      // 把相邻的通栏行聚成通栏带（顶部摘要/中间跨栏图注/底部通栏）
      const fullBands: Array<{ top: number; bottom: number; lines: TextLine[] }> = [];
      for (const fl of fullLines) {
        const last = fullBands[fullBands.length - 1];
        const hasColBetween =
          last &&
          colLines.some((c) => {
            const cy = c.rect.y + c.rect.height / 2;
            return cy > last.bottom + 0.002 && cy < fl.rect.y - 0.002;
          });
        if (last && !hasColBetween && fl.rect.y - last.bottom <= 0.04) {
          last.lines.push(fl);
          last.bottom = Math.max(last.bottom, fl.rect.y + fl.rect.height);
        } else {
          fullBands.push({ top: fl.rect.y, bottom: fl.rect.y + fl.rect.height, lines: [fl] });
        }
      }

      blocks = [];
      let cursorY = -Infinity;
      let bandIdx = 0;

      const emitCols = (fromY: number, toY: number, suffix: string) => {
        const lSlice = leftLines.filter((l) => l.rect.y >= fromY && l.rect.y < toY);
        const rSlice = rightLines.filter((l) => l.rect.y >= fromY && l.rect.y < toY);
        if (lSlice.length) {
          blocks.push(
            ...groupParagraphBlocks(lSlice, pageNumber, suffix ? `left${suffix}` : 'left', false, {
              ...commonOpts,
              column: 'left',
            }),
          );
        }
        if (rSlice.length) {
          blocks.push(
            ...groupParagraphBlocks(rSlice, pageNumber, suffix ? `right${suffix}` : 'right', false, {
              ...commonOpts,
              column: 'right',
            }),
          );
        }
      };

      for (let i = 0; i < fullBands.length; i += 1) {
        const fb = fullBands[i];
        emitCols(cursorY, fb.top, bandIdx === 0 ? '' : `-${bandIdx}`);
        const prefix = i === 0 && cursorY === -Infinity && fb.top < 0.35 ? 'top' : i === fullBands.length - 1 ? 'bot' : `mid-${i}`;
        blocks.push(
          ...groupParagraphBlocks(fb.lines, pageNumber, prefix, false, {
            ...commonOpts,
            column: 'full',
          }),
        );
        cursorY = fb.bottom;
        bandIdx += 1;
      }
      emitCols(cursorY, Infinity, bandIdx === 0 ? '' : `-${bandIdx}`);
    }
  }

  blocks.unshift(...frontMatter.map(({ role, lines: group }, index) => ({
    id: 'p' + pageNumber + '-front-' + index,
    pageNumber, text: mergeLinesToText(group), rect: unionRects(group), lineCount: group.length,
    blockRole: role, isHeading: role === 'title', isCaption: false,
  })));

  const uncoveredLines = activeLines.filter(
    (line) =>
      !blocks.some((b) => {
        const cx = line.rect.x + line.rect.width / 2;
        const cy = line.rect.y + line.rect.height / 2;
        return (
          cx >= b.rect.x - 0.003 &&
          cx <= b.rect.x + b.rect.width + 0.003 &&
          cy >= b.rect.y - 0.003 &&
          cy <= b.rect.y + b.rect.height + 0.003
        );
      }),
  );

  return attachSafeSlotRects(blocks, layoutZones.zones, uncoveredLines);
}
