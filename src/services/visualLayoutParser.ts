import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  LayoutParserConfig, LayoutPriority,
  PaperTabSession,
  ParsedLayoutZone,
  ParsedPageLayout,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import type {
  NormalizedRect,
  PageLayoutZones,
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
  const zones = (existing?.zones ?? []).filter(zone => !zone.sourceKey?.startsWith('visual-'));
  const overlap = (a: NormalizedRect, b: NormalizedRect) =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const graphic = (kind: ProtectedZoneKind) => kind === 'figure' || kind === 'chart' || kind === 'table';
  const anchors = zones.filter(zone => zone.kind === 'caption');
  for (const [i, raw] of [...parsed.zones].sort((a,b) => b.confidence - a.confidence).entries()) {
    const kind = mapVisualKindToProtected(raw.kind);
    const rect = normalizeRect(raw.rect);
    if (!kind || !rect) continue;
    if (graphic(kind)) {
      for (const { rect: caption } of anchors) {
        if (overlap(rect, caption) < caption.width * caption.height * 0.4) continue;
        const middle = caption.y + caption.height / 2;
        const bottom = rect.y + rect.height;
        if (middle < rect.y + rect.height * 0.3) {
          rect.y = caption.y + caption.height;
          rect.height = bottom - rect.y;
        } else if (middle > rect.y + rect.height * 0.7) rect.height = caption.y - rect.y;
      }
      if (rect.height <= 0.002) continue;
    }
    const match = zones.findIndex(zone => {
      if (zone.kind !== kind && !(graphic(zone.kind) && graphic(kind))) return false;
      const intersection = overlap(zone.rect, rect);
      return intersection > 0.65 * Math.min(zone.rect.width * zone.rect.height, rect.width * rect.height);
    });
    const candidate = { kind, rect, sourceKey: `visual-${parsed.engine}-${parsed.pageNumber}-${i}` };
    if (match < 0) zones.push(candidate);
    else if (!zones[match].sourceKey && kind !== 'caption' && raw.confidence >= 0.8) {
      // Retain the PDF protection and extend it to missing axes/formula rows only
      // when the two independent boxes agree on most of the detected object.
      const previous = zones[match].rect;
      if (overlap(previous,rect) >= 0.65 * rect.width * rect.height) {
        const x = Math.min(previous.x,rect.x), y = Math.min(previous.y,rect.y);
        zones[match] = { ...zones[match], rect: { x,y,
          width: Math.max(previous.x+previous.width,rect.x+rect.width)-x,
          height: Math.max(previous.y+previous.height,rect.y+rect.height)-y } };
      }
    }
  }
  const figureRects = zones.filter(zone => graphic(zone.kind)).map(zone => zone.rect);
  return { pageNumber: parsed.pageNumber, isTwoCol: existing?.isTwoCol ?? false, zones, figureRects };
}

