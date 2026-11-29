import type { Highlight, HighlightSelection, NormalizedRect } from '../types/paper';
import { cleanPdfSelectedText } from './textCleanup';

export type HighlightColor = Highlight['color'];

export interface HighlightColorSpec {
  color: HighlightColor;
  labelKey: 'highlight.amber' | 'highlight.green' | 'highlight.blue' | 'highlight.rose';
  rgb: string;
}

export const HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  'amber',
  'green',
  'blue',
  'rose',
] as const;

export const HIGHLIGHT_PALETTE: readonly HighlightColorSpec[] = [
  { color: 'amber', labelKey: 'highlight.amber', rgb: '217 119 6' },
  { color: 'green', labelKey: 'highlight.green', rgb: '52 156 101' },
  { color: 'blue', labelKey: 'highlight.blue', rgb: '66 134 204' },
  { color: 'rose', labelKey: 'highlight.rose', rgb: '211 97 129' },
] as const;

export function isHighlightColor(value: unknown): value is HighlightColor {
  return value === 'amber' || value === 'green' || value === 'blue' || value === 'rose';
}

export function getHighlightColorSpec(color: HighlightColor): HighlightColorSpec {
  return HIGHLIGHT_PALETTE.find((spec) => spec.color === color) ?? HIGHLIGHT_PALETTE[0];
}

