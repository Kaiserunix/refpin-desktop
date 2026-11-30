import { loadReaderPdf } from '../engine/pdfLoader';
import { indexParsedPages } from './pageIndex';
import { parsePaper } from '../engine/parsePaper';
import { recropPageRegion } from '../engine/assetExtractor';
import { getSampleById } from '../config/samples';
import { t } from '../i18n/core';
import { desktopAdapter } from '../platform/desktopAdapter';
import { useTabsStore } from '../state/tabsStore';

import { scheduleReferenceHydration } from './scholarLookup';
import { usePreferencesStore } from '../state/preferencesStore';
import type { ReferenceQuery } from '../domain/desktop';

import { tabJobSignal } from './tabJobs';
export { abortTabJob } from './tabJobs';

function baseNameFromPath(path: string): string {
  const clean = path.split(/[?#]/)[0];
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || 'Paper.pdf';
}

export function normalizePaperUrlInput(raw: string): { pdfUrl: string; displayName: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const arxivIdMatch = trimmed.match(/^(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i);
  if (arxivIdMatch) {
    const id = arxivIdMatch[1];
    return { pdfUrl: `https://arxiv.org/pdf/${id}.pdf`, displayName: `arXiv-${id}.pdf` };
  }

  try {
    const url = new URL(trimmed);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (/arxiv\.org$/i.test(url.hostname)) {
      const m = url.pathname.match(/^\/(?:abs|html|pdf)\/([^/?#]+?)(?:\.pdf)?$/i);
      if (m) {
        return {
          pdfUrl: `https://arxiv.org/pdf/${m[1]}.pdf`,
          displayName: `arXiv-${m[1]}.pdf`,
        };
      }
    }
    if (/openreview\.net$/i.test(url.hostname) && url.pathname === '/forum') {
      const id = url.searchParams.get('id');
      if (id) {
        return {
          pdfUrl: `https://openreview.net/pdf?id=${encodeURIComponent(id)}`,
          displayName: `OpenReview-${id}.pdf`,
        };
      }
    }
    const name = decodeURIComponent(url.pathname.split('/').pop() || 'RemotePaper.pdf');
    return { pdfUrl: url.href, displayName: name.endsWith('.pdf') ? name : `${name}.pdf` };
  } catch {
    return null;
  }
}

interface LoadTabOptions {
  fallbackStartPage?: number;
  forcePage?: number;
  forceScale?: number;
  skipPersist?: boolean;
  paperHash?: string;
}

async function loadIntoTab(
  tabId: string,
  source: ArrayBuffer | Uint8Array | string,
  fileName: string,
  filePath: string | null,
  sampleId: string | null,
  opts: LoadTabOptions = {},
) {
  const signal = tabJobSignal(tabId);

  try {
    signal.throwIfAborted();
    const hashSeed =
      sampleId && typeof source === 'string' ? `/samples/${source.split('/').pop()}` : source;
    const { doc, paperHash, legacyHash } = await loadReaderPdf(source, fileName, signal, hashSeed, opts.paperHash);
    if (signal.aborted) { await doc.destroy(); return; }
    if (!opts.skipPersist && desktopAdapter.isDesktop() && legacyHash && legacyHash !== paperHash) {
      try {
        await desktopAdapter.migratePaperIdentity(legacyHash, paperHash, filePath);
        signal.throwIfAborted();
      } catch (error) { await doc.destroy(); throw error; }
    }
    const [saved, savedTerms, savedCanvas] = opts.skipPersist
      ? [{ record: null, pins: [], highlights: [] }, [], null]
      : await Promise.all([
          desktopAdapter.loadPaperState(paperHash),
          desktopAdapter.listPaperTerms(paperHash).catch(() => []),
          desktopAdapter.loadCanvasState(paperHash).catch(() => null),
        ]);

    if (signal.aborted) {
      void doc.destroy().catch(() => {});
      return;
    }

    const startPage = opts.forcePage ?? saved.record?.lastPage ?? opts.fallbackStartPage ?? 1;
    const startScrollTop = opts.forcePage !== undefined ? 0 : (saved.record?.lastScrollTop ?? 0);
    const startScale = opts.forceScale ?? saved.record?.scale ?? 1.25;

    useTabsStore.getState().installDocument(tabId, {
      pdfDoc: doc,
      paperHash,
      fileName,
      filePath,
      initialPage: startPage,
      initialScrollTop: startScrollTop,
      initialScale: startScale,
      pins: saved.pins,
      highlights: saved.highlights,
      canvasEdges: savedCanvas?.edges,
      canvasGroups: savedCanvas?.groups,
      canvasViewport: savedCanvas?.viewport,
      skipPersist: opts.skipPersist,
    });
    if (savedTerms.length > 0) {
      useTabsStore.getState().setPaperTerms(tabId, savedTerms);
    }
    useTabsStore.getState().setTabParsing(tabId, true, 0);

    if (!opts.skipPersist) {
      await desktopAdapter.upsertPaper({
        paperHash,
        filePath,
        fileName,
        sampleId,
        numPages: doc.numPages,
        lastPage: startPage,
        lastScrollTop: startScrollTop,
        scale: startScale,
        lastOpenedAt: Date.now(),
        pinCount: saved.pins.length,
      });
    }

    // Restore cropped thumbnails for persisted pins asynchronously
    void (async () => {
      const currentTab = useTabsStore.getState().tabs.find((tab) => tab.id === tabId);
      if (!currentTab) return;
      for (const item of currentTab.pinnedItems) {
        if (signal.aborted) return;
        if (item.previewStatus !== 'restoring' || !item.cropRect) continue;
        let imageUrl: string | undefined;
        try {
          imageUrl = await recropPageRegion(doc, item.pageNumber, item.cropRect, undefined, signal);
        } catch {
          // Keep jump anchor usable even if crop fails
        }
        if (!signal.aborted) {
          useTabsStore.getState().restoreTabPinPreview(tabId, item.id, item.cropRect, imageUrl);
        }
      }
    })();

    let indexedPages: Promise<void> = Promise.resolve();
    const result = await parsePaper(
      doc,
      (pct) => {
        if (!signal.aborted) useTabsStore.getState().setTabParsing(tabId, true, pct);
      },
      signal,
      undefined,
      desktopAdapter.isDesktop() && !opts.skipPersist
        ? lines => {
            const isCurrent = () => !signal.aborted &&
              useTabsStore.getState().tabs.some(tab => tab.id === tabId && tab.pdfDoc === doc);
            indexedPages = indexParsedPages(paperHash, lines, isCurrent).catch(() =>
              desktopAdapter.logDiagnosticEvent('warn', 'search', 'Could not index PDF pages'));
          }
        : undefined,
    );
    if (signal.aborted) return;
    useTabsStore.getState().setTabParseResult(tabId, result);
    if (desktopAdapter.isDesktop() && !opts.skipPersist) {
      const sources = Object.values(result.assetsMap).map(asset => ({
        pageNumber: asset.pageNumber, assetId: asset.key, assetLabel: asset.label,
        text: [asset.label, asset.caption].filter(Boolean).join(' '),
      }));
      void indexedPages.then(() => signal.aborted ? undefined : desktopAdapter.ragIndexPaper(paperHash, sources))
        .catch(() => desktopAdapter.logDiagnosticEvent('warn', 'search', 'Could not index paper captions'));
    }
    if (
      desktopAdapter.isDesktop() &&
      !opts.skipPersist &&
      usePreferencesStore.getState().scholarLookupEnabled
    ) {
      scheduleReferenceHydration(result.referencesMap, signal);
    }
    useTabsStore.getState().setTabParsing(tabId, false, 100);
  } catch (err) {
    if (signal.aborted) return;
    const msg =
      err instanceof Error && err.name === 'PasswordException'
        ? t('reader.encrypted')
        : err instanceof Error
          ? err.message
          : String(err);
    useTabsStore.getState().setTabError(tabId, msg);
  }
}

export interface OpenTabOptions {
  activate?: boolean;
  persist?: boolean;
  initialPage?: number;
}

/**
 * Activates an already-open tab matching `paperHash`, or reopens the paper
 * from local recent-library metadata (sampleId or desktop filePath).
 * Returns the target tab ID, or `null` when the file must be reselected locally.
 */
export async function openRecentLibraryPaper(
  paperHash: string,
  opts?: { initialPage?: number; activate?: boolean },
): Promise<string | null> {
  const trimmed = paperHash.trim();
  if (!trimmed) return null;

  const targetPage =
    typeof opts?.initialPage === 'number' && Number.isFinite(opts.initialPage) && opts.initialPage >= 1
      ? Math.trunc(opts.initialPage)
      : undefined;
  const shouldActivate = opts?.activate ?? true;

  const store = useTabsStore.getState();
  const openTab = store.tabs.find((item) => item.paperHash === trimmed);
  if (openTab) {
    if (shouldActivate) {
      store.activateTab(openTab.id);
    }
    if (targetPage) {
      store.setTabViewport(openTab.id, { currentPage: targetPage });
    }
    return openTab.id;
  }

  const { record } = await desktopAdapter.loadPaperState(trimmed);
  if (!record) return null;

  if (record.sampleId) {
    return (
      (await openSamplePaper(record.sampleId, {
        initialPage: targetPage,
        activate: shouldActivate,
      })) ?? null
    );
  }

  if (record.filePath && desktopAdapter.isDesktop()) {
    return await openPdfFromPath(record.filePath, {
      initialPage: targetPage,
      activate: shouldActivate,
    });
  }

  return null;
}

export async function openPdfFromPath(
  filePath: string,
  opts?: OpenTabOptions,
): Promise<string> {
  const existing = useTabsStore.getState().findTabBySource(filePath, null);
  if (existing) {
    if (opts?.activate ?? true) {
      useTabsStore.getState().activateTab(existing.id);
    }
    if (opts?.initialPage && opts.initialPage >= 1) {
      useTabsStore.getState().setTabViewport(existing.id, { currentPage: opts.initialPage });
    }
    return existing.id;
  }
  const fileName = baseNameFromPath(filePath);
  const tabId = useTabsStore.getState().createTab({
    fileName,
    filePath,
    activate: opts?.activate,
    persist: opts?.persist,
  });
  try {
    const { bytes, paperHash } = await desktopAdapter.readPdfForReader(filePath, tabJobSignal(tabId));
    await loadIntoTab(tabId, bytes, fileName, filePath, null, {
      paperHash,
      ...(opts?.initialPage ? { forcePage: opts.initialPage } : {}),
    });
  } catch (err) {
    useTabsStore
      .getState()
      .setTabError(tabId, err instanceof Error ? err.message : String(err));
  }
  return tabId;
}

export async function openPdfFromFile(file: File): Promise<string> {
  const tabId = useTabsStore.getState().createTab({ fileName: file.name });
  try {
    const signal = tabJobSignal(tabId);
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      signal.throwIfAborted();
      const reader = new FileReader();
      const cancel = () => reader.abort();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.onabort = () => reject(signal.reason);
      reader.onloadend = () => signal.removeEventListener('abort', cancel);
      signal.addEventListener('abort', cancel, { once: true });
      reader.readAsArrayBuffer(file);
    });
    if (signal.aborted) return tabId;
    await loadIntoTab(tabId, buffer, file.name, null, null);
  } catch (err) {
    useTabsStore
      .getState()
      .setTabError(tabId, err instanceof Error ? err.message : String(err));
  }
  return tabId;
}

export async function openSamplePaper(
  sampleId: string,
  opts?: OpenTabOptions,
): Promise<string | undefined> {
  const sample = getSampleById(sampleId);
  if (!sample) return undefined;
  const existing = useTabsStore.getState().findTabBySource(null, sampleId);
  if (existing) {
    if (opts?.activate ?? true) {
      useTabsStore.getState().activateTab(existing.id);
    }
    if (opts?.initialPage && opts.initialPage >= 1) {
      useTabsStore.getState().setTabViewport(existing.id, { currentPage: opts.initialPage });
    }
    return existing.id;
  }
  const tabId = useTabsStore.getState().createTab({
    fileName: `${sample.title}.pdf`,
    sampleId,
    activate: opts?.activate,
    persist: opts?.persist,
  });
  await loadIntoTab(tabId, sample.url, `${sample.title}.pdf`, null, sampleId, {
    fallbackStartPage: sample.demoStartPage,
    ...(opts?.initialPage ? { forcePage: opts.initialPage } : {}),
  });
  return tabId;
}

function formatPreferredPdfName(preferredTitle?: string): string | null {
  const cleaned = (preferredTitle ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  if (!cleaned) return null;
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}

export async function openRemotePaperInput(
  rawInput: string,
  preferredTitle?: string,
  hints?: Pick<ReferenceQuery, 'arxivId' | 'doi'>,
): Promise<string> {
  const parsed = normalizePaperUrlInput(rawInput);
  if (!parsed) throw new Error(t('remote.invalid'));
  const displayName = formatPreferredPdfName(preferredTitle) ?? parsed.displayName;
  const tabId = useTabsStore.getState().createTab({ fileName: displayName });
  const signal = tabJobSignal(tabId);
  const cancel = () => {
    if (desktopAdapter.isDesktop()) void desktopAdapter.cancelDownload(tabId).catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const { buffer, cachedPath } = await desktopAdapter.downloadPdf(tabId, parsed.pdfUrl, hints, signal);
    signal.removeEventListener('abort', cancel);
    if (signal.aborted) return tabId;
    await loadIntoTab(tabId, buffer, displayName, cachedPath ?? null, null);
  } catch (err) {
    if (!signal.aborted) useTabsStore.getState().setTabError(tabId, err instanceof Error ? err.message : String(err));
  } finally {
    signal.removeEventListener('abort', cancel);
  }
  return tabId;
}

function resolveEvalPdfUrl(urlOrPath: string): string {
  const trimmed = urlOrPath.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/@fs/') || trimmed.startsWith('/')) {
    return trimmed;
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return `/@fs/${trimmed.replace(/\\/g, '/')}`;
  }
  return `/${trimmed.replace(/^\.?\//, '')}`;
}

export interface EvalOpenOptions {
  page?: number;
  scale?: number;
}

/**
 * DEV-only harness helper used by headless CDP proof verification (`?evalPdf=...`).
 * Supports project-relative URLs, Vite `/@fs/...` paths, Windows absolute paths, and HTTP(S) URLs.
 */
export async function openEvalPdfFromPath(
  urlOrPath: string,
  options?: EvalOpenOptions,
): Promise<string | null> {
  if (!import.meta.env.DEV) return null;
  const trimmed = urlOrPath.trim();
  if (!trimmed) return null;

  const fileName = baseNameFromPath(trimmed);
  const forcePage =
    typeof options?.page === 'number' && Number.isFinite(options.page) && options.page >= 1
      ? Math.trunc(options.page)
      : 1;
  const forceScale =
    typeof options?.scale === 'number' && Number.isFinite(options.scale) && options.scale > 0
      ? options.scale
      : undefined;

  const tabId = useTabsStore.getState().createTab({
    fileName,
    filePath: null,
    activate: true,
    persist: false,
  });

  try {
    let buffer: ArrayBuffer;
    if (desktopAdapter.isDesktop() && /^[a-zA-Z]:[\\/]/.test(trimmed)) {
      buffer = await desktopAdapter.readPdfFile(trimmed, tabJobSignal(tabId));
    } else {
      const url = resolveEvalPdfUrl(trimmed);
      const res = await fetch(url, {signal: tabJobSignal(tabId)});
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${url})`);
      }
      buffer = await res.arrayBuffer();
    }
    await loadIntoTab(tabId, buffer, fileName, null, null, {
      forcePage,
      forceScale,
      skipPersist: true,
    });
  } catch (err) {
    useTabsStore
      .getState()
      .setTabError(tabId, err instanceof Error ? err.message : String(err));
  }
  return tabId;
}
