// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, forwardRef, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import App from '../../../App';
import { DEFAULT_TRANSLATE_PROFILE } from '../../../domain/desktop';
import { setLocale } from '../../../i18n';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import { useCrossCanvasStore } from '../../../state/crossCanvasStore';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { useTabsStore } from '../../../state/tabsStore';
import { useTranslationStore } from '../../../state/translationStore';
import type { GlossaryEntry, PaperAsset, ReferenceEntry } from '../../../types/paper';
import { CommandPaletteDialog } from '../../overlays/CommandPaletteDialog';
import { PaperIndexDrawer } from '../../paper-index/PaperIndexDrawer';
import { TermInspectorPane } from '../../terms/TermInspectorPane';
import { PaperWorkspace } from '../PaperWorkspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockFitWidthScale = 1.03;
let mockScrollTop = 0;
let mockViewerEl: HTMLDivElement | null = null;
let latestViewportProps: Record<string, unknown> = {};
const mockScrollToPosition = vi.fn((_page: number, rectOrTop?: unknown) => ({
  scrollTop: typeof rectOrTop === 'number' ? rectOrTop : mockScrollTop,
  scrollLeft: 0,
}));

vi.mock('../PdfViewport', () => ({
  PdfViewport: forwardRef(function MockPdfViewport(props: Record<string, unknown>, ref) {
    latestViewportProps = props;
    useImperativeHandle(ref, () => ({
      scrollToPosition: mockScrollToPosition,
      getScrollTop: () => mockViewerEl?.scrollTop ?? mockScrollTop,
      getFitWidthScale: () => mockFitWidthScale,
      getContainerElement: () => mockViewerEl,
    }));
    return (
      <div
        ref={(node) => {
          mockViewerEl = node;
        }}
        data-pdf-viewer=""
        data-mock-initial-page={String(props.initialPage ?? '')}
        data-mock-initial-scroll-top={String(props.initialScrollTop ?? '')}
        data-mock-scale={String(props.scale ?? '')}
      />
    );
  }),
}));

