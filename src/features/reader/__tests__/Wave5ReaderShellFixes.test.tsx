// @vitest-environment jsdom
import { act, createRef, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DEFAULT_LAYOUT_PARSER_CONFIG, DEFAULT_TRANSLATE_PROFILE } from '../../../domain/desktop';
import type { TranslatedBlock } from '../../../engine/pdfParagraphs';
import * as pdfParagraphs from '../../../engine/pdfParagraphs';
import { setLocale } from '../../../i18n';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import {
  reconcileTranslatedBlocks,
  useDesktopTranslation,
  type UseDesktopTranslationParams,
} from '../../../services/useDesktopTranslation';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { clampScale, useTabsStore } from '../../../state/tabsStore';
import { useTranslationStore } from '../../../state/translationStore';
import type { PageLayoutZones, RichSegment } from '../../../types/paper';
import { BilingualSidePane } from '../../translation/BilingualSidePane';
import { PaperWorkspace } from '../PaperWorkspace';
import { PdfViewport, type PdfViewportHandle } from '../PdfViewport';
import { SnipOverlay } from '../SnipOverlay';
import { TopBar } from '../TopBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function readIndexCss(): Promise<string> {
  const fsSpecifier = ['node', 'fs'].join(':');
  const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
    readFileSync: (path: string, encoding: 'utf8') => string;
  };
  return fsMod.readFileSync('src/index.css', 'utf8');
}

interface MountedView {
  container: HTMLDivElement;
  rerender: (next: ReactElement) => void;
  unmount: () => void;
}

const activeViews: MountedView[] = [];

function renderIntoDom(element: ReactElement): MountedView {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
  let unmounted = false;
  const view: MountedView = {
    container,
    rerender: (next: ReactElement) => {
      act(() => {
        root?.render(next);
      });
    },
    unmount: () => {
      if (unmounted) return;
      unmounted = true;
      act(() => {
        root?.unmount();
      });
      container.remove();
    },
  };
  activeViews.push(view);
  return view;
}

