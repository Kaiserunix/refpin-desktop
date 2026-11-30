import { pageFrontMatter } from './frontMatter';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type {
  NormalizedRect,
  PageLayoutZones,
  PaperAsset,
  ProtectedZone,
  ProtectedZoneKind,
  RefRange,
} from '../types/paper';
import { parseCaptionLabel, parseStructureHeading } from './captionLabel';
import { extractPageLines } from './pdfLoader';
import { parseReferences } from './referenceParser';
import type { LinesByPage, TextLine } from './types';
import { columnGutters, captionGutterBand } from './columnGutters';
import { clampRect, isInsideRefRange, isTwoColumnPage, readingOrder, unionRect } from './utils';

export interface PageCaptionSpan {
  kind: 'figure' | 'table';
  number: string;
  key: string;
  label: string;
  continued?: boolean;
  rect: NormalizedRect;
  columnBand: [number, number];
  lines: TextLine[];
}

export interface DocLayoutPrior {
  isTwoCol: boolean;
  docIsTwoCol: boolean;
  sampledPages: number;
  twoColPages: number;
  linesByPage: LinesByPage;
  refRange: RefRange | null;
  unheadedRefRange: RefRange | null;
  captionsByPage: Record<number, PageCaptionSpan[]>;
}

export interface DetectPageLayoutZonesOptions {
  docIsTwoCol?: boolean;
  assets?: PaperAsset[];
  assetsMap?: Record<string, PaperAsset>;
  refRange?: RefRange | null;
  captions?: PageCaptionSpan[];
}

const priorCache = new WeakMap<PDFDocumentProxy, Promise<DocLayoutPrior>>();
interface CachedPageZones {
  lines: TextLine[];
  options?: DetectPageLayoutZonesOptions;
  result: PageLayoutZones;
}
const pageZoneCache = new WeakMap<PDFPageProxy, CachedPageZones>();

export function resetLayoutZonesCache(doc?: PDFDocumentProxy): void {
  if (doc) priorCache.delete(doc);
}