const MOCK_PDF = {
  numPages: 15,
  destroy: vi.fn(),
  getPage: vi.fn(async (pageNumber: number) => ({
    pageNumber,
    getViewport: () => ({ width: 612, height: 792, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
    getTextContent: async () => ({ items: [] }),
    getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
  })),
} as unknown as PDFDocumentProxy;

const FIGURE_2: PaperAsset = {
  key: 'fig-2',
  kind: 'figure',
  label: 'Figure 2',
  caption: 'Scaled Dot-Product Attention and Multi-Head Attention.',
  pageNumber: 4,
  cropRect: { x: 0.15, y: 0.1, width: 0.7, height: 0.25 },
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

const TABLE_1: PaperAsset = {
  key: 'tab-1',
  kind: 'table',
  label: 'Table 1',
  caption: 'Maximum path lengths and per-layer complexity.',
  pageNumber: 6,
  cropRect: { x: 0.1, y: 0.12, width: 0.8, height: 0.22 },
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

const cleanups: Array<() => void> = [];

function render(node: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    act(() => root.unmount());
    container.remove();
  };
  cleanups.push(unmount);
  act(() => {
    root.render(node);
  });
  return {
    container,
    rerender(next: React.ReactNode) {
      act(() => {
        root.render(next);
      });
    },
    unmount,
  };
}

function seedTab(opts?: {
  fileName?: string;
  canvasStage?: 'pure' | 'split' | 'full';
  scale?: number;
  currentPage?: number;
  scrollTop?: number;
}) {
  const store = useTabsStore.getState();
  const tabId = store.createTab({
    fileName: opts?.fileName ?? 'Attention Is All You Need.pdf',
    sampleId: 'attention',
    persist: false,
  });
  store.installDocument(tabId, {
    pdfDoc: MOCK_PDF,
    paperHash: `hash-${tabId}`,
    fileName: opts?.fileName ?? 'Attention Is All You Need.pdf',
    initialPage: opts?.currentPage ?? 1,
    initialScrollTop: opts?.scrollTop ?? 0,
    initialScale: opts?.scale ?? 1.25,
    pins: [],
    skipPersist: true,
  });
  if (opts?.canvasStage) {
    store.setTabCanvasStage(tabId, opts.canvasStage, opts.canvasStage !== 'pure');
  }
  return tabId;
}

beforeEach(() => {
  setLocale('en');
  mockFitWidthScale = 1.03;
  mockScrollTop = 0;
  mockViewerEl = null;
  latestViewportProps = {};
  mockScrollToPosition.mockClear();

  vi.spyOn(desktopAdapter, 'getJson').mockResolvedValue({ ok: false, status: 0, body: '', data: null });
  vi.spyOn(desktopAdapter, 'listRecentPapers').mockResolvedValue([]);
  vi.spyOn(desktopAdapter, 'getLaunchFiles').mockResolvedValue([]);
  vi.spyOn(desktopAdapter, 'searchLibrary').mockResolvedValue([]);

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
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn();
  }
  if (!HTMLElement.prototype.scrollTo) {
    HTMLElement.prototype.scrollTo = vi.fn();
  }

  useTabsStore.setState({ tabs: [], activeTabId: null });
  useCrossCanvasStore.setState({
    cards: [],
    edges: [],
    groups: [],
    viewport: { x: 0, y: 0, scale: 1 },
    undoStack: [],
  });
  useTranslationStore.getState().clearAllTranslations();
  useLayoutStore.setState({
    drawerOpen: false,
    drawerSection: 'assets',
    dockCollapsed: true,
    dockWidth: 340,
    bilingualWidth: 440,
    snipMode: false,
    rightSidebarTab: 'pins',
    readerSourceMode: 'translated',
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
    translateProfile: { ...DEFAULT_TRANSLATE_PROFILE, apiKey: '' },
    credentialStatus: {
      llmApiKey: false,
      externalParserToken: false,
      webdavPassword: false,
      syncE2ePassphrase: false,
    },
  });
});

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Wave 3 Hydrogen Workspace, Navigation, Drawer & Palette Fixes', () => {
  it('preserves exact split-tab zoom (133%), page (11), and scrollTop across tab switches without false pure -> split auto-fit (#260)', async () => {
    vi.useFakeTimers();
    const tab1Id = seedTab({
      fileName: 'Attention.pdf',
      canvasStage: 'split',
      scale: 1.33,
      currentPage: 3,
      scrollTop: 2200,
    });
    const tab4Id = seedTab({
      fileName: 'LIGO.pdf',
      canvasStage: 'pure',
      scale: 1.25,
      currentPage: 1,
      scrollTop: 0,
    });

    useTabsStore.getState().activateTab(tab1Id);
    useLayoutStore.setState({ workspaceStage: 'split', dockCollapsed: false });

    const { container } = render(<App />);
    await act(async () => {
      await Promise.resolve();
    });

    // Simulate user scrolling Tab 1 down to page 11 (scrollTop = 9480) then immediately switching tabs
    // BEFORE the 200ms debounce fires — unmount cleanup must flush 9480 to tabsStore!
    mockScrollTop = 9480;
    if (mockViewerEl) mockViewerEl.scrollTop = 9480;
    act(() => {
      (latestViewportProps.onPageChange as (p: number) => void)(11);
      (latestViewportProps.onScrollTopChange as (top: number) => void)(9480);
    });

    // Switch Tab 1 (split, p.11, 133%) -> Tab 4 (pure)
    act(() => {
      useTabsStore.getState().activateTab(tab4Id);
    });
    expect(useLayoutStore.getState().workspaceStage).toBe('pure');
    const tab1AfterLeave = useTabsStore.getState().tabs.find((t) => t.id === tab1Id)!;
    expect(tab1AfterLeave.currentPage).toBe(11);
    expect(tab1AfterLeave.scrollTop).toBe(9480);
    expect(tab1AfterLeave.scale).toBe(1.33);

    // Switch Tab 4 (pure) -> Tab 1 (split): must NOT clobber 133% zoom to 103% or revert p.11 to p.3
    act(() => {
      useTabsStore.getState().activateTab(tab1Id);
    });
    act(() => {
      vi.advanceTimersByTime(400);
    });

    const tab1Restored = useTabsStore.getState().tabs.find((t) => t.id === tab1Id)!;
    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(tab1Restored.scale).toBe(1.33);
    expect(tab1Restored.currentPage).toBe(11);
    expect(tab1Restored.scrollTop).toBe(9480);

    const viewer = container.querySelector('[data-pdf-viewer]') as HTMLElement;
    expect(viewer.getAttribute('data-mock-initial-page')).toBe('11');
    expect(viewer.getAttribute('data-mock-initial-scroll-top')).toBe('9480');
    expect(viewer.getAttribute('data-mock-scale')).toBe('1.33');
  });

  it('syncs debounced scrollTop (~200ms) and programmatic jumps to tabsStore', () => {
    vi.useFakeTimers();
    const tabId = seedTab({ canvasStage: 'split', scale: 1.33, currentPage: 1, scrollTop: 0 });
    useLayoutStore.setState({ workspaceStage: 'split', dockCollapsed: false });
    const getTab = () => useTabsStore.getState().tabs.find((t) => t.id === tabId)!;

    const { container } = render(<PaperWorkspace tab={getTab()} initialStage="split" />);

    act(() => {
      (latestViewportProps.onScrollTopChange as (top: number) => void)(4321.4);
    });
    // Not written synchronously on every scroll frame
    expect(getTab().scrollTop).toBe(0);

    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(getTab().scrollTop).toBe(4321);

    // Programmatic page jump via TopBar page input immediately syncs target scrollTop & page to tabsStore
    mockScrollTop = 8765;
    const pageInput = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      pageInput.focus();
      setValue.call(pageInput, '11');
      pageInput.dispatchEvent(new Event('input', { bubbles: true }));
      pageInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(getTab().currentPage).toBe(11);
    expect(getTab().scrollTop).toBe(8765);
  });

  it('scrolls [data-pdf-viewer] on Space / Shift+Space when hovered without prior click, skips interactive focus, and adds visible splitter focus styling (#248, #257)', () => {
    const tabId = seedTab({ canvasStage: 'split', scale: 1.0, currentPage: 2, scrollTop: 1000 });
    useLayoutStore.setState({ workspaceStage: 'split', dockCollapsed: false });
    const getTab = () => useTabsStore.getState().tabs.find((t) => t.id === tabId)!;

    const { container } = render(<PaperWorkspace tab={getTab()} initialStage="split" />);

    // 1. Splitter exposes crisp warm amber :focus-visible styling without focus-visible:outline-none
    const splitter = container.querySelector('[data-workspace-splitter="true"]') as HTMLElement;
    expect(splitter).toBeTruthy();
    expect(splitter.className).not.toContain('focus-visible:outline-none');
    expect(splitter.className).toContain('focus-visible:ring-2');
    expect(splitter.className).toContain('focus-visible:outline-[var(--paper-gold)]');

    // 2. Hover [data-pdf-viewer] without clicking it -> Space scrolls down by 0.875 * clientHeight
    const viewer = container.querySelector('[data-pdf-viewer]') as HTMLDivElement;
    expect(viewer).toBeTruthy();
    Object.defineProperty(viewer, 'clientHeight', { value: 800, configurable: true });
    const scrollBySpy = vi.fn();
    viewer.scrollBy = scrollBySpy;

    // Not hovered yet -> Space does not scroll viewer
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });
    expect(scrollBySpy).not.toHaveBeenCalled();

    // Pointer enters [data-pdf-viewer] -> Space scrolls down, Shift+Space scrolls up
    act(() => {
      viewer.dispatchEvent(new Event('pointerenter'));
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });
    expect(scrollBySpy).toHaveBeenCalledTimes(1);
    expect(scrollBySpy).toHaveBeenLastCalledWith({ top: 700, behavior: 'smooth' });

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ' ',
          code: 'Space',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(scrollBySpy).toHaveBeenCalledTimes(2);
    expect(scrollBySpy).toHaveBeenLastCalledWith({ top: -700, behavior: 'smooth' });

    // Interactive button focus -> Space is NOT hijacked for PDF scrolling
    const indexBtn = container.querySelector<HTMLButtonElement>('[data-paper-index-toggle="true"]')!;
    act(() => {
      indexBtn.focus();
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });
    expect(scrollBySpy).toHaveBeenCalledTimes(2);

    // Pointer leaves [data-pdf-viewer] (e.g. moves over canvas) -> Space does not scroll PDF
    act(() => {
      indexBtn.blur();
      viewer.dispatchEvent(new Event('pointerleave'));
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });
    expect(scrollBySpy).toHaveBeenCalledTimes(2);
  });

  it('dismisses an open native popover on first Escape even when focus moved to PageInput (#257)', () => {
    const tabId = seedTab({ canvasStage: 'pure' });
    const getTab = () => useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    const { container } = render(<PaperWorkspace tab={getTab()} initialStage="pure" />);

    const pageInput = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    expect(pageInput).toBeTruthy();

    // Simulate an open native popover (`⋯` menu) matching `[popover]:popover-open`
    const fakePopover = document.createElement('div') as HTMLDivElement & { hidePopover: () => void };
    fakePopover.setAttribute('popover', 'auto');
    const hidePopoverSpy = vi.fn();
    fakePopover.hidePopover = hidePopoverSpy;
    document.body.appendChild(fakePopover);

    const origQsa = document.querySelectorAll.bind(document);
    const qsaSpy = vi.spyOn(document, 'querySelectorAll').mockImplementation(((selector: string) => {
      if (selector === '[popover]:popover-open') {
        return [fakePopover] as unknown as NodeListOf<Element>;
      }
      return origQsa(selector);
    }) as typeof document.querySelectorAll);

    try {
      act(() => {
        pageInput.focus();
        pageInput.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      });
      expect(hidePopoverSpy).toHaveBeenCalledTimes(1);
    } finally {
      qsaSpy.mockRestore();
      fakePopover.remove();
    }
  });

  it('returns only Figure 2 for `fig 2` with zero short-title reference false positives and raises Dark active <kbd> contrast (#250, #261, #246)', () => {
    const shortRefs: ReferenceEntry[] = [
      {
        key: 'ref-26',
        index: 26,
        title: 'Effective self-training for parsing',
        authors: 'David McClosky, Eugene Charniak, Mark Johnson',
        year: '2006',
        rawText: '[26] Effective self-training for parsing. NAACL 2006.',
        pageNumber: 13,
      },
      {
        key: 'ref-37',
        index: 37,
        title: 'Grammar as a foreign language',
        authors: 'Oriol Vinyals, Lukasz Kaiser, Terry Koo',
        year: '2015',
        rawText: '[37] Grammar as a foreign language. NIPS 2015.',
        pageNumber: 14,
      },
      {
        key: 'ref-14',
        index: 14,
        title: 'Fast Iterative Gradient Methods',
        authors: 'A. Researcher',
        year: '2022',
        rawText: '[14] Fast Iterative Gradient Methods. 2022.',
        pageNumber: 12,
      },
    ];

    const { container } = render(
      <CommandPaletteDialog
        open={true}
        onClose={vi.fn()}
        assets={[FIGURE_2, TABLE_1]}
        references={shortRefs}
        numPages={15}
        onJumpPage={vi.fn()}
      />,
    );

    // Active first row <kbd> uses higher-contrast --paper-ink-2; inactive rows stay text-paper-muted
    const options = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'));
    const activeKbd = options[0]?.querySelector('kbd');
    const inactiveKbd = options.slice(1).find((opt) => opt.querySelector('kbd'))?.querySelector('kbd');
    expect(activeKbd).toBeTruthy();
    expect(activeKbd!.className).toContain('text-[var(--paper-ink-2)]');
    expect(activeKbd!.className).not.toContain('text-paper-muted');
    expect(inactiveKbd).toBeTruthy();
    expect(inactiveKbd!.className).toContain('text-paper-muted');

    // Query "fig 2" -> matches Figure 2 with ZERO reference false positives
    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(input, 'fig 2');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const figMatches = Array.from(container.querySelectorAll('[role="option"]')).map(
      (el) => el.textContent ?? '',
    );
    expect(figMatches.length).toBe(1);
    expect(figMatches[0]).toContain('Figure 2');
    expect(figMatches.some((t) => t.includes('[26]') || t.includes('[37]') || t.includes('[14]'))).toBe(false);
  });

  it('fits all 5 EN PaperIndexDrawer tabs cleanly and supports ArrowLeft/ArrowRight/Home/End roving nav & wheel horizontal scroll (#252)', () => {
    setLocale('en');
    useLayoutStore.setState({ drawerOpen: true, drawerSection: 'assets' });

    const { container } = render(
      <PaperIndexDrawer
        floating={true}
        assets={[FIGURE_2, TABLE_1]}
        outline={[{ id: 'o1', title: 'Introduction', pageNumber: 1, children: [] }]}
        glossary={[
          {
            term: 'MHA',
            expansion: 'Multi-Head Attention',
            contextSentence: 'We use MHA.',
            definedPage: 4,
            definedRect: { x: 0.1, y: 0.2, width: 0.2, height: 0.02 },
            kind: 'acronym',
          },
        ]}
        references={[
          {
            key: 'ref-1',
            index: 1,
            title: 'Neural Machine Translation',
            rawText: '[1] Neural Machine Translation',
            pageNumber: 10,
          },
        ]}
        highlights={[]}
        pinnedIds={[]}
        onLocate={vi.fn()}
        onPinAsset={vi.fn()}
        onPinReference={vi.fn()}
        onPinGlossary={vi.fn()}
      />,
    );

    const aside = container.querySelector('aside') as HTMLElement;
    expect(aside.className).toContain('w-[320px]');
    expect(aside.className).toContain('max-[1199px]:w-[304px]');

    const tablist = container.querySelector('[role="tablist"]') as HTMLElement;
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((b) => b.querySelector('span')?.textContent)).toEqual([
      'Figures',
      'Outline',
      'Glossary',
      'Refs',
      'Notes',
    ]);
    expect(tabs[0].tabIndex).toBe(0);
    expect(tabs[4].tabIndex).toBe(-1);

    // ArrowRight moves focus & selection across tabs; End jumps directly to Notes (5th tab)
    act(() => {
      tabs[0].focus();
      tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[1]);

    act(() => {
      tabs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });
    expect(tabs[4].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[4]);

    act(() => {
      tabs[4].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    });
    expect(tabs[3].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[3]);

    act(() => {
      tabs[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    });
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[0]);

    // Progressive vertical-wheel -> horizontal scroll fallback when overflowing
    Object.defineProperty(tablist, 'scrollWidth', { value: 360, configurable: true });
    Object.defineProperty(tablist, 'clientWidth', { value: 300, configurable: true });
    tablist.scrollLeft = 0;
    const wheelEvt = new WheelEvent('wheel', { deltaY: 48, deltaX: 0, bubbles: true, cancelable: true });
    act(() => {
      tablist.dispatchEvent(wheelEvt);
    });
    expect(tablist.scrollLeft).toBe(48);
    expect(wheelEvt.defaultPrevented).toBe(true);
  });

  it('uses compact EN mentions header labels and rounded-md chips in TermInspectorPane (#253, #262, #246)', () => {
    setLocale('en');
    const tabId = seedTab({ canvasStage: 'split' });
    const glossaryMap: Record<string, GlossaryEntry> = {
      WSJ: {
        term: 'WSJ',
        expansion: 'Wall Street Journal',
        contextSentence: 'Evaluated on WSJ.',
        definedPage: 9,
        definedRect: { x: 0.1, y: 0.2, width: 0.2, height: 0.02 },
        kind: 'acronym',
      },
    };

    // Empty state glossary chip uses rounded-md (not legacy rounded-full)
    const emptyView = render(
      <TermInspectorPane tabId={tabId} glossaryMap={glossaryMap} onJump={vi.fn()} />,
    );
    const wsjChip = emptyView.container.querySelector<HTMLButtonElement>('[data-glossary-quick-chip="WSJ"]')!;
    expect(wsjChip).toBeTruthy();
    expect(wsjChip.className).toContain('rounded-md');
    expect(wsjChip.className).not.toContain('rounded-full');
    emptyView.unmount();

    // Active term with 49 mentions renders compact "Mentions (49)" and "Show all (+37)"
    act(() => {
      useTabsStore.getState().inspectTerm(tabId, {
        key: 'id:attention',
        sourceKind: 'lexicon',
        termId: 'attention',
        zh: '注意力',
        en: 'attention',
        sourcePage: 1,
      });
    });
    const backlinks = Array.from({ length: 49 }, (_, i) => ({
      pageNumber: (i % 12) + 1,
      rect: { x: 0.1, y: 0.05 + (i % 10) * 0.08, width: 0.3, height: 0.02 },
      rawText: `attention mention ${i + 1}`,
    }));
    const activeView = render(
      <TermInspectorPane
        tabId={tabId}
        paperHash={`hash-${tabId}`}
        backlinksMap={{ 'term-attention': backlinks }}
        onJump={vi.fn()}
      />,
    );
    const mentionsLayer = activeView.container.querySelector('[data-term-layer="mentions"]')!;
    expect(mentionsLayer.querySelector('h4')?.textContent).toBe('Mentions (49)');
    const showAllBtn = Array.from(mentionsLayer.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Show all'),
    );
    expect(showAllBtn?.textContent).toBe('Show all (+37)');
  });
});