const MOCK_PDF = {
  numPages: 12,
  destroy: vi.fn(),
  getPage: vi.fn(async (pageNumber: number) => ({
    pageNumber,
    getViewport: () => ({ width: 612, height: 792, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
    getTextContent: async () => ({ items: [] }),
    getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
  })),
} as unknown as PDFDocumentProxy;

class MockIntersectionObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

beforeEach(() => {
  setLocale('en');
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver =
    MockIntersectionObserver;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(desktopAdapter, 'getTranslations').mockResolvedValue({});
  vi.spyOn(desktopAdapter, 'putTranslations').mockResolvedValue();
  vi.spyOn(desktopAdapter, 'getJson').mockResolvedValue({ ok: false, status: 0, body: '', data: null });
  vi.spyOn(desktopAdapter, 'listRecentPapers').mockResolvedValue([]);
  vi.spyOn(desktopAdapter, 'getLaunchFiles').mockResolvedValue([]);
  vi.spyOn(desktopAdapter, 'searchLibrary').mockResolvedValue([]);

  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn();
  }
  if (!HTMLElement.prototype.scrollTo) {
    HTMLElement.prototype.scrollTo = vi.fn();
  }

  useTabsStore.setState({ tabs: [], activeTabId: null, canvasUndoStacks: {} });
  useTranslationStore.getState().clearAllTranslations();
  useLayoutStore.setState({
    drawerOpen: false,
    drawerSection: 'assets',
    dockCollapsed: true,
    dockWidth: 340,
    bilingualWidth: 440,
    snipMode: false,
    rightSidebarTab: 'pins',
    readerSourceMode: 'bilingual',
    workspaceStage: 'pure',
    canvasScope: 'paper',
    termSheetOpen: false,
    followCamera: false,
    returnToCompare: false,
    canvasHintsLearned: false,
  });
  useOverlayStore.setState({
    paletteOpen: false,
    translateSettingsOpen: false,
    backupOpen: false,
    shortcutsOpen: false,
    lightboxItem: null,
    explainRequest: null,
    toast: null,
  });
  usePreferencesStore.setState({
    theme: 'dark',
    keepFigureColor: true,
    readingRulerEnabled: false,
    autoSyncEnabled: true,
    translateViewMode: 'off',
    translateProfile: { ...DEFAULT_TRANSLATE_PROFILE, providerKind: 'deterministic_eval', apiKey: '' },
    layoutParserConfig: { ...DEFAULT_LAYOUT_PARSER_CONFIG, autoSuggestComplexPages: true },
  });
});

afterEach(() => {
  while (activeViews.length > 0) {
    activeViews.pop()?.unmount();
  }
  vi.restoreAllMocks();
});

describe('Wave 5 Reader, Shell, CSS & Translation Polish Fixes', () => {
  it('Fix 1: clampScale lowers minimum to 0.30, PdfViewport fits narrow 296px panes with compact gutter, and BilingualSidePane caps width at 48%', async () => {
    expect(clampScale(0.2)).toBe(0.3);
    expect(clampScale(0.3)).toBe(0.3);
    expect(clampScale(0.44)).toBe(0.44);
    expect(clampScale(3.5)).toBe(3.0);

    // Narrow PdfViewport (clientWidth = 296px) uses compact horizontal gutter (24px) -> fit scale 0.44 (< 0.5)
    const viewportRef = createRef<PdfViewportHandle>();
    const view = renderIntoDom(
      <PdfViewport
        ref={viewportRef}
        pdfDoc={MOCK_PDF}
        scale={0.5}
        initialPage={1}
        initialScrollTop={0}
        citationsByPage={{}}
        glossaryMentionsByPage={{}}
        highlights={[]}
        searchMatches={[]}
        showTranslationOverlay={false}
        onPageChange={vi.fn()}
        onScaleChange={vi.fn()}
        onScrollTopChange={vi.fn()}
        onMentionHover={vi.fn()}
        onMentionLeave={vi.fn()}
        onMentionClick={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const shell = view.container.querySelector('.pdf-viewport-shell') as HTMLElement;
    const scrollEl = view.container.querySelector('[data-pdf-viewer]') as HTMLElement;
    const pageList = view.container.querySelector('[data-page-list]') as HTMLElement;
    expect(shell).toBeTruthy();
    expect(pageList.className).toContain('pdf-page-list');
    expect(pageList.className).not.toContain('px-6');

    Object.defineProperty(scrollEl, 'clientWidth', { value: 296, configurable: true });
    expect(viewportRef.current?.getFitWidthScale()).toBe(0.44);

    // Wide PdfViewport (clientWidth = 700px) uses standard 56px gutter
    Object.defineProperty(scrollEl, 'clientWidth', { value: 700, configurable: true });
    expect(viewportRef.current?.getFitWidthScale()).toBe(1.05);

    // BilingualSidePane caps width cleanly via max-w-[48%] & min(width, 48%) and exposes data-bilingual-pane
    const biView = renderIntoDom(
      <BilingualSidePane
        currentPage={1}
        numPages={12}
        width={440}
        translation={{
          blocksByPage: {},
          donePages: 0,
          running: false,
          error: null,
          retryBlock: vi.fn(async () => {}),
          clearCacheAndRetranslate: vi.fn(async () => {}),
          resume: vi.fn(),
          stop: vi.fn(),
        }}
        onJumpToRect={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    const aside = biView.container.querySelector<HTMLElement>('[data-bilingual-pane="true"]');
    expect(aside).toBeTruthy();
    expect(aside?.className).toContain('max-w-[48%]');
    expect(aside?.style.width).toBe('min(440px, 48%)');

    // Narrow-pane @container CSS rule exists for .pdf-page-list and [data-bilingual-pane] ruby wrapping
    const indexCssRaw = await readIndexCss();
    expect(indexCssRaw).toContain('.pdf-viewport-shell .pdf-page-list');
    expect(indexCssRaw).toContain('[data-bilingual-pane] .overlay-ruby-rt');
    expect(indexCssRaw).toContain('overflow-wrap: anywhere');
  });

  it('Fix 2: TopBar removes hardcoded text-[11.5px] / sm:px-6 overrides and renders compact ← p.{page} jump-back label for narrow @container widths', async () => {
    usePreferencesStore.setState({ translateViewMode: 'reader' });
    const view = renderIntoDom(
      <TopBar
        numPages={15}
        currentPage={5}
        scale={1}
        canJumpBack={true}
        jumpBackPage={4}
        onJumpBack={vi.fn()}
        onJumpPage={vi.fn()}
        onZoom={vi.fn()}
        onFitWidth={vi.fn()}
        onOpenTranslateSettings={vi.fn()}
      />,
    );

    const scrollRow = view.container.querySelector<HTMLElement>('.paper-whisper-scroll')!;
    expect(scrollRow).toBeTruthy();
    expect(scrollRow.className).not.toContain('sm:px-6');
    expect(scrollRow.className).not.toContain('text-[11.5px]');

    const rubyBtn = view.container.querySelector<HTMLButtonElement>('[data-ruby-mode]')!;
    expect(rubyBtn.className).not.toContain('text-[11.5px]');

    const jumpBtn = view.container.querySelector<HTMLButtonElement>('[data-jump-back-btn="true"]')!;
    expect(jumpBtn.getAttribute('aria-label')).toBe('← Back to p.4');
    expect(jumpBtn.querySelector('.paper-whisper-jump-full')?.textContent).toBe('← Back to p.4');
    expect(jumpBtn.querySelector('.paper-whisper-jump-compact')?.textContent).toBe('← p.4');

    // Verify @container (max-width: 640px) compact cascade rules live in index.css
    const indexCssRaw = await readIndexCss();
    expect(indexCssRaw).toContain('.paper-whisper-header .paper-whisper-scroll');
    expect(indexCssRaw).toContain('padding-inline: 10px');
    expect(indexCssRaw).toContain('font-size: 10.5px');
    expect(indexCssRaw).toContain('.paper-whisper-header .paper-whisper-jump-compact');
  });

  it('Fix 3 & 4: Complex-page banner hides during snipMode, and SnipOverlay HUD keeps w-max / shrink-0 / whitespace-nowrap', async () => {
    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'Scanned.pdf', persist: false });
    store.installDocument(tabId, {
      pdfDoc: MOCK_PDF,
      paperHash: 'hash-scanned',
      fileName: 'Scanned.pdf',
      initialPage: 1,
      initialScrollTop: 0,
      initialScale: 1,
      pins: [],
      skipPersist: true,
    });
    useTabsStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, isImageOnly: true } : t)),
    }));
    const getTab = () => useTabsStore.getState().tabs.find((t) => t.id === tabId)!;

    const wsView = renderIntoDom(<PaperWorkspace tab={getTab()} initialStage="pure" />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(wsView.container.querySelector('[data-complex-page-banner="true"]')).toBeTruthy();

    // Activate snipMode -> complex-page banner hides cleanly so it never peeks behind [data-snip-hud]
    act(() => {
      useLayoutStore.getState().setSnipMode(true);
    });
    wsView.rerender(<PaperWorkspace tab={getTab()} initialStage="pure" />);
    expect(wsView.container.querySelector('[data-complex-page-banner="true"]')).toBeNull();

    // SnipOverlay HUD prevents icon squishing and 2-line Cancel wrapping in narrow panes
    const snipView = renderIntoDom(<SnipOverlay active={true} onSnip={vi.fn()} onCancel={vi.fn()} />);
    const hud = snipView.container.querySelector<HTMLElement>('[data-snip-hud]')!;
    const cropSvg = hud.querySelector('svg')!;
    const cancelBtn = hud.querySelector('button')!;
    expect(hud.className).toContain('w-max');
    expect(hud.className).toContain('max-w-[calc(100%-24px)]');
    expect(cropSvg.getAttribute('class')).toContain('shrink-0');
    expect(cancelBtn.className).toContain('shrink-0');
    expect(cancelBtn.className).toContain('whitespace-nowrap');
  });

  it('Fix 9: reconcileTranslatedBlocks and useDesktopTranslation preserve translated blocks across parseSig updates without reverting to spinners', async () => {
    const seg1: RichSegment[] = [{ kind: 'text', text: '残差学习框架显著缓解了深层网络的退化问题。' }];
    const seg2: RichSegment[] = [{ kind: 'text', text: '我们在 ImageNet 数据集上评估了 152 层残差网络。' }];

    const prevBlocks: TranslatedBlock[] = [
      {
        id: 'p8-left-1',
        pageNumber: 8,
        text: 'Residual learning framework eases optimization of deeper networks.',
        translated: '残差学习框架显著缓解了深层网络的退化问题。',
        segments: seg1,
        rect: { x: 0.08, y: 0.14, width: 0.4, height: 0.1 },
        lineCount: 4,
        isHeading: false,
        isCaption: false,
      },
      {
        id: 'p8-right-2',
        pageNumber: 8,
        text: 'We evaluate 152-layer residual nets on ImageNet classification.',
        translated: '我们在 ImageNet 数据集上评估了 152 层残差网络。',
        segments: seg2,
        rect: { x: 0.52, y: 0.4, width: 0.4, height: 0.12 },
        lineCount: 5,
        isHeading: false,
        isCaption: false,
      },
    ];

    // Simulate parsePaper finishing with layoutZones:
    // - Block 1 keeps ID p8-left-1 with slightly trimmed text + shifted rect (plainHash misses cache)
    // - Block 2 gets renumbered to p8-right-3 with high-IoU overlapping rect + minor text delta
    // - Block 3 is a brand-new unrelated block that should remain untranslated
    const nextExtracted: TranslatedBlock[] = [
      {
        id: 'p8-left-1',
        pageNumber: 8,
        text: 'Residual learning framework eases optimization of very deeper networks.',
        rect: { x: 0.08, y: 0.14, width: 0.4, height: 0.095 },
        lineCount: 4,
        isHeading: false,
        isCaption: false,
      },
      {
        id: 'p8-right-3',
        pageNumber: 8,
        text: 'We evaluate 152-layer residual nets on ImageNet classification tasks.',
        rect: { x: 0.52, y: 0.405, width: 0.4, height: 0.11 },
        lineCount: 5,
        isHeading: false,
        isCaption: false,
      },
      {
        id: 'p8-right-9',
        pageNumber: 8,
        text: 'A brand new footnote block far below.',
        rect: { x: 0.52, y: 0.85, width: 0.4, height: 0.04 },
        lineCount: 1,
        isHeading: false,
        isCaption: false,
      },
    ];

    const reconciled = reconcileTranslatedBlocks(nextExtracted, prevBlocks);
    expect(reconciled[0].translated).toBe(prevBlocks[0].translated);
    expect(reconciled[0].segments).toEqual(seg1);
    expect(reconciled[1].translated).toBe(prevBlocks[1].translated);
    expect(reconciled[1].segments).toEqual(seg2);
    expect(reconciled[2].translated).toBeUndefined();

    // End-to-end hook check: parseSig changes after page 8 is already translated -> preserves blocks & donePages
    const tabId = 'tab-resnet-reconcile';
    useTranslationStore.getState().setPageBlocks(tabId, 8, prevBlocks);
    useTranslationStore.getState().markPageDone(tabId, 8);

    const extractSpy = vi
      .spyOn(pdfParagraphs, 'extractPdfPageBlocks')
      .mockResolvedValue(nextExtracted.slice(0, 2));

    function Harness({ zonesByPage }: { zonesByPage?: Record<number, PageLayoutZones> }) {
      const params: UseDesktopTranslationParams = {
        tabId,
        pdfDoc: MOCK_PDF,
        paperHash: 'hash-resnet',
        paperTitle: 'Deep Residual Learning',
        numPages: 12,
        currentPage: 8,
        mode: 'off',
        profile: { ...DEFAULT_TRANSLATE_PROFILE, providerKind: 'deterministic_eval' },
        glossaryMap: {},
        zonesByPage,
      };
      useDesktopTranslation(params);
      return null;
    }

    const hookView = renderIntoDom(<Harness zonesByPage={undefined} />);
    await act(async () => {
      await Promise.resolve();
    });

    // Trigger parseSig change as parsePaper finishes and populates layoutZones
    hookView.rerender(
      <Harness
        zonesByPage={{
          8: {
            pageNumber: 8,
            isTwoCol: true,
            zones: [{ kind: 'figure', rect: { x: 0.08, y: 0.04, width: 0.4, height: 0.08 } }],
            figureRects: [{ x: 0.08, y: 0.04, width: 0.4, height: 0.08 }],
          },
        }}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(extractSpy).toHaveBeenCalled();
    const stateAfter = useTranslationStore.getState().getTabState(tabId);
    expect(stateAfter.donePages).toBe(1);
    expect(stateAfter.blocksByPage[8]).toHaveLength(2);
    expect(stateAfter.blocksByPage[8][0].translated).toBe(prevBlocks[0].translated);
    expect(stateAfter.blocksByPage[8][1].translated).toBe(prevBlocks[1].translated);
  });
});