function rectArea(r: NormalizedRect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

function overlapArea(a: NormalizedRect, b: NormalizedRect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function rectsOverlap(a: NormalizedRect, b: NormalizedRect, padX = 0, padY = 0): boolean {
  return (
    a.x - padX <= b.x + b.width &&
    a.x + a.width + padX >= b.x &&
    a.y - padY <= b.y + b.height &&
    a.y + a.height + padY >= b.y
  );
}

function horizontalOverlap(a: NormalizedRect, b: NormalizedRect): number {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
}

function intersectRect(a: NormalizedRect, b: NormalizedRect): NormalizedRect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function normalizeKeyNum(raw: string): string {
  return raw.trim().toLowerCase().replace(/[–—]/g, '-');
}

function sameColumnLines(a: TextLine, b: TextLine): boolean {
  const overlap = horizontalOverlap(a.rect, b.rect);
  return overlap > Math.min(a.rect.width, b.rect.width) * 0.35;
}

function countAlignedLines(lines: TextLine[]): number {
  let best = 0;
  for (const anchor of lines) {
    let count = 0;
    for (const other of lines) {
      if (Math.abs(other.rect.x - anchor.rect.x) <= 0.03) count += 1;
    }
    if (count > best) best = count;
  }
  return best;
}

function countAlignedHalfProse(
  pageLines: TextLine[],
  half: 'left' | 'right',
  exclude?: Set<TextLine>,
): number {
  const candidates = pageLines.filter((l) => {
    if (exclude?.has(l) || l.rect.width < 0.22) return false;
    const right = l.rect.x + l.rect.width;
    if (half === 'left') return right <= 0.505;
    return l.rect.x >= 0.495;
  });
  if (candidates.length < 3) return 0;
  return countAlignedLines(candidates);
}

function captionBandWithHalfGuard(
  group: TextLine[],
  pageLines: TextLine[],
  isTwoCol: boolean,
): [number, number] {
  const gLeft = Math.min(...group.map((l) => l.rect.x));
  const gRight = Math.max(...group.map((l) => l.rect.x + l.rect.width));
  const exclude = new Set(group);

  if (gLeft >= 0.01 && gRight <= 0.502 && countAlignedHalfProse(pageLines, 'right', exclude) >= 3) {
    return [0.02, 0.49];
  }
  if (gLeft >= 0.498 && gRight <= 0.99 && countAlignedHalfProse(pageLines, 'left', exclude) >= 3) {
    return [0.51, 0.98];
  }

  if (!isTwoCol || gRight - gLeft > 0.58) return [0.02, 0.98];
  const center = (gLeft + gRight) / 2;
  if (Math.abs(center - 0.5) < 0.1 && gLeft >= 0.12 && gRight <= 0.88) {
    return [0.02, 0.98];
  }
  return center < 0.5 ? [0.02, 0.49] : [0.51, 0.98];
}

/**
 * 准确的页/带级单双栏判定，修复 41/72 单栏页被误拆双栏的问题，
 * 同时兼容双栏论文中的半页跨图页（如 ResNet p4）。
 */
export function isTwoColumnBand(lines: TextLine[], docIsTwoCol?: boolean): boolean {
  if (lines.length < 4) return false;
  const fullWidthProse = lines.filter(
    (l) => l.rect.width > 0.62 && l.rect.y > 0.06 && l.rect.y < 0.94,
  );
  const strictTwoCol = isTwoColumnPage(lines);

  if (docIsTwoCol === false) {
    if (!strictTwoCol) return false;
    // 明确单栏文档需要更强证据（防宽双列表格误判）
    const left = lines.filter((l) => l.rect.width >= 0.18 && l.rect.x + l.rect.width <= 0.51);
    const right = lines.filter((l) => l.rect.width >= 0.18 && l.rect.x >= 0.49);
    return (
      countAlignedLines(left) >= 5 &&
      countAlignedLines(right) >= 5 &&
      fullWidthProse.length <= Math.floor(lines.length * 0.2)
    );
  }

  if (strictTwoCol) return true;

  if (docIsTwoCol === true) {
    // 双栏论文的半页图表页（如 ResNet p4 左图右文）或尾部短栏页
    const leftHalf = lines.filter(
      (l) => l.rect.width >= 0.22 && l.rect.width <= 0.47 && l.rect.x + l.rect.width <= 0.51,
    );
    const rightHalf = lines.filter(
      (l) => l.rect.width >= 0.22 && l.rect.width <= 0.47 && l.rect.x >= 0.49,
    );
    const leftAligned = countAlignedLines(leftHalf);
    const rightAligned = countAlignedLines(rightHalf);
    if (leftAligned >= 3 && rightAligned >= 3) {
      return true;
    }
    if ((leftAligned >= 3 || rightAligned >= 3) && fullWidthProse.length <= 3) {
      return true;
    }
  }

  // 未提供文档先验时，仍能识别单侧高密左对齐半栏正文（另一侧为半页大图）
  const leftAligned = countAlignedLines(
    lines.filter((l) => l.rect.width >= 0.25 && l.rect.width <= 0.46 && l.rect.x + l.rect.width <= 0.51),
  );
  const rightAligned = countAlignedLines(
    lines.filter((l) => l.rect.width >= 0.25 && l.rect.width <= 0.46 && l.rect.x >= 0.49),
  );
  if (
    ((leftAligned >= 6 && rightAligned === 0) || (rightAligned >= 6 && leftAligned === 0)) &&
    fullWidthProse.length === 0
  ) {
    return true;
  }

  return false;
}

/** 收集单页上的所有图表标题（含 Roman 编号、无点 Fig 1. 及 Table 6. (continued)）。 */
export function collectPageCaptions(
  lines: TextLine[],
  pageNumber: number,
  isTwoCol: boolean,
  refRange?: RefRange | null,
): PageCaptionSpan[] {
  const gutters = columnGutters(lines);
  const ordered = [...lines].sort((a, b) => a.baseline - b.baseline || a.rect.x - b.rect.x);
  const used = new Set<TextLine>();
  const captions: PageCaptionSpan[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const line = ordered[i];
    if (used.has(line)) continue;
    if (isInsideRefRange(pageNumber, line.rect.y + line.rect.height / 2, refRange ?? undefined)) {
      continue;
    }
    const parsed = parseCaptionLabel(line.text);
    if (!parsed) continue;

    // 防止正文句末折行产生的 "Table 1. ERCOT itself keeps..." / "Table I. The spin..." 被误认作 caption
    let prev: TextLine | undefined;
    for (let k = i - 1; k >= 0; k -= 1) {
      if (sameColumnLines(ordered[k], line)) {
        prev = ordered[k];
        break;
      }
    }
    if (prev) {
      const prevGap = line.rect.y - (prev.rect.y + prev.rect.height);
      const prevText = prev.text.trim();
      const sameHeight =
        Math.abs(prev.rect.height - line.rect.height) <=
        Math.min(prev.rect.height, line.rect.height) * 0.2;
      if (
        prevGap >= -0.002 &&
        prevGap <= Math.max(0.01, prev.rect.height * 0.7) &&
        sameHeight &&
        prev.rect.width > 0.32 &&
        !/[.!?。！？:]$/.test(prevText) &&
        !parseCaptionLabel(prevText)
      ) {
        continue;
      }
    }

    const medianLineFontHeight = (tl: TextLine): number => {
      const heights = tl.chars
        .map((c) => c.fontHeight)
        .filter((h): h is number => typeof h === 'number' && h > 0);
      if (heights.length < 4) return tl.rect.height;
      heights.sort((a, b) => a - b);
      return heights[Math.floor(heights.length / 2)];
    };
    const baseFontH = medianLineFontHeight(line);

    const group: TextLine[] = [line];
    let cursor = i + 1;
    while (cursor < ordered.length && group.length < 22) {
      const next = ordered[cursor];
      const last = group[group.length - 1];
      const gap = next.rect.y - (last.rect.y + last.rect.height);
      const maxGap = Math.max(0.014, last.rect.height * 0.95);
      if (gap > maxGap) break;
      if (gap < -0.002 || !sameColumnLines(line, next)) {
        cursor += 1;
        continue;
      }
      const nextFontH = medianLineFontHeight(next);
      const fontJumpedUp =
        nextFontH > baseFontH * 1.18 && next.rect.height > line.rect.height * 1.18;
      const xOk = Math.abs(next.rect.x - line.rect.x) <= 0.028;
      const hasRowSibling = ordered.some(
        (other) =>
          other !== next &&
          Math.abs(other.rect.y - next.rect.y) <= 0.006 &&
          sameColumnLines(line, other) &&
          (other.rect.x > next.rect.x + next.rect.width + 0.02 ||
            next.rect.x > other.rect.x + other.rect.width + 0.02),
      );
      if (
        fontJumpedUp ||
        !xOk ||
        hasRowSibling ||
        parseCaptionLabel(next.text) ||
        parseStructureHeading(next.text)
      ) {
        break;
      }
      group.push(next);
      cursor += 1;
    }
    group.forEach((item) => used.add(item));

    let rect = group[0].rect;
    for (let k = 1; k < group.length; k += 1) rect = unionRect(rect, group[k].rect);
    const columnBand = gutters.length === 2 ? captionGutterBand(rect, gutters) : captionBandWithHalfGuard(group, ordered, isTwoCol);
    const key =
      parsed.kind === 'figure'
        ? `fig-${normalizeKeyNum(parsed.number)}`
        : `tab-${normalizeKeyNum(parsed.number)}`;

    captions.push({
      kind: parsed.kind,
      number: parsed.number,
      key,
      label: parsed.label,
      continued: 'continued' in parsed ? parsed.continued : undefined,
      rect: clampRect(rect),
      columnBand,
      lines: group,
    });
  }

  return captions;
}

/** 检测 PRL 等无 "References" 标题的连续编号参考文献区（如 LIGO p9-p11）。 */
function detectUnheadedRefRange(linesByPage: LinesByPage): RefRange | null {
  const pages = Object.keys(linesByPage)
    .map(Number)
    .sort((a, b) => a - b);
  if (pages.length < 2) return null;

  const entryRe = /^\[(\d{1,3})\]\s+\S/;
  let startPage = -1;
  let startY = 0;
  let endPage = -1;
  let endY = 0;
  let maxNum = 0;
  let count = 0;

  for (const p of pages) {
    if (p === 1) continue;
    const ordered = readingOrder(linesByPage[p] ?? []);
    const pageHits: Array<{ n: number; line: TextLine }> = [];
    for (const line of ordered) {
      const m = line.text.trim().match(entryRe);
      if (!m) continue;
      const n = Number(m[1]);
      if (n >= 1 && n <= 300) pageHits.push({ n, line });
    }

    if (startPage < 0) {
      const firstOne = pageHits.find((h) => h.n === 1);
      if (firstOne && pageHits.length >= 4) {
        const idx = pageHits.indexOf(firstOne);
        const ascending = pageHits.slice(idx, idx + 4).every((h, k, arr) => k === 0 || h.n >= arr[k - 1].n);
        if (ascending) {
          startPage = p;
          startY = Math.max(0, firstOne.line.rect.y - 0.004);
          const lastHit = pageHits[pageHits.length - 1];
          endPage = p;
          endY = Math.min(0.96, lastHit.line.rect.y + lastHit.line.rect.height + 0.055);
          maxNum = lastHit.n;
          count = pageHits.length;
        }
      }
    } else if (pageHits.length >= 2 && pageHits[0].n >= Math.max(1, maxNum - 3)) {
      const lastHit = pageHits[pageHits.length - 1];
      // 找到最后一条 [n] 文献的折行尾部（在作者名单或新节之前截停）
      let tailY = lastHit.line.rect.y + lastHit.line.rect.height;
      const lastIdx = ordered.indexOf(lastHit.line);
      for (let k = lastIdx + 1; k < Math.min(ordered.length, lastIdx + 6); k += 1) {
        const next = ordered[k];
        if (next.rect.y - tailY > 0.02) break;
        if (next.rect.width > 0.62 && /[A-Z]\.\s+[A-Z][a-z]+,\s*\d/.test(next.text)) break;
        tailY = Math.max(tailY, next.rect.y + next.rect.height);
      }
      endPage = p;
      endY = Math.min(0.96, tailY + 0.004);
      maxNum = Math.max(maxNum, lastHit.n);
      count += pageHits.length;
    } else if (count >= 8) {
      break;
    }
  }

  if (startPage < 0 || count < 8) return null;
  return { startPage, startY, endPage, endY };
}

export function suppressRunningMargins(pages: LinesByPage): LinesByPage {
  const appearances = new Map<string, Set<number>>();
  const signature = (line: TextLine) => {
    const { y, x } = line.rect;
    if (y > 0.09 && y < 0.91) return '';
    const text = line.text.trim().replace(/\b\d+\b/g, '#').toLowerCase();
    return text && `${Math.round(y * 60)}:${Math.round(x * 16)}:${text}`;
  };
  for (const [page, lines] of Object.entries(pages)) {
    for (const line of lines) {
      const key = signature(line);
      if (!key) continue;
      const seen = appearances.get(key) ?? new Set<number>();
      seen.add(Number(page));
      appearances.set(key, seen);
    }
  }
  return Object.fromEntries(Object.entries(pages).map(([page, lines]) =>
    [page, lines.filter(l => (appearances.get(signature(l))?.size ?? 0) < 2)]));
}

function buildDocLayoutPrior(
  linesByPage: LinesByPage,
  suppliedRefRange?: RefRange | null,
): DocLayoutPrior {
  const pageNums = Object.keys(linesByPage)
    .map(Number)
    .sort((a, b) => a - b);

  let nonEmpty = 0;
  let twoColPages = 0;
  for (const p of pageNums) {
    const lines = linesByPage[p] ?? [];
    if (lines.length < 4) continue;
    nonEmpty += 1;
    if (isTwoColumnPage(lines)) twoColPages += 1;
  }

  const isTwoCol = nonEmpty > 0 && twoColPages >= Math.max(1, Math.ceil(nonEmpty * 0.4));
  const refRange =
    suppliedRefRange !== undefined
      ? suppliedRefRange
      : parseReferences(linesByPage).refRange ?? null;
  const unheadedRefRange = refRange ? null : detectUnheadedRefRange(linesByPage);
  const effectiveRef = refRange ?? unheadedRefRange;

  const captionsByPage: Record<number, PageCaptionSpan[]> = {};
  for (const p of pageNums) {
    const lines = linesByPage[p] ?? [];
    const pageTwoCol = isTwoColumnBand(lines, isTwoCol);
    captionsByPage[p] = collectPageCaptions(lines, p, pageTwoCol, effectiveRef);
  }

  return {
    isTwoCol,
    docIsTwoCol: isTwoCol,
    sampledPages: nonEmpty,
    twoColPages,
    linesByPage,
    refRange,
    unheadedRefRange,
    captionsByPage,
  };
}

/** 供 parsePaper 直接注入已提取的文本行，避免重复调用 getTextContent。 */
export function seedDocLayoutPrior(
  doc: PDFDocumentProxy,
  linesByPage: LinesByPage,
  refRange?: RefRange | null,
): DocLayoutPrior {
  const prior = buildDocLayoutPrior(linesByPage, refRange);
  priorCache.set(doc, Promise.resolve(prior));
  return prior;
}

/**
 * 极速文档先验（WeakMap 缓存）：在 parsePaper 结束前即可独立提供
 * linesByPage / refRange / docIsTwoCol / captionsByPage，彻底消除第 1 页竞态。
 */
export async function ensureDocLayoutPrior(doc: PDFDocumentProxy): Promise<DocLayoutPrior> {
  const existing = priorCache.get(doc);
  if (existing) return existing;

  const task = (async (): Promise<DocLayoutPrior> => {
    const numPages = Math.max(0, doc?.numPages ?? 0);
    const linesByPage: LinesByPage = {};
    // 40 页以内全量扫描（实测 <20ms）；超长文档抽样前 8 页 + 后 16 页
    const pagesToScan: number[] = [];
    if (numPages <= 40) {
      for (let p = 1; p <= numPages; p += 1) pagesToScan.push(p);
    } else {
      const set = new Set<number>();
      for (let p = 1; p <= 8; p += 1) set.add(p);
      for (let p = Math.max(9, numPages - 15); p <= numPages; p += 1) set.add(p);
      pagesToScan.push(...Array.from(set).sort((a, b) => a - b));
    }

    await Promise.all(
      pagesToScan.map(async (p) => {
        try {
          const page = await doc.getPage(p);
          if (typeof page?.getTextContent === 'function') {
            linesByPage[p] = await extractPageLines(page, p);
          } else {
            linesByPage[p] = [];
          }
        } catch {
          linesByPage[p] = [];
        }
      }),
    );

    return buildDocLayoutPrior(suppressRunningMargins(linesByPage));
  })();

  priorCache.set(doc, task);
  return task;
}

// ---------------------------------------------------------------------------
// Operator-List Geometry Extraction
// ---------------------------------------------------------------------------

function isNearWhiteColor(args: unknown): boolean {
  if (!Array.isArray(args) || args.length === 0) return false;
  if (typeof args[0] === 'string') {
    const hex = args[0].trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(hex)) {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return r >= 245 && g >= 245 && b >= 245;
    }
    return false;
  }
  if (args.length === 1 && typeof args[0] === 'number') {
    return args[0] >= 0.96 || args[0] >= 245;
  }
  if (args.length >= 3 && args.every((v) => typeof v === 'number')) {
    const nums = args as number[];
    const scale = nums[0] <= 1 && nums[1] <= 1 && nums[2] <= 1 ? 255 : 1;
    return nums[0] * scale >= 245 && nums[1] * scale >= 245 && nums[2] * scale >= 245;
  }
  return false;
}

function transformBboxToNorm(
  bbox: [number, number, number, number],
  ctm: number[],
  viewportTransform: number[],
  viewportWidth: number,
  viewportHeight: number,
): NormalizedRect | null {
  const [minX, minY, maxX, maxY] = bbox;
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
  if (viewportWidth <= 0 || viewportHeight <= 0) return null;
  const m = pdfjsLib.Util.transform(viewportTransform, ctm);
  const corners: Array<[number, number]> = [
    [minX, minY],
    [maxX, minY],
    [minX, maxY],
    [maxX, maxY],
  ];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [cx, cy] of corners) {
    const vx = m[0] * cx + m[2] * cy + m[4];
    const vy = m[1] * cx + m[3] * cy + m[5];
    if (vx < x0) x0 = vx;
    if (vx > x1) x1 = vx;
    if (vy < y0) y0 = vy;
    if (vy > y1) y1 = vy;
  }
  const nx0 = Math.max(0, Math.min(1, x0 / viewportWidth));
  const ny0 = Math.max(0, Math.min(1, y0 / viewportHeight));
  const nx1 = Math.max(0, Math.min(1, x1 / viewportWidth));
  const ny1 = Math.max(0, Math.min(1, y1 / viewportHeight));
  return {
    x: nx0,
    y: ny0,
    width: Math.max(0, nx1 - nx0),
    height: Math.max(0, ny1 - ny0),
  };
}

