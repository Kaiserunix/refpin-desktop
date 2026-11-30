// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, forwardRef, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import App from '../../../App';
import { DEFAULT_LAYOUT_PARSER_CONFIG, DEFAULT_TRANSLATE_PROFILE } from '../../../domain/desktop';
import { setLocale } from '../../../i18n';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import { useCrossCanvasStore } from '../../../state/crossCanvasStore';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { useTabsStore } from '../../../state/tabsStore';
import { useTranslationStore } from '../../../state/translationStore';
import type { GlossaryEntry, PaperAsset, ReferenceEntry } from '../../../types/paper';
import { TabBar } from '../../tabs/TabBar';
import { PaperWorkspace } from '../PaperWorkspace';
import { ReadingRuler } from '../ReadingRuler';
import { SnipOverlay } from '../SnipOverlay';
import { TopBar } from '../TopBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockFitWidthScale = 0.88;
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
        data-mock-scale={String(props.scale ?? '')}
      >
        <div data-page="1" />
        <div data-page="8" />
        <div data-page="11" />
      </div>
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

const FIGURE_1: PaperAsset = {
  key: 'fig-1',
  kind: 'figure',
  label: 'Figure 1',
  caption: 'The Transformer model architecture.',
  pageNumber: 3,
  cropRect: { x: 0.15, y: 0.1, width: 0.7, height: 0.3 },
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

const FIGURE_2: PaperAsset = {
  key: 'fig-2',
  kind: 'figure',
  label: 'Figure 2',
  caption: 'Scaled Dot-Product Attention and Multi-Head Attention.',
  pageNumber: 4,
  cropRect: { x: 0.15, y: 0.1, width: 0.7, height: 0.25 },
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

const SAMPLE_REF: ReferenceEntry = {
  key: 'ref-1',
  index: 1,
  title: 'Neural Machine Translation by Jointly Learning to Align and Translate',
  authors: 'Dzmitry Bahdanau, Kyunghyun Cho, Yoshua Bengio',
  year: '2015',
  rawText: '[1] Bahdanau et al. 2015.',
  pageNumber: 12,
};

const SAMPLE_GLOSSARY: GlossaryEntry = {
  term: 'MHA',
  expansion: 'Multi-Head Attention',
  kind: 'acronym',
  definedPage: 4,
  definedRect: { x: 0.1, y: 0.4, width: 0.3, height: 0.04 },
  contextSentence: 'We call this Multi-Head Attention (MHA).',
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
  isImageOnly?: boolean;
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
  if (opts?.isImageOnly) {
    useTabsStore.setState((state) => ({
      tabs: state.tabs.map((item) =>
        item.id === tabId ? { ...item, isImageOnly: true } : item,
      ),
    }));
  }
  if (opts?.canvasStage) {
    store.setTabCanvasStage(tabId, opts.canvasStage, opts.canvasStage !== 'pure');
  }
  return tabId;
}

beforeEach(() => {
  setLocale('en');
  mockFitWidthScale = 0.88;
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

  useTabsStore.setState({ tabs: [], activeTabId: null, canvasUndoStacks: {} });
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
    layoutParserConfig: { ...DEFAULT_LAYOUT_PARSER_CONFIG, autoSuggestComplexPages: true },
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

describe('Wave 4 Hydrogen Workspace, Shell, Zoom, Find & Undo Fixes', () => {
  it('opens Settings modal on Ctrl+, and Meta+, from both Landing and an open workspace (#292)', async () => {
    render(<App />);
    await act(async () => {
      await Promise.resolve();
    });

    // 1. From Landing (activeTabId === null)
    expect(useTabsStore.getState().activeTabId).toBeNull();
    expect(useOverlayStore.getState().translateSettingsOpen).toBe(false);
    const landingEvt = new KeyboardEvent('keydown', {
      key: ',',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      window.dispatchEvent(landingEvt);
    });
    expect(landingEvt.defaultPrevented).toBe(true);
    expect(useOverlayStore.getState().translateSettingsOpen).toBe(true);

    // Close and open an active paper workspace tab
    act(() => {
      useOverlayStore.getState().setTranslateSettingsOpen(false);
      const tabId = seedTab({ canvasStage: 'split' });
      useTabsStore.getState().activateTab(tabId);
    });
    expect(useOverlayStore.getState().translateSettingsOpen).toBe(false);

    // 2. From open PaperWorkspace with Meta+,
    const wsEvt = new KeyboardEvent('keydown', {
      key: ',',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      window.dispatchEvent(wsEvt);
    });
    expect(wsEvt.defaultPrevented).toBe(true);
    expect(useOverlayStore.getState().translateSettingsOpen).toBe(true);
  });

  it('blurs TabBar & TopBar toggles on pointer click (detail > 0) while preserving keyboard focus (detail === 0), enabling immediate hover-PDF Space scroll (#273)', async () => {
    const tabId = seedTab({ canvasStage: 'pure', scale: 1.0, currentPage: 2, scrollTop: 1200 });
    useTabsStore.getState().activateTab(tabId);
    useLayoutStore.setState({ workspaceStage: 'pure' });

    const { container } = render(<App />);
    await act(async () => {
      await Promise.resolve();
    });

    const splitBtn = container.querySelector<HTMLButtonElement>('[data-workspace-stage="split"]')!;
    const termBtn = container.querySelector<HTMLButtonElement>('[data-term-sheet-toggle="true"]')!;
    const indexBtn = container.querySelector<HTMLButtonElement>('[data-paper-index-toggle="true"]')!;
    const snipBtn = container.querySelector<HTMLButtonElement>('[data-snip-toggle="true"]')!;
    expect(splitBtn && termBtn && indexBtn && snipBtn).toBeTruthy();

    // Pointer click (detail: 1) on 分屏 blurs button immediately
    act(() => {
      splitBtn.focus();
      splitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(document.activeElement).not.toBe(splitBtn);

    // Hover [data-pdf-viewer] without clicking inside -> Space scrolls immediately!
    const viewer = container.querySelector('[data-pdf-viewer]') as HTMLDivElement;
    Object.defineProperty(viewer, 'clientHeight', { value: 800, configurable: true });
    const scrollBySpy = vi.fn();
    viewer.scrollBy = scrollBySpy;
    act(() => {
      viewer.dispatchEvent(new Event('pointerenter'));
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
      );
    });
    expect(scrollBySpy).toHaveBeenCalledTimes(1);

    // Pointer clicks on termSheet, paperIndex, and snip toggles also blur
    for (const btn of [termBtn, indexBtn, snipBtn]) {
      act(() => {
        btn.focus();
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      expect(document.activeElement).not.toBe(btn);
    }

    // Keyboard activation (detail: 0) preserves focus on TabBar & TopBar toggles
    act(() => {
      splitBtn.focus();
      splitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    });
    expect(document.activeElement).toBe(splitBtn);

    act(() => {
      snipBtn.focus();
      snipBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    });
    expect(document.activeElement).toBe(snipBtn);
  });

  it('wires Ctrl + = / + / - / _ / 0 PDF zoom shortcuts with scroll-anchor preservation and guards full/modal states (#294, #279)', () => {
    vi.useFakeTimers();
    mockFitWidthScale = 0.96;
    const tabId = seedTab({ canvasStage: 'split', scale: 1.02, currentPage: 11, scrollTop: 8330 });
    useLayoutStore.setState({ workspaceStage: 'split', dockCollapsed: false });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    render(<PaperWorkspace tab={getTab()} initialStage="split" />);
    expect(mockViewerEl).toBeTruthy();
    Object.defineProperty(mockViewerEl!, 'scrollHeight', { value: 20000, configurable: true });
    Object.defineProperty(mockViewerEl!, 'clientHeight', { value: 800, configurable: true });
    mockViewerEl!.scrollTop = 8330;

    // Ctrl+= zooms in (+0.15 -> 1.17) and scales scrollTop proportionally
    const zoomInEvt = new KeyboardEvent('keydown', {
      key: '=',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(zoomInEvt);
      vi.advanceTimersByTime(20);
    });
    expect(zoomInEvt.defaultPrevented).toBe(true);
    expect(getTab().scale).toBe(1.17);
    expect(getTab().currentPage).toBe(11);
    expect(mockViewerEl!.scrollTop).toBe(Math.round((8330 * 1.17) / 1.02));

    // Ctrl++ (with Shift key) zooms in again (+0.15 -> 1.32)
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '+',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      vi.advanceTimersByTime(20);
    });
    expect(getTab().scale).toBe(1.32);

    // Ctrl+- zooms out (-0.15 -> 1.17)
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '-',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      vi.advanceTimersByTime(20);
    });
    expect(getTab().scale).toBe(1.17);

    // Ctrl+0 fits width (0.96)
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '0',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      vi.advanceTimersByTime(20);
    });
    expect(getTab().scale).toBe(0.96);

    // Guarded when modal is open
    act(() => {
      useOverlayStore.getState().setShortcutsOpen(true);
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '=',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(getTab().scale).toBe(0.96);

    // Guarded when workspaceStage === 'full'
    act(() => {
      useOverlayStore.getState().setShortcutsOpen(false);
      useLayoutStore.getState().setWorkspaceStage('full');
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '=',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(getTab().scale).toBe(0.96);
  });

  it('re-fits PDF width when opening TermInspectorPane in Split or entering Bilingual split mode while never clobbering on mount (#285)', async () => {
    vi.useFakeTimers();
    mockFitWidthScale = 0.72;
    const tabId = seedTab({ canvasStage: 'split', scale: 1.02, currentPage: 5, scrollTop: 3200 });
    useLayoutStore.setState({ workspaceStage: 'split', termSheetOpen: false, dockCollapsed: false });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { rerender } = render(<PaperWorkspace tab={getTab()} initialStage="split" />);
    // Initial mount must NEVER auto-fit
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(getTab().scale).toBe(1.02);

    // Opening TermInspectorPane while in split re-fits width (1.02 -> 0.72)
    act(() => {
      useLayoutStore.getState().setTermSheetOpen(true);
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="split" />);
    act(() => {
      vi.advanceTimersByTime(340);
    });
    expect(getTab().scale).toBe(0.72);

    // Entering Bilingual split mode (`双语`) also re-fits when narrower
    mockFitWidthScale = 0.56;
    await act(async () => {
      usePreferencesStore.getState().setTranslateViewMode('split');
      await Promise.resolve();
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="split" />);
    await act(async () => {
      vi.advanceTimersByTime(340);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getTab().scale).toBe(0.56);
  });

  it('dispatches rAF-throttled refpin:pdf-page-scroll with clamped 0..1 intra-page ratio on PDF scroll (#283)', async () => {
    vi.useFakeTimers();
    const tabId = seedTab({ canvasStage: 'pure', scale: 1.0, currentPage: 8, scrollTop: 6578 });
    usePreferencesStore.setState({ translateViewMode: 'split' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    render(<PaperWorkspace tab={getTab()} initialStage="pure" />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const viewer = mockViewerEl!;
    const page8 = viewer.querySelector<HTMLElement>('[data-page="8"]')!;
    vi.spyOn(viewer, 'getBoundingClientRect').mockReturnValue({
      top: 80,
      left: 0,
      right: 600,
      bottom: 880,
      width: 600,
      height: 800,
      x: 0,
      y: 80,
      toJSON: () => ({}),
    });
    vi.spyOn(page8, 'getBoundingClientRect').mockReturnValue({
      top: -376, // 472px scrolled past (80 + 16 = 96) on a 1000px page -> 472 / (1000 - 56) = 0.5
      left: 0,
      right: 600,
      bottom: 624,
      width: 600,
      height: 1000,
      x: 0,
      y: -376,
      toJSON: () => ({}),
    });

    const received: Array<{ tabId: string; page: number; ratio: number }> = [];
    const listener = (e: Event) => {
      received.push((e as CustomEvent<{ tabId: string; page: number; ratio: number }>).detail);
    };
    window.addEventListener('refpin:pdf-page-scroll', listener);

    try {
      act(() => {
        // Multiple scroll callbacks within a single frame coalesce to 1 rAF event
        (latestViewportProps.onScrollTopChange as (top: number) => void)(7000);
        (latestViewportProps.onScrollTopChange as (top: number) => void)(7050);
        vi.advanceTimersByTime(20);
      });
      expect(received).toHaveLength(1);
      expect(received[0].tabId).toBe(tabId);
      expect(received[0].page).toBe(8);
      expect(received[0].ratio).toBeCloseTo(0.5, 2);
    } finally {
      window.removeEventListener('refpin:pdf-page-scroll', listener);
    }
  });

  it('renders a conditional 1-click Clear button in the Ctrl+F Find bar that clears query and refocuses input (#282)', () => {
    const tabId = seedTab({ canvasStage: 'pure' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;
    const { container, rerender } = render(<PaperWorkspace tab={getTab()} initialStage="pure" />);

    // Open Find bar via Ctrl+F
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="pure" />);

    const findBar = container.querySelector('[data-paper-search-float="true"]')!;
    expect(findBar).toBeTruthy();
    // Hidden when searchQuery is empty
    expect(findBar.querySelector('button[aria-label="Clear"]')).toBeNull();

    const input = findBar.querySelector<HTMLInputElement>('input')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(input, 'BLEU');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="pure" />);

    const clearBtn = findBar.querySelector<HTMLButtonElement>('button[aria-label="Clear"]')!;
    expect(clearBtn).toBeTruthy();

    act(() => {
      clearBtn.focus();
      clearBtn.click();
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="pure" />);

    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(findBar.querySelector('button[aria-label="Clear"]')).toBeNull();
  });

  it('pushes a canvas undo snapshot before pinning assets, references, and glossary terms so Ctrl+Z unwinds one card at a time (#284)', () => {
    const tabId = seedTab({ canvasStage: 'split' });
    useTabsStore.setState((state) => ({
      tabs: state.tabs.map((item) =>
        item.id === tabId
          ? {
              ...item,
              assetsMap: { [FIGURE_1.key]: FIGURE_1, [FIGURE_2.key]: FIGURE_2 },
              referencesMap: { [SAMPLE_REF.key]: SAMPLE_REF },
              glossaryMap: { [SAMPLE_GLOSSARY.term]: SAMPLE_GLOSSARY },
            }
          : item,
      ),
    }));
    useLayoutStore.setState({ workspaceStage: 'split', drawerOpen: true, drawerSection: 'assets' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender } = render(<PaperWorkspace tab={getTab()} initialStage="split" />);

    // Pin Figure 1 & Figure 2 via PaperIndexDrawer pin buttons
    const pinButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter(
      (btn) => btn.getAttribute('aria-label')?.startsWith('Pin') || btn.textContent?.trim() === 'Pin',
    );
    expect(pinButtons.length).toBeGreaterThanOrEqual(2);

    act(() => {
      pinButtons[0].click();
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="split" />);
    expect(getTab().pinnedItems).toHaveLength(1);
    expect(useTabsStore.getState().canvasUndoStacks[tabId]).toHaveLength(1);

    act(() => {
      pinButtons[1].click();
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="split" />);
    expect(getTab().pinnedItems).toHaveLength(2);
    expect(useTabsStore.getState().canvasUndoStacks[tabId]).toHaveLength(2);

    // Re-clicking an already-pinned asset must NOT push a phantom undo entry
    act(() => {
      pinButtons[0].click();
    });
    expect(getTab().pinnedItems).toHaveLength(2);
    expect(useTabsStore.getState().canvasUndoStacks[tabId]).toHaveLength(2);

    // Undo unwinds ONE pinned card at a time (2 -> 1 -> 0)
    act(() => {
      useTabsStore.getState().undoCanvasAction(tabId);
    });
    expect(getTab().pinnedItems).toHaveLength(1);

    act(() => {
      useTabsStore.getState().undoCanvasAction(tabId);
    });
    expect(getTab().pinnedItems).toHaveLength(0);
  });

  it('guards the S snip shortcut in Full Canvas and Reflow Reader and resets snipMode when entering them (#293)', () => {
    const tabId = seedTab({ canvasStage: 'split' });
    useLayoutStore.setState({ workspaceStage: 'split', snipMode: false });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { rerender } = render(<PaperWorkspace tab={getTab()} initialStage="split" />);

    // S works in split + overlay/off
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
    });
    expect(useLayoutStore.getState().snipMode).toBe(true);

    // Switching to Full Canvas resets snipMode to false
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="full" />);
    expect(useLayoutStore.getState().workspaceStage).toBe('full');
    expect(useLayoutStore.getState().snipMode).toBe(false);

    // Pressing S in Full Canvas does NOT arm snipMode
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
    });
    expect(useLayoutStore.getState().snipMode).toBe(false);

    // Switch back to Split -> arm snip -> switch to Reflow Reader (Shift+R) -> resets snipMode
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="split" />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
    });
    expect(useLayoutStore.getState().snipMode).toBe(true);

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'R', shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} initialStage="split" />);
    expect(usePreferencesStore.getState().translateViewMode).toBe('reader');
    expect(useLayoutStore.getState().snipMode).toBe(false);

    // Pressing S in Reflow Reader does NOT arm snipMode
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }));
    });
    expect(useLayoutStore.getState().snipMode).toBe(false);
  });

  it('replaces stray rounded-full pills with quiet rounded-lg/rounded-md in SnipOverlay, ReadingRuler, and complex-page banner (#280)', () => {
    const snipView = render(
      <SnipOverlay active={true} onSnip={vi.fn()} onCancel={vi.fn()} />,
    );
    const snipHud = snipView.container.querySelector('[data-snip-hud]') as HTMLElement;
    const snipCancel = snipHud.querySelector('button') as HTMLElement;
    expect(snipHud.className).toContain('rounded-lg');
    expect(snipHud.className).not.toContain('rounded-full');
    expect(snipCancel.className).toContain('rounded-md');
    expect(snipCancel.className).not.toContain('rounded-full');

    const rulerView = render(<ReadingRuler enabled={true} />);
    const rulerHint = Array.from(rulerView.container.querySelectorAll('div')).find((el) =>
      el.className.includes('bottom-3 left-3'),
    )!;
    expect(rulerHint.className).toContain('rounded-md');
    expect(rulerHint.className).not.toContain('rounded-full');

    const tabId = seedTab({ canvasStage: 'pure', isImageOnly: true });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;
    const wsView = render(<PaperWorkspace tab={getTab()} initialStage="pure" />);
    const complexBanner = Array.from(wsView.container.querySelectorAll('div')).find((el) =>
      el.className.includes('left-1/2 top-3 z-30'),
    )!;
    expect(complexBanner).toBeTruthy();
    expect(complexBanner.className).toContain('rounded-lg');
    expect(complexBanner.className).not.toContain('rounded-full');
    for (const btn of Array.from(complexBanner.querySelectorAll('button'))) {
      expect(btn.className).toContain('rounded-md');
      expect(btn.className).not.toContain('rounded-full');
    }
  });

  it('keeps TopBar and TabBar standalone components blurring on pointer click only', () => {
    const tabId = seedTab({ canvasStage: 'pure' });
    useTabsStore.getState().activateTab(tabId);

    const tbView = render(<TabBar onOpenLocalPicker={vi.fn()} />);
    const pureBtn = tbView.container.querySelector<HTMLButtonElement>('[data-workspace-stage="pure"]')!;
    act(() => {
      pureBtn.focus();
      pureBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    expect(document.activeElement).not.toBe(pureBtn);

    const topView = render(
      <TopBar
        numPages={15}
        currentPage={1}
        scale={1.0}
        onJumpPage={vi.fn()}
        onZoom={vi.fn()}
        onFitWidth={vi.fn()}
      />,
    );
    const zoomInBtn = topView.container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
    act(() => {
      zoomInBtn.focus();
      zoomInBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    expect(document.activeElement).not.toBe(zoomInBtn);
  });
});
