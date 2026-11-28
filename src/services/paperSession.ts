import { loadReaderPdf } from '../engine/pdfLoader';
import { parsePaper } from '../engine/parsePaper';
import { recropPageRegion } from '../engine/assetExtractor';
import { getSampleById } from '../config/samples';
import { desktopAdapter } from '../platform/desktopAdapter';
import { useTabsStore } from '../state/tabsStore';

const tabControllers = new Map<string, AbortController>();

function baseNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/);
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
    const name = decodeURIComponent(url.pathname.split('/').pop() || 'RemotePaper.pdf');
    return { pdfUrl: url.href, displayName: name.endsWith('.pdf') ? name : `${name}.pdf` };
  } catch {
    return null;
  }
}

export function abortTabJob(tabId: string) {
  tabControllers.get(tabId)?.abort();
  tabControllers.delete(tabId);
}

async function loadIntoTab(
  tabId: string,
  source: ArrayBuffer | string,
  fileName: string,
  filePath: string | null,
  sampleId: string | null,
  fallbackStartPage?: number,
) {
  abortTabJob(tabId);
  const controller = new AbortController();
  tabControllers.set(tabId, controller);
  const { signal } = controller;

  try {
    const hashSeed =
      sampleId && typeof source === 'string' ? `/samples/${source.split('/').pop()}` : source;
    const { doc, paperHash } = await loadReaderPdf(source, fileName, signal, hashSeed);
    const saved = await desktopAdapter.loadPaperState(paperHash);

    if (signal.aborted) {
      void doc.destroy().catch(() => {});
      return;
    }

    const startPage = saved.record?.lastPage ?? fallbackStartPage ?? 1;
    useTabsStore.getState().installDocument(tabId, {
      pdfDoc: doc,
      paperHash,
      fileName,
      initialPage: startPage,
      initialScrollTop: saved.record?.lastScrollTop ?? 0,
      initialScale: saved.record?.scale ?? 1.25,
      pins: saved.pins,
      highlights: saved.highlights,
    });

    await desktopAdapter.upsertPaper({
      paperHash,
      filePath,
      fileName,
      sampleId,
      numPages: doc.numPages,
      lastPage: startPage,
      lastScrollTop: saved.record?.lastScrollTop ?? 0,
      scale: saved.record?.scale ?? 1.25,
      lastOpenedAt: Date.now(),
      pinCount: saved.pins.length,
    });

    // Restore cropped thumbnails for persisted pins asynchronously
    void (async () => {
      const currentTab = useTabsStore.getState().tabs.find((t) => t.id === tabId);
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

    useTabsStore.getState().setTabParsing(tabId, true, 0);
    const result = await parsePaper(
      doc,
      (pct) => {
        if (!signal.aborted) useTabsStore.getState().setTabParsing(tabId, true, pct);
      },
      signal,
    );
    if (signal.aborted) return;
    useTabsStore.getState().setTabParseResult(tabId, result);
    useTabsStore.getState().setTabParsing(tabId, false, 100);
  } catch (err) {
    if (signal.aborted) return;
    const msg =
      err instanceof Error && err.name === 'PasswordException'
        ? '此 PDF 已加密，暂不支持打开。'
        : err instanceof Error
          ? err.message
          : String(err);
    useTabsStore.getState().setTabError(tabId, msg);
  } finally {
    if (tabControllers.get(tabId) === controller) {
      tabControllers.delete(tabId);
    }
  }
}

export async function openPdfFromPath(filePath: string) {
  const existing = useTabsStore.getState().findTabBySource(filePath, null);
  if (existing) {
    useTabsStore.getState().activateTab(existing.id);
    return;
  }
  const fileName = baseNameFromPath(filePath);
  const tabId = useTabsStore.getState().createTab({ fileName, filePath });
  try {
    const buffer = await desktopAdapter.readPdfFile(filePath);
    await loadIntoTab(tabId, buffer, fileName, filePath, null);
  } catch (err) {
    useTabsStore
      .getState()
      .setTabError(tabId, err instanceof Error ? err.message : String(err));
  }
}

export async function openPdfFromFile(file: File) {
  const tabId = useTabsStore.getState().createTab({ fileName: file.name });
  try {
    const buffer = await file.arrayBuffer();
    await loadIntoTab(tabId, buffer, file.name, null, null);
  } catch (err) {
    useTabsStore
      .getState()
      .setTabError(tabId, err instanceof Error ? err.message : String(err));
  }
}

export async function openSamplePaper(sampleId: string) {
  const sample = getSampleById(sampleId);
  if (!sample) return;
  const existing = useTabsStore.getState().findTabBySource(null, sampleId);
  if (existing) {
    useTabsStore.getState().activateTab(existing.id);
    return;
  }
  const tabId = useTabsStore
    .getState()
    .createTab({ fileName: `${sample.title}.pdf`, sampleId });
  await loadIntoTab(tabId, sample.url, `${sample.title}.pdf`, null, sampleId, sample.demoStartPage);
}

export async function openRemotePaperInput(rawInput: string) {
  const parsed = normalizePaperUrlInput(rawInput);
  if (!parsed) throw new Error('请输入有效的 arXiv 编号（如 1706.03762）或 HTTP(S) PDF 链接。');
  const tabId = useTabsStore.getState().createTab({ fileName: parsed.displayName });
  try {
    const buffer = await desktopAdapter.fetchRemotePdf(parsed.pdfUrl);
    await loadIntoTab(tabId, buffer, parsed.displayName, null, null);
  } catch (err) {
    useTabsStore
      .getState()
      .setTabError(tabId, err instanceof Error ? err.message : String(err));
  }
}