function parseConstructPath(args: unknown): {
  bbox: [number, number, number, number];
  vertexWeight: number;
  isSimpleRect: boolean;
} | null {
  if (!Array.isArray(args)) return null;
  const subOps = Array.isArray(args[0]) ? args[0] : [];
  const coords = Array.isArray(args[1]) ? args[1] : [];
  const vertexWeight = Math.max(1, Math.round(coords.length / 4));
  const OPS = pdfjsLib.OPS;
  const isSimpleRect =
    subOps.length === 1 && OPS && subOps[0] === OPS.rectangle;

  if (
    Array.isArray(args[2]) &&
    args[2].length === 4 &&
    (args[2] as unknown[]).every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    return {
      bbox: args[2] as [number, number, number, number],
      vertexWeight,
      isSimpleRect,
    };
  }

  if (coords.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < coords.length; i += 2) {
    const x = coords[i];
    const y = coords[i + 1];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      continue;
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return null;
  return { bbox: [minX, minY, maxX, maxY], vertexWeight, isSimpleRect };
}

interface VectorPrimitive {
  rect: NormalizedRect;
  weight: number;
  isSimpleRect: boolean;
  isFillOnly: boolean;
}

interface ExtractedOps {
  rawImages: NormalizedRect[];
  hRules: NormalizedRect[];
  vRules: NormalizedRect[];
  mathBars: NormalizedRect[];
  vectors: VectorPrimitive[];
}

async function extractOperatorPrimitives(page: PDFPageProxy): Promise<ExtractedOps> {
  const empty: ExtractedOps = { rawImages: [], hRules: [], vRules: [], mathBars: [], vectors: [] };
  const OPS = pdfjsLib.OPS;
  if (!OPS || typeof page?.getOperatorList !== 'function' || typeof page?.getViewport !== 'function') {
    return empty;
  }

  const viewport = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();
  if (!ops?.fnArray?.length) return empty;

  interface GState {
    ctm: number[];
    fillWhite: boolean;
    strokeWhite: boolean;
    clipRect: NormalizedRect | null;
  }

  const stack: GState[] = [];
  let ctm: number[] = [1, 0, 0, 1, 0, 0];
  let fillWhite = false;
  let strokeWhite = false;
  let clipRect: NormalizedRect | null = null;
  let pending: ReturnType<typeof parseConstructPath> = null;

  const rawImages: NormalizedRect[] = [];
  const hRules: NormalizedRect[] = [];
  const vRules: NormalizedRect[] = [];
  const mathBars: NormalizedRect[] = [];
  const vectors: VectorPrimitive[] = [];

  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];

    if (fn === OPS.save) {
      stack.push({ ctm: ctm.slice(), fillWhite, strokeWhite, clipRect });
    } else if (fn === OPS.restore) {
      const prev = stack.pop();
      if (prev) {
        ctm = prev.ctm;
        fillWhite = prev.fillWhite;
        strokeWhite = prev.strokeWhite;
        clipRect = prev.clipRect;
      }
    } else if (fn === OPS.transform) {
      if (Array.isArray(args) && args.length === 6) {
        ctm = pdfjsLib.Util.transform(ctm, args);
      }
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ctm: ctm.slice(), fillWhite, strokeWhite, clipRect });
      if (Array.isArray(args?.[0]) && args[0].length === 6) {
        ctm = pdfjsLib.Util.transform(ctm, args[0]);
      }
    } else if (fn === OPS.paintFormXObjectEnd) {
      const prev = stack.pop();
      if (prev) {
        ctm = prev.ctm;
        fillWhite = prev.fillWhite;
        strokeWhite = prev.strokeWhite;
        clipRect = prev.clipRect;
      }
    } else if (fn === OPS.setFillRGBColor || fn === OPS.setFillGray) {
      fillWhite = isNearWhiteColor(args);
    } else if (fn === OPS.setStrokeRGBColor || fn === OPS.setStrokeGray) {
      strokeWhite = isNearWhiteColor(args);
    } else if (fn === OPS.setFillCMYKColor) {
      fillWhite = Array.isArray(args) && args.length === 4 && args.every((v) => typeof v === 'number' && v <= 0.02);
    } else if (fn === OPS.setStrokeCMYKColor) {
      strokeWhite = Array.isArray(args) && args.length === 4 && args.every((v) => typeof v === 'number' && v <= 0.02);
    } else if (fn === OPS.constructPath) {
      pending = parseConstructPath(args);
    } else if (fn === OPS.clip || fn === OPS.eoClip) {
      if (pending) {
        const cr = transformBboxToNorm(
          pending.bbox,
          ctm,
          viewport.transform,
          viewport.width,
          viewport.height,
        );
        if (cr && !(cr.width > 0.94 && cr.height > 0.94)) {
          clipRect = clipRect ? intersectRect(clipRect, cr) ?? cr : cr;
        }
      }
    } else if (fn === OPS.endPath) {
      pending = null;
    } else if (fn === OPS.shadingFill) {
      if (clipRect && clipRect.width >= 0.02 && clipRect.height >= 0.02) {
        vectors.push({ rect: clipRect, weight: 20, isSimpleRect: false, isFillOnly: true });
      }
    } else if (
      fn === OPS.stroke ||
      fn === OPS.closeStroke ||
      fn === OPS.fill ||
      fn === OPS.eoFill ||
      fn === OPS.fillStroke ||
      fn === OPS.eoFillStroke ||
      fn === OPS.closeFillStroke ||
      fn === OPS.closeEOFillStroke
    ) {
      if (pending) {
        const isStroke = fn === OPS.stroke || fn === OPS.closeStroke;
        const isFill = fn === OPS.fill || fn === OPS.eoFill;
        const visible = isStroke ? !strokeWhite : isFill ? !fillWhite : !fillWhite || !strokeWhite;
        if (visible) {
          const rawRect = transformBboxToNorm(
            pending.bbox,
            ctm,
            viewport.transform,
            viewport.width,
            viewport.height,
          );
          // 必须按当前 PDF 裁剪框（OPS.clip）截断，防止 matplotlib 对数柱状图（bottom=-46页）越界污染整页！
          const rect = rawRect && clipRect ? intersectRect(rawRect, clipRect) : rawRect;
          if (rect && (rect.width > 0.001 || rect.height > 0.001)) {
            if (!(rect.width > 0.92 && rect.height > 0.92)) {
              const isEdgeRule = rect.height <= 0.006 && (rect.y < 0.055 || rect.y > 0.935);
              if (!isEdgeRule) {
                if (rect.height <= 0.005 && rect.width >= 0.008 && rect.width < 0.06) {
                  mathBars.push(rect);
                } else if (rect.height <= 0.006 && rect.width >= 0.06) {
                  hRules.push(rect);
                } else if (rect.width <= 0.006 && rect.height >= 0.03) {
                  vRules.push(rect);
                } else {
                  vectors.push({
                    rect,
                    weight: pending.vertexWeight,
                    isSimpleRect: pending.isSimpleRect,
                    isFillOnly: isFill,
                  });
                }
              }
            }
          }
        }
        pending = null;
      }
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject ||
      fn === OPS.paintImageXObjectRepeat
    ) {
      // Tile-first：保留所有 >0.0015 的分片（如 LIGO 65 条频谱带与 Energy p5 地图瓦片）再聚类！
      const rawRect = transformBboxToNorm(
        [0, 0, 1, 1],
        ctm,
        viewport.transform,
        viewport.width,
        viewport.height,
      );
      const rect = rawRect && clipRect ? intersectRect(rawRect, clipRect) : rawRect;
      if (rect && rect.width > 0.0015 && rect.height > 0.0015 && !(rect.width > 0.94 && rect.height > 0.94)) {
        rawImages.push(rect);
      }
    }
  }

  return { rawImages, hRules, vRules, mathBars, vectors };
}

// ---------------------------------------------------------------------------
// Prose, Table, Graphic & Equation Helpers
// ---------------------------------------------------------------------------

function estimateColMargins(lines: TextLine[], isTwoCol: boolean): { left: number; right: number; colWidth: number } {
  const pickMargin = (subset: TextLine[], fallback: number) => {
    const body = subset.filter((l) => l.rect.width >= 0.18 && l.rect.y > 0.05 && l.rect.y < 0.94);
    if (!body.length) return fallback;
    const xs = body.map((l) => l.rect.x).sort((a, b) => a - b);
    return xs[Math.floor(xs.length * 0.25)];
  };
  if (!isTwoCol) {
    const left = pickMargin(lines, 0.11);
    const widths = lines.filter((l) => l.rect.width >= 0.35).map((l) => l.rect.width).sort((a, b) => a - b);
    const colWidth = widths[Math.floor(widths.length * 0.75)] ?? 0.72;
    return { left, right: left, colWidth };
  }
  const leftLines = lines.filter((l) => l.rect.x + l.rect.width <= 0.52);
  const rightLines = lines.filter((l) => l.rect.x >= 0.48);
  const left = pickMargin(leftLines, 0.08);
  const right = pickMargin(rightLines, 0.51);
  return { left, right, colWidth: 0.4 };
}

/** 识别真正的正文段落行（用于阻止图表扩张/合并跨过正文段落）。 */
function isGenuineBodyProseLine(
  line: TextLine,
  isTwoCol: boolean,
  margins: { left: number; right: number; colWidth: number },
  captionSet: Set<TextLine>,
): boolean {
  if (captionSet.has(line)) return false;
  if (line.rect.y < 0.055 || line.rect.y > 0.94) return false;
  const trimmed = line.text.trim();
  const nonSpace = trimmed.replace(/\s+/g, '');
  if (nonSpace.length < 20) return false;
  const letters = (nonSpace.match(/[A-Za-z\u4e00-\u9fa5]/g) || []).length;
  if (letters / nonSpace.length < 0.62) return false;
  const words = trimmed.split(/\s+/).filter((w) => /[A-Za-z\u4e00-\u9fa5]{2,}/.test(w));
  if (words.length < 4 && !/[\u4e00-\u9fa5]{8,}/.test(trimmed)) return false;

  const colLeft = isTwoCol && line.rect.x >= 0.48 ? margins.right : margins.left;
  const aligned = Math.abs(line.rect.x - colLeft) <= 0.032;
  if (!aligned) return false;
  return line.rect.width >= margins.colWidth * 0.52;
}

function hasProseBarrierBetween(
  a: NormalizedRect,
  b: NormalizedRect,
  proseLines: TextLine[],
  captions: PageCaptionSpan[],
): boolean {
  const top = Math.min(a.y + a.height, b.y + b.height);
  const bottom = Math.max(a.y, b.y);
  if (bottom <= top + 0.008) return false;

  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const spanRect: NormalizedRect = { x: x0, y: top, width: Math.max(0.01, x1 - x0), height: bottom - top };

  for (const cap of captions) {
    const cy = cap.rect.y + cap.rect.height / 2;
    if (cy > top && cy < bottom && horizontalOverlap(cap.rect, spanRect) > 0.04) {
      return true;
    }
  }

  let proseCount = 0;
  for (const line of proseLines) {
    const cy = line.rect.y + line.rect.height / 2;
    if (cy > top && cy < bottom && horizontalOverlap(line.rect, spanRect) > 0.05) {
      proseCount += 1;
      if (proseCount >= 2) return true;
    }
  }
  return false;
}