export async function renderPdfPageToPngBytes(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  targetMaxDim = 1280,
  signal?: AbortSignal,
): Promise<{ pngBytes: Uint8Array; pageWidthPt: number; pageHeightPt: number }> {
  const page = await pdfDoc.getPage(pageNumber);
  signal?.throwIfAborted();
  const baseViewport = page.getViewport({ scale: 1 });
  const maxSide = Math.max(baseViewport.width, baseViewport.height, 1);
  const renderScale = Math.min(2, targetMaxDim / maxSide);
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

  const renderTask = page.render({ canvasContext: ctx, viewport });
  const cancel = () => renderTask.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await renderTask.promise;
    signal?.throwIfAborted();
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(value => value ? resolve(value) : reject(new Error('Failed to encode PDF page as PNG.')), 'image/png'));
    return { pngBytes: new Uint8Array(await blob.arrayBuffer()), pageWidthPt: baseViewport.width, pageHeightPt: baseViewport.height };
  } finally {
    signal?.removeEventListener('abort', cancel);
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function visualCacheKey(config: LayoutParserConfig, paperHash: string, pageNumber: number) {
  // The immutable paper hash and page number identify the page boxes and rotation.
  const renderFingerprint = 'pdfjs4-white-png-1280-v1';
  let parserKey = `doclayout-v1:${config.modelSha256 ?? 'fece9af02f618b603ff7921ccec6861d13e7e1f9830e091dfb7e8ad9311e5b21'}`;
  if (config.engine === 'external_api') {
    const endpoint = new TextEncoder().encode(config.externalEndpoint.trim());
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', endpoint));
    parserKey = `external-v1:${config.externalPreset}:${Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')}`;
  }
  return { parserKey, renderFingerprint, paperHash, pageNumber };
}

/** Only local inference is prefetched. Previously requested external results are safe to restore offline. */
export async function restoreTabLayouts(
  tab: Pick<PaperTabSession, 'pdfDoc' | 'paperHash' | 'currentPage' | 'numPages' | 'builtinZonesByPage'>,
  config: LayoutParserConfig,
  completed: Set<number>,
  signal: AbortSignal,
  apply: (page: number, zones: PageLayoutZones) => void,
) {
  const { pdfDoc, paperHash, currentPage, numPages } = tab;
  if (!pdfDoc || !paperHash || config.engine === 'builtin') return;
  // At most one canvas per tab. A navigation restarts at the new visible page.
  const pages = Array.from({ length: numPages }, (_, i) => i + 1)
    .sort((a, b) => Math.abs(a - currentPage) - Math.abs(b - currentPage));
  for (const pageNumber of pages) {
    signal.throwIfAborted();
    if (completed.has(pageNumber)) continue;
    const existingZones = tab.builtinZonesByPage?.[pageNumber];
    try {
      let pageZones: PageLayoutZones | undefined;
      if (config.engine === 'local_onnx' && config.onnxModelReady) {
        const distance = Math.abs(pageNumber - currentPage);
        ({ pageZones } = await runVisualPageLayoutParse({
          pdfDoc, paperHash, pageNumber, config, existingZones, signal,
          priority: distance === 0 ? 'visible' : distance === 1 ? 'adjacent' : 'background',
        }));
      } else {
        const cached = await desktopAdapter.layoutCacheGet(await visualCacheKey(config, paperHash, pageNumber));
        if (cached) pageZones = mapParsedLayoutToPageZones(cached, existingZones);
      }
      signal.throwIfAborted();
      if (pageZones) apply(pageNumber, pageZones);
      completed.add(pageNumber);
    } catch {
      signal.throwIfAborted();
      // A malformed page retains its heuristic zones and can be retried on navigation.
    }
  }
}

export async function runVisualPageLayoutParse(params: {
  pdfDoc: PDFDocumentProxy;
  paperHash: string;
  pageNumber: number;
  config: LayoutParserConfig;
  existingZones?: PageLayoutZones;
  priority?: LayoutPriority;
  signal?: AbortSignal;
}): Promise<{ parsed: ParsedPageLayout; pageZones: PageLayoutZones }> {
  const { config, paperHash, pageNumber, signal } = params;
  const key = await visualCacheKey(config, paperHash, pageNumber);
  const cached = await desktopAdapter.layoutCacheGet(key);
  signal?.throwIfAborted();
  if (cached) return { parsed: cached, pageZones: mapParsedLayoutToPageZones(cached, params.existingZones) };
  const { pngBytes, pageWidthPt, pageHeightPt } = await renderPdfPageToPngBytes(
    params.pdfDoc,
    params.pageNumber,
    1280,
    signal,
  );
  const { externalApiKey: _stripSecret, ...safeConfig } = params.config;
  signal?.throwIfAborted();
  const parsed = await desktopAdapter.parsePageLayout(
    {
      config: safeConfig,
      paperHash: params.paperHash,
      pageNumber: params.pageNumber,
      pageWidthPt,
      pageHeightPt,
    },
    pngBytes,
    { parserKey: key.parserKey, renderFingerprint: key.renderFingerprint, priority: params.priority ?? 'visible' },
  );
  const pageZones = mapParsedLayoutToPageZones(parsed, params.existingZones);
  return { parsed, pageZones };
}
