import { memo, useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import clsx from 'clsx';
import {
  Crosshair,
  Eye,
  EyeOff,
  Loader2,
  Maximize2,
  Pin,
  Sparkles,
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { ReaderSourceMode, RubyTermMode, TermLookupPayload } from '../../domain/desktop';
import { recropPageRegion } from '../../engine/assetExtractor';
import { parseCaptionLabel } from '../../engine/captionLabel';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import type {
  GlossaryEntry,
  NormalizedRect,
  PageLayoutZones,
  PaperAsset,
  ProtectedZone,
  ReaderMention,
  RichSegment,
} from '../../types/paper';
import { differsFromSourceText } from '../../utils/textCleanup';
import { normalizeMathSymbol } from './InlineMath';
import { OverlayRichText } from './OverlayRichText';

export type VisualZoneKind = 'figure' | 'chart' | 'table' | 'equation' | 'algorithm';
export type PageColumnTag = 'left' | 'right' | 'full';

export interface ReaderBlockFlowItem {
  kind: 'block';
  id: string;
  block: TranslatedBlock;
  rect: NormalizedRect;
  column: PageColumnTag;
}

export interface ReaderAssetFlowItem {
  kind: 'asset';
  id: string;
  asset: PaperAsset;
  zoneKind: VisualZoneKind;
  rect: NormalizedRect;
  sortRect: NormalizedRect;
  column: PageColumnTag;
  captionBlock?: TranslatedBlock;
  fromZone?: boolean;
}

export type ReaderFlowItem = ReaderBlockFlowItem | ReaderAssetFlowItem;

export interface InterleavePageContentParams {
  pageNumber: number;
  blocks: TranslatedBlock[];
  assetsMap?: Record<string, PaperAsset>;
  pageZones?: PageLayoutZones;
  docIsTwoCol?: boolean;
}

const VISUAL_ASSET_KINDS = new Set<PaperAsset['kind']>([
  'figure',
  'table',
  'equation',
  'algorithm',
]);

const VISUAL_ZONE_KINDS = new Set<ProtectedZone['kind']>([
  'figure',
  'chart',
  'table',
  'equation',
  'algorithm',
]);

const MAX_CROPS_PER_DOC = 96;

/**
 * Multi-tab isolated crop cache keyed per PDFDocumentProxy (AGENTS.md Rule #2).
 * Closing a tab releases the document handle and lets GC reclaim all cached PNGs.
 */
const readerCropCache = new WeakMap<PDFDocumentProxy, Map<string, string>>();

function makeCropCacheKey(pageNumber: number, rect: NormalizedRect): string {
  return `${pageNumber}:${rect.x.toFixed(4)},${rect.y.toFixed(4)},${rect.width.toFixed(4)},${rect.height.toFixed(4)}`;
}

export function getCachedReaderCrop(
  pdfDoc: PDFDocumentProxy | null | undefined,
  pageNumber: number,
  rect: NormalizedRect,
): string | undefined {
  if (!pdfDoc) return undefined;
  return readerCropCache.get(pdfDoc)?.get(makeCropCacheKey(pageNumber, rect));
}

function setCachedReaderCrop(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  rect: NormalizedRect,
  dataUrl: string,
): void {
  let docMap = readerCropCache.get(pdfDoc);
  if (!docMap) {
    docMap = new Map();
    readerCropCache.set(pdfDoc, docMap);
  }
  const key = makeCropCacheKey(pageNumber, rect);
  docMap.set(key, dataUrl);
  if (docMap.size > MAX_CROPS_PER_DOC) {
    const oldest = docMap.keys().next().value;
    if (oldest !== undefined) docMap.delete(oldest);
  }
}

export function clearReaderCropCache(pdfDoc?: PDFDocumentProxy): void {
  if (pdfDoc) readerCropCache.delete(pdfDoc);
}

export function rectOverlapRatio(a: NormalizedRect, b: NormalizedRect): number {
  const interW = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const interH = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (interW <= 0 || interH <= 0) return 0;
  const interArea = interW * interH;
  const minArea = Math.min(
    Math.max(1e-6, a.width * a.height),
    Math.max(1e-6, b.width * b.height),
  );
  return interArea / minArea;
}

function horizontalOverlapRatio(a: NormalizedRect, b: NormalizedRect): number {
  const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  if (overlap <= 0) return 0;
  return overlap / Math.max(1e-6, Math.min(a.width, b.width));
}

function normalizeCaptionNum(raw: string): string {
  return raw.trim().toLowerCase().replace(/[–—]/g, '-');
}

function parseAssetKeyFromCaptionText(text: string): {
  key: string;
  label: string;
  kind: 'figure' | 'table' | 'algorithm';
} | null {
  const parsed = parseCaptionLabel(text);
  if (parsed) {
    const prefix = parsed.kind === 'figure' ? 'fig' : 'tab';
    return {
      key: `${prefix}-${normalizeCaptionNum(parsed.number)}`,
      label: parsed.label,
      kind: parsed.kind,
    };
  }
  const algMatch = text
    .trim()
    .match(/^(?:Algorithm|算法)\s*(\d+(?:\.\d+)?)(?:\s*[:：.．—–-]|\s+[A-Z\u4e00-\u9fa5])/i);
  if (algMatch) {
    return {
      key: `alg-${normalizeCaptionNum(algMatch[1])}`,
      label: `Algorithm ${algMatch[1]}`,
      kind: 'algorithm',
    };
  }
  return null;
}

function normalizeForCaptionMatch(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function inferColumn(rect: NormalizedRect, isTwoCol: boolean, explicit?: PageColumnTag): PageColumnTag {
  if (!isTwoCol) return 'full';
  if (explicit) return explicit;
  const right = rect.x + rect.width;
  const center = rect.x + rect.width / 2;
  if (
    rect.width > 0.54 ||
    (rect.x < 0.42 && right > 0.58 && Math.abs(center - 0.5) < 0.14)
  ) {
    return 'full';
  }
  return center < 0.5 ? 'left' : 'right';
}

function rectArea(r: NormalizedRect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

function unionRect(a: NormalizedRect, b: NormalizedRect): NormalizedRect {
  const left = Math.min(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return {
    x: left,
    y: top,
    width: Math.max(0.01, right - left),
    height: Math.max(0.01, bottom - top),
  };
}

function isZoneLargeEnough(zone: ProtectedZone): boolean {
  if (zone.kind === 'equation') {
    return zone.rect.width >= 0.08 && zone.rect.height >= 0.012;
  }
  return zone.rect.width >= 0.08 && zone.rect.height >= 0.02;
}

function fallbackZoneLabel(kind: VisualZoneKind, index: number): string {
  switch (kind) {
    case 'table':
      return `Table (${index})`;
    case 'equation':
      return `Eq. (${index})`;
    case 'algorithm':
      return `Algorithm (${index})`;
    case 'chart':
    case 'figure':
    default:
      return `Figure (${index})`;
  }
}

/**
 * Pure per-page vertical interleaving helper:
 * 1. Collects visual assets from `assetsMap` on `pageNumber` (`figure | table | equation | algorithm`).
 * 2. Appends non-overlapping (`overlap <= 0.30`) visual zones from `pageZones` (`figure | chart | table | equation | algorithm`).
 * 3. Deduplicates caption blocks that belong to visual cards so they render inside `<figcaption>` instead of duplicating in prose.
 * 4. Sorts prose blocks and visual cards in column-aware natural reading order (spanning bands + left column + right column on 2-col pages; y-order on 1-col pages).
 */
export function interleavePageContent({
  pageNumber,
  blocks,
  assetsMap,
  pageZones,
  docIsTwoCol,
}: InterleavePageContentParams): ReaderFlowItem[] {
  const hasExplicitLeft = blocks.some((b) => b.column === 'left');
  const hasExplicitRight = blocks.some((b) => b.column === 'right');
  const isTwoCol =
    pageZones?.isTwoCol ??
    ((hasExplicitLeft && hasExplicitRight) ||
      Boolean(
        docIsTwoCol &&
          blocks.some((b) => b.rect.x + b.rect.width <= 0.52) &&
          blocks.some((b) => b.rect.x >= 0.48),
      ));

  const assetItems: ReaderAssetFlowItem[] = [];
  const usedAssetKeys = new Set<string>();

  // 1. Visual assets already extracted into assetsMap for this page
  if (assetsMap) {
    const pageAssets = Object.values(assetsMap)
      .filter((asset) => asset.pageNumber === pageNumber && VISUAL_ASSET_KINDS.has(asset.kind))
      .sort((a, b) => a.cropRect.y - b.cropRect.y || a.cropRect.x - b.cropRect.x);

    for (const asset of pageAssets) {
      usedAssetKeys.add(asset.key);
      const zoneKind: VisualZoneKind =
        asset.kind === 'table' || asset.kind === 'equation' || asset.kind === 'algorithm'
          ? asset.kind
          : 'figure';
      assetItems.push({
        kind: 'asset',
        id: `asset:${asset.key}`,
        asset,
        zoneKind,
        rect: asset.cropRect,
        sortRect: asset.cropRect,
        column: inferColumn(asset.cropRect, isTwoCol),
      });
    }
  }

  // 1b. Upgrade assetsMap figure/chart/table rects using fuller multi-panel pageZones
  // BEFORE step 2 runs so truncated crops (e.g. Energy Fig. 1 missing a/b, Topological Fig. 1
  // missing top banner, LIGO Fig. 1 tight axis borders) expand to the full visual union
  // and step 2 naturally deduplicates overlapping sub-zones.
  const visualUpgradeZones: Array<{
    rect: NormalizedRect;
    sourceKey?: string;
    kind: VisualZoneKind;
    fromFigureRects?: boolean;
  }> = [];
  if (pageZones?.zones?.length) {
    for (const z of pageZones.zones) {
      if (VISUAL_ZONE_KINDS.has(z.kind) && isZoneLargeEnough(z)) {
        visualUpgradeZones.push({
          rect: z.rect,
          sourceKey: z.sourceKey,
          kind: z.kind as VisualZoneKind,
        });
      }
    }
  }
  if (pageZones?.figureRects?.length) {
    for (const fr of pageZones.figureRects) {
      if (fr.width >= 0.08 && fr.height >= 0.03) {
        visualUpgradeZones.push({ rect: fr, kind: 'figure', fromFigureRects: true });
      }
    }
  }

  const hasNonCaptionProseBetween = (upper: NormalizedRect, lower: NormalizedRect): boolean => {
    const bandTop = upper.y + upper.height;
    const bandBottom = lower.y;
    if (bandBottom <= bandTop + 0.002) return false;
    const minX = Math.min(upper.x, lower.x);
    const maxX = Math.max(upper.x + upper.width, lower.x + lower.width);
    return blocks.some((b) => {
      if (b.isCaption) return false;
      const bCenterY = b.rect.y + b.rect.height / 2;
      if (bCenterY < bandTop || bCenterY > bandBottom) return false;
      const hOverlap = Math.min(maxX, b.rect.x + b.rect.width) - Math.max(minX, b.rect.x);
      return hOverlap > 0.03;
    });
  };

  const isVerticallyAdjacentSubPanel = (a: NormalizedRect, b: NormalizedRect): boolean => {
    const upper = a.y <= b.y ? a : b;
    const lower = a.y <= b.y ? b : a;
    const gap = lower.y - (upper.y + upper.height);
    if (gap < -0.005 || gap > 0.032) return false;
    if (horizontalOverlapRatio(upper, lower) < 0.45) return false;
    return !hasNonCaptionProseBetween(upper, lower);
  };

  const clampPadAwayFromBlocks = (
    base: NormalizedRect,
    padX: number,
    padTop: number,
    padBottom: number,
  ): NormalizedRect => {
    let x0 = Math.max(0, base.x - padX);
    let y0 = Math.max(0, base.y - padTop);
    let x1 = Math.min(1, base.x + base.width + padX);
    let y1 = Math.min(1, base.y + base.height + padBottom);
    const origY0 = base.y;
    const origY1 = base.y + base.height;
    for (const b of blocks) {
      const bx0 = b.rect.x;
      const by0 = b.rect.y;
      const bx1 = b.rect.x + b.rect.width;
      const by1 = b.rect.y + b.rect.height;
      const hOverlap = Math.min(x1, bx1) - Math.max(x0, bx0);
      if (hOverlap > 0.02) {
        if (by1 <= origY0 + 0.002 && by1 > y0) {
          y0 = Math.min(origY0, by1 + 0.002);
        }
        if (by0 >= origY1 - 0.002 && by0 < y1) {
          y1 = Math.max(origY1, by0 - 0.002);
        }
      }
      const vOverlap = Math.min(y1, by1) - Math.max(y0, by0);
      if (vOverlap > 0.015) {
        if (bx1 <= base.x + 0.002 && bx1 > x0) {
          x0 = Math.min(base.x, bx1 + 0.002);
        }
        if (bx0 >= base.x + base.width - 0.002 && bx0 < x1) {
          x1 = Math.max(base.x + base.width, bx0 - 0.002);
        }
      }
    }
    return {
      x: x0,
      y: y0,
      width: Math.max(0.01, x1 - x0),
      height: Math.max(0.01, y1 - y0),
    };
  };

  for (const existing of assetItems) {
    if (
      existing.zoneKind !== 'figure' &&
      existing.zoneKind !== 'chart' &&
      existing.zoneKind !== 'table'
    ) {
      continue;
    }
    const origRect = existing.rect;
    let mergedRect = origRect;
    let expandedByZone = false;
    let matchedFigureRect = false;

    for (let pass = 0; pass < 2; pass += 1) {
      let passChanged = false;
      for (const uz of visualUpgradeZones) {
        const sameCategory =
          existing.zoneKind === 'table'
            ? uz.kind === 'table'
            : uz.kind === 'figure' || uz.kind === 'chart';
        if (!sameCategory) continue;
        const keyMatch = Boolean(uz.sourceKey && uz.sourceKey === existing.asset.key);
        const overlapMatch = rectOverlapRatio(uz.rect, mergedRect) > 0.3 + 1e-6;
        const adjacentPanelMatch =
          (existing.zoneKind === 'figure' || existing.zoneKind === 'chart') &&
          (!uz.sourceKey || uz.sourceKey === existing.asset.key) &&
          isVerticallyAdjacentSubPanel(uz.rect, mergedRect) &&
          !assetItems.some(
            (other) =>
              other !== existing &&
              rectOverlapRatio(uz.rect, other.rect) > 0.3 + 1e-6,
          );
        if (!keyMatch && !overlapMatch && !adjacentPanelMatch) continue;
        const nextRect = unionRect(mergedRect, uz.rect);
        if (
          Math.abs(nextRect.x - mergedRect.x) > 1e-5 ||
          Math.abs(nextRect.y - mergedRect.y) > 1e-5 ||
          Math.abs(nextRect.width - mergedRect.width) > 1e-5 ||
          Math.abs(nextRect.height - mergedRect.height) > 1e-5
        ) {
          mergedRect = nextRect;
          passChanged = true;
        }
        expandedByZone = true;
        if (uz.fromFigureRects) matchedFigureRect = true;
      }
      if (!passChanged) break;
    }

    const edgeGain = Math.max(
      origRect.x - mergedRect.x,
      origRect.y - mergedRect.y,
      mergedRect.x + mergedRect.width - (origRect.x + origRect.width),
      mergedRect.y + mergedRect.height - (origRect.y + origRect.height),
    );
    const areaGain = rectArea(mergedRect) / Math.max(1e-6, rectArea(origRect)) - 1;
    const isFigureLike = existing.zoneKind === 'figure' || existing.zoneKind === 'chart';

    if ((expandedByZone && (edgeGain > 0.008 || areaGain > 0.06)) || (isFigureLike && matchedFigureRect)) {
      const finalRect = isFigureLike
        ? clampPadAwayFromBlocks(mergedRect, 0.014, 0.01, 0.006)
        : mergedRect;
      const changedMaterially =
        Math.abs(finalRect.x - origRect.x) > 0.004 ||
        Math.abs(finalRect.y - origRect.y) > 0.004 ||
        Math.abs(finalRect.width - origRect.width) > 0.004 ||
        Math.abs(finalRect.height - origRect.height) > 0.004;
      if (changedMaterially) {
        existing.rect = finalRect;
        existing.sortRect = finalRect;
        existing.column = inferColumn(finalRect, isTwoCol);
        existing.asset = {
          ...existing.asset,
          cropRect: finalRect,
          imageUrl: undefined,
        };
      }
    }
  }

  // 2. Non-overlapping (overlap <= 0.30) visual zones from zonesByPage
  if (pageZones?.zones?.length) {
    let zoneCounter = 0;
    const sortedZones = [...pageZones.zones]
      .filter((z) => VISUAL_ZONE_KINDS.has(z.kind) && isZoneLargeEnough(z))
      .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);

    for (const zone of sortedZones) {
      if (zone.sourceKey && usedAssetKeys.has(zone.sourceKey)) continue;
      const overlapsExisting = assetItems.some(
        (existing) => rectOverlapRatio(zone.rect, existing.rect) > 0.3 + 1e-6,
      );
      if (overlapsExisting) continue;

      zoneCounter += 1;
      const zoneKind = zone.kind as VisualZoneKind;
      const syntheticKey = zone.sourceKey || `zone-p${pageNumber}-${zoneKind}-${zoneCounter}`;
      const assetKind: PaperAsset['kind'] = zoneKind === 'chart' ? 'figure' : zoneKind;
      const syntheticAsset: PaperAsset = {
        key: syntheticKey,
        kind: assetKind,
        label: fallbackZoneLabel(zoneKind, zoneCounter),
        caption: '',
        pageNumber,
        cropRect: zone.rect,
      };
      usedAssetKeys.add(syntheticKey);
      assetItems.push({
        kind: 'asset',
        id: `asset:${syntheticKey}`,
        asset: syntheticAsset,
        zoneKind,
        rect: zone.rect,
        sortRect: zone.rect,
        column: inferColumn(zone.rect, isTwoCol),
        fromZone: true,
      });
    }
  }

  // 3. Match & deduplicate caption blocks belonging to figure / table / algorithm cards
  const consumedCaptionIds = new Set<string>();
  const captionCandidates = blocks.filter(
    (b) => b.isCaption || parseAssetKeyFromCaptionText(b.text) !== null,
  );
  const captionableAssets = assetItems.filter((item) => item.zoneKind !== 'equation');

  const attachCaption = (target: ReaderAssetFlowItem, block: TranslatedBlock) => {
    target.captionBlock = block;
    consumedCaptionIds.add(block.id);
    const parsed = parseAssetKeyFromCaptionText(block.text);
    if (target.fromZone && parsed) {
      target.asset = {
        ...target.asset,
        label: parsed.label,
        caption: block.text,
      };
    } else if (!target.asset.caption) {
      target.asset = {
        ...target.asset,
        caption: block.text,
      };
    }
    const mergedRect = unionRect(target.rect, block.rect);
    target.sortRect = mergedRect;
    target.column = inferColumn(mergedRect, isTwoCol);
  };

  // Pass 3a: Exact caption key / label / caption-text match
  for (const block of captionCandidates) {
    if (consumedCaptionIds.has(block.id)) continue;
    const parsed = parseAssetKeyFromCaptionText(block.text);
    const normBlock = normalizeForCaptionMatch(block.text);

    let matched: ReaderAssetFlowItem | undefined;
    if (parsed) {
      matched = captionableAssets.find(
        (item) =>
          !item.captionBlock &&
          (item.asset.key.toLowerCase() === parsed.key ||
            item.asset.label.toLowerCase() === parsed.label.toLowerCase()),
      );
    }
    if (!matched && normBlock.length >= 12) {
      matched = captionableAssets.find((item) => {
        if (item.captionBlock || !item.asset.caption) return false;
        const normCap = normalizeForCaptionMatch(item.asset.caption);
        return (
          normCap === normBlock ||
          normCap.startsWith(normBlock.slice(0, 32)) ||
          normBlock.startsWith(normCap.slice(0, 32))
        );
      });
    }
    if (matched) {
      attachCaption(matched, block);
    }
  }

  // Pass 3b: Spatial proximity match for unmatched caption blocks & unmatched figure/table cards
  const proseRects = blocks
    .filter((b) => !b.isCaption && !consumedCaptionIds.has(b.id))
    .map((b) => b.rect);

  for (const block of captionCandidates) {
    if (consumedCaptionIds.has(block.id)) continue;
    const parsed = parseAssetKeyFromCaptionText(block.text);
    const bTop = block.rect.y;
    const bBottom = block.rect.y + block.rect.height;

    let bestItem: ReaderAssetFlowItem | undefined;
    let bestDist = Infinity;

    for (const item of captionableAssets) {
      if (item.captionBlock) continue;
      if (parsed && item.zoneKind !== 'chart') {
        const expectedKind = parsed.kind;
        if (expectedKind !== item.asset.kind) continue;
      }

      const hOverlap = horizontalOverlapRatio(block.rect, item.rect);
      const bothCentered =
        Math.abs(block.rect.x + block.rect.width / 2 - (item.rect.x + item.rect.width / 2)) <= 0.18;
      if (hOverlap < 0.2 && !bothCentered) continue;

      const aTop = item.rect.y;
      const aBottom = item.rect.y + item.rect.height;
      const belowGap = bTop - aBottom;
      const aboveGap = aTop - bBottom;

      let gap = Infinity;
      let bandTop = 0;
      let bandBottom = 0;
      if (belowGap >= -0.025 && belowGap <= 0.095) {
        gap = Math.abs(belowGap);
        bandTop = aBottom;
        bandBottom = bTop;
      } else if (aboveGap >= -0.025 && aboveGap <= 0.095) {
        gap = Math.abs(aboveGap) + (item.zoneKind === 'table' ? 0 : 0.01);
        bandTop = bBottom;
        bandBottom = aTop;
      }
      if (!Number.isFinite(gap)) continue;

      const blockedByProse =
        bandBottom - bandTop > 0.015 &&
        proseRects.some((pr) => {
          const cy = pr.y + pr.height / 2;
          return cy > bandTop + 0.004 && cy < bandBottom - 0.004 && horizontalOverlapRatio(pr, item.rect) >= 0.25;
        });
      if (blockedByProse) continue;

      if (gap < bestDist) {
        bestDist = gap;
        bestItem = item;
      }
    }

    if (bestItem) {
      attachCaption(bestItem, block);
    }
  }

  // 4. Combine remaining prose blocks + visual cards into natural reading order
  const blockItems: ReaderBlockFlowItem[] = blocks
    .filter((b) => !consumedCaptionIds.has(b.id))
    .map((block) => ({
      kind: 'block',
      id: block.id,
      block,
      rect: block.rect,
      column: inferColumn(block.rect, isTwoCol, block.column),
    }));

  const allItems: ReaderFlowItem[] = [...blockItems, ...assetItems];
  const itemSortRect = (item: ReaderFlowItem): NormalizedRect =>
    item.kind === 'asset' ? item.sortRect : item.rect;

  const compareY = (a: ReaderFlowItem, b: ReaderFlowItem): number => {
    const ra = itemSortRect(a);
    const rb = itemSortRect(b);
    const dy = ra.y - rb.y;
    if (Math.abs(dy) > 0.006) return dy;
    // At virtually identical y, keep headings before assets, and assets before same-y body
    if (a.kind !== b.kind) {
      if (a.kind === 'block' && a.block.isHeading) return -1;
      if (b.kind === 'block' && b.block.isHeading) return 1;
    }
    return ra.x - rb.x;
  };

  if (!isTwoCol) {
    return allItems.sort(compareY);
  }

  // Column-aware band interleaving for 2-column academic layouts:
  // Partition vertically around spanning ('full') items so top-spanning titles/figures come first,
  // then left-column prose+assets in y-order, then right-column prose+assets in y-order,
  // then bottom-spanning figures/tables.
  const fullItems = allItems.filter((item) => item.column === 'full').sort(compareY);
  const colItems = allItems.filter((item) => item.column !== 'full');

  if (fullItems.length === 0) {
    const left = colItems.filter((i) => i.column === 'left').sort(compareY);
    const right = colItems.filter((i) => i.column === 'right').sort(compareY);
    return [...left, ...right];
  }

  const bands: Array<{ left: ReaderFlowItem[]; right: ReaderFlowItem[] }> = Array.from(
    { length: fullItems.length + 1 },
    () => ({ left: [], right: [] }),
  );

  for (const item of colItems) {
    const r = itemSortRect(item);
    const cy = r.y + r.height / 2;
    let bandIdx = fullItems.length;
    for (let i = 0; i < fullItems.length; i += 1) {
      const fr = itemSortRect(fullItems[i]);
      const fCy = fr.y + fr.height / 2;
      if (cy < fCy) {
        bandIdx = i;
        break;
      }
    }
    if (item.column === 'left') bands[bandIdx].left.push(item);
    else bands[bandIdx].right.push(item);
  }

  const ordered: ReaderFlowItem[] = [];
  for (let i = 0; i <= fullItems.length; i += 1) {
    bands[i].left.sort(compareY);
    bands[i].right.sort(compareY);
    ordered.push(...bands[i].left, ...bands[i].right);
    if (i < fullItems.length) {
      ordered.push(fullItems[i]);
    }
  }
  return ordered;
}

/**
 * Shared fallback payload builder for clicks on rich segments in case an upstream
 * OverlayRichText build does not emit `onTermClick` directly yet.
 */
export function buildFallbackTermPayloadFromClick(
  target: HTMLElement,
  block: TranslatedBlock,
  glossaryMap: Record<string, GlossaryEntry>,
): { payload: TermLookupPayload; anchor: HTMLElement } | null {
  const segEl = target.closest<HTMLElement>(
    '[data-segment-kind="ruby"], [data-segment-kind="glossary"], [data-segment-kind="math"]',
  );
  if (!segEl) return null;

  const segKind = segEl.getAttribute('data-segment-kind');
  const segments: RichSegment[] = block.segments ?? [];

  if (segKind === 'math') {
    const raw = (
      segEl.getAttribute('data-math-symbol') ||
      segEl.getAttribute('data-math-raw') ||
      segEl.querySelector<HTMLElement>('[data-math-symbol]')?.getAttribute('data-math-symbol') ||
      segEl.textContent ||
      ''
    ).trim();
    const symbol = normalizeMathSymbol(raw) || raw;
    if (!symbol) return null;
    const matchedGloss = glossaryMap[symbol];
    return {
      anchor: segEl,
      payload: {
        key: `sym:${symbol}`,
        sourceKind: 'math',
        zh: symbol,
        en: matchedGloss?.expansion || symbol,
        symbol,
        glossaryEntry: matchedGloss,
        sourcePage: block.pageNumber,
        sourceRect: block.rect,
        sourceBlockId: block.id,
        sourceBlockText: block.text,
        translatedBlockText: block.translated,
      },
    };
  }

  if (segKind === 'ruby') {
    const rtText = segEl.querySelector('rt')?.textContent?.trim() ?? '';
    const rawText = (segEl.textContent ?? '').trim();
    const baseText = rtText
      ? rawText
          .replace(`(${rtText})`, '')
          .replace(rtText, '')
          .trim()
      : rawText;
    const matchedSeg = segments.find(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> =>
        s.kind === 'ruby' &&
        (s.text === baseText || (Boolean(rtText) && s.ruby.trim() === rtText)),
    );
    const zh = matchedSeg?.text || baseText;
    const en = matchedSeg?.ruby || rtText || zh;
    if (!zh) return null;
    const glossaryEntry = matchedSeg?.entry ?? glossaryMap[en];
    const termId = matchedSeg?.termId;
    return {
      anchor: segEl,
      payload: {
        key: termId
          ? `id:${termId}`
          : glossaryEntry
            ? `gloss:${glossaryEntry.term}`
            : `lex:${en.toLowerCase()}`,
        sourceKind: glossaryEntry ? 'glossary' : 'lexicon',
        termId,
        zh,
        en,
        glossaryEntry,
        sourcePage: block.pageNumber,
        sourceRect: block.rect,
        sourceBlockId: block.id,
        sourceBlockText: block.text,
        translatedBlockText: block.translated,
      },
    };
  }

  if (segKind === 'glossary') {
    const label = (segEl.textContent ?? '').trim();
    const matchedSeg = segments.find(
      (s): s is Extract<RichSegment, { kind: 'glossary' }> =>
        s.kind === 'glossary' && (s.label === label || s.term === label),
    );
    const term = matchedSeg?.term || label;
    if (!term) return null;
    const entry = matchedSeg?.entry ?? glossaryMap[term];
    return {
      anchor: segEl,
      payload: {
        key: `gloss:${term}`,
        sourceKind: 'glossary',
        zh: matchedSeg?.label || label || term,
        en: entry?.expansion || term,
        glossaryEntry: entry,
        sourcePage: block.pageNumber,
        sourceRect: block.rect,
        sourceBlockId: block.id,
        sourceBlockText: block.text,
        translatedBlockText: block.translated,
      },
    };
  }

  return null;
}

export interface ReaderAssetCardProps {
  item: ReaderAssetFlowItem;
  pdfDoc: PDFDocumentProxy | null;
  shouldLoadCrop?: boolean;
  isPinned?: boolean;
  isHighlighted?: boolean;
  readerSourceMode: ReaderSourceMode;
  rubyTermMode: RubyTermMode;
  glossaryMap: Record<string, GlossaryEntry>;
  onPinAsset: (asset: PaperAsset) => void;
  onExplainAsset: (asset: PaperAsset) => void;
  onLocateInPdf: (page: number, rect?: NormalizedRect) => void;
  onMentionHover: (mention: ReaderMention, el: HTMLElement) => void;
  onMentionLeave: () => void;
  onMentionClick: (mention: ReaderMention, el: HTMLElement) => void;
  onTermClick: (payload: TermLookupPayload, el: HTMLElement) => void;
}

export const ReaderAssetCard = memo(function ReaderAssetCard({
  item,
  pdfDoc,
  shouldLoadCrop = true,
  isPinned = false,
  isHighlighted = false,
  readerSourceMode,
  rubyTermMode,
  glossaryMap,
  onPinAsset,
  onExplainAsset,
  onLocateInPdf,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
  onTermClick,
}: ReaderAssetCardProps) {
  const { t } = useI18n();
  const theme = usePreferencesStore((s) => s.theme);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);

  const { asset, zoneKind, captionBlock } = item;
  const cachedCrop = useMemo(
    () =>
      asset.imageUrl
        ? asset.imageUrl
        : getCachedReaderCrop(pdfDoc, asset.pageNumber, asset.cropRect),
    [asset.imageUrl, pdfDoc, asset.pageNumber, asset.cropRect],
  );

  const [lazyCropUrl, setLazyCropUrl] = useState<string | undefined>(cachedCrop);
  const [cropLoading, setCropLoading] = useState(false);
  const [cropFailed, setCropFailed] = useState(false);
  const [captionOriginalOpen, setCaptionOriginalOpen] = useState(false);

  useEffect(() => {
    setLazyCropUrl(cachedCrop);
    setCropFailed(false);
  }, [cachedCrop]);

  useEffect(() => {
    if (asset.imageUrl || cachedCrop || !shouldLoadCrop || !pdfDoc) return;
    const controller = new AbortController();
    setCropLoading(true);
    setCropFailed(false);

    void recropPageRegion(pdfDoc, asset.pageNumber, asset.cropRect, 2, controller.signal)
      .then((dataUrl) => {
        if (controller.signal.aborted) return;
        if (dataUrl) {
          setCachedReaderCrop(pdfDoc, asset.pageNumber, asset.cropRect, dataUrl);
          setLazyCropUrl(dataUrl);
        } else {
          setCropFailed(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCropFailed(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setCropLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [asset.imageUrl, asset.pageNumber, asset.cropRect, cachedCrop, pdfDoc, shouldLoadCrop]);

  const resolvedImageUrl = asset.imageUrl || lazyCropUrl;
  const resolvedAsset: PaperAsset = useMemo(
    () => (resolvedImageUrl && !asset.imageUrl ? { ...asset, imageUrl: resolvedImageUrl } : asset),
    [asset, resolvedImageUrl],
  );

  const openLightbox = useCallback(() => {
    if (!resolvedImageUrl) return;
    useOverlayStore.getState().setLightboxItem({
      imageUrl: resolvedImageUrl,
      title: asset.label,
      subtitle: captionBlock?.translated || captionBlock?.text || asset.caption || undefined,
      pageNumber: asset.pageNumber,
      kind: asset.kind,
    });
  }, [resolvedImageUrl, asset.label, asset.caption, asset.pageNumber, asset.kind, captionBlock]);

  const handleCaptionRichMentionClick = useCallback(
    (mention: ReaderMention, anchor: HTMLElement) => {
      if ('targetKeys' in mention) {
        onMentionClick(mention, anchor);
        return;
      }
      if (!captionBlock) {
        onMentionClick(mention, anchor);
        return;
      }
      const entry = glossaryMap[mention.term];
      onTermClick(
        {
          key: `gloss:${mention.term}`,
          sourceKind: 'glossary',
          zh: mention.rawText || mention.term,
          en: entry?.expansion || mention.term,
          glossaryEntry: entry,
          sourcePage: captionBlock.pageNumber,
          sourceRect: captionBlock.rect,
          sourceBlockId: captionBlock.id,
          sourceBlockText: captionBlock.text,
          translatedBlockText: captionBlock.translated,
        },
        anchor,
      );
    },
    [captionBlock, glossaryMap, onMentionClick, onTermClick],
  );

  const handleCaptionContainerClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      if (!captionBlock) return;
      if (window.getSelection()?.toString().trim()) return;
      const fallback = buildFallbackTermPayloadFromClick(
        e.target as HTMLElement,
        captionBlock,
        glossaryMap,
      );
      if (fallback) {
        e.stopPropagation();
        onTermClick(fallback.payload, fallback.anchor);
      }
    },
    [captionBlock, glossaryMap, onTermClick],
  );

  const kindLabel = useMemo(() => {
    switch (zoneKind) {
      case 'table':
        return t('kind.table');
      case 'equation':
        return t('kind.equation');
      case 'algorithm':
        return t('kind.algorithm');
      case 'chart':
      case 'figure':
      default:
        return t('kind.figure');
    }
  }, [zoneKind, t]);

  const useFigureMatte = keepFigureColor && (zoneKind === 'figure' || zoneKind === 'chart');

  // Matte surface attenuation strictly for figures/charts in Dark & Sepia so zero harsh white glare
  const figureImageStyle = useMemo(() => {
    if (!useFigureMatte) return undefined;
    if (theme === 'dark') {
      return { filter: 'brightness(0.92) contrast(0.97)' };
    }
    if (theme === 'sepia') {
      return { filter: 'brightness(0.97) sepia(0.05)' };
    }
    return undefined;
  }, [theme, useFigureMatte]);

  // Display equations: compact centered journal-style mathematical plaque with zero heavy chrome
  if (zoneKind === 'equation') {
    return (
      <figure
        data-reader-asset-key={asset.key}
        data-reader-asset-kind="equation"
        className={clsx(
          'group/eq relative my-5 flex flex-col items-center rounded-xl px-4 py-3 transition-all',
          isHighlighted
            ? 'bg-paper-goldbg/40 ring-2 ring-paper-gold/60'
            : 'bg-paper-surface hover:bg-paper-bg/55',
        )}
      >
        <div className="flex w-full items-center justify-center">
          {resolvedImageUrl ? (
            <button
              type="button"
              onClick={openLightbox}
              title={t('peek.enlarge')}
              aria-label={t('asset.enlarge', { name: asset.label })}
              className="mx-auto block max-w-full cursor-zoom-in overflow-hidden rounded-md bg-paper-bg p-1 transition hover:opacity-95 focus-visible:outline-none"
            >
              <img
                src={resolvedImageUrl}
                alt={asset.label}
                className="pdf-image mx-auto max-h-36 max-w-full object-contain"
              />
            </button>
          ) : cropLoading ? (
            <div className="flex h-14 w-full max-w-md items-center justify-center gap-2 rounded-lg bg-paper-bg/60 text-xs text-paper-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-paper-gold" />
              <span>{t('pin.restoring')}</span>
            </div>
          ) : (
            <div className="flex h-12 items-center gap-2 text-xs text-paper-muted">
              <span className="font-mono">{asset.label}</span>
              <span>·</span>
              <span>{t('notes.noImage')}</span>
            </div>
          )}
        </div>

        {/* Quiet hover-revealed action bar for display equations */}
        <div className="mt-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover/eq:opacity-100 group-focus-within/eq:opacity-100">
          <span className="mr-1 font-mono text-[10.5px] text-paper-muted">{asset.label}</span>
          <button
            type="button"
            onClick={() => onPinAsset(resolvedAsset)}
            title={t('asset.pinName', { name: asset.label })}
            className={clsx(
              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition',
              isPinned
                ? 'bg-paper-goldbg text-paper-goldtext'
                : 'text-paper-muted hover:bg-paper-card hover:text-paper-ink',
            )}
          >
            <Pin className="h-3 w-3" />
            <span>{isPinned ? t('pin.pinned') : t('common.pin')}</span>
          </button>
          <button
            type="button"
            onClick={() => onExplainAsset(resolvedAsset)}
            title={t('explain.assetAction')}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-paper-muted transition hover:bg-paper-card hover:text-paper-goldtext"
          >
            <Sparkles className="h-3 w-3" />
            <span>{t('explain.action')}</span>
          </button>
          <button
            type="button"
            onClick={() => onLocateInPdf(asset.pageNumber, asset.cropRect)}
            title={t('readerMode.locatePdf', { page: asset.pageNumber })}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-paper-muted transition hover:bg-paper-card hover:text-paper-ink"
          >
            <Crosshair className="h-3 w-3" />
            <span>{t('common.locate')}</span>
          </button>
        </div>
      </figure>
    );
  }

  const hasTranslatedCaption = Boolean(
    captionBlock?.translated && differsFromSourceText(captionBlock.text, captionBlock.translated),
  );
  const showOriginalCaption =
    hasTranslatedCaption && (readerSourceMode === 'bilingual' || captionOriginalOpen);

  return (
    <figure
      data-reader-asset-key={asset.key}
      data-reader-asset-kind={zoneKind}
      className={clsx(
        'my-7 overflow-hidden rounded-xl border bg-paper-card transition-all',
        isHighlighted
          ? 'border-paper-gold shadow-paper ring-2 ring-paper-gold/45'
          : 'border-paper-border/85 shadow-paper',
      )}
    >
      {/* Editorial Card Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-paper-border/65 bg-paper-bg/55 px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 rounded border border-paper-goldborder/80 bg-paper-goldbg px-1.5 py-0.5 text-[10.5px] font-semibold text-paper-goldtext">
            {kindLabel}
          </span>
          <span className="truncate text-xs font-semibold text-paper-ink">{asset.label}</span>
          <span className="shrink-0 font-mono text-[10.5px] text-paper-muted">
            {t('reader.page', { page: asset.pageNumber })}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {resolvedImageUrl && (
            <button
              type="button"
              onClick={openLightbox}
              title={t('asset.enlarge', { name: asset.label })}
              aria-label={t('asset.enlarge', { name: asset.label })}
              className="rounded-md p-1 text-paper-muted transition hover:bg-paper-card hover:text-paper-ink"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => onPinAsset(resolvedAsset)}
            title={t('asset.pinName', { name: asset.label })}
            className={clsx(
              'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition',
              isPinned
                ? 'bg-paper-goldbg text-paper-goldtext'
                : 'text-paper-muted hover:bg-paper-card hover:text-paper-ink',
            )}
          >
            <Pin className="h-3 w-3" />
            <span>{isPinned ? t('pin.pinned') : t('common.pin')}</span>
          </button>

          <button
            type="button"
            onClick={() => onExplainAsset(resolvedAsset)}
            title={t('explain.assetAction')}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-paper-muted transition hover:bg-paper-card hover:text-paper-goldtext"
          >
            <Sparkles className="h-3 w-3 text-paper-gold" />
            <span>{t('explain.action')}</span>
          </button>

          <button
            type="button"
            onClick={() => onLocateInPdf(asset.pageNumber, asset.cropRect)}
            title={t('readerMode.locatePdf', { page: asset.pageNumber })}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-paper-muted transition hover:bg-paper-card hover:text-paper-ink"
          >
            <Crosshair className="h-3 w-3" />
            <span>{t('common.locate')}</span>
          </button>
        </div>
      </div>

      {/* Soft-Matte Cropped Image Canvas */}
      <div className="flex items-center justify-center bg-paper-bg/30 p-3 sm:p-4">
        {resolvedImageUrl ? (
          <button
            type="button"
            data-figure-matte={useFigureMatte ? 'true' : 'false'}
            onClick={openLightbox}
            title={t('peek.enlarge')}
            aria-label={t('asset.enlarge', { name: asset.label })}
            className={clsx(
              'group/img relative block max-w-full cursor-zoom-in overflow-hidden rounded-lg transition focus-visible:outline-none',
              theme === 'dark'
                ? 'ring-1 ring-white/10'
                : 'ring-1 ring-paper-border/80',
              useFigureMatte
                ? theme === 'dark'
                  ? 'bg-[#e8e3da]'
                  : 'bg-[#f6f5f2]'
                : 'bg-paper-bg',
            )}
          >
            <img
              src={resolvedImageUrl}
              alt={asset.label}
              style={figureImageStyle}
              className={clsx(
                'mx-auto max-h-[540px] max-w-full object-contain transition-transform duration-150 group-hover/img:scale-[1.005]',
                !useFigureMatte && 'pdf-image',
              )}
            />
          </button>
        ) : cropLoading ? (
          <div
            data-reader-asset-loading="true"
            style={{
              aspectRatio: String(
                asset.cropRect.width > 0.01 && asset.cropRect.height > 0.01
                  ? Math.max(
                      0.5,
                      Math.min(3.8, asset.cropRect.width / (asset.cropRect.height * 1.32)),
                    )
                  : 1.8,
              ),
              maxHeight: '540px',
            }}
            className="flex min-h-[120px] w-full items-center justify-center gap-2 rounded-lg border border-dashed border-paper-border bg-paper-bg/50 text-xs text-paper-muted"
          >
            <Loader2 className="h-4 w-4 animate-spin text-paper-gold" />
            <span>{t('pin.restoring')}</span>
          </div>
        ) : (
          <div className="flex h-28 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-paper-border bg-paper-bg/50 text-xs text-paper-muted">
            <span>{cropFailed ? t('notes.noImage') : t('pin.noPreview')}</span>
            <button
              type="button"
              onClick={() => onLocateInPdf(asset.pageNumber, asset.cropRect)}
              className="inline-flex items-center gap-1 rounded-md border border-paper-border bg-paper-card px-2.5 py-1 text-[11px] font-medium text-paper-ink transition hover:border-paper-gold"
            >
              <Crosshair className="h-3 w-3 text-paper-gold" />
              <span>{t('readerMode.locatePdf', { page: asset.pageNumber })}</span>
            </button>
          </div>
        )}
      </div>

      {/* Deduplicated Editorial Caption */}
      {(captionBlock || asset.caption) && (
        <figcaption
          onClick={handleCaptionContainerClick}
          className="group/cap border-t border-paper-border/60 bg-paper-bg/25 px-4 py-3 text-paper-ink/90"
        >
          {captionBlock ? (
            <>
              <div className="font-serif text-[13.5px] leading-[1.72] text-justify [text-justify:inter-ideograph] [line-break:strict]">
                <OverlayRichText
                  text={captionBlock.translated ?? captionBlock.text}
                  segments={captionBlock.segments}
                  rubyTermMode={rubyTermMode}
                  isHeading={false}
                  blockContext={{
                    pageNumber: captionBlock.pageNumber,
                    blockId: captionBlock.id,
                    rect: captionBlock.rect,
                    sourceText: captionBlock.text,
                    translatedText: captionBlock.translated,
                  }}
                  onMentionHover={onMentionHover}
                  onMentionLeave={onMentionLeave}
                  onMentionClick={handleCaptionRichMentionClick}
                  onTermClick={onTermClick}
                />
              </div>

              {hasTranslatedCaption && readerSourceMode === 'translated' && (
                <div className="mt-1.5 flex justify-end">
                  <button
                    type="button"
                    aria-expanded={captionOriginalOpen}
                    onClick={(e) => {
                      e.stopPropagation();
                      setCaptionOriginalOpen((prev) => !prev);
                    }}
                    className={clsx(
                      'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[11px] font-medium text-paper-muted transition hover:bg-paper-card hover:text-paper-ink',
                      captionOriginalOpen
                        ? 'opacity-100'
                        : 'opacity-0 group-hover/cap:opacity-100 group-focus-within/cap:opacity-100 focus-visible:opacity-100',
                    )}
                  >
                    {captionOriginalOpen ? (
                      <>
                        <EyeOff className="h-3 w-3" />
                        <span>{t('readerMode.hideOriginal')}</span>
                      </>
                    ) : (
                      <>
                        <Eye className="h-3 w-3" />
                        <span>{t('readerMode.showOriginal')}</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {showOriginalCaption && (
                <p
                  data-reader-original-text={captionBlock.id}
                  className="mt-2 border-l-2 border-paper-goldborder/75 pl-3 font-sans text-[12.5px] leading-[1.58] text-paper-muted"
                >
                  {captionBlock.text}
                </p>
              )}
            </>
          ) : (
            <p className="font-sans text-[13px] leading-[1.6] text-paper-muted">{asset.caption}</p>
          )}
        </figcaption>
      )}
    </figure>
  );
});