/** 先合并相邻图像瓦片（gap <= 0.008 严格拼接频谱条，<= 0.016/0.022 拼接子图与色条），再按合并外包框过滤。 */
function clusterImageTiles(
  rawImages: NormalizedRect[],
  proseLines: TextLine[],
  captions: PageCaptionSpan[],
): Array<{ rect: NormalizedRect; imageCount: number }> {
  if (!rawImages.length) return [];
  const clusters = rawImages.map((r) => ({ rect: { ...r }, imageCount: 1 }));

  // Pass 1: 紧邻无缝瓦片（LIGO 65 条频谱带等 gap <= 0.008）
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        if (rectsOverlap(clusters[i].rect, clusters[j].rect, 0.008, 0.008)) {
          clusters[i].rect = unionRect(clusters[i].rect, clusters[j].rect);
          clusters[i].imageCount += clusters[j].imageCount;
          clusters.splice(j, 1);
          merged = true;
          j -= 1;
        }
      }
    }
  }

  // Pass 2: 同组多面板栅格地图与色条（如 Energy p5 6 块地图 + 2 条色标，不跨正文与图注）
  merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        if (
          rectsOverlap(clusters[i].rect, clusters[j].rect, 0.018, 0.024) &&
          !hasProseBarrierBetween(clusters[i].rect, clusters[j].rect, proseLines, captions)
        ) {
          clusters[i].rect = unionRect(clusters[i].rect, clusters[j].rect);
          clusters[i].imageCount += clusters[j].imageCount;
          clusters.splice(j, 1);
          merged = true;
          j -= 1;
        }
      }
    }
  }

  return clusters.filter((c) => c.rect.width >= 0.045 && c.rect.height >= 0.03);
}

/** 合并同行共线水平细线（如 topological-pk 逐单元格绘制的水平边框）。 */
function mergeColinearHRules(rawHRules: NormalizedRect[]): NormalizedRect[] {
  const rules = rawHRules.map((r) => ({ ...r }));
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < rules.length; i += 1) {
      for (let j = i + 1; j < rules.length; j += 1) {
        if (
          Math.abs(rules[i].y - rules[j].y) <= 0.003 &&
          rectsOverlap(rules[i], rules[j], 0.016, 0.003)
        ) {
          rules[i] = unionRect(rules[i], rules[j]);
          rules.splice(j, 1);
          merged = true;
          j -= 1;
        }
      }
    }
  }
  // 排除页底孤立短脚注分隔线（y > 0.78, width < 0.32 且附近无配对规则）
  return rules.filter((r, idx) => {
    if (r.y > 0.78 && r.width < 0.32) {
      const hasPartner = rules.some(
        (o, j) =>
          j !== idx &&
          Math.abs(o.y - r.y) <= 0.16 &&
          horizontalOverlap(o, r) >= Math.min(o.width, r.width) * 0.45,
      );
      if (!hasPartner) return false;
    }
    return true;
  });
}

function detectRuledTableZones(
  mergedHRules: NormalizedRect[],
  vectors: VectorPrimitive[],
  imageHulls: Array<{ rect: NormalizedRect; imageCount: number }>,
  captions: PageCaptionSpan[],
  proseLines: TextLine[],
  allLines: TextLine[],
  pageNumber: number,
  isTwoCol: boolean,
): { tableRects: NormalizedRect[]; consumedRuleIndices: Set<number> } {
  const tableRects: NormalizedRect[] = [];
  const consumedRuleIndices = new Set<number>();
  if (mergedHRules.length < 2) return { tableRects, consumedRuleIndices };

  const sorted = mergedHRules
    .map((rect, index) => ({ rect, index }))
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);

  const used = new Set<number>();
  for (let i = 0; i < sorted.length; i += 1) {
    if (used.has(i)) continue;
    const stack: typeof sorted = [sorted[i]];
    used.add(i);

    let lastY = sorted[i].rect.y;
    let stackX0 = sorted[i].rect.x;
    let stackX1 = sorted[i].rect.x + sorted[i].rect.width;

    for (let j = i + 1; j < sorted.length; j += 1) {
      if (used.has(j)) continue;
      const cand = sorted[j];
      const vGap = cand.rect.y - lastY;
      if (vGap > 0.28) break;

      const spanRect: NormalizedRect = {
        x: stackX0,
        y: lastY,
        width: stackX1 - stackX0,
        height: Math.max(0.001, vGap),
      };
      const xOverlap = horizontalOverlap(spanRect, cand.rect);
      const minW = Math.min(spanRect.width, cand.rect.width);
      if (xOverlap < minW * 0.45) continue;

      // 跨越 caption 或大片连续正文段落时拆开（确保 ResNet p6 Table 3/4/5 不互相吞并）
      const capBetween = captions.some((cap) => {
        const cy = cap.rect.y + cap.rect.height / 2;
        return cy > lastY + 0.004 && cy < cand.rect.y - 0.004 && horizontalOverlap(cap.rect, spanRect) > 0.05;
      });
      if (capBetween) break;

      const proseBetween = proseLines.filter((l) => {
        const cy = l.rect.y + l.rect.height / 2;
        return cy > lastY + 0.004 && cy < cand.rect.y - 0.004 && horizontalOverlap(l.rect, spanRect) > 0.05;
      });
      if (proseBetween.length >= 3) break;

      stack.push(cand);
      used.add(j);
      lastY = cand.rect.y;
      stackX0 = Math.min(stackX0, cand.rect.x);
      stackX1 = Math.max(stackX1, cand.rect.x + cand.rect.width);
    }

    if (stack.length < 2) continue;
    let hull = stack[0].rect;
    for (let k = 1; k < stack.length; k += 1) hull = unionRect(hull, stack[k].rect);
    if (hull.width < 0.18 || hull.height < 0.022) continue;

    // 若该规则框被栅格图覆盖或包含高密曲线矢量，则属于图表而非表格
    const hitsImage = imageHulls.some(
      (img) => overlapArea(img.rect, hull) / Math.max(1e-6, rectArea(hull)) > 0.18,
    );
    if (hitsImage) continue;

    const nonRectCurveWeight = vectors.reduce((acc, v) => {
      if (v.isSimpleRect && v.weight <= 4) return acc;
      if (overlapArea(v.rect, hull) / Math.max(1e-6, rectArea(v.rect)) > 0.4) {
        return acc + v.weight;
      }
      return acc;
    }, 0);

    const nearTableCaption = captions.some(
      (cap) =>
        cap.kind === 'table' &&
        horizontalOverlap(cap.rect, hull) > 0.04 &&
        ((cap.rect.y >= hull.y + hull.height - 0.008 && cap.rect.y - (hull.y + hull.height) <= 0.06) ||
          (hull.y >= cap.rect.y + cap.rect.height - 0.008 && hull.y - (cap.rect.y + cap.rect.height) <= 0.06)),
    );
    const nearFigureCaption = captions.some(
      (cap) =>
        cap.kind === 'figure' &&
        horizontalOverlap(cap.rect, hull) > 0.04 &&
        ((cap.rect.y >= hull.y + hull.height - 0.008 && cap.rect.y - (hull.y + hull.height) <= 0.10) ||
          (hull.y >= cap.rect.y + cap.rect.height - 0.008 && hull.y - (cap.rect.y + cap.rect.height) <= 0.10)),
    );

    // 排除 NeurIPS 第 1 页顶部标题上下双黑横线（避免将 "Attention Is All You Need" 误判为表格）
    if (pageNumber === 1 && !nearTableCaption && stack.length <= 2 && hull.y < 0.25) {
      const insideLines = allLines.filter((l) => {
        const cy = l.rect.y + l.rect.height / 2;
        return cy >= hull.y && cy <= hull.y + hull.height && horizontalOverlap(l.rect, hull) > 0.04;
      });
      const maxH = insideLines.reduce((m, l) => Math.max(m, l.rect.height), 0);
      if (insideLines.length <= 3 && maxH >= 0.017) continue;
    }

    // 排除贴近 Figure 标题的子图水平网格线（如 Energy p11 Panel a）
    if (nearFigureCaption && !nearTableCaption && (nonRectCurveWeight >= 12 || (!isTwoCol && hull.width < 0.34))) {
      continue;
    }
    if (!nearTableCaption && nonRectCurveWeight >= 36) continue;

    const padded = clampRect({
      x: hull.x - 0.004,
      y: hull.y - 0.004,
      width: hull.width + 0.008,
      height: hull.height + 0.008,
    });
    tableRects.push(padded);
    for (const item of stack) consumedRuleIndices.add(item.index);
  }

  return { tableRects, consumedRuleIndices };
}

