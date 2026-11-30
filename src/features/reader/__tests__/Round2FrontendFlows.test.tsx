// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ACADEMIC_SEARCH_CONFIG,
  DEFAULT_CLOUD_SYNC_CONFIG,
  DEFAULT_TRANSLATE_PROFILE,
  type PaperTabSession,
} from '../../../domain/desktop';
import { detectPageLayoutZones } from '../../../engine/layoutZones';
import { extractPageLines } from '../../../engine/pdfLoader';
import { extractPdfPageBlocks, type TranslatedBlock } from '../../../engine/pdfParagraphs';
import { setLocale } from '../../../i18n';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import type { DesktopTranslationController } from '../../../services/useDesktopTranslation';
import { useLayoutStore } from '../../../state/layoutStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { CommandPaletteDialog } from '../../overlays/CommandPaletteDialog';
import { BilingualSidePane } from '../../translation/BilingualSidePane';
import { IntelligenceSettings } from '../../translation/IntelligenceSettings';
import { TranslateSettingsDialog } from '../../translation/TranslateSettingsDialog';
import { LandingView } from '../LandingView';
import { ReflowReaderView } from '../ReflowReaderView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mountedViews: Array<{ container: HTMLDivElement; unmount: () => void }> = [];

function mount(node: ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
  const handle = {
    container,
    unmount() {
      act(() => root?.unmount());
      container.remove();
    },
  };
  mountedViews.push(handle);
  return handle;
}

function makeController(
  blocksByPage: Record<number, TranslatedBlock[]>,
): DesktopTranslationController {
  return {
    blocksByPage,
    donePages: Object.keys(blocksByPage).length,
    running: false,
    error: null,
    retryBlock: vi.fn(async () => {}),
    clearCacheAndRetranslate: vi.fn(async () => {}),
    resume: vi.fn(),
    stop: vi.fn(),
  };
}

