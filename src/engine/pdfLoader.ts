import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { NormalizedRect } from '../types/paper';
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
export async function computePdfFingerprint(source: PdfSource, _fileName?: string): Promise<string> {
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

export async function loadReaderPdf(source: PdfSource, fileName: string, signal?: AbortSignal, fingerprintSource = source) {
  signal?.throwIfAborted();
  const paperHash = await computePdfFingerprint(fingerprintSource, fileName);
  const doc = await loadPdfDocument(source, signal);
  return { doc, paperHash };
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

function textLineFromBoxes(boxes: TextBox[], pageNumber: number): TextLine | null {
  const chars: TextChar[] = [];
  let text = '';

  boxes.forEach((box, boxIndex) => {
    if (boxIndex > 0) {
      const prev = boxes[boxIndex - 1];
      const gap = box.x - (prev.x + prev.width);
      // A separately positioned superscript can have a small tracking gap
      // without having a word space before it.
      const raisedNumber = /^\d/.test(box.text) && gap < prev.height * 0.4 &&
        box.height < prev.height * 0.8 && box.baseline < prev.baseline - prev.height * 0.12;
      if (!box.joinPrevious && !raisedNumber && gap > 0.0015 && !text.endsWith(' ') && !box.text.startsWith(' ')) {
        const spaceRect: NormalizedRect = {
          x: prev.x + prev.width,
          y: box.y,
          width: Math.min(gap, 0.01),
          height: box.height,
        };
        text += ' ';
        chars.push({ ch: ' ', rect: spaceRect });
      }
    }

    const glyphs = Array.from(box.text);
    const charWidth = box.width / Math.max(1, glyphs.length);
    glyphs.forEach((ch, index) => {
      const rect: NormalizedRect = {
        x: box.x + index * charWidth,
        y: box.y,
        width: charWidth,
        height: box.height,
      };
      text += ch;
      // RegExp indices use UTF-16 offsets, even when a glyph is a surrogate pair.
      for (let i = 0; i < ch.length; i += 1) {
        chars.push({ ch: ch[i], rect, fontHeight: box.height, baselineY: box.baseline });
      }
    });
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
export function textLinesFromRow(boxes: TextBox[], pageNumber: number, twoColumnPage = false): TextLine[] {
  if (!boxes.length) return [];
  boxes.sort((a, b) => a.x - b.x);
  const lines: TextLine[] = [];
  let start = 0;
  const flush = (end: number) => {
    const line = textLineFromBoxes(boxes.slice(start, end), pageNumber);
    if (line) lines.push(line);
    start = end;
  };
  for (let i = 1; i < boxes.length; i++) {
    const prev = boxes[i - 1], current = boxes[i];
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

    // 拆分非上标坐标轴刻度粘连（如 "detectors-0.4"、"price0.25"）
    const axisTickSplit =
      !raisedNumber &&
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
    if (axisTickSplit || gap > threshold || crossesMidline) flush(i);
  }
  flush(boxes.length);
  return lines;
}

/**
 * 提取一页的视觉文本行。
 * 关键：pdf.js 会把 “Fig.” “2” “[” “14” “]” 拆成多个 TextItem，
 * 这里按基线聚类 + 大间距断栏 + 字符级矩形，保证正则能整段匹配。
 */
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

  if (boxes.length === 0) return [];

  // Group on glyph tops as before: raised small type can share a body line
  // even when its true baseline is well above that line's baseline.
  boxes.sort((a, b) => a.y - b.y || a.x - b.x);
  const twoColumnPage = looksTwoColumn(boxes);

  // 1) 按基线与字号兼容性聚类成“同一视觉行”，避免上一行下标掉进下一行正文
  interface RowGroup {
    boxes: TextBox[];
    top: number;
    height: number;
    baseline: number;
  }
  const groups: RowGroup[] = [];
  for (const box of boxes) {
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
  const lines = groups.flatMap((group) => textLinesFromRow(group.boxes, pageNumber, twoColumnPage));

  return lines.sort((a, b) => a.baseline - b.baseline || a.rect.x - b.rect.x);
}