/** 无边框表格检测：严格要求 >= 3 行 × >= 3 对齐短单元格列，绝不误伤双栏正文或分式展示公式。 */
function detectBorderlessTableZones(
  lines: TextLine[],
  isTwoCol: boolean,
  existingZones: NormalizedRect[],
  captionSet: Set<TextLine>,
  proseSet: Set<TextLine>,
  mathBars: NormalizedRect[],
  captions: PageCaptionSpan[],
): NormalizedRect[] {
  const candidates = lines.filter((l) => {
    if (captionSet.has(l) || proseSet.has(l)) return false;
    if (l.rect.y < 0.055 || l.rect.y > 0.94) return false;
    const area = Math.max(1e-6, rectArea(l.rect));
    if (existingZones.some((z) => overlapArea(l.rect, z) / area > 0.35)) return false;
    return true;
  });
  if (candidates.length < 9) return [];

  const sorted = [...candidates].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const rows: TextLine[][] = [];
  for (const line of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last[0].rect.y - line.rect.y) <= 0.007) {
      last.push(line);
    } else {
      rows.push([line]);
    }
  }

  const results: NormalizedRect[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].length < 2) {
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < rows.length) {
      const prevBottom = Math.max(...rows[j].map((l) => l.rect.y + l.rect.height));
      const nextTop = Math.min(...rows[j + 1].map((l) => l.rect.y));
      if (nextTop - prevBottom > 0.032) break;
      if (rows[j + 1].length < 2) {
        const nextRow = rows[j + 2];
        if (!nextRow || nextRow.length < 2) break;
      }
      j += 1;
    }

    const slice = rows.slice(i, j + 1);
    const threePlusRows = slice.filter((r) => r.length >= 3);
    const multiColRows = slice.filter((r) => r.length >= 2);
    const allCells = slice.flat();
    const sortedWidths = allCells.map((c) => c.rect.width).sort((a, b) => a - b);
    const medianCellW = sortedWidths[Math.floor(sortedWidths.length / 2)] ?? 1;
    const wideProseRatio =
      allCells.filter((c) => c.rect.width >= 0.34).length / Math.max(1, allCells.length);

    if (multiColRows.length >= 3 && medianCellW < 0.24 && wideProseRatio < 0.2) {
      // 聚类 X 列锚点并统计每列真实对齐行数（防止双栏段落缩进拼出虚假列）
      const anchors: Array<{ x: number; count: number }> = [];
      for (const row of multiColRows) {
        const rowHitAnchors = new Set<number>();
        for (const cell of row) {
          const hit = anchors.findIndex((a) => Math.abs(a.x - cell.rect.x) <= 0.024);
          if (hit >= 0) {
            if (!rowHitAnchors.has(hit)) {
              anchors[hit].count += 1;
              rowHitAnchors.add(hit);
            }
          } else {
            anchors.push({ x: cell.rect.x, count: 1 });
            rowHitAnchors.add(anchors.length - 1);
          }
        }
      }
      const strongCols = anchors.filter((a) => a.count >= 3).length;
      const hasThreePlusCols = threePlusRows.length >= 3 && strongCols >= 3;
      const halfColTable =
        isTwoCol &&
        strongCols >= 2 &&
        multiColRows.length >= 3 &&
        (allCells.every((c) => c.rect.x + c.rect.width <= 0.505) ||
          allCells.every((c) => c.rect.x >= 0.495)) &&
        allCells.every((c) => c.rect.width < 0.24);

      if (hasThreePlusCols || halfColTable) {
        let hull = allCells[0].rect;
        for (let k = 1; k < allCells.length; k += 1) hull = unionRect(hull, allCells[k].rect);

        const nearTableCaption = captions.some(
          (cap) =>
            cap.kind === 'table' &&
            horizontalOverlap(cap.rect, hull) > 0.04 &&
            ((cap.rect.y >= hull.y + hull.height - 0.01 &&
              cap.rect.y - (hull.y + hull.height) <= 0.07) ||
              (hull.y >= cap.rect.y + cap.rect.height - 0.01 &&
                hull.y - (cap.rect.y + cap.rect.height) <= 0.07)),
        );

        let rejectAsMathFormula = false;
        if (!nearTableCaption) {
          // Stacked display-equation fragments (numerator / fraction bar / denominator / exponents)
          // vertically overlap and collapse into < 3 distinct tabular rows.
          let distinctRows = 0;
          let bandBottom = -Infinity;
          for (const row of slice) {
            const rowTop = Math.min(...row.map((c) => c.rect.y));
            const rowBot = Math.max(...row.map((c) => c.rect.y + c.rect.height));
            if (distinctRows === 0 || rowTop >= bandBottom - 0.0015) {
              distinctRows += 1;
              bandBottom = rowBot;
            } else {
              bandBottom = Math.max(bandBottom, rowBot);
            }
          }
          const hasMathBarInside = mathBars.some((mb) => rectsOverlap(mb, hull, 0.006, 0.006));
          const hasMathCell = allCells.some(
            (c) =>
              c.hasMathFontOrPua ||
              lineLooksLikeMathExpression(c) ||
              /[\u2044π∑∫∏√∂∇≈≠≤≥≡∝]/.test(c.text),
          );
          if (distinctRows < 3 || (hasMathBarInside && hasMathCell && hull.height < 0.085)) {
            rejectAsMathFormula = true;
          }
        }

        if (!rejectAsMathFormula && hull.width >= 0.18 && hull.height >= 0.03) {
          results.push(
            clampRect({
              x: hull.x - 0.004,
              y: hull.y - 0.004,
              width: hull.width + 0.008,
              height: hull.height + 0.008,
            }),
          );
        }
      }
    }
    i = j + 1;
  }

  return results;
}

interface GraphicCluster {
  rect: NormalizedRect;
  kind: 'figure' | 'chart';
  imageCount: number;
  vertexWeight: number;
  primitiveCount: number;
  simpleRectOnly: boolean;
}

function clusterGraphics(
  imageHulls: Array<{ rect: NormalizedRect; imageCount: number }>,
  vectors: VectorPrimitive[],
  vRules: NormalizedRect[],
  remainingHRules: NormalizedRect[],
  tableRects: NormalizedRect[],
  proseLines: TextLine[],
  captions: PageCaptionSpan[],
): GraphicCluster[] {
  const clusters: GraphicCluster[] = [];

  for (const img of imageHulls) {
    clusters.push({
      rect: { ...img.rect },
      kind: 'figure',
      imageCount: img.imageCount,
      vertexWeight: 20,
      primitiveCount: 1,
      simpleRectOnly: false,
    });
  }

  const insideTable = (r: NormalizedRect) => {
    const a = Math.max(1e-6, rectArea(r));
    return tableRects.some((t) => overlapArea(r, t) / a > 0.55);
  };

  for (const v of vectors) {
    if (v.rect.width < 0.035 && v.rect.height < 0.006 && v.weight <= 2) continue;
    if (insideTable(v.rect)) continue;
    clusters.push({
      rect: { ...v.rect },
      kind: 'chart',
      imageCount: 0,
      vertexWeight: v.weight,
      primitiveCount: 1,
      simpleRectOnly: v.isSimpleRect && v.weight <= 2,
    });
  }

  for (const vr of vRules) {
    if (insideTable(vr)) continue;
    clusters.push({
      rect: { ...vr },
      kind: 'chart',
      imageCount: 0,
      vertexWeight: 2,
      primitiveCount: 1,
      simpleRectOnly: false,
    });
  }

  for (const hr of remainingHRules) {
    if (insideTable(hr)) continue;
    clusters.push({
      rect: { ...hr },
      kind: 'chart',
      imageCount: 0,
      vertexWeight: 2,
      primitiveCount: 1,
      simpleRectOnly: false,
    });
  }

  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < clusters.length; i += 1) {
      for (let j = i + 1; j < clusters.length; j += 1) {
        if (
          rectsOverlap(clusters[i].rect, clusters[j].rect, 0.028, 0.025) &&
          !hasProseBarrierBetween(clusters[i].rect, clusters[j].rect, proseLines, captions)
        ) {
          clusters[i].rect = unionRect(clusters[i].rect, clusters[j].rect);
          clusters[i].imageCount += clusters[j].imageCount;
          clusters[i].vertexWeight += clusters[j].vertexWeight;
          clusters[i].primitiveCount += clusters[j].primitiveCount;
          clusters[i].simpleRectOnly = clusters[i].simpleRectOnly && clusters[j].simpleRectOnly;
          if (clusters[i].imageCount > 0) clusters[i].kind = 'figure';
          clusters.splice(j, 1);
          merged = true;
          j -= 1;
        }
      }
    }
  }

  return clusters.filter((c) => {
    const area = rectArea(c.rect);
    if (c.imageCount >= 1 && c.rect.width >= 0.045 && c.rect.height >= 0.03) return true;
    if (c.vertexWeight >= 22 && c.rect.width >= 0.06 && c.rect.height >= 0.04 && area >= 0.004) {
      return true;
    }
    if (c.primitiveCount >= 8 && c.rect.width >= 0.08 && c.rect.height >= 0.045 && area >= 0.006) {
      return true;
    }
    return false;
  });
}

function carveOutCaptions(rect: NormalizedRect, captions: PageCaptionSpan[]): NormalizedRect | null {
  let top = rect.y;
  let bottom = rect.y + rect.height;
  for (const cap of captions) {
    if (horizontalOverlap(rect, cap.rect) < Math.min(rect.width, cap.rect.width) * 0.25) continue;
    if (overlapArea(rect, cap.rect) <= 0) continue;
    const zoneMid = (top + bottom) / 2;
    const capMid = cap.rect.y + cap.rect.height / 2;
    if (zoneMid <= capMid) {
      bottom = Math.min(bottom, cap.rect.y - 0.0006);
    } else {
      top = Math.max(top, cap.rect.y + cap.rect.height + 0.0006);
    }
  }
  if (bottom - top < 0.015) return null;
  return clampRect({ x: rect.x, y: top, width: rect.width, height: bottom - top });
}

const MATH_KEYWORDS_RE =
  /^(?:softmax|max|min|arg|argmax|argmin|log|ln|exp|sin|cos|tan|tanh|ReLU|GELU|Concat|Attention|MultiHead|FFN|head|where|for|with|and|or|if|else|otherwise|such|that|lrate|step|warmup|num|steps|cash|total|energy|retail|ann|sys|OpEx|TCOS|ATCOS|AREP|REP|const|var|std|mean|lim|sup|inf|det|tr|diag|sign|mod)$/i;

const TRAILING_PROSE_CLAUSE_RE =
  /(?:,\s*(?:where|with|which|while|when|and|or|for|in|as|since|because|corresponding|radiated|obtained|given|defined)\s+\S|\b(?:is|are|was|were)\s+(?:the|a|an)\b)/i;

const BARE_SIGNED_NUMBER_RE = /^[−\-+]?\d+(?:\.\d+)?%?$/;

