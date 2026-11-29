import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  LayoutParserConfig,
  ParsedLayoutZone,
  ParsedPageLayout,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import type {
  NormalizedRect,
  PageLayoutZones,
  ProtectedZone,
  ProtectedZoneKind,
} from '../types/paper';

function mapVisualKindToProtected(kind: ParsedLayoutZone['kind']): ProtectedZoneKind | null {
  switch (kind) {
    case 'figure':
    case 'chart':
    case 'table':
    case 'equation':
    case 'algorithm':
    case 'caption':
      return kind;
    case 'footnote':
      return 'header_footer';
    default:
      return null;
  }
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function normalizeRect(rect: NormalizedRect): NormalizedRect | null {
  const x = clampUnit(rect.x);
  const y = clampUnit(rect.y);
  const width = Math.min(1 - x, Math.max(0, Number.isFinite(rect.width) ? rect.width : 0));
  const height = Math.min(1 - y, Math.max(0, Number.isFinite(rect.height) ? rect.height : 0));
  if (width <= 0.002 || height <= 0.002) return null;
  return { x, y, width, height };
}

/**
 * Maps a `ParsedPageLayout` returned by `refpin-backend` (ONNX or External API)
 * into RefPin's per-page `PageLayoutZones` consumed by `pdfParagraphs` and overlay rendering.
 */
export function mapParsedLayoutToPageZones(
  parsed: ParsedPageLayout,
  existing?: PageLayoutZones,
): PageLayoutZones {
  const zones: ProtectedZone[] = [];
  const figureRects: NormalizedRect[] = [];

  for (let i = 0; i < parsed.zones.length; i += 1) {
    const raw = parsed.zones[i];
    const mappedKind = mapVisualKindToProtected(raw.kind);
    if (!mappedKind) continue;
    const rect = normalizeRect(raw.rect);
    if (!rect) continue;
    zones.push({
      kind: mappedKind,
      rect,
      sourceKey: `visual-${parsed.engine}-${parsed.pageNumber}-${i}`,
    });
    if (mappedKind === 'figure' || mappedKind === 'chart' || mappedKind === 'table') {
      figureRects.push(rect);
    }
  }

  return {
    pageNumber: parsed.pageNumber,
    isTwoCol: existing?.isTwoCol ?? false,
    zones: zones.length > 0 ? zones : (existing?.zones ?? []),
    figureRects: figureRects.length > 0 ? figureRects : (existing?.figureRects ?? []),
  };
}

export async function renderPdfPageToPngBytes(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  targetMaxDim = 1280,
): Promise<{ pngBytes: Uint8Array; pageWidthPt: number; pageHeightPt: number }> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const maxSide = Math.max(baseViewport.width, baseViewport.height, 1);
  const renderScale = Math.max(1, Math.min(2, targetMaxDim / maxSide));
  const viewport = page.getViewport({ scale: renderScale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context is unavailable.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;

  const pngBytes = await new Promise<Uint8Array>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode PDF page as PNG.'));
        return;
      }
      void blob
        .arrayBuffer()
        .then((buf) => resolve(new Uint8Array(buf)))
        .catch(reject);
    }, 'image/png');
  });

  // Free canvas backing store immediately
  canvas.width = 0;
  canvas.height = 0;

  return {
    pngBytes,
    pageWidthPt: baseViewport.width,
    pageHeightPt: baseViewport.height,
  };
}

export async function runVisualPageLayoutParse(params: {
  pdfDoc: PDFDocumentProxy;
  paperHash: string;
  pageNumber: number;
  config: LayoutParserConfig;
  existingZones?: PageLayoutZones;
}): Promise<{ parsed: ParsedPageLayout; pageZones: PageLayoutZones }> {
  const { pngBytes, pageWidthPt, pageHeightPt } = await renderPdfPageToPngBytes(
    params.pdfDoc,
    params.pageNumber,
  );
  const { externalApiKey: _stripSecret, ...safeConfig } = params.config;
  const parsed = await desktopAdapter.parsePageLayout(
    {
      config: safeConfig,
      paperHash: params.paperHash,
      pageNumber: params.pageNumber,
      pageWidthPt,
      pageHeightPt,
    },
    pngBytes,
  );
  const pageZones = mapParsedLayoutToPageZones(parsed, params.existingZones);
  return { parsed, pageZones };
}