export function compareHighlightPosition(a: Highlight, b: Highlight): number {
  return (
    a.pageNumber - b.pageNumber ||
    (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0) ||
    (a.rects[0]?.x ?? 0) - (b.rects[0]?.x ?? 0) ||
    a.createdAt - b.createdAt
  );
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function normalizeClientRect(
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width' | 'height'>,
  pageRect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width' | 'height'>,
): NormalizedRect | null {
  if (pageRect.width <= 0 || pageRect.height <= 0) return null;
  const left = Math.max(pageRect.left, rect.left);
  const right = Math.min(pageRect.right, rect.right);
  const top = Math.max(pageRect.top, rect.top);
  const bottom = Math.min(pageRect.bottom, rect.bottom);
  const widthPx = right - left;
  const heightPx = bottom - top;
  if (widthPx < 1 || heightPx < 1) return null;

  const x = clamp01((left - pageRect.left) / pageRect.width);
  const y = clamp01((top - pageRect.top) / pageRect.height);
  const x2 = clamp01((right - pageRect.left) / pageRect.width);
  const y2 = clamp01((bottom - pageRect.top) / pageRect.height);
  const width = x2 - x;
  const height = y2 - y;
  if (width <= 0.0005 || height <= 0.0005) return null;
  // Filter out accidental full-page wrapper rectangles
  if (width > 0.96 && height > 0.85) return null;
  return { x, y, width, height };
}

/**
 * Merges fragmented glyph/span NormalizedRects that lie on the same visual line
 * without bridging across column gutters.
 */
export function mergeNormalizedRects(rects: readonly NormalizedRect[]): NormalizedRect[] {
  const valid = rects
    .filter(
      (r) =>
        Number.isFinite(r.x) &&
        Number.isFinite(r.y) &&
        Number.isFinite(r.width) &&
        Number.isFinite(r.height) &&
        r.width > 0.0005 &&
        r.height > 0.0005,
    )
    .map((r) => {
      const x = clamp01(r.x);
      const y = clamp01(r.y);
      const x2 = clamp01(r.x + r.width);
      const y2 = clamp01(r.y + r.height);
      return { x, y, width: x2 - x, height: y2 - y };
    })
    .filter((r) => r.width > 0.0005 && r.height > 0.0005);

  if (valid.length <= 1) return valid;

  valid.sort((a, b) => a.y - b.y || a.x - b.x);

  // Cluster into visual line bands based on vertical overlap / midpoint proximity
  interface LineBand {
    top: number;
    bottom: number;
    items: NormalizedRect[];
  }
  const bands: LineBand[] = [];

  for (const rect of valid) {
    const rTop = rect.y;
    const rBottom = rect.y + rect.height;
    const rMid = rTop + rect.height / 2;

    let target: LineBand | undefined;
    for (let i = bands.length - 1; i >= 0; i--) {
      const band = bands[i];
      const bandH = band.bottom - band.top;
      const bandMid = (band.top + band.bottom) / 2;
      const overlap = Math.min(band.bottom, rBottom) - Math.max(band.top, rTop);
      const minH = Math.min(bandH, rect.height);
      const maxH = Math.max(bandH, rect.height);
      if (overlap >= minH * 0.45 || Math.abs(bandMid - rMid) <= maxH * 0.42) {
        target = band;
        break;
      }
      if (rTop - band.bottom > Math.max(bandH, rect.height) * 1.5) break;
    }

    if (target) {
      target.items.push(rect);
      target.top = Math.min(target.top, rTop);
      target.bottom = Math.max(target.bottom, rBottom);
    } else {
      bands.push({ top: rTop, bottom: rBottom, items: [rect] });
    }
  }

  const merged: NormalizedRect[] = [];
  for (const band of bands) {
    band.items.sort((a, b) => a.x - b.x || a.y - b.y);
    let current = { ...band.items[0] };
    for (let i = 1; i < band.items.length; i++) {
      const next = band.items[i];
      const currentRight = current.x + current.width;
      const gap = next.x - currentRight;
      const maxMergeGap = Math.max(0.024, Math.max(current.height, next.height) * 1.45);
      if (gap <= maxMergeGap) {
        const left = Math.min(current.x, next.x);
        const top = Math.min(current.y, next.y);
        const right = Math.max(currentRight, next.x + next.width);
        const bottom = Math.max(current.y + current.height, next.y + next.height);
        current = { x: left, y: top, width: right - left, height: bottom - top };
      } else {
        merged.push(current);
        current = { ...next };
      }
    }
    merged.push(current);
  }

  merged.sort((a, b) => a.y - b.y || a.x - b.x);
  return merged;
}

export interface SelectionAnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ExtractedSelection {
  pages: HighlightSelection[];
  rawText: string;
  cleanText: string;
  anchorRect: SelectionAnchorRect;
}

function isIgnoredSelectionNode(node: Node): boolean {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  if (!el) return true;
  if (
    el.closest(
      'input, textarea, [contenteditable="true"], [data-selection-toolbar], [data-highlight-popover], button, [aria-hidden="true"]',
    )
  ) {
    return true;
  }
  return false;
}

function clampRangeToElement(range: Range, el: HTMLElement): Range | null {
  try {
    if (!range.intersectsNode(el)) return null;
    const elRange = document.createRange();
    elRange.selectNodeContents(el);

    const subRange = document.createRange();
    if (range.compareBoundaryPoints(Range.START_TO_START, elRange) > 0) {
      subRange.setStart(range.startContainer, range.startOffset);
    } else {
      subRange.setStart(elRange.startContainer, elRange.startOffset);
    }

    if (range.compareBoundaryPoints(Range.END_TO_END, elRange) < 0) {
      subRange.setEnd(range.endContainer, range.endOffset);
    } else {
      subRange.setEnd(elRange.endContainer, elRange.endOffset);
    }

    if (subRange.collapsed) return null;
    return subRange;
  } catch {
    return null;
  }
}

const CLOSING_PUNCT_START_RE = /^[.,;:!?)\]}'”’、。，；：！？）】》]/;
const OPENING_PUNCT_END_RE = /[(\[{‘“（【《]$/;

function boundingRectFromClientRects(rects: DOMRect[]): DOMRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    if (r.width < 0.5 || r.height < 0.5) continue;
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  if (!Number.isFinite(left) || right <= left || bottom <= top) return null;
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/**
 * Extracts text for a page sub-range while inserting spaces/newlines across separate
 * PDF.js `.textLayer` spans (where `Range.prototype.toString()` otherwise glues words).
 */
export function extractRangeTextWithSpanSpacing(subRange: Range, pageEl: HTMLElement): string {
  const doc = pageEl.ownerDocument ?? document;
  const walker = doc.createTreeWalker(pageEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  let acc = '';
  let prevParent: HTMLElement | null = null;
  let prevRect: DOMRect | null = null;

  while (node) {
    if (node.nodeValue && !isIgnoredSelectionNode(node)) {
      try {
        if (subRange.intersectsNode(node)) {
          const nodeRange = doc.createRange();
          nodeRange.selectNodeContents(node);
          if (subRange.compareBoundaryPoints(Range.START_TO_START, nodeRange) > 0) {
            nodeRange.setStart(subRange.startContainer, subRange.startOffset);
          }
          if (subRange.compareBoundaryPoints(Range.END_TO_END, nodeRange) < 0) {
            nodeRange.setEnd(subRange.endContainer, subRange.endOffset);
          }
          if (!nodeRange.collapsed) {
            const piece = nodeRange.toString();
            if (piece) {
              const currParent = node.parentElement;
              const currRect = boundingRectFromClientRects(Array.from(nodeRange.getClientRects()));

              if (
                acc.length > 0 &&
                !/\s$/.test(acc) &&
                !/^\s/.test(piece) &&
                prevParent !== currParent
              ) {
                const isHyphenWrap = /[A-Za-z]-$/.test(acc) && /^[a-z]/.test(piece);
                if (prevRect && currRect) {
                  const prevMidY = prevRect.top + prevRect.height / 2;
                  const currMidY = currRect.top + currRect.height / 2;
                  const maxH = Math.max(prevRect.height, currRect.height);
                  const minH = Math.min(prevRect.height, currRect.height);
                  const sameLine = Math.abs(currMidY - prevMidY) <= maxH * 0.55;
                  const horizGap = currRect.left - prevRect.right;

                  if (!sameLine) {
                    acc += '\n';
                  } else if (isHyphenWrap) {
                    acc += '\n';
                  } else if (
                    horizGap >= Math.max(1, minH * 0.12) ||
                    horizGap < -2 ||
                    currRect.left < prevRect.left - 1
                  ) {
                    if (
                      !CLOSING_PUNCT_START_RE.test(piece) &&
                      !OPENING_PUNCT_END_RE.test(acc)
                    ) {
                      acc += ' ';
                    }
                  }
                } else if (isHyphenWrap) {
                  acc += '\n';
                } else if (
                  !CLOSING_PUNCT_START_RE.test(piece) &&
                  !OPENING_PUNCT_END_RE.test(acc)
                ) {
                  acc += ' ';
                }
              }

              acc += piece;
              if (/\S/.test(piece)) {
                prevParent = currParent;
                prevRect = currRect;
              }
            }
          }
        }
      } catch {
        // Skip nodes that cannot form a valid sub-range
      }
    }
    node = walker.nextNode();
  }

  return acc || subRange.toString();
}

function collectTextNodeRects(subRange: Range, pageEl: HTMLElement): DOMRect[] {
  const rects: DOMRect[] = [];
  const doc = pageEl.ownerDocument ?? document;
  const walker = doc.createTreeWalker(pageEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue && /\S/.test(node.nodeValue) && !isIgnoredSelectionNode(node)) {
      try {
        if (subRange.intersectsNode(node)) {
          const nodeRange = doc.createRange();
          nodeRange.selectNodeContents(node);
          if (subRange.compareBoundaryPoints(Range.START_TO_START, nodeRange) > 0) {
            nodeRange.setStart(subRange.startContainer, subRange.startOffset);
          }
          if (subRange.compareBoundaryPoints(Range.END_TO_END, nodeRange) < 0) {
            nodeRange.setEnd(subRange.endContainer, subRange.endOffset);
          }
          if (!nodeRange.collapsed && /\S/.test(nodeRange.toString())) {
            const clientRects = Array.from(nodeRange.getClientRects());
            for (const cr of clientRects) {
              if (cr.width >= 1 && cr.height >= 1) rects.push(cr);
            }
          }
        }
      } catch {
        // Skip nodes that cannot form a valid sub-range
      }
    }
    node = walker.nextNode();
  }
  return rects;
}

/**
 * Extracts normalized per-page highlight rects and cleaned text from a DOM Selection
 * scoped to `[data-page]` elements inside `container`.
 */
export function extractSelectionFromContainer(
  selection: Selection | null,
  container: HTMLElement | null,
): ExtractedSelection | null {
  if (!selection || !container || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const rawText = selection.toString();
  const cleanText = cleanPdfSelectedText(rawText);
  if (!cleanText) return null;

  const range = selection.getRangeAt(0);
  if (
    isIgnoredSelectionNode(range.startContainer) &&
    isIgnoredSelectionNode(range.endContainer)
  ) {
    return null;
  }

  const pageEls = Array.from(container.querySelectorAll<HTMLElement>('[data-page]'));
  if (pageEls.length === 0) return null;

  const pages: HighlightSelection[] = [];
  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;

  for (const pageEl of pageEls) {
    const pageNumber = Number(pageEl.dataset.page);
    if (!Number.isFinite(pageNumber) || pageNumber <= 0) continue;

    const subRange = clampRangeToElement(range, pageEl);
    if (!subRange) continue;

    const pageText = cleanPdfSelectedText(extractRangeTextWithSpanSpacing(subRange, pageEl));
    if (!pageText) continue;

    const pageRect = pageEl.getBoundingClientRect();
    if (pageRect.width <= 0 || pageRect.height <= 0) continue;

    let clientRects = collectTextNodeRects(subRange, pageEl);
    if (clientRects.length === 0) {
      clientRects = Array.from(subRange.getClientRects()).filter(
        (cr) => cr.width >= 1 && cr.height >= 1,
      );
    }

    const normalized: NormalizedRect[] = [];
    for (const cr of clientRects) {
      const norm = normalizeClientRect(cr, pageRect);
      if (!norm) continue;
      normalized.push(norm);
      minLeft = Math.min(minLeft, Math.max(pageRect.left, cr.left));
      minTop = Math.min(minTop, Math.max(pageRect.top, cr.top));
      maxRight = Math.max(maxRight, Math.min(pageRect.right, cr.right));
      maxBottom = Math.max(maxBottom, Math.min(pageRect.bottom, cr.bottom));
    }

    const mergedRects = mergeNormalizedRects(normalized);
    if (mergedRects.length === 0) continue;

    pages.push({
      pageNumber,
      rects: mergedRects,
      text: pageText,
    });
  }

  if (pages.length === 0) return null;

  let anchorRect: SelectionAnchorRect;
  if (Number.isFinite(minLeft) && maxRight > minLeft && maxBottom > minTop) {
    anchorRect = {
      left: minLeft,
      right: maxRight,
      top: minTop,
      bottom: maxBottom,
      width: maxRight - minLeft,
      height: maxBottom - minTop,
    };
  } else {
    const fallback = range.getBoundingClientRect();
    anchorRect = {
      left: fallback.left,
      right: fallback.right,
      top: fallback.top,
      bottom: fallback.bottom,
      width: fallback.width,
      height: fallback.height,
    };
  }

  return {
    pages,
    rawText,
    cleanText,
    anchorRect,
  };
}

export interface FloatingPosition {
  left: number;
  top: number;
  placement: 'above' | 'below';
}

/**
 * Computes a viewport-clamped position for a floating toolbar or popover anchored to a rect.
 */
export function clampFloatingPosition(
  anchor: SelectionAnchorRect,
  popupWidth: number,
  popupHeight: number,
  options?: {
    preferredPlacement?: 'above' | 'below';
    margin?: number;
    gap?: number;
    viewportWidth?: number;
    viewportHeight?: number;
  },
): FloatingPosition {
  const margin = options?.margin ?? 12;
  const gap = options?.gap ?? 8;
  const vw =
    options?.viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const vh =
    options?.viewportHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 800);
  const preferred = options?.preferredPlacement ?? 'above';

  const maxLeft = Math.max(margin, vw - popupWidth - margin);
  const centeredLeft = anchor.left + anchor.width / 2 - popupWidth / 2;
  const left = Math.min(maxLeft, Math.max(margin, Math.round(centeredLeft)));

  const aboveTop = anchor.top - popupHeight - gap;
  const belowTop = anchor.bottom + gap;
  const fitsAbove = aboveTop >= margin;
  const fitsBelow = belowTop + popupHeight <= vh - margin;

  let placement: 'above' | 'below' = preferred;
  let top: number;

  if (preferred === 'above') {
    if (fitsAbove) {
      top = aboveTop;
      placement = 'above';
    } else if (fitsBelow) {
      top = belowTop;
      placement = 'below';
    } else {
      top = Math.min(Math.max(margin, vh - popupHeight - margin), Math.max(margin, aboveTop));
      placement = 'above';
    }
  } else {
    if (fitsBelow) {
      top = belowTop;
      placement = 'below';
    } else if (fitsAbove) {
      top = aboveTop;
      placement = 'above';
    } else {
      top = Math.min(Math.max(margin, vh - popupHeight - margin), Math.max(margin, belowTop));
      placement = 'below';
    }
  }

  return { left, top: Math.round(top), placement };
}