function lineHasTrailingProseClause(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (TRAILING_PROSE_CLAUSE_RE.test(t)) return true;

  const commaIdx = t.indexOf(',');
  if (commaIdx >= 0) {
    const tail = t.slice(commaIdx + 1);
    const tailWords = tail.match(/[A-Za-z][A-Za-z'-]*/g) ?? [];
    let proseCount = 0;
    for (const w of tailWords) {
      if (w.length >= 2 && (!MATH_KEYWORDS_RE.test(w) || /^(?:where|with|and|or|for|if|that)$/i.test(w))) {
        proseCount += 1;
      }
    }
    if (proseCount >= 4) return true;
  }

  // Trailing run of >= 4 plain English prose words at the end of an inline math-in-prose line
  const runMatches = t.match(/\b[a-z]{2,}(?:\s+[a-z]{2,}){3,}\b/g);
  if (runMatches) {
    for (const run of runMatches) {
      const nonMathWords = run
        .trim()
        .split(/\s+/)
        .filter((w) => !MATH_KEYWORDS_RE.test(w));
      if (nonMathWords.length >= 4) return true;
    }
  }

  return false;
}

function lineLooksLikeMathExpression(line: TextLine): boolean {
  const t = line.text.trim();
  if (!t || t.length > 220) return false;
  const nonSpace = t.replace(/\s+/g, '');
  if (nonSpace.length < 2) return false;
  const mathOps = (t.match(/[=<>≤≥≈≠±×÷∑∫∏√∂∇∞∈∀∃→←↔≡∝·−^_{}|]/g) || []).length;
  const hasEq = /[=≤≥≈≡∝]/.test(t);
  const proseWords = t
    .split(/[^A-Za-z]+/)
    .filter((w) => w.length >= 4 && !MATH_KEYWORDS_RE.test(w));

  if (hasEq && proseWords.length <= 4) return true;
  if (line.hasMathFontOrPua && proseWords.length <= 4 && (mathOps >= 1 || nonSpace.length <= 28)) {
    return true;
  }
  if (mathOps >= 2 && mathOps / nonSpace.length >= 0.1 && proseWords.length <= 4) return true;
  return false;
}

// Follow contiguous display-math rows beyond the equation number's baseline.
export function equationExtent(anchor: NormalizedRect, lines: TextLine[], band: [number, number]): NormalizedRect {
  let hull = { ...anchor };
  const candidates = lines.filter(line => line.rect.x >= band[0] && line.rect.x + line.rect.width <= band[1] &&
    (lineLooksLikeMathExpression(line) || /^[⎧⎨⎩⎫⎬⎭{}]+$/.test(line.text.trim())) &&
    !lineHasTrailingProseClause(line.text));
  // Walking outwards from the anchor also handles labels centred on a cases block.
  for (const line of candidates.sort((a,b) => Math.abs(a.rect.y-anchor.y) - Math.abs(b.rect.y-anchor.y))) {
    const gap = Math.max(line.rect.y - (hull.y + hull.height), hull.y - (line.rect.y + line.rect.height));
    if (gap > Math.max(0.009, line.rect.height * 0.9)) continue;
    if (gap > 0 && horizontalOverlap(hull, line.rect) <= 0) continue;
    hull = unionRect(hull, line.rect);
  }
  return hull;
}

function detectEquationZones(
  lines: TextLine[],
  isTwoCol: boolean,
  margins: { left: number; right: number; colWidth: number },
  mathBars: NormalizedRect[],
  skipZones: NormalizedRect[],
  captionSet: Set<TextLine>,
  proseSet: Set<TextLine>,
): NormalizedRect[] {
  const eqRects: NormalizedRect[] = [];
  const used = new Set<TextLine>();

  const insideSkip = (l: TextLine) => {
    const a = Math.max(1e-6, rectArea(l.rect));
    return skipZones.some((z) => overlapArea(l.rect, z) / a > 0.35);
  };

  const gutters = columnGutters(lines);
  const colBandForLine = (l: TextLine): [number, number] => {
    if (gutters.length === 2) return captionGutterBand(l.rect, gutters);
    if (!isTwoCol) return [0.04, 0.96];
    const cx = l.rect.x + l.rect.width / 2;
    return cx < 0.5 ? [0.02, 0.495] : [0.505, 0.98];
  };

  const colLeftForLine = (l: TextLine): number =>
    gutters.length === 2 ? colBandForLine(l)[0] : isTwoCol && l.rect.x >= 0.48 ? margins.right : margins.left;

  // 1) 右对齐编号公式 "(1)" / "(7)" / "（3）"
  const eqNumRe = /^[(（](\d{1,3}[a-z]?)[)）]$/;
  const trailingEqNumRe = /\s+[(（](\d{1,3}[a-z]?)[)）]$/;

  for (const line of lines) {
    if (captionSet.has(line) || insideSkip(line)) continue;
    const trimmed = line.text.trim();
    const isStandaloneNum = eqNumRe.test(trimmed);
    const hasTrailingNum = !isStandaloneNum && trailingEqNumRe.test(trimmed) && lineLooksLikeMathExpression(line);
    if (!isStandaloneNum && !hasTrailingNum) continue;

    const [bandL, bandR] = colBandForLine(line);
    if (isStandaloneNum) {
      const cx = line.rect.x + line.rect.width / 2;
      if (cx < bandL + (bandR - bandL) * 0.68) continue;
    }

    const anchorCy = line.rect.y + line.rect.height / 2;
    const group: TextLine[] = [line];

    // 吸收同 Y 带（±0.026）内所有缩进公式行/上下标/分母（如 Energy p17 Eq 7 的 "8760 h"）
    for (const other of lines) {
      if (other === line || captionSet.has(other) || proseSet.has(other) || insideSkip(other)) continue;
      if (other.rect.x + other.rect.width < bandL || other.rect.x > bandR) continue;
      const otherCy = other.rect.y + other.rect.height / 2;
      if (Math.abs(otherCy - anchorCy) > 0.028) continue;
      const colLeft = colLeftForLine(other);
      const indented = other.rect.x - colLeft >= 0.02;
      const shortMathFragment =
        other.rect.width < margins.colWidth * 0.65 &&
        (other.hasMathFontOrPua ||
          lineLooksLikeMathExpression(other) ||
          (indented && other.rect.width < 0.14));
      if (indented || shortMathFragment) {
        group.push(other);
      }
    }

    // 检查是否真正包含数学内容（避免把孤立的列表项 "(1)" 误判为公式）
    const hasMathBody =
      hasTrailingNum ||
      group.length >= 4 ||
      group.some(
        (g) =>
          g !== line &&
          (lineLooksLikeMathExpression(g) ||
            g.hasMathFontOrPua ||
            /^[=+\-×÷∑∫∏≤≥≈≠]$/.test(g.text.trim()) ||
            mathBars.some((mb) => rectsOverlap(mb, g.rect, 0.015, 0.018))),
      );
    if (!hasMathBody) continue;

    let hull = group.reduce((rect, member) => unionRect(rect, member.rect), line.rect);
    hull = equationExtent(hull, lines.filter(l => !captionSet.has(l) && !proseSet.has(l) && !insideSkip(l)), [bandL, bandR]);
    for (const mb of mathBars) {
      if (rectsOverlap(mb, hull, 0.015, 0.018)) hull = unionRect(hull, mb);
    }
    group.forEach((g) => used.add(g));
    eqRects.push(
      clampRect({
        x: hull.x - 0.004,
        y: hull.y - 0.004,
        width: hull.width + 0.008,
        height: hull.height + 0.008,
      }),
    );
  }

  // 2) 未编号的居中/缩进独立展示公式（如 Attention p5 MultiHead、p7 lrate）
  const overlapsBodyProse = (candidate: TextLine): boolean => {
    for (const p of proseSet) {
      if (p === candidate) continue;
      if (p.rect.width < 0.25) continue;
      if (rectsOverlap(candidate.rect, p.rect, 0.002, 0.002)) return true;
    }
    return false;
  };

  const ordered = [...lines].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  for (let i = 0; i < ordered.length; i += 1) {
    const line = ordered[i];
    if (used.has(line) || captionSet.has(line) || proseSet.has(line) || insideSkip(line)) continue;
    if (line.rect.y < 0.06 || line.rect.y > 0.94) continue;
    if (!lineLooksLikeMathExpression(line)) continue;
    if (lineHasTrailingProseClause(line.text)) continue;
    if (overlapsBodyProse(line)) continue;

    const [bandL, bandR] = colBandForLine(line);
    const colLeft = colLeftForLine(line);
    const bandCenter = (bandL + bandR) / 2;
    const lineCenter = line.rect.x + line.rect.width / 2;

    const hasSameRowLeftSibling = lines.some(
      (other) =>
        other !== line &&
        other.rect.x >= bandL - 0.01 &&
        other.rect.x + other.rect.width <= line.rect.x + 0.015 &&
        other.rect.x < line.rect.x - 0.015 &&
        Math.abs(other.rect.y - line.rect.y) <= 0.006 &&
        other.rect.width >= 0.06,
    );
    const isIndented = !hasSameRowLeftSibling && line.rect.x - colLeft >= 0.028;
    const isCentered =
      !hasSameRowLeftSibling &&
      line.rect.x - colLeft >= 0.018 &&
      Math.abs(lineCenter - bandCenter) <= 0.14 &&
      line.rect.width < (bandR - bandL) * 0.78 &&
      !/\b[a-z]{4,}\s+to\b.*[.]$/.test(line.text.trim());
    const hasMathBar = !hasSameRowLeftSibling && mathBars.some((mb) => rectsOverlap(mb, line.rect, 0.015, 0.018));

    if (BARE_SIGNED_NUMBER_RE.test(line.text.trim()) && !hasMathBar) continue;
    if (!isIndented && !isCentered && !hasMathBar) continue;

    const group: TextLine[] = [line];
    used.add(line);

    // 合并紧邻的多行展示公式（严格限制在同一栏带内，避免双栏跨栏合并）
    let bottom = line.rect.y + line.rect.height;
    for (let j = i + 1; j < ordered.length; j += 1) {
      const next = ordered[j];
      if (next.rect.y - bottom > 0.018) break;
      if (next.rect.x + next.rect.width < bandL || next.rect.x > bandR) continue;
      if (
        used.has(next) ||
        captionSet.has(next) ||
        proseSet.has(next) ||
        insideSkip(next) ||
        lineHasTrailingProseClause(next.text) ||
        overlapsBodyProse(next)
      ) {
        break;
      }
      const nextIndented = next.rect.x - colLeft >= 0.025;
      const nextNearBar = mathBars.some((mb) => rectsOverlap(mb, next.rect, 0.015, 0.018));
      if ((nextIndented || nextNearBar) && (lineLooksLikeMathExpression(next) || next.rect.width < 0.12)) {
        group.push(next);
        used.add(next);
        bottom = Math.max(bottom, next.rect.y + next.rect.height);
      } else {
        break;
      }
    }

    let hull = group[0].rect;
    for (let k = 1; k < group.length; k += 1) hull = unionRect(hull, group[k].rect);
    for (const mb of mathBars) {
      if (rectsOverlap(mb, hull, 0.015, 0.018)) hull = unionRect(hull, mb);
    }
    // Absorb indented superscript / tall-bracket top fragments sitting right above the formula hull
    for (let j = i - 1; j >= 0; j -= 1) {
      const prev = ordered[j];
      if (hull.y - (prev.rect.y + prev.rect.height) > 0.014) break;
      if (used.has(prev) || captionSet.has(prev) || proseSet.has(prev) || insideSkip(prev)) continue;
      if (prev.rect.x + prev.rect.width < bandL || prev.rect.x > bandR) continue;
      if (
        prev.rect.x - colLeft >= 0.025 &&
        prev.rect.width < 0.06 &&
        prev.rect.x >= hull.x - 0.02 &&
        prev.rect.x + prev.rect.width <= hull.x + hull.width + 0.02
      ) {
        used.add(prev);
        hull = unionRect(hull, prev.rect);
      }
    }
    eqRects.push(
      clampRect({
        x: hull.x - 0.004,
        y: hull.y - 0.004,
        width: hull.width + 0.008,
        height: hull.height + 0.008,
      }),
    );
  }

  return eqRects;
}

/**
 * 检测单页的完整保护区（图表、插图、表格、公式、算法、页眉页脚与图注），
 * 返回 <3ms/页的 WeakMap 缓存结果与 Dark/Sepia 真彩 figureRects。
 */
export async function detectPageLayoutZones(
  page: PDFPageProxy,
  lines: TextLine[],
  opts?: DetectPageLayoutZonesOptions,
): Promise<PageLayoutZones> {
  const pageNumber = page?.pageNumber ?? lines[0]?.pageNumber ?? 1;
  const assetList: PaperAsset[] = [
    ...(opts?.assets ?? []),
    ...(opts?.assetsMap ? Object.values(opts.assetsMap) : []),
  ].filter((a) => a.pageNumber === pageNumber);

  const cached = pageZoneCache.get(page);
  if (cached?.lines === lines && cached.options?.assets === opts?.assets &&
      cached.options?.assetsMap === opts?.assetsMap && cached.options?.captions === opts?.captions &&
      cached.options?.docIsTwoCol === opts?.docIsTwoCol && cached.options?.refRange === opts?.refRange) {
    return cached.result;
  }

  const isTwoCol = isTwoColumnBand(lines, opts?.docIsTwoCol);
  const captions = opts?.captions ?? collectPageCaptions(lines, pageNumber, isTwoCol, opts?.refRange);
  const captionSet = new Set<TextLine>(captions.flatMap((c) => c.lines));
  const margins = estimateColMargins(lines, isTwoCol);
  const proseLines = lines.filter((l) => isGenuineBodyProseLine(l, isTwoCol, margins, captionSet));
  const proseSet = new Set<TextLine>(proseLines);

  // 1) 解析 PDF Operator List 原语
  const ops = await extractOperatorPrimitives(page);

  // 2) Tile-first 栅格聚类 + 水平规则合并 + 表格区检测
  const imageHulls = clusterImageTiles(ops.rawImages, proseLines, captions);
  const mergedHRules = mergeColinearHRules(ops.hRules);
  const { tableRects, consumedRuleIndices } = detectRuledTableZones(
    mergedHRules,
    ops.vectors,
    imageHulls,
    captions,
    proseLines,
    lines,
    pageNumber,
    isTwoCol,
  );
  const remainingHRules = mergedHRules.filter((_, idx) => !consumedRuleIndices.has(idx));

  // 3) 顶点加权矢量图表聚类
  const graphicClusters = clusterGraphics(
    imageHulls,
    ops.vectors,
    ops.vRules,
    remainingHRules,
    tableRects,
    proseLines,
    captions,
  );

  // 区分紧邻 Table caption 的纯矩形底纹表（如 topological-pk 无边线着色表）
  const figureZones: Array<{ kind: 'figure' | 'chart'; rect: NormalizedRect; sourceKey?: string }> = [];
  for (const g of graphicClusters) {
    const isShadedTable =
      g.imageCount === 0 &&
      g.simpleRectOnly &&
      captions.some(
        (cap) =>
          cap.kind === 'table' &&
          horizontalOverlap(cap.rect, g.rect) > 0.05 &&
          (Math.abs(cap.rect.y - (g.rect.y + g.rect.height)) <= 0.06 ||
            Math.abs(g.rect.y - (cap.rect.y + cap.rect.height)) <= 0.06),
      );
    if (isShadedTable) {
      tableRects.push(g.rect);
    } else {
      figureZones.push({ kind: g.kind, rect: g.rect });
    }
  }

  // 预计算页眉页脚与章节标题行，防止 figureRects 向上越过运行页眉或 Roman 章节标题（如 LIGO p2/p4）
  const headerFooterLines = lines.filter((line) => {
    if (captionSet.has(line)) return false;
    const trimmed = line.text.trim();
    if (!trimmed) return false;
    return (
      (line.rect.y < 0.048 || line.rect.y + line.rect.height > 0.955) &&
      (trimmed.length < 72 || /^\d{1,4}$/.test(trimmed))
    );
  });
  const headerFooterSet = new Set<TextLine>(headerFooterLines);
  const topHeaderLines = headerFooterLines.filter((l) => l.rect.y < 0.052 && l.rect.y + l.rect.height < 0.068);
  const topHeaderStopY = topHeaderLines.length
    ? Math.max(0.048, Math.max(...topHeaderLines.map((l) => l.rect.y + l.rect.height)) + 0.004)
    : 0.04;

  const QUANTITY_UNIT_CALLOUT_RE =
    /^\d+(?:\.\d+)?\s*(?:%|°[CF]|GW|MW|kW|TW|kWh|MWh|GWh|Hz|kHz|MHz|GHz|ms|μs|us|ns|nm|μm|mm|cm|km|kg|mg|Pa|kPa|MPa|GPa|eV|keV|MeV|GeV|TeV|mol|mM|μM|nM|mL|μL|USD|EUR|GBP)\b/;
  const headingBarrierLines = lines.filter((line) => {
    if (captionSet.has(line) || headerFooterSet.has(line)) return false;
    const trimmed = line.text.trim();
    if (!trimmed || trimmed.length > 90) return false;
    // Never treat chart quantity callouts ("38.9 GW announced", "120 MHz band") as section heading barriers.
    if (QUANTITY_UNIT_CALLOUT_RE.test(trimmed)) return false;
    const leadingNum = /^(\d{2,})\.\d+\s+/.exec(trimmed);
    if (leadingNum && Number(leadingNum[1]) > 20) return false;
    return (
      parseStructureHeading(trimmed) !== null ||
      /^(?:XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)\.\s+[A-Z]{2,}/.test(trimmed)
    );
  });
  const headingBarrierSet = new Set<TextLine>(headingBarrierLines);
  const rawGraphicTopByIdx = new Map<number, number>();
  figureZones.forEach((fz, idx) => rawGraphicTopByIdx.set(idx, fz.rect.y));

  // 4) 融合来自 assetExtractor 的已知资产（同样遵守半页分栏守卫与正文/页眉/标题上界守卫）
  const extraProtected: ProtectedZone[] = [];
  for (const asset of assetList) {
    let rect = clampRect(asset.cropRect);
    if (topHeaderLines.length > 0 && rect.y < topHeaderStopY) {
      const bottom = rect.y + rect.height;
      rect = clampRect({ ...rect, y: topHeaderStopY, height: Math.max(0.015, bottom - topHeaderStopY) });
    }
    // 半页守卫：防止跨栏误裁吞掉正文
    if (asset.kind === 'figure' || asset.kind === 'table') {
      const cap = captions.find((c) => c.key === asset.key);
      if (cap) {
        const [bL, bR] = cap.columnBand;
        if (bR <= 0.5 && rect.x + rect.width > 0.505) {
          rect = clampRect({ ...rect, width: Math.max(0.02, bR - rect.x) });
        } else if (bL >= 0.5 && rect.x < 0.495) {
          const right = rect.x + rect.width;
          rect = clampRect({ ...rect, x: bL, width: Math.max(0.02, right - bL) });
        }
      }
    }

    if (asset.kind === 'figure') {
      const existingIdx = figureZones.findIndex((f) => rectsOverlap(f.rect, rect, 0.015, 0.015));
      if (existingIdx >= 0) {
        const existing = figureZones[existingIdx];
        const rawTop = rawGraphicTopByIdx.get(existingIdx) ?? existing.rect.y;
        // 若 asset.cropRect 向上越过原始图形簇上方的正文/章节标题，夹紧回正文/标题下方
        const barrierBelow = [...proseLines, ...headingBarrierLines]
          .filter(
            (l) =>
              horizontalOverlap(l.rect, rect) > Math.min(l.rect.width, rect.width) * 0.25 &&
              l.rect.y + l.rect.height <= rawTop + 0.02 &&
              l.rect.y + l.rect.height > rect.y,
          )
          .map((l) => l.rect.y + l.rect.height);
        if (barrierBelow.length > 0) {
          const clampTop = Math.max(...barrierBelow) + 0.002;
          const bottom = rect.y + rect.height;
          if (bottom - clampTop >= 0.02) {
            rect = clampRect({ ...rect, y: clampTop, height: bottom - clampTop });
          }
        }
        existing.rect = unionRect(existing.rect, rect);
        existing.sourceKey ??= asset.key;
      } else {
        figureZones.push({ kind: 'figure', rect, sourceKey: asset.key });
      }
    } else if (asset.kind === 'table') {
      const existingIdx = tableRects.findIndex((t) => rectsOverlap(t, rect, 0.015, 0.015));
      if (existingIdx >= 0) {
        tableRects[existingIdx] = unionRect(tableRects[existingIdx], rect);
      } else {
        tableRects.push(rect);
      }
    } else if (asset.kind === 'algorithm') {
      extraProtected.push({ kind: 'algorithm', rect, sourceKey: asset.key });
    }
  }

  // 5) Caption-Bounded Callout Hulls + Half-Column Guard：
  // 将图表周边悬空标签/图例/地图标注吸收进图表外包框，并把 caption 本身扣除
  const linkedFigures = new Set<number>();
  for (const cap of captions) {
    const [bandL, bandR] = cap.columnBand;
    const bandWidth = bandR - bandL;
    const inBand = (r: NormalizedRect) =>
      r.x + r.width >= bandL - 0.01 && r.x <= bandR + 0.01 && horizontalOverlap(r, { x: bandL, y: 0, width: bandWidth, height: 1 }) > Math.min(r.width, bandWidth) * 0.3;

    if (cap.kind === 'figure') {
      // 查找位于 caption 上方（优先）或下方且未隔着正文/其他图注的图形簇
      const aboveMatches: number[] = [];
      const belowMatches: number[] = [];
      figureZones.forEach((fz, idx) => {
        if (!inBand(fz.rect)) return;
        const centerY = fz.rect.y + fz.rect.height / 2;
        if (centerY <= cap.rect.y + 0.01 && !hasProseBarrierBetween(fz.rect, cap.rect, proseLines, captions.filter((c) => c !== cap))) {
          if (cap.rect.y - (fz.rect.y + fz.rect.height) <= 0.14) aboveMatches.push(idx);
        } else if (centerY >= cap.rect.y + cap.rect.height - 0.01 && !hasProseBarrierBetween(cap.rect, fz.rect, proseLines, captions.filter((c) => c !== cap))) {
          if (fz.rect.y - (cap.rect.y + cap.rect.height) <= 0.14) belowMatches.push(idx);
        }
      });

      const matches = aboveMatches.length ? aboveMatches : belowMatches;
      if (!matches.length) continue;
      const isAbove = aboveMatches.length > 0;

      // 合并归属同一 caption 的多面板图形簇（如 Attention Fig 2 左右图、ResNet Fig 6 三联图）
      let hull = figureZones[matches[0]].rect;
      let kind: 'figure' | 'chart' = figureZones[matches[0]].kind;
      for (let k = 1; k < matches.length; k += 1) {
        hull = unionRect(hull, figureZones[matches[k]].rect);
        if (figureZones[matches[k]].kind === 'figure') kind = 'figure';
      }

      // 在 [proseBound, capTop]（或 [capBottom, proseBound]）范围内吸收浮动图内标注/图例
      const bandProse = proseLines.filter(
        (l) => inBand(l.rect) && !figureZones.some((f) => overlapArea(l.rect, f.rect) / Math.max(1e-6, rectArea(l.rect)) > 0.3),
      );
      const otherCaps = captions.filter((c) => c !== cap && inBand(c.rect));
      const bandTables = tableRects.filter((t) => inBand(t));

      let regionTop: number;
      let regionBottom: number;
      if (isAbove) {
        const rawTop = Math.min(
          hull.y,
          ...matches.map((idx) => rawGraphicTopByIdx.get(idx) ?? figureZones[idx].rect.y),
        );
        const topRef = Math.max(hull.y, rawTop);
        const edgeProseAbove = [...proseLines, ...headingBarrierLines].filter(
          (l) =>
            inBand(l.rect) &&
            l.rect.y + l.rect.height <= cap.rect.y &&
            l.rect.y <= topRef + 0.035 &&
            l.rect.y + l.rect.height <= topRef + 0.045,
        );
        const stopY = Math.max(
          topHeaderStopY,
          ...bandProse
            .filter((l) => l.rect.y + l.rect.height <= cap.rect.y && l.rect.y + l.rect.height <= topRef + 0.035)
            .map((l) => l.rect.y + l.rect.height),
          ...edgeProseAbove.map((l) => l.rect.y + l.rect.height),
          ...otherCaps.filter((c) => c.rect.y + c.rect.height <= cap.rect.y).map((c) => c.rect.y + c.rect.height),
          ...bandTables.filter((t) => t.y + t.height <= hull.y + 0.01).map((t) => t.y + t.height),
        );
        // 若 hull 顶部有正文行/章节标题/页眉紧贴，不可越过其向上扩张
        if (stopY > hull.y) {
          hull = { ...hull, y: stopY + 0.002, height: Math.max(0.02, hull.y + hull.height - (stopY + 0.002)) };
        }
        regionTop = Math.max(stopY + 0.002, hull.y - 0.055);
        regionBottom = cap.rect.y - 0.002;
      } else {
        const stopY = Math.min(
          0.95,
          ...bandProse.filter((l) => l.rect.y >= hull.y + hull.height - 0.01).map((l) => l.rect.y),
          ...otherCaps.filter((c) => c.rect.y >= cap.rect.y + cap.rect.height).map((c) => c.rect.y),
          ...bandTables.filter((t) => t.y >= hull.y + hull.height - 0.01).map((t) => t.y),
        );
        regionTop = cap.rect.y + cap.rect.height + 0.002;
        regionBottom = Math.min(stopY, hull.y + hull.height + 0.055);
      }

      for (const line of lines) {
        if (captionSet.has(line) || proseSet.has(line) || headerFooterSet.has(line) || headingBarrierSet.has(line)) {
          continue;
        }
        if (line.rect.y < 0.052) continue;
        if (!inBand(line.rect)) continue;
        if (line.rect.x < bandL - 0.01 || line.rect.x + line.rect.width > bandR + 0.01) continue;
        const cy = line.rect.y + line.rect.height / 2;
        if (cy >= regionTop && cy <= regionBottom) {
          hull = unionRect(hull, line.rect);
        }
      }

      // 2nd tight pass: absorb immediate panel letters (a, b, (a)) & short chart titles sitting
      // just above newly absorbed chart labels (e.g. Energy Fig. 1 "a", "b", "38.9 GW announced")
      if (isAbove) {
        const panelStopY = Math.max(
          topHeaderStopY,
          ...bandProse
            .filter((l) => l.rect.y + l.rect.height <= hull.y + 0.005)
            .map((l) => l.rect.y + l.rect.height),
          ...headingBarrierLines
            .filter((l) => inBand(l.rect) && l.rect.y + l.rect.height <= hull.y + 0.005)
            .map((l) => l.rect.y + l.rect.height),
          ...otherCaps
            .filter((c) => c.rect.y + c.rect.height <= hull.y + 0.005)
            .map((c) => c.rect.y + c.rect.height),
          ...bandTables
            .filter((t) => t.y + t.height <= hull.y + 0.005)
            .map((t) => t.y + t.height),
        );
        const panelTopFloor = Math.max(panelStopY + 0.002, 0.052, hull.y - 0.026);
        for (const line of lines) {
          if (captionSet.has(line) || proseSet.has(line) || headerFooterSet.has(line) || headingBarrierSet.has(line)) {
            continue;
          }
          if (line.rect.y < panelTopFloor || line.rect.y >= hull.y) continue;
          if (!inBand(line.rect)) continue;
          if (line.rect.x < hull.x - 0.02 || line.rect.x + line.rect.width > hull.x + hull.width + 0.02) continue;
          const trimmed = line.text.trim();
          const isPanelTagOrShortCallout =
            /^(?:\(?[a-h]\)?|[A-H]\.?)$/.test(trimmed) ||
            (trimmed.length <= 36 && line.rect.width <= hull.width * 0.45);
          if (isPanelTagOrShortCallout) {
            hull = unionRect(hull, line.rect);
          }
        }
      }

      // 严格应用半页栏宽夹紧（防 ResNet p4 右栏正文被吞）
      if (bandR <= 0.5 && hull.x + hull.width > bandR) {
        hull = { ...hull, width: Math.max(0.02, bandR - hull.x) };
      } else if (bandL >= 0.5 && hull.x < bandL) {
        const right = hull.x + hull.width;
        hull = { ...hull, x: bandL, width: Math.max(0.02, right - bandL) };
      }

      figureZones[matches[0]] = { kind, rect: clampRect(hull), sourceKey: cap.key };
      linkedFigures.add(matches[0]);
      for (let k = 1; k < matches.length; k += 1) {
        figureZones[matches[k]] = { kind, rect: { x: 0, y: 0, width: 0, height: 0 } };
      }
    } else {
      // 表格标题：向规则表带两侧微扩以覆盖紧贴横线外侧的表头/表注行（不碰正文）
      const nearTables = tableRects
        .map((t, idx) => ({ t, idx }))
        .filter(({ t }) => {
          if (!inBand(t)) return false;
          const distUp = cap.rect.y - (t.y + t.height);
          const distDown = t.y - (cap.rect.y + cap.rect.height);
          return (distUp >= -0.01 && distUp <= 0.06) || (distDown >= -0.01 && distDown <= 0.06);
        });
      for (const { t, idx } of nearTables) {
        let expanded = { ...t };
        const isAbove = t.y + t.height / 2 <= cap.rect.y;
        const minY = isAbove ? t.y - 0.018 : Math.max(cap.rect.y + cap.rect.height + 0.002, t.y - 0.018);
        const maxY = isAbove ? Math.min(cap.rect.y - 0.002, t.y + t.height + 0.018) : t.y + t.height + 0.018;
        for (const line of lines) {
          if (captionSet.has(line) || proseSet.has(line)) continue;
          if (!inBand(line.rect)) continue;
          const cy = line.rect.y + line.rect.height / 2;
          if (cy >= minY && cy <= maxY && line.rect.x >= bandL - 0.01 && line.rect.x + line.rect.width <= bandR + 0.01) {
            expanded = unionRect(expanded, line.rect);
          }
        }
        tableRects[idx] = clampRect(expanded);
      }
    }
  }

  // 对无 caption 关联的孤立图形簇（如 Attention p13-15 热力图），吸收紧邻 0.035 内的非正文标注
  figureZones.forEach((fz, idx) => {
    if (linkedFigures.has(idx) || fz.rect.width <= 0 || fz.rect.height <= 0) return;
    let hull = fz.rect;
    for (const line of lines) {
      if (captionSet.has(line) || proseSet.has(line)) continue;
      if (rectsOverlap(line.rect, fz.rect, 0.025, 0.035)) {
        hull = unionRect(hull, line.rect);
      }
    }
    fz.rect = clampRect(hull);
  });

  // 6) 无边框表格兜底（在已检测的图表与规则表之外）
  const activeFigureRects = figureZones.filter((f) => f.rect.width > 0 && f.rect.height > 0).map((f) => f.rect);
  const authorLines = new Set(pageFrontMatter(lines, pageNumber).filter(group => group.role === 'author').flatMap(group => group.lines));
  const contentLines = authorLines.size ? lines.filter(line => !authorLines.has(line)) : lines;
  const borderlessTables = detectBorderlessTableZones(
    contentLines,
    isTwoCol,
    [...activeFigureRects, ...tableRects],
    captionSet,
    proseSet,
    ops.mathBars,
    captions,
  );
  tableRects.push(...borderlessTables);

  // 7) 扣除所有图注区域，确保 caption 永远可翻译
  const zones: ProtectedZone[] = [];
  const figureRects: NormalizedRect[] = [];

  for (const fz of figureZones) {
    if (fz.rect.width <= 0 || fz.rect.height <= 0) continue;
    let carved = carveOutCaptions(fz.rect, captions);
    if (!carved) continue;
    if (topHeaderLines.length > 0 && carved.y < topHeaderStopY) {
      const bottom = carved.y + carved.height;
      if (bottom - topHeaderStopY >= 0.015) {
        carved = clampRect({ ...carved, y: topHeaderStopY, height: bottom - topHeaderStopY });
      }
    }
    zones.push({ kind: fz.kind, rect: carved, sourceKey: fz.sourceKey });
    figureRects.push(carved);
  }

  for (const tr of tableRects) {
    const carved = carveOutCaptions(tr, captions);
    if (!carved) continue;
    zones.push({ kind: 'table', rect: carved });
  }

  for (const ep of extraProtected) {
    const carved = carveOutCaptions(ep.rect, captions);
    if (carved) zones.push({ ...ep, rect: carved });
  }

  // 8) 独立公式区检测
  const skipRects = zones.map((z) => z.rect);
  const eqRects = detectEquationZones(
    contentLines,
    isTwoCol,
    margins,
    ops.mathBars,
    skipRects,
    captionSet,
    proseSet,
  );
  for (const er of eqRects) {
    const carved = carveOutCaptions(er, captions);
    if (carved) zones.push({ kind: 'equation', rect: carved });
  }

  // 9) 页眉页脚区与图注区（图注仅作结构标记，pdfParagraphs 会保留并翻译图注）
  for (const line of lines) {
    if (captionSet.has(line)) continue;
    const trimmed = line.text.trim();
    if (!trimmed) continue;
    if (
      (line.rect.y < 0.048 || line.rect.y + line.rect.height > 0.955) &&
      (trimmed.length < 72 || /^\d{1,4}$/.test(trimmed))
    ) {
      zones.push({ kind: 'header_footer', rect: clampRect(line.rect) });
    }
  }

  for (const cap of captions) {
    zones.push({ kind: 'caption', rect: cap.rect, sourceKey: cap.key });
  }

  // 合并重叠的 figureRects 供 Dark/Sepia drawImage 无损还原真彩
  const mergedFigureRects: NormalizedRect[] = [];
  for (const fr of figureRects) {
    const hit = mergedFigureRects.findIndex((existing) => rectsOverlap(existing, fr, 0.004, 0.004));
    if (hit >= 0) mergedFigureRects[hit] = clampRect(unionRect(mergedFigureRects[hit], fr));
    else mergedFigureRects.push(clampRect(fr));
  }

  const result: PageLayoutZones = {
    pageNumber,
    isTwoCol,
    zones,
    figureRects: mergedFigureRects,
  };

  if (page) pageZoneCache.set(page, { lines, options: opts, result });

  return result;
}

/** 辅助判断某保护区类型是否应被原位译文层严格避让。 */
export function isSkipProtectedZoneKind(kind: ProtectedZoneKind): boolean {
  return (
    kind === 'figure' ||
    kind === 'chart' ||
    kind === 'table' ||
    kind === 'equation' ||
    kind === 'algorithm' ||
    kind === 'header_footer'
  );
}
