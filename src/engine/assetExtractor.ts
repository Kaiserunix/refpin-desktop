import { LocalizedError, message } from '../i18n/core';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { NormalizedRect, PaperAsset } from '../types/paper';
import type { LinesByPage, RefRange, TextLine } from './types';
import { parseCaptionLabel, parseStructureHeading } from './captionLabel';
import { clamp, clampRect, unionRect, isInsideRefRange, isTwoColumnPage } from './utils';
import { columnGutters, captionGutterBand } from './columnGutters';
import { equationExtent } from './layoutZones';

/** 离屏渲染倍率：2.0 保证钉板与灯箱里的图足够清晰 */
const RENDER_SCALE = 2;
/** 连续纯白空白带达到该宽度即认为图表结束 */
const BLANK_BAND_PX = 22;
/** 至少积累这么高的内容才允许被空白带截停，避免把细线当边界 */
const MIN_CONTENT_HEIGHT_PX = 70;
/** 裁切四周保留的舒适内边距 */
const PAD_PX = 10;
const DARK_THRESHOLD = 244;
const MAX_CACHED_PAGES = 3;

interface PageBitmap {
  canvas: HTMLCanvasElement;
  image: ImageData;
  width: number;
  height: number;
}

/** 位图缓存绑定到具体文档，切换 PDF 时不会串图 */
const bitmapCache = new WeakMap<PDFDocumentProxy, Map<number, PageBitmap>>();

export function resetAssetCache(doc?: PDFDocumentProxy) {
  if (doc) bitmapCache.delete(doc);
}

function cacheFor(doc: PDFDocumentProxy): Map<number, PageBitmap> {
  let cache = bitmapCache.get(doc);
  if (!cache) {
    cache = new Map();
    bitmapCache.set(doc, cache);
  }
  return cache;
}