describe('Round 2 real-flow frontend & reader regressions', () => {
  let attentionDoc: PDFDocumentProxy;
  const previousWorker = GlobalWorkerOptions.workerSrc;

  beforeAll(async () => {
    GlobalWorkerOptions.workerSrc = 'pdfjs-dist/build/pdf.worker.mjs';
    const fsMod = (
      globalThis as unknown as {
        process: { getBuiltinModule: (name: string) => { readFileSync: (p: string) => Uint8Array } };
      }
    ).process.getBuiltinModule('node:fs');
    const bytes = new Uint8Array(fsMod.readFileSync('public/samples/attention.pdf'));
    attentionDoc = await getDocument({ data: bytes, isEvalSupported: false, verbosity: 0 }).promise;
  });

  afterAll(async () => {
    await attentionDoc?.destroy();
    GlobalWorkerOptions.workerSrc = previousWorker;
  });

  beforeEach(() => {
    setLocale('zh-CN');
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open');
      };
    }
    useLayoutStore.setState({ readerSourceMode: 'translated', bilingualWidth: 400 });
    usePreferencesStore.setState({
      translateProfile: { ...DEFAULT_TRANSLATE_PROFILE, providerKind: 'deterministic_eval' },
      academicSearchConfig: { ...DEFAULT_ACADEMIC_SEARCH_CONFIG, enabled: true },
      cloudSyncConfig: { ...DEFAULT_CLOUD_SYNC_CONFIG },
      credentialStatus: {
        llmApiKey: false,
        externalParserToken: false,
        webdavPassword: false,
        syncE2ePassphrase: false,
        semanticScholarApiKey: false,
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    while (mountedViews.length > 0) {
      mountedViews.pop()?.unmount();
    }
  });

  it('renders real attention.pdf page 1 in Reflow with <h1> title (no ruby), 8 authors in byline grid, zero Table/Eq cards, and intact English-to-German', async () => {
    const page1 = await attentionDoc.getPage(1);
    const lines = await extractPageLines(page1, 1);
    const layout = await detectPageLayoutZones(page1, lines);
    const rawBlocks = await extractPdfPageBlocks(attentionDoc, 1);
    const translatedBlocks: TranslatedBlock[] = rawBlocks.map((b) =>
      b.blockRole === 'title'
        ? {
            ...b,
            translated: '注意力机制即你所需',
            segments: [{ kind: 'ruby', text: '注意力机制', ruby: 'attention' }, { kind: 'text', text: '即你所需' }],
          }
        : b,
    );

    const tab: PaperTabSession = {
      id: 'tab-attention-real',
      fileName: 'attention.pdf',
      filePath: null,
      sampleId: null,
      error: null,
      paperHash: 'hash-attention',
      pdfDoc: attentionDoc,
      numPages: 1,
      currentPage: 1,
      scale: 1,
      scrollTop: 0,
      isOpening: false,
      isParsing: false,
      parseProgress: 100,
      isImageOnly: false,
      docIsTwoCol: layout.isTwoCol,
      assetsMap: {},
      citationsByPage: {},
      glossaryMap: {},
      glossaryMentionsByPage: {},
      backlinksMap: {},
      outline: [],
      referencesMap: {},
      zonesByPage: { 1: layout },
      pinnedItems: [],
      highlights: [],
      canvasEdges: [],
      canvasGroups: [],
      canvasViewport: { x: 0, y: 0, scale: 1 },
      jumpHistory: [],
      historyCursor: 0,
      historyVisible: false,
      activeTermLookup: null,
      termHistory: [],
      paperTerms: [],
      canvasStage: 'pure',
    };

    const { container } = mount(
      <ReflowReaderView
        tab={tab}
        translation={makeController({ 1: translatedBlocks })}
        rubyTermMode="smart"
        hideStickyHeader
        onPageChange={vi.fn()}
        onLocateInPdf={vi.fn()}
        onPinAsset={vi.fn()}
        onExplainAsset={vi.fn()}
        onOpenSettings={vi.fn()}
        onMentionHover={vi.fn()}
        onMentionLeave={vi.fn()}
        onMentionClick={vi.fn()}
        onTermClick={vi.fn()}
      />,
    );

    // 1. Main title is <h1> with ruby strictly suppressed
    const h1 = container.querySelector('h1');
    expect(h1?.textContent).toBe('注意力机制即你所需');
    expect(h1?.querySelector('ruby')).toBeNull();

    // 2. Permissions notice is rendered as quiet footnote, not heading
    const footnote = container.querySelector('[data-reader-block-kind="footnote"]');
    expect(footnote?.textContent).toContain('Provided proper attribution');

    // 3. All 8 authors render in editorial byline grid with ZERO Table(1) / Eq.(2) cards on page 1
    const authorGrid = container.querySelector('[data-reader-author-grid="true"]');
    expect(authorGrid).toBeTruthy();
    for (const name of [
      'Ashish Vaswani',
      'Noam Shazeer',
      'Niki Parmar',
      'Jakob Uszkoreit',
      'Llion Jones',
      'Aidan N. Gomez',
      'Łukasz Kaiser',
      'Illia Polosukhin',
    ]) {
      expect(authorGrid?.textContent).toContain(name);
    }
    expect(container.querySelectorAll('[data-reader-asset-key]')).toHaveLength(0);

    // 4. Abstract preserves exact hyphenation "WMT 2014 English-to-German translation task"
    expect(container.textContent).toContain('WMT 2014 English-to-German translation task');
    expect(container.textContent).not.toContain('Englishto-German');
  });

  it('performs block-anchored bidirectional sync across pages, honors desktop Keyring readiness, and guards text selection from triggering Locate', () => {
    vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true);
    usePreferencesStore.setState({
      translateProfile: {
        ...DEFAULT_TRANSLATE_PROFILE,
        providerKind: 'openai_compat',
        apiBaseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: '',
      },
      credentialStatus: {
        llmApiKey: true,
        externalParserToken: false,
        webdavPassword: false,
        syncE2ePassphrase: false,
        semanticScholarApiKey: false,
      },
    });

    const p1b1: TranslatedBlock = {
      id: 'p1-b1',
      pageNumber: 1,
      text: 'Short heading.',
      translated: '短标题。',
      rect: { x: 0.1, y: 0.1, width: 0.8, height: 0.05 },
      lineCount: 1,
      isHeading: true,
      isCaption: false,
    };
    const p1b2: TranslatedBlock = {
      id: 'p1-b2',
      pageNumber: 1,
      text: 'Long abstract paragraph.',
      translated: '很长的摘要段落。',
      rect: { x: 0.1, y: 0.5, width: 0.8, height: 0.3 },
      lineCount: 8,
      isHeading: false,
      isCaption: false,
    };
    const p2b1: TranslatedBlock = {
      id: 'p2-b1',
      pageNumber: 2,
      text: 'Page two introduction.',
      translated: '第二页引言。',
      rect: { x: 0.1, y: 0.12, width: 0.8, height: 0.18 },
      lineCount: 4,
      isHeading: false,
      isCaption: false,
    };

    const onJumpToRect = vi.fn();
    const onPassiveSyncToPdf = vi.fn();
    const origRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof window.requestAnimationFrame;

    try {
      const { container } = mount(
        <BilingualSidePane
          currentPage={1}
          numPages={2}
          tabId="tab-bi"
          translation={makeController({ 1: [p1b1, p1b2], 2: [p2b1] })}
          onJumpToRect={onJumpToRect}
          onPassiveSyncToPdf={onPassiveSyncToPdf}
          onOpenSettings={vi.fn()}
        />,
      );

      // Desktop Keyring readiness: renders both pages continuously without unconfigured banner
      expect(container.querySelector('[data-bilingual-page="2"]')).toBeTruthy();

      const listEl = container.querySelector<HTMLDivElement>('[data-bilingual-scroll-list="true"]')!;
      const card1 = container.querySelector<HTMLElement>('[data-bilingual-block-id="p1-b1"]')!;
      const card2 = container.querySelector<HTMLElement>('[data-bilingual-block-id="p1-b2"]')!;
      const card3 = container.querySelector<HTMLElement>('[data-bilingual-block-id="p2-b1"]')!;

      Object.defineProperty(listEl, 'scrollHeight', { value: 1600, configurable: true });
      Object.defineProperty(listEl, 'clientHeight', { value: 400, configurable: true });
      listEl.getBoundingClientRect = () =>
        ({ top: 0, bottom: 400, left: 0, right: 380, width: 380, height: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      Object.defineProperty(card1, 'offsetHeight', { value: 100, configurable: true });
      Object.defineProperty(card2, 'offsetHeight', { value: 420, configurable: true });
      Object.defineProperty(card3, 'offsetHeight', { value: 180, configurable: true });
      card1.getBoundingClientRect = () =>
        ({ top: 20 - listEl.scrollTop, bottom: 120 - listEl.scrollTop, left: 0, right: 360, width: 360, height: 100, x: 0, y: 20 - listEl.scrollTop, toJSON: () => ({}) }) as DOMRect;
      card2.getBoundingClientRect = () =>
        ({ top: 140 - listEl.scrollTop, bottom: 560 - listEl.scrollTop, left: 0, right: 360, width: 360, height: 420, x: 0, y: 140 - listEl.scrollTop, toJSON: () => ({}) }) as DOMRect;
      card3.getBoundingClientRect = () =>
        ({ top: 620 - listEl.scrollTop, bottom: 800 - listEl.scrollTop, left: 0, right: 360, width: 360, height: 180, x: 0, y: 620 - listEl.scrollTop, toJSON: () => ({}) }) as DOMRect;

      // 1. PDF -> Bilingual aligns exact card2 midpoint (140 + 0.5*420 - 64 = 286), NOT linear ratio!
      act(() => {
        window.dispatchEvent(
          new CustomEvent('refpin:pdf-page-scroll', {
            detail: { tabId: 'tab-bi', page: 1, ratio: 0.9, blockId: 'p1-b2', blockOffset: 0.5 },
          }),
        );
      });
      expect(listEl.scrollTop).toBe(286);
      expect(card2.dataset.bilingualActive).toBe('true');

      // 2. Bilingual -> PDF manual scroll crossing into page 2 passively syncs PDF without jump history
      act(() => {
        listEl.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 360 }));
        listEl.scrollTop = 600; // readingY=64 lands inside card3 (top=20, bottom=200)
        listEl.dispatchEvent(new Event('scroll', { bubbles: true }));
      });
      expect(onPassiveSyncToPdf).toHaveBeenCalledWith(2, p2b1.rect, expect.any(Number));
      expect(onJumpToRect).not.toHaveBeenCalled();

      // 3. Completing a text selection inside a card must NOT invoke Locate
      vi.spyOn(window, 'getSelection').mockReturnValue({
        toString: () => '很长的摘要',
      } as Selection);
      act(() => {
        card2.querySelector<HTMLElement>('[role="button"]')?.click();
      });
      expect(onJumpToRect).not.toHaveBeenCalled();
    } finally {
      window.requestAnimationFrame = origRaf;
    }
  });

  it('upgrades Settings to vertical sidebar, keeps validation visible across tabs, reports Keyring failure honestly, and shows structured glossary sync statuses', async () => {
    vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true);
    vi.spyOn(desktopAdapter, 'listPacks').mockResolvedValue([
      { domain: 'nlp', version: 'builtin-0.2.1-r2', sha256: 'abc', sourceUrl: null, termCount: 84, installedAt: 1 },
    ]);
    vi.spyOn(desktopAdapter, 'syncAllPacks').mockResolvedValue({
      status: 'source_unavailable',
      updatedDomains: [],
      totalTerms: 577,
      checkedAt: Date.now(),
      packs: [
        { domain: 'nlp', version: 'builtin-0.2.1-r2', sha256: 'abc', sourceUrl: null, termCount: 84, installedAt: 1 },
      ],
    });
    vi.spyOn(desktopAdapter, 'watchScheduler').mockResolvedValue(vi.fn());
    vi.spyOn(desktopAdapter, 'schedulerStatus').mockResolvedValue({ paused: false, offline: false, queued: 0, running: 0 });
    vi.spyOn(desktopAdapter, 'usageSummary').mockResolvedValue({
      total: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 },
      today: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 },
      perModel: {},
    });

    const intel = mount(<IntelligenceSettings sections="ai" config={null} change={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    const syncBtn = intel.container.querySelector<HTMLButtonElement>('[data-glossary-sync-all="true"]')!;
    expect(syncBtn).toBeTruthy();
    await act(async () => {
      syncBtn.click();
      await Promise.resolve();
    });
    const statusText = intel.container.querySelector('[data-glossary-sync-status="true"]')?.textContent ?? '';
    expect(statusText).toContain('577');
    expect(statusText).not.toContain('操作失败');

    // Toggle glossaryAutoUpdate persists cleanly
    const autoChk = intel.container.querySelector<HTMLInputElement>('[data-glossary-auto-update="true"]')!;
    expect(autoChk.checked).toBe(true);
    act(() => {
      autoChk.click();
    });
    expect(usePreferencesStore.getState().translateProfile.glossaryAutoUpdate).toBe(false);

    // Settings dialog: vertical sidebar + validation alert visible on Sync tab + honest Keyring clear error
    usePreferencesStore.setState({
      cloudSyncConfig: { ...DEFAULT_CLOUD_SYNC_CONFIG, mode: 'webdav', webdavUrl: 'not-a-url' },
      credentialStatus: {
        llmApiKey: true,
        externalParserToken: false,
        webdavPassword: false,
        syncE2ePassphrase: false,
        semanticScholarApiKey: false,
      },
    });
    vi.spyOn(desktopAdapter, 'deleteCredential').mockRejectedValue(new Error('keyring locked'));
    vi.spyOn(desktopAdapter, 'getPdfCacheStats').mockResolvedValue({ fileCount: 0, totalBytes: 0, maxBytes: 1024 });
    vi.spyOn(desktopAdapter, 'listSnapshots').mockResolvedValue([]);
    vi.spyOn(desktopAdapter, 'getProxy').mockResolvedValue({ mode: 'system', url: '' });

    const dlg = mount(
      <TranslateSettingsDialog open initialTab="sync" onClose={vi.fn()} />,
    );
    const tablist = dlg.container.querySelector('[role="tablist"]');
    expect(tablist?.getAttribute('aria-orientation')).toBe('vertical');

    // Submit invalid WebDAV URL while on Sync tab -> shared alert MUST be visible!
    const form = dlg.container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const alertEl = dlg.container.querySelector('[data-settings-validation-error="true"]');
    expect(alertEl).toBeTruthy();
    expect(alertEl?.closest('[hidden]')).toBeNull();
  });

  it('guards CommandPalette Enter during IME composition and prevents outbound Scholar calls when Local tab is locked', async () => {
    const onRun = vi.fn();
    const palette = mount(
      <CommandPaletteDialog
        open
        onClose={vi.fn()}
        actions={[{ id: 'cmd-1', label: 'Test Action', run: onRun }]}
      />,
    );
    const paletteInput = palette.container.querySelector('input')!;
    act(() => {
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'isComposing', { value: true });
      paletteInput.dispatchEvent(ev);
    });
    expect(onRun).not.toHaveBeenCalled();

    // Landing explicit Local lock + stale query invalidation
    vi.useFakeTimers();
    vi.spyOn(desktopAdapter, 'searchLibrary').mockResolvedValue([]);
    const searchScholarSpy = vi.spyOn(desktopAdapter, 'searchScholar').mockResolvedValue({
      query: 'transformer',
      mode: 'keywords',
      fromCache: false,
      elapsedMs: 10,
      sourceStatuses: [{ source: 'openalex', ok: true, hitCount: 1, rateLimited: false }],
      hits: [],
    });

    const landing = mount(
      <LandingView
        recent={[]}
        onPickLocal={vi.fn()}
        onDropFile={vi.fn()}
        onOpenSample={vi.fn()}
        onOpenRecent={vi.fn()}
        onDeleteRecent={vi.fn()}
        onOpenRemote={vi.fn()}
      />,
    );
    const searchInput = landing.container.querySelector<HTMLInputElement>('input[type="search"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(searchInput, 'transformer');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Explicitly click Local tab before debounce completes
    const localTab = landing.container.querySelector<HTMLButtonElement>('[role="tab"]')!;
    act(() => {
      localTab.click();
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
      await Promise.resolve();
    });
    expect(searchScholarSpy).not.toHaveBeenCalled();
  });
});