async function getPageBitmap(
  doc: PDFDocumentProxy,
  pageNumber: number,
  scale = RENDER_SCALE,
  signal?: AbortSignal,
): Promise<PageBitmap> {
  signal?.throwIfAborted();
  // Keep one-off high-resolution exports out of the reader's bitmap cache.
  const cache = scale === RENDER_SCALE ? cacheFor(doc) : undefined;
  const cached = cache?.get(pageNumber);
  if (cached) return cached;

  const page = await doc.getPage(pageNumber);
  signal?.throwIfAborted();
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new LocalizedError(message('reader.canvasError'));

  const renderTask = page.render({ canvasContext: ctx, viewport });
  const cancel = () => renderTask.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await renderTask.promise;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  signal?.throwIfAborted();
  const bitmap: PageBitmap = {
    canvas,
    image: ctx.getImageData(0, 0, canvas.width, canvas.height),
    width: canvas.width,
    height: canvas.height,
  };

  cache?.set(pageNumber, bitmap);
  if (cache && cache.size > MAX_CACHED_PAGES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return bitmap;
}

function pixelIsDark(image: ImageData, x: number, y: number): boolean {
  const i = (y * image.width + x) * 4;
  const data = image.data;
  return (
    data[i] < DARK_THRESHOLD ||
    data[i + 1] < DARK_THRESHOLD ||
    data[i + 2] < DARK_THRESHOLD
  );
}

function rowHasContent(
  bitmap: PageBitmap,
  y: number,
  x0: number,
  x1: number,
): boolean {
  let hits = 0;
  for (let x = Math.max(0, x0); x < Math.min(bitmap.width, x1); x += 2) {
    if (pixelIsDark(bitmap.image, x, y)) {
      hits += 1;
      if (hits >= 2) return true;
    }
  }
  return false;
}

function columnHasContent(
  bitmap: PageBitmap,
  x: number,
  y0: number,
  y1: number,
): boolean {
  let hits = 0;
  for (let y = Math.max(0, y0); y < Math.min(bitmap.height, y1); y += 2) {
    if (pixelIsDark(bitmap.image, x, y)) {
      hits += 1;
      if (hits >= 2) return true;
    }
  }
  return false;
}

/**
 * 从 fromY 向 toY 扫描内容带：
 * 先跳过图表与 caption 之间的空隙，再累积内容，
 * 遇到 ≥22px 纯白空白带（且内容高度 ≥70px）或到达边界时截停。
 */
function scanContentBand(
  bitmap: PageBitmap,
  x0: number,
  x1: number,
  fromY: number,
  toY: number,
): { top: number; bottom: number } | null {
  const step = toY >= fromY ? 1 : -1;
  const end = clamp(toY, 0, bitmap.height - 1);
  let y = clamp(fromY, 0, bitmap.height - 1);

  let first = -1;
  let last = -1;
  let blankRun = 0;

  while (step > 0 ? y <= end : y >= end) {
    if (rowHasContent(bitmap, y, x0, x1)) {
      if (first < 0) first = y;
      last = y;
      blankRun = 0;
    } else if (first >= 0) {
      blankRun += 1;
      if (
        blankRun >= BLANK_BAND_PX &&
        Math.abs(last - first) >= MIN_CONTENT_HEIGHT_PX
      ) {
        break;
      }
    }
    y += step;
  }

  if (first < 0) return null;
  return { top: Math.min(first, last), bottom: Math.max(first, last) };
}

function trimHorizontal(
  bitmap: PageBitmap,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): { left: number; right: number } | null {
  let left = x1;
  let right = x0;
  for (let x = Math.max(0, x0); x < Math.min(bitmap.width, x1); x += 2) {
    if (columnHasContent(bitmap, x, y0, y1)) {
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  return left <= right ? { left, right } : null;
}

function cropToDataUrl(
  bitmap: PageBitmap,
  pxX: number,
  pxY: number,
  pxW: number,
  pxH: number,
): string {
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(pxW));
  out.height = Math.max(1, Math.round(pxH));
  const ctx = out.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(bitmap.canvas, pxX, pxY, pxW, pxH, 0, 0, out.width, out.height);
  try {
    const url = out.toDataURL('image/webp', 0.9);
    if (url.startsWith('data:image/webp') || url.startsWith('data:image/png')) return url;
  } catch {
    // Older canvas encoders can reject WebP instead of returning PNG.
  }
  return out.toDataURL('image/png');
}

interface CaptionInfo {
  key: string;
  kind: 'figure' | 'table';
  number: string;
  label: string;
  lines: TextLine[];
  text: string;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function normalizeNumber(raw: string): string {
  return raw.trim().toLowerCase().replace(/[–—]/g, '-');
}

function sameColumn(a: TextLine, b: TextLine): boolean {
  const aRight = a.rect.x + a.rect.width;
  const bRight = b.rect.x + b.rect.width;
  const overlap = Math.min(aRight, bRight) - Math.max(a.rect.x, b.rect.x);
  return overlap > Math.min(a.rect.width, b.rect.width) * 0.35;
}

/** 用扩展后的 [left, right] 栏带判断某行是否与 caption 处于同一栏 */
function overlapsBand(left: number, right: number, line: TextLine): boolean {
  const lineRight = line.rect.x + line.rect.width;
  const overlap = Math.min(right, lineRight) - Math.max(left, line.rect.x);
  return overlap > Math.min(right - left, line.rect.width) * 0.35;
}

/**
 * 判断一行是否像“正文段落”。
 * 图表内部的标签、表格单元格、坐标轴刻度行不能拿来当裁切边界，
 * 否则 Table 1 或 Figure 6 会被表头/坐标刻度截断。
 */
function isParagraphLine(line: TextLine, isTwoCol: boolean): boolean {
  if (line.rect.width < 0.22) return false;
  const trimmed = line.text.trim();
  const nonSpace = trimmed.replace(/\s+/g, '');
  if (nonSpace.length < 8) return false;
  const letters = (nonSpace.match(/[A-Za-z\u4e00-\u9fa5]/g) || []).length;
  const words = trimmed.split(/\s+/).filter((w) => /[A-Za-z\u4e00-\u9fa5]{2,}/.test(w));
  // 排除坐标轴数字刻度行与短标签（如 "0  1  2  3  4  5  6"）
  if (letters / nonSpace.length < 0.45 && words.length < 3) return false;
  if (line.column === 'full') return true;
  const [colLeft] = columnRange(line, isTwoCol);
  return Math.abs(line.rect.x - colLeft) < 0.09;
}

function columnRange(line: TextLine, isTwoCol: boolean): [number, number] {
  // 单栏页一律通栏；不要再通过 x < 0.35 之类的经验值把居中 caption 切成半边
  if (!isTwoCol || line.rect.width > 0.62 || line.column === 'full') {
    return [0.03, 0.97];
  }
  const center = line.rect.x + line.rect.width / 2;
  const roughlyCentered =
    Math.abs(center - 0.5) < 0.1 &&
    line.rect.x >= 0.12 &&
    line.rect.x + line.rect.width <= 0.88;
  if (roughlyCentered) return [0.03, 0.97];
  if (line.column === 'left' || center < 0.5) return [0.03, 0.48];
  return [0.51, 0.97];
}

/** 统计指定半页内左对齐正文段落行数，供半页分栏夹紧守卫使用（修复 ResNet p4 fig-3）。 */
function countAlignedHalfProse(pageLines: TextLine[], half: 'left' | 'right', exclude: Set<TextLine>): number {
  const candidates = pageLines.filter((l) => {
    if (exclude.has(l) || l.rect.width < 0.22) return false;
    const right = l.rect.x + l.rect.width;
    if (half === 'left') return right <= 0.505;
    return l.rect.x >= 0.495;
  });
  if (candidates.length < 3) return 0;
  let best = 0;
  for (const anchor of candidates) {
    let count = 0;
    for (const other of candidates) {
      if (Math.abs(other.rect.x - anchor.rect.x) <= 0.03) count += 1;
    }
    if (count > best) best = count;
  }
  return best;
}

function captionColumnBand(
  group: TextLine[],
  pageLines: TextLine[],
  isTwoCol: boolean,
): [number, number] {
  const gLeft = Math.min(...group.map((l) => l.rect.x));
  const gRight = Math.max(...group.map((l) => l.rect.x + l.rect.width));
  const exclude = new Set(group);

  // 半页分栏夹紧守卫：若 caption 完整落在左半页或右半页，且对侧半页存在 >= 3 行左对齐正文，则严格锁定在当前半页
  if (gLeft >= 0.01 && gRight <= 0.502 && countAlignedHalfProse(pageLines, 'right', exclude) >= 3) {
    return [0.02, 0.49];
  }
  if (gLeft >= 0.498 && gRight <= 0.99 && countAlignedHalfProse(pageLines, 'left', exclude) >= 3) {
    return [0.51, 0.98];
  }

  const bars = group.map((item) => columnRange(item, isTwoCol));
  return [Math.min(...bars.map((bar) => bar[0])), Math.max(...bars.map((bar) => bar[1]))];
}

/** 检测位图带内是否存在长水平表格横线（区分真实表格与普通正文段落）。 */
function countHorizontalRulesInBand(
  bitmap: PageBitmap,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): number {
  const startX = Math.max(0, x0);
  const endX = Math.min(bitmap.width, x1);
  const span = endX - startX;
  if (span < 40) return 0;
  const minRun = span * 0.35;
  let rules = 0;
  let lastRuleY = -10;
  for (let y = Math.max(0, y0); y <= Math.min(bitmap.height - 1, y1); y += 1) {
    let run = 0;
    let found = false;
    for (let x = startX; x < endX; x += 2) {
      run = pixelIsDark(bitmap.image, x, y) ? run + 2 : 0;
      if (run >= minRun) {
        found = true;
        break;
      }
    }
    if (found) {
      if (y - lastRuleY >= 4) rules += 1;
      lastRuleY = y;
    }
  }
  return rules;
}

/** 判断扫描带内容是否主要由正文段落构成（用于避免 CVPR 底部标题表格误选下方正文）。 */
function bandLooksLikeProse(
  pageLines: TextLine[],
  captionLines: Set<TextLine>,
  leftNorm: number,
  rightNorm: number,
  topNorm: number,
  bottomNorm: number,
): boolean {
  const bandW = Math.max(0.1, rightNorm - leftNorm);
  const inside = pageLines.filter((l) => {
    if (captionLines.has(l)) return false;
    const cy = l.rect.y + l.rect.height / 2;
    return cy >= topNorm && cy <= bottomNorm && overlapsBand(leftNorm, rightNorm, l);
  });
  if (inside.length < 2) return false;
  let proseCount = 0;
  for (const l of inside) {
    const trimmed = l.text.trim();
    const nonSpace = trimmed.replace(/\s+/g, '');
    if (!nonSpace) continue;
    const letters = (nonSpace.match(/[A-Za-z\u4e00-\u9fa5]/g) || []).length;
    if (l.rect.width >= bandW * 0.65 && letters / nonSpace.length >= 0.72) {
      proseCount += 1;
    }
  }
  return proseCount >= 2 && proseCount / inside.length >= 0.6;
}

function collectCaptions(
  linesByPage: LinesByPage,
  refRange?: RefRange,
  signal?: AbortSignal,
): CaptionInfo[] {
  const captions: CaptionInfo[] = [];
  const seen = new Set<string>();

  for (const [pageKey, lines] of Object.entries(linesByPage)) {
    signal?.throwIfAborted();
    const pageNumber = Number(pageKey);
    const isTwoCol = isTwoColumnPage(lines);
    const ordered = [...lines].sort(
      (a, b) => a.baseline - b.baseline || a.rect.x - b.rect.x,
    );
    const gutters = columnGutters(lines);
    const captionLineSet = new Set<TextLine>();

    for (let i = 0; i < ordered.length; i += 1) {
      const line = ordered[i];
      if (isInsideRefRange(pageNumber, line.rect.y + line.rect.height / 2, refRange)) {
        continue;
      }
      const parsed = parseCaptionLabel(line.text);
      if (!parsed) continue;
      if (captionLineSet.has(line)) continue;

      const key =
        parsed.kind === 'figure'
          ? `fig-${normalizeNumber(parsed.number)}`
          : `tab-${normalizeNumber(parsed.number)}`;
      if (seen.has(key)) continue;

      // 合并多行 caption（PRL / 生物医学长图注可达 15-22 行；跳过双栏页中同 Y 的对侧栏文本行）
      const group: TextLine[] = [line];
      let cursor = i + 1;
      while (cursor < ordered.length && group.length < 22) {
        const next = ordered[cursor];
        const prev = group[group.length - 1];
        const gap = next.rect.y - (prev.rect.y + prev.rect.height);
        const maxGap = Math.max(0.014, prev.rect.height * 0.95);
        if (gap > maxGap) break;
        if (gap < -0.002 || !sameColumn(line, next)) {
          cursor += 1;
          continue;
        }
        const fontJumpedUp = next.rect.height > line.rect.height * 1.18;
        const xOk = Math.abs(next.rect.x - line.rect.x) <= 0.028;
        // 若该 Y 行在当前栏带内已有多个水平单元格（如 Table 1 下的 "Quantity ... Range"），则已进入表体
        const hasRowSibling = ordered.some(
          (other) =>
            other !== next &&
            Math.abs(other.rect.y - next.rect.y) <= 0.006 &&
            sameColumn(line, other) &&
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
      group.forEach((item) => captionLineSet.add(item));

      const top = Math.min(...group.map((item) => item.rect.y));
      const bottom = Math.max(...group.map((item) => item.rect.y + item.rect.height));
      const [left, right] = gutters.length === 2
        ? captionGutterBand(group.reduce((rect, l) => unionRect(rect,l.rect), line.rect), gutters)
        : captionColumnBand(group, ordered, isTwoCol);

      captions.push({
        key,
        kind: parsed.kind,
        number: parsed.number,
        label: parsed.label,
        lines: group,
        text: group.map((item) => item.text.trim()).join(' '),
        top,
        bottom,
        left,
        right,
      });
      seen.add(key);
    }
  }

  return captions;
}

interface StructureBlock {
  header: NonNullable<ReturnType<typeof parseStructureHeading>>;
  line: TextLine;
  band: [number, number];
  bottom: number;
  limit: number;
}

function collectStructureBlocks(lines: TextLine[], refRange?: RefRange): StructureBlock[] {
  const ordered = [...lines].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const twoColumns = isTwoColumnPage(lines);
  const blocks: StructureBlock[] = [];
  const algorithmSteps = new Set<TextLine>();
  for (const [index, line] of ordered.entries()) {
    if (algorithmSteps.has(line) || isInsideRefRange(line.pageNumber, line.baseline, refRange)) continue;
    // PDF.js sometimes separates the section number from its title at the tab stop.
    let title = line.text.trim();
    if (/^(?:\d{1,2}|[A-Z])(?:\.\d+)*\.?$/.test(title)) {
      const next = ordered[index + 1];
      const gap = next && next.rect.x - line.rect.x - line.rect.width;
      if (next && Math.abs(next.baseline - line.baseline) < line.rect.height / 2 && gap >= 0 && gap < 0.085) {
        title += ' ' + next.text;
      }
    }
    const header = parseStructureHeading(title);
    if (!header) continue;
    const band = columnRange(line, twoColumns);
    const column = ordered.filter(other => overlapsBand(...band, other));
    // Ignore page numbers and marginal labels when estimating the column edge.
    const bodyMargins = column.filter(other => other.rect.width >= 0.18 && other.rect.y > 0.04 && other.rect.y < 0.96)
      .map(other => other.rect.x).sort((a, b) => a - b);
    const margin = bodyMargins[Math.floor(bodyMargins.length / 4)] ?? band[0] + 0.05;
    if (header.kind === 'theorem' && line.rect.x > margin + 0.05) continue;
    // Dotted leaders point to another page, rather than introducing a section here.
    if (header.kind === 'section' && /\.{2,}|…/.test(title)) continue;
    let bottom = line.rect.y + line.rect.height;
    let limit = Math.min(1, line.rect.y + 0.34);
    if (header.kind === 'section') {
      bottom = Math.min(1, line.rect.y + 0.24);
    } else {
      let hasIndentedBody = false;
      for (const next of column) {
        if (next.rect.y <= line.rect.y + line.rect.height * 0.4) continue;
        if (next.rect.y >= limit) break;
        const gap = next.rect.y - bottom;
        const nextHeading = parseStructureHeading(next.text);
        // Numbered pseudocode steps often start with a capitalized instruction.
        const headingBoundary = nextHeading && !(header.kind === 'algorithm' &&
          nextHeading.kind === 'section' && /^\d+[.):]?\s/.test(next.text));
        const returnsToMargin = header.kind === 'algorithm' && hasIndentedBody && next.rect.x <= line.rect.x + 0.005 &&
          !/^(?:\d+[.):]?\s|input\b|output\b|return\b|end\b|输入|输出|返回|结束)/i.test(next.text);
        if (returnsToMargin || gap > Math.max(0.012, line.rect.height * 0.95) ||
            /^(?:proof\b|证明|证[：:])/i.test(next.text.trim()) || headingBoundary ||
            parseCaptionLabel(next.text) || isInsideRefRange(line.pageNumber, next.baseline, refRange)) {
          limit = next.rect.y - 0.002;
          break;
        }
        if (next.rect.x > line.rect.x + 0.012) hasIndentedBody = true;
        if (header.kind === 'algorithm' && nextHeading?.kind === 'section') algorithmSteps.add(next);
        bottom = Math.min(limit, Math.max(bottom, next.rect.y + next.rect.height));
      }
    }
    blocks.push({ header, line, band, bottom, limit });
  }
  return blocks;
}

// Long, continuous ink runs identify the horizontal rules enclosing pseudocode.
function algorithmBounds(bitmap: PageBitmap, block: StructureBlock, top: number, bottom: number) {
  const [left, right] = block.band;
  const start = Math.floor(left * bitmap.width);
  const end = Math.floor(right * bitmap.width);
  const minRun = (end - start) * 0.45;
  const headerEnd = block.line.rect.y + block.line.rect.height;
  for (let y = Math.max(0, Math.floor((top - 0.009) * bitmap.height));
       y < Math.min(bitmap.height, Math.ceil(block.limit * bitmap.height)); y++) {
    let run = 0;
    for (let x = start; x < end; x += 2) {
      run = pixelIsDark(bitmap.image, x, y) ? run + 2 : 0;
      if (run < minRun) continue;
      const pos = y / bitmap.height;
      if (pos <= block.line.rect.y) top = Math.min(top, pos - 0.003);
      else if (pos > headerEnd + block.line.rect.height) return [top, pos + 0.004];
      break;
    }
  }
  return [top, bottom];
}

export interface ExtractAssetsOptions {
  refRange?: RefRange;
  docIsTwoCol?: boolean;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export async function extractAssets(
  doc: PDFDocumentProxy,
  linesByPage: LinesByPage,
  options: ExtractAssetsOptions = {},
): Promise<Record<string, PaperAsset>> {
  const assets: Record<string, PaperAsset> = {};
  const { signal } = options;
  signal?.throwIfAborted();
  const pageList = Object.values(linesByPage);
  const twoColPageCount = pageList.filter((pl) => isTwoColumnPage(pl)).length;
  const inferredDocTwoCol =
    options.docIsTwoCol ?? (pageList.length >= 2 && twoColPageCount >= Math.ceil(pageList.length * 0.4));
  const captions = collectCaptions(linesByPage, options.refRange, signal);

  // 公式行的候选（(1) / （3）独立成行，且位于所属栏位的右侧）
  const equationCandidates: Array<{
    line: TextLine;
    number: string;
    band: [number, number];
  }> = [];
  for (const [pageKey, lines] of Object.entries(linesByPage)) {
    signal?.throwIfAborted();
    const pageNumber = Number(pageKey);
    const pageIsTwoCol = isTwoColumnPage(lines);
    const gutters = columnGutters(lines);
    for (const line of lines) {
      if (
        isInsideRefRange(pageNumber, line.rect.y + line.rect.height / 2, options.refRange)
      ) {
        continue;
      }
      const hit = line.text.trim().match(/^[(（](\d{1,3}[a-z]?)[)）]$/);
      if (!hit) continue;
      const center = line.rect.x + line.rect.width / 2;

      // 公式编号永远靠右：单栏页取通栏，双栏页按编号所在半页取对应栏
      let band: [number, number];
      if (gutters.length === 2) {
        band = captionGutterBand(line.rect, gutters);
        if (center < band[0] + (band[1] - band[0]) * 0.68) continue;
      } else if (!pageIsTwoCol) {
        if (center < 0.55) continue;
        band = [0.05, 0.95];
      } else {
        band = center < 0.5 ? [0.03, 0.48] : [0.51, 0.97];
        if (center <= (band[0] + band[1]) / 2) continue;
      }
      equationCandidates.push({ line, number: hit[1], band });
    }
  }

  const blocks = Object.values(linesByPage).flatMap(lines => collectStructureBlocks(lines, options.refRange));
  const total = captions.length + equationCandidates.length + blocks.length;
  let done = 0;
  const report = () => {
    done += 1;
    if (total > 0) options.onProgress?.((done / total) * 100);
  };

  for (const caption of captions) {
    signal?.throwIfAborted();
    try {
      const pageNumber = caption.lines[0].pageNumber;
      const bitmap = await getPageBitmap(doc, pageNumber, RENDER_SCALE, signal);
      signal?.throwIfAborted();

      const captionLines = new Set(caption.lines);
      const pageLines = linesByPage[pageNumber] ?? [];
      const pageIsTwoCol =
        isTwoColumnPage(pageLines) ||
        (inferredDocTwoCol &&
          (pageLines.filter((l) => l.rect.width >= 0.22 && l.rect.width <= 0.47 && l.rect.x + l.rect.width <= 0.51).length >= 3 ||
            pageLines.filter((l) => l.rect.width >= 0.22 && l.rect.width <= 0.47 && l.rect.x >= 0.49).length >= 3));

      // 同一栏（用扩展后的 caption 栏带）的正文段落；仅表格 caption 才排除同行多单元格表格行（防吞 2-col 正文）
      const isTableCellRow = (line: TextLine) =>
        caption.kind === 'table' &&
        pageLines.some(
          (other) =>
            other !== line &&
            overlapsBand(caption.left, caption.right, other) &&
            !(line.rect.width >= 0.32 && other.rect.width >= 0.32) &&
            Math.abs(other.rect.y - line.rect.y) <= 0.006 &&
            (other.rect.x > line.rect.x + line.rect.width + 0.015 ||
              line.rect.x > other.rect.x + other.rect.width + 0.015),
        );
      const isSectionHeadingBoundary = (line: TextLine) => {
        const trimmed = line.text.trim();
        if (!trimmed || trimmed.length > 90) return false;
        return (
          parseStructureHeading(trimmed) !== null ||
          /^(?:XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)\.\s+[A-Z]{2,}/.test(trimmed)
        );
      };
      const captionStartX = caption.lines[0].rect.x;
      const isIndentedTableRow = (line: TextLine) =>
        caption.kind === 'table' &&
        !pageIsTwoCol &&
        captionStartX < 0.22 &&
        line.rect.x - captionStartX >= 0.035;
      const above = pageLines
        .filter(
          (line) =>
            !captionLines.has(line) &&
            (isParagraphLine(line, pageIsTwoCol) || isSectionHeadingBoundary(line)) &&
            !isTableCellRow(line) &&
            !isIndentedTableRow(line) &&
            overlapsBand(caption.left, caption.right, line) &&
            line.rect.y + line.rect.height <= caption.top - 0.002,
        )
        .sort((a, b) => b.rect.y + b.rect.height - (a.rect.y + a.rect.height))[0];
      const below = pageLines
        .filter(
          (line) =>
            !captionLines.has(line) &&
            (isParagraphLine(line, pageIsTwoCol) || isSectionHeadingBoundary(line)) &&
            !isTableCellRow(line) &&
            !isIndentedTableRow(line) &&
            overlapsBand(caption.left, caption.right, line) &&
            line.rect.y >= caption.bottom + 0.002,
        )
        .sort((a, b) => a.rect.y - b.rect.y)[0];

      // 同页同栏的其他 caption 也是硬边界，避免多图互相串图
      const siblingCaptions = captions.filter(
        (other) =>
          other.key !== caption.key &&
          other.lines[0]?.pageNumber === pageNumber &&
          Math.min(caption.right, other.right) - Math.max(caption.left, other.left) >
            Math.min(caption.right - caption.left, other.right - other.left) * 0.35,
      );
      const captionAbove = siblingCaptions
        .filter((other) => other.bottom <= caption.top - 0.002)
        .sort((a, b) => b.bottom - a.bottom)[0];
      const captionBelow = siblingCaptions
        .filter((other) => other.top >= caption.bottom + 0.002)
        .sort((a, b) => a.top - b.top)[0];

      const topHeaderBottom = pageLines
        .filter(
          (l) =>
            !captionLines.has(l) &&
            l.rect.y < 0.052 &&
            l.rect.y + l.rect.height < 0.068 &&
            l.text.trim().length > 0 &&
            l.text.trim().length < 72,
        )
        .reduce((acc, l) => Math.max(acc, l.rect.y + l.rect.height), 0);
      const minHeaderTop = topHeaderBottom > 0 ? Math.max(0.048, topHeaderBottom + 0.004) : 0.02;

      const topBoundary = Math.max(
        above ? above.rect.y + above.rect.height : -Infinity,
        captionAbove ? captionAbove.bottom : -Infinity,
      );
      const bottomBoundary = Math.min(
        below ? below.rect.y : Infinity,
        captionBelow ? captionBelow.top : Infinity,
      );

      const limitTop = Number.isFinite(topBoundary)
        ? Math.min(0.99, Math.max(minHeaderTop, topBoundary + 0.006))
        : minHeaderTop;
      const limitBottom = Number.isFinite(bottomBoundary)
        ? Math.max(0.01, bottomBoundary - 0.006)
        : 0.98;

      const x0 = Math.floor(caption.left * bitmap.width);
      const x1 = Math.ceil(caption.right * bitmap.width);
      const captionTopPx = Math.floor(caption.top * bitmap.height);
      const captionBottomPx = Math.ceil(caption.bottom * bitmap.height);

      interface EvaluatedBand {
        direction: 'up' | 'down';
        left: number;
        right: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
        rules: number;
        isProse: boolean;
        gapPx: number;
      }

      const evaluateDirection = (dir: 'up' | 'down'): EvaluatedBand | null => {
        if (dir === 'up' ? captionTopPx - 4 <= limitTop * bitmap.height :
          captionBottomPx + 4 >= limitBottom * bitmap.height) return null;
        const raw =
          dir === 'up'
            ? scanContentBand(bitmap, x0, x1, captionTopPx - 4, Math.floor(limitTop * bitmap.height))
            : scanContentBand(bitmap, x0, x1, captionBottomPx + 4, Math.ceil(limitBottom * bitmap.height));
        if (!raw) return null;
        let y0 = raw.top;
        let y1 = raw.bottom;
        // Include nearby subpanel tags separated from the diagram by a blank
        // strip. Stop at the same prose/caption guards as the pixel scan.
        for (const line of pageLines) {
          if (!/^\([a-z]\)(?:\s.{0,28})?$/.test(line.text.trim()) || !overlapsBand(caption.left, caption.right, line)) continue;
          const top = Math.floor(line.rect.y * bitmap.height);
          const bottom = Math.ceil((line.rect.y + line.rect.height) * bitmap.height);
          if (top < (dir === 'up' ? limitTop * bitmap.height : captionBottomPx) ||
              bottom > (dir === 'up' ? captionTopPx : limitBottom * bitmap.height)) continue;
          if (top <= y1 + 2 * BLANK_BAND_PX && bottom >= y0 - 2 * BLANK_BAND_PX) {
            y0 = Math.min(y0, top);
            y1 = Math.max(y1, bottom);
          }
        }
        if (dir === 'up') y1 = Math.min(y1, captionTopPx - 2);
        if (dir === 'down') y0 = Math.max(y0, captionBottomPx + 2);
        if (y1 <= y0) return null;

        const horizontal = trimHorizontal(bitmap, x0, x1, y0, y1);
        const left = Math.max(x0, (horizontal?.left ?? x0) - PAD_PX);
        const right = Math.min(x1, (horizontal?.right ?? x1) + PAD_PX);
        // Keep the scan inset, but allow padding out to actual neighbouring
        // text bounds. Thin axes and anti-aliased strokes live in that inset.
        const top = Math.max(0, Math.ceil(topBoundary * bitmap.height), y0 - PAD_PX);
        const bottom = Math.min(bitmap.height, Math.floor(bottomBoundary * bitmap.height), y1 + PAD_PX);
        const width = right - left;
        const height = bottom - top;
        if (width < 40 || height < 30) return null;

        const rules = countHorizontalRulesInBand(bitmap, left, right, y0, y1);
        const isProse = bandLooksLikeProse(
          pageLines,
          captionLines,
          left / bitmap.width,
          right / bitmap.width,
          y0 / bitmap.height,
          y1 / bitmap.height,
        );
        const gapPx = dir === 'up' ? Math.max(0, captionTopPx - y1) : Math.max(0, y0 - captionBottomPx);
        return { direction: dir, left, right, top, bottom, width, height, rules, isProse, gapPx };
      };

      let chosen: EvaluatedBand | null = null;
      let targetPageNumber = pageNumber;
      let targetBitmap = bitmap;

      if (caption.kind === 'figure') {
        const up = evaluateDirection('up');
        const down = !up || up.isProse ? evaluateDirection('down') : null;
        if (up && (!up.isProse || !down || down.isProse)) {
          chosen = up;
        } else if (down) {
          chosen = down;
        } else if (
          caption.top < 0.14 &&
          pageNumber > 1 &&
          (linesByPage[pageNumber - 1]?.length ?? 0) <= 2
        ) {
          // 跨页整页插图兜底（如 topological-pk p19 整页图 + p20 顶部 Fig 7. 标题）
          const prevBitmap = await getPageBitmap(doc, pageNumber - 1, RENDER_SCALE, signal);
          signal?.throwIfAborted();
          const prevBand = scanContentBand(
            prevBitmap,
            Math.floor(0.03 * prevBitmap.width),
            Math.ceil(0.97 * prevBitmap.width),
            Math.floor(0.96 * prevBitmap.height),
            Math.floor(0.04 * prevBitmap.height),
          );
          if (prevBand) {
            const horiz = trimHorizontal(
              prevBitmap,
              Math.floor(0.03 * prevBitmap.width),
              Math.ceil(0.97 * prevBitmap.width),
              prevBand.top,
              prevBand.bottom,
            );
            const left = Math.max(0, (horiz?.left ?? Math.floor(0.03 * prevBitmap.width)) - PAD_PX);
            const right = Math.min(prevBitmap.width, (horiz?.right ?? Math.ceil(0.97 * prevBitmap.width)) + PAD_PX);
            const top = Math.max(0, prevBand.top - PAD_PX);
            const bottom = Math.min(prevBitmap.height, prevBand.bottom + PAD_PX);
            if (right - left >= 40 && bottom - top >= 30) {
              targetPageNumber = pageNumber - 1;
              targetBitmap = prevBitmap;
              chosen = {
                direction: 'up',
                left,
                right,
                top,
                bottom,
                width: right - left,
                height: bottom - top,
                rules: 0,
                isProse: false,
                gapPx: 0,
              };
            }
          }
        }
      } else {
        // 表格支持顶部标题（NeurIPS / PRL / Bio 向下）与底部标题（CVPR 向上，如 ResNet Tables 1-14）
        const down = evaluateDirection('down');
        const up = evaluateDirection('up');
        if (!down) {
          chosen = up;
        } else if (!up) {
          chosen = down;
        } else {
          // 优先选择带水平表格规则且非正文段落的一侧；若两侧均无/均有规则，则避开正文并优先紧邻侧
          const score = (b: EvaluatedBand) =>
            (b.rules >= 2 ? 40 : b.rules === 1 ? 12 : 0) -
            (b.isProse ? 50 : 0) -
            (b.gapPx > 90 ? 15 : 0) +
            (b.direction === 'down' ? 4 : 0);
          chosen = score(up) > score(down) ? up : down;
        }
      }

      if (!chosen) {
        report();
        continue;
      }

      assets[caption.key] = {
        key: caption.key,
        kind: caption.kind,
        label: caption.label,
        caption: caption.text,
        pageNumber: targetPageNumber,
        cropRect: clampRect({
          x: chosen.left / targetBitmap.width,
          y: chosen.top / targetBitmap.height,
          width: chosen.width / targetBitmap.width,
          height: chosen.height / targetBitmap.height,
        }),
        imageUrl: cropToDataUrl(targetBitmap, chosen.left, chosen.top, chosen.width, chosen.height),
      };
    } catch {
      signal?.throwIfAborted();
      // 单张图失败不影响整篇
    }
    report();
  }

  for (const block of blocks) {
    signal?.throwIfAborted();
    const { line, header, band } = block;
    try {
      if (!assets[header.key]) {
        const bitmap = await getPageBitmap(doc, line.pageNumber, RENDER_SCALE, signal);
        signal?.throwIfAborted();
        let top = line.rect.y - 0.006;
        let bottom = Math.min(block.limit, block.bottom + 0.005);
        if (header.kind === 'algorithm') [top, bottom] = algorithmBounds(bitmap, block, top, bottom);
        const cropRect = clampRect({ x: band[0], y: Math.max(0, top), width: band[1] - band[0], height: bottom - Math.max(0, top) });
        const imageUrl = cropToDataUrl(bitmap, cropRect.x * bitmap.width, cropRect.y * bitmap.height,
          cropRect.width * bitmap.width, cropRect.height * bitmap.height);
        assets[header.key] = { ...header, caption: line.text.trim(), pageNumber: line.pageNumber, cropRect, imageUrl };
      }
    } catch {
      signal?.throwIfAborted();
    }
    report();
  }

  for (const candidate of equationCandidates) {
    signal?.throwIfAborted();
    const key = `eq-${normalizeNumber(candidate.number)}`;
    if (assets[key]) {
      report();
      continue;
    }
    try {
      const pageNumber = candidate.line.pageNumber;
      const bitmap = await getPageBitmap(doc, pageNumber, RENDER_SCALE, signal);
      signal?.throwIfAborted();
      const [colLeft, colRight] = candidate.band;

      const formula = equationExtent(candidate.line.rect, linesByPage[pageNumber] ?? [], candidate.band);
      const y0 = Math.max(0, Math.min(candidate.line.rect.y - 0.03, formula.y - 0.004));
      const y1 = Math.min(1, Math.max(candidate.line.rect.y + candidate.line.rect.height + 0.03,
        formula.y + formula.height + 0.004));
      const pxY0 = Math.floor(y0 * bitmap.height);
      const pxY1 = Math.ceil(y1 * bitmap.height);
      const pxX0 = Math.floor(colLeft * bitmap.width);
      const pxX1 = Math.ceil(colRight * bitmap.width);

      const horizontal = trimHorizontal(bitmap, pxX0, pxX1, pxY0, pxY1);
      if (!horizontal) {
        report();
        continue;
      }

      const left = Math.max(0, horizontal.left - PAD_PX);
      const right = Math.min(bitmap.width, horizontal.right + PAD_PX);
      const top = Math.max(0, pxY0 - PAD_PX);
      const bottom = Math.min(bitmap.height, pxY1 + PAD_PX);
      const width = right - left;
      const height = bottom - top;
      if (width < 40 || height < 20) {
        report();
        continue;
      }

      assets[key] = {
        key,
        kind: 'equation',
        label: `Eq. (${candidate.number})`,
        caption: candidate.line.text.trim(),
        pageNumber,
        cropRect: clampRect({
          x: left / bitmap.width,
          y: top / bitmap.height,
          width: width / bitmap.width,
          height: height / bitmap.height,
        }),
        imageUrl: cropToDataUrl(bitmap, left, top, width, height),
      };
    } catch {
      signal?.throwIfAborted();
    }
    report();
  }

  signal?.throwIfAborted();
  return assets;
}

/** 原生链接兜底：按目标 Y 截取该页上下约 32% 页面高度 */
export async function captureDestinationPreview(
  doc: PDFDocumentProxy,
  pageNumber: number,
  targetY?: number,
): Promise<{ cropRect: NormalizedRect; imageUrl: string }> {
  const bitmap = await getPageBitmap(doc, pageNumber);
  const height = 0.32;
  const anchor = clamp(targetY ?? 0.2, 0, 1);
  const y = clamp(anchor - height / 2, 0.01, Math.max(0.01, 1 - height - 0.01));
  const cropRect: NormalizedRect = { x: 0.03, y, width: 0.94, height };
  const imageUrl = cropToDataUrl(
    bitmap,
    Math.floor(cropRect.x * bitmap.width),
    Math.floor(cropRect.y * bitmap.height),
    Math.floor(cropRect.width * bitmap.width),
    Math.floor(cropRect.height * bitmap.height),
  );
  return { cropRect, imageUrl };
}

/** 自由框选 / 手动微调后重新生成高清截图 */
export async function recropPageRegion(
  doc: PDFDocumentProxy,
  pageNumber: number,
  rect: NormalizedRect,
  scale = RENDER_SCALE,
  signal?: AbortSignal,
): Promise<string> {
  const bitmap = await getPageBitmap(doc, pageNumber, scale, signal);
  signal?.throwIfAborted();
  const safe = clampRect(rect);
  return cropToDataUrl(
    bitmap,
    Math.floor(safe.x * bitmap.width),
    Math.floor(safe.y * bitmap.height),
    Math.max(1, Math.floor(safe.width * bitmap.width)),
    Math.max(1, Math.floor(safe.height * bitmap.height)),
  );
}
