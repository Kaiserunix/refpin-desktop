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
import type { PaperAsset, ReferenceEntry } from '../../../types/paper';
import { ExplainPopover } from '../../explain/ExplainPopover';
import { CommandPaletteDialog } from '../../overlays/CommandPaletteDialog';
import { PaperIndexDrawer } from '../../paper-index/PaperIndexDrawer';
import { CitationPeekCard } from '../../peek/CitationPeekCard';
import { FigureLightboxDialog } from '../../pinboard/FigureLightboxDialog';
import { TermInspectorPane } from '../../terms/TermInspectorPane';
import { TranslateSettingsDialog } from '../../translation/TranslateSettingsDialog';
import { PaperWorkspace } from '../PaperWorkspace';
import { ReadingRuler } from '../ReadingRuler';
import { SnipOverlay } from '../SnipOverlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockFitWidthScale = 0.77;
let mockScrollTop = 0;
let mockScrollContainer: HTMLDivElement | null = null;
const mockScrollToPosition = vi.fn(() => ({ scrollTop: mockScrollTop, scrollLeft: 0 }));

vi.mock('../PdfViewport', () => ({
  PdfViewport: forwardRef(function MockPdfViewport(props: Record<string, unknown>, ref) {
    useImperativeHandle(ref, () => ({
      scrollToPosition: mockScrollToPosition,
      getScrollTop: () => mockScrollContainer?.scrollTop ?? mockScrollTop,
      getFitWidthScale: () => mockFitWidthScale,
      getContainerElement: () => mockScrollContainer,
    }));
    return (
      <div data-mock-pdf-viewport="true">
        <ReadingRuler enabled={Boolean(props.readingRulerEnabled)} />
        {Boolean(props.snipMode) && (
          <SnipOverlay
            active={Boolean(props.snipMode)}
            onSnip={vi.fn()}
            onCancel={(props.onCancelSnip as () => void) ?? vi.fn()}
          />
        )}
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

const FIGURE_ASSET: PaperAsset = {
  key: 'fig-2',
  kind: 'figure',
  label: 'Figure 2',
  caption: 'Scaled Dot-Product Attention and Multi-Head Attention.',
  pageNumber: 4,
  cropRect: { x: 0.15, y: 0.1, width: 0.7, height: 0.25 },
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

const TABLE_ASSET: PaperAsset = {
  key: 'tab-1',
  kind: 'table',
  label: 'Table 1',
  caption: 'Maximum path lengths, per-layer complexity and minimum number of sequential operations.',
  pageNumber: 6,
  cropRect: { x: 0.1, y: 0.12, width: 0.8, height: 0.22 },
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

const SECTION_ASSET: PaperAsset = {
  key: 'sec-3.2.2',
  kind: 'section',
  label: 'Section 3.2.2',
  caption: 'Multi-Head Attention',
  pageNumber: 4,
  cropRect: { x: 0.1, y: 0.35, width: 0.8, height: 0.2 },
  imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

const EQUATION_ASSET: PaperAsset = {
  key: 'eq-1',
  kind: 'equation',
  label: 'Eq. (1)',
  caption: 'Attention(Q, K, V) = softmax(QK^T / sqrt(d_k))V',
  pageNumber: 4,
  cropRect: { x: 0.2, y: 0.5, width: 0.6, height: 0.08 },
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
    initialScale: opts?.scale ?? 1.25,
    pins: [],
    skipPersist: true,
  });
  if (opts?.currentPage !== undefined || opts?.scrollTop !== undefined) {
    store.setTabViewport(tabId, {
      ...(opts?.currentPage !== undefined ? { currentPage: opts.currentPage } : {}),
      ...(opts?.scrollTop !== undefined ? { scrollTop: opts.scrollTop } : {}),
    });
  }
  if (opts?.canvasStage) {
    store.setTabCanvasStage(tabId, opts.canvasStage, opts.canvasStage !== 'pure');
  }
  return tabId;
}

beforeEach(() => {
  setLocale('zh-CN');
  mockFitWidthScale = 0.77;
  mockScrollTop = 0;
  mockScrollContainer = null;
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

describe('Wave 2 Hydrogen Workspace, Esc Stack, Dark Non-Figure Crops & Dialog Fixes', () => {
  it('adds z-10 to workspace splitter and preserves vertical scroll anchor when auto-fitting pure -> split', () => {
    vi.useFakeTimers();
    const tabId = seedTab({ canvasStage: 'pure', scale: 1.25, currentPage: 5, scrollTop: 4000 });
    mockScrollTop = 4000;
    const scrollEl = document.createElement('div');
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 9000, configurable: true });
    Object.defineProperty(scrollEl, 'clientHeight', { value: 800, configurable: true });
    scrollEl.scrollTop = 4000;
    mockScrollContainer = scrollEl;

    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;
    const { container, rerender } = render(<PaperWorkspace tab={getTab()} />);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    const splitter = container.querySelector('[data-workspace-splitter="true"]') as HTMLElement;
    expect(splitter).toBeTruthy();
    expect(splitter.className).toContain('z-10');

    act(() => {
      vi.advanceTimersByTime(340);
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(getTab().scale).toBe(0.77);
    expect(getTab().currentPage).toBe(5);
    // ScrollTop scaled proportionally (4000 * 0.77 / 1.25 = 2464) rather than staying stuck at 4000 (p.7-p.8)
    expect(scrollEl.scrollTop).toBe(2464);
  });

  it('mutually excludes floating PaperIndexDrawer and Ctrl+F search on narrow Split panes (<600px)', () => {
    const tabId = seedTab({ canvasStage: 'split' });
    useLayoutStore.setState({ workspaceStage: 'split', drawerOpen: true });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender } = render(<PaperWorkspace tab={getTab()} />);
    const paperPane = container.querySelector('[data-paper-pane="true"]') as HTMLElement;
    vi.spyOn(paperPane, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 40,
      right: 528,
      bottom: 760,
      width: 528,
      height: 720,
      x: 0,
      y: 40,
      toJSON: () => ({}),
    });

    // Opening Ctrl+F while floating drawer is open auto-closes drawer
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(container.querySelector('[data-paper-search-float="true"]')).toBeTruthy();
    expect(useLayoutStore.getState().drawerOpen).toBe(false);

    // Opening floating drawer while Ctrl+F search is open auto-closes search
    act(() => {
      useLayoutStore.getState().setDrawerOpen(true);
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().drawerOpen).toBe(true);
    expect(container.querySelector('[data-paper-search-float="true"]')).toBeNull();
  });

  it('pops strictly ONE layer per Esc across SnipOverlay + ReadingRuler + TermSidebar + fallback popover', () => {
    const tabId = seedTab({ canvasStage: 'pure' });
    useLayoutStore.setState({ workspaceStage: 'pure', snipMode: true, termSheetOpen: true });
    usePreferencesStore.setState({ readingRulerEnabled: true });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender } = render(<PaperWorkspace tab={getTab()} />);
    expect(container.querySelector('[data-snip-overlay="true"]')).toBeTruthy();
    expect(container.querySelector('[data-reading-ruler="true"]')).toBeTruthy();

    // Esc 1: closes ONLY SnipOverlay (ReadingRuler and TermSidebar remain open)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(useLayoutStore.getState().snipMode).toBe(false);
    expect(usePreferencesStore.getState().readingRulerEnabled).toBe(true);
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);

    // Esc 2: closes ONLY ReadingRuler (TermSidebar remains open)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(usePreferencesStore.getState().readingRulerEnabled).toBe(false);
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);

    // Esc 3: closes TermSidebar
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(useLayoutStore.getState().termSheetOpen).toBe(false);

    // S + fallback card popover: Esc closes popover first without dismissing SnipOverlay
    act(() => {
      useLayoutStore.getState().setSnipMode(true);
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    const fakePop = document.createElement('div');
    fakePop.setAttribute('data-card-popover', 'true');
    fakePop.style.display = 'block';
    document.body.appendChild(fakePop);
    try {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      rerender(<PaperWorkspace tab={getTab()} />);
      expect(useLayoutStore.getState().snipMode).toBe(true);
    } finally {
      fakePop.remove();
    }
  });

  it('blurs focused TopBar mode button when pressing [ or ] to switch workspace stage', () => {
    const tabId = seedTab({ canvasStage: 'pure' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container } = render(<PaperWorkspace tab={getTab()} />);
    const splitModeBtn = container.querySelector<HTMLButtonElement>('[data-translate-mode="split"]')!;
    expect(splitModeBtn).toBeTruthy();

    act(() => {
      splitModeBtn.focus();
    });
    expect(document.activeElement).toBe(splitModeBtn);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).not.toBe(splitModeBtn);
  });

  it('resets canvasScope to paper in App when activating a non-full tab from Full cross-paper compare', async () => {
    const tabFull = seedTab({ fileName: 'ResNet.pdf', canvasStage: 'full' });
    const tabSplit = seedTab({ fileName: 'Attention.pdf', canvasStage: 'split' });
    useTabsStore.getState().activateTab(tabFull);
    useLayoutStore.setState({ workspaceStage: 'full', canvasScope: 'cross' });

    render(<App />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(useLayoutStore.getState().canvasScope).toBe('cross');

    act(() => {
      useTabsStore.getState().activateTab(tabSplit);
    });
    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(useLayoutStore.getState().canvasScope).toBe('paper');
  });

  it('gates warm matte strictly to figure crops in Dark CitationPeekCard, PaperIndexDrawer, and FigureLightboxDialog, and prevents EN drawer tab truncation', () => {
    setLocale('en');
    usePreferencesStore.setState({ theme: 'dark', keepFigureColor: true });
    useLayoutStore.setState({ drawerOpen: true, drawerSection: 'assets' });

    // 1. PaperIndexDrawer: EN tabs have natural width (no truncate) inside .quiet-tab-mask; Table/Eq use .pdf-image
    const drawerView = render(
      <PaperIndexDrawer
        floating={true}
        assets={[FIGURE_ASSET, TABLE_ASSET, EQUATION_ASSET]}
        outline={[]}
        glossary={[]}
        references={[]}
        pinnedIds={[]}
        onLocate={vi.fn()}
        onPinAsset={vi.fn()}
        onPinReference={vi.fn()}
        onPinGlossary={vi.fn()}
      />,
    );

    const tablist = drawerView.container.querySelector('[role="tablist"]') as HTMLElement;
    expect(tablist.className).toContain('quiet-tab-mask');
    const tabBtns = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabBtns.length).toBe(5);
    tabBtns.forEach((btn) => {
      expect(btn.className).toContain('shrink-0');
      expect(btn.className).toContain('whitespace-nowrap');
      expect(btn.querySelector('.truncate')).toBeNull();
    });

    const matteButtons = drawerView.container.querySelectorAll<HTMLElement>('[data-figure-matte]');
    expect(matteButtons.length).toBe(3);
    // Figure 2 -> warm matte bg-[#e8e3da], no pdf-image
    expect(matteButtons[0].getAttribute('data-figure-matte')).toBe('true');
    expect(matteButtons[0].className).toContain('bg-[#e8e3da]');
    expect(matteButtons[0].querySelector('img')?.className).not.toContain('pdf-image');
    // Table 1 & Eq. (1) -> dark bg-paper-bg + .pdf-image, zero bg-white
    expect(matteButtons[1].getAttribute('data-figure-matte')).toBe('false');
    expect(matteButtons[1].className).toContain('bg-paper-bg');
    expect(matteButtons[1].className).not.toContain('bg-white');
    expect(matteButtons[1].querySelector('img')?.className).toContain('pdf-image');
    expect(matteButtons[2].getAttribute('data-figure-matte')).toBe('false');
    expect(matteButtons[2].querySelector('img')?.className).toContain('pdf-image');

    // Clicking Table 1 thumbnail passes kind: 'table' to Lightbox
    act(() => {
      matteButtons[1].click();
    });
    expect(useOverlayStore.getState().lightboxItem?.kind).toBe('table');

    // 2. FigureLightboxDialog: non-figure uses .pdf-image on bg-paper-bg; figure uses warm matte bg-[#e8e3da]
    const lightboxView = render(<FigureLightboxDialog />);
    const tableMatte = lightboxView.container.querySelector('[data-figure-matte]') as HTMLElement;
    expect(tableMatte.getAttribute('data-figure-matte')).toBe('false');
    expect(tableMatte.className).toContain('bg-paper-bg');
    expect(tableMatte.querySelector('img')?.className).toContain('pdf-image');

    // Untyped Table 1 (e.g. double-clicked from CanvasCard) still renders dark .pdf-image
    act(() => {
      useOverlayStore.getState().setLightboxItem({
        imageUrl: TABLE_ASSET.imageUrl!,
        title: 'Table 1',
        pageNumber: 6,
      });
    });
    const untypedTableMatte = lightboxView.container.querySelector('[data-figure-matte]') as HTMLElement;
    expect(untypedTableMatte.getAttribute('data-figure-matte')).toBe('false');
    expect(untypedTableMatte.querySelector('img')?.className).toContain('pdf-image');

    // Figure 2 gets warm matte bg-[#e8e3da]
    act(() => {
      useOverlayStore.getState().setLightboxItem({
        imageUrl: FIGURE_ASSET.imageUrl!,
        title: 'Figure 2',
        pageNumber: 4,
        kind: 'figure',
      });
    });
    const figMatte = lightboxView.container.querySelector('[data-figure-matte]') as HTMLElement;
    expect(figMatte.getAttribute('data-figure-matte')).toBe('true');
    expect(figMatte.className).toContain('bg-[#e8e3da]');
    expect(figMatte.querySelector('img')?.className).not.toContain('pdf-image');

    // 3. CitationPeekCard: dark Section 3.2.2 crop uses .pdf-image on bg-paper-bg & passes kind on enlarge
    const anchorEl = document.createElement('span');
    document.body.appendChild(anchorEl);
    try {
      render(
        <CitationPeekCard
          trigger={{
            mention: {
              id: 'cit-sec',
              kind: 'section',
              targetKeys: ['sec-3.2.2'],
              rawText: 'Section 3.2.2',
              pageNumber: 9,
              lineY: 0.4,
              rect: { x: 0.2, y: 0.4, width: 0.1, height: 0.02 },
            },
            anchorEl,
            locked: true,
          }}
          assetsMap={{ 'sec-3.2.2': SECTION_ASSET }}
          referencesMap={{}}
          glossaryMap={{}}
          pinnedIds={[]}
          onPinAsset={vi.fn()}
          onPinReference={vi.fn()}
          onPinGlossary={vi.fn()}
          onJump={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
      const peekMatte = document.body.querySelector<HTMLElement>('.group\\/peekimg[data-figure-matte]')!;
      expect(peekMatte).toBeTruthy();
      expect(peekMatte.getAttribute('data-figure-matte')).toBe('false');
      expect(peekMatte.className).toContain('bg-paper-bg');
      expect(peekMatte.querySelector('img')?.className).toContain('pdf-image');

      act(() => {
        peekMatte.querySelector('img')?.click();
      });
      expect(useOverlayStore.getState().lightboxItem?.kind).toBe('section');
    } finally {
      anchorEl.remove();
    }
  });

  it('removes dev preview badge and aligns Save button border in TranslateSettingsDialog', async () => {
    setLocale('en');
    const { container } = render(
      <TranslateSettingsDialog open={true} initialTab="translation" onClose={vi.fn()} />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const specimen = container.querySelector('[data-ruby-specimen]') as HTMLElement;
    expect(specimen).toBeTruthy();
    expect(specimen.textContent).not.toContain('1.1 · ruby + dotted');
    expect(specimen.textContent).not.toContain('<rt>');
    expect(specimen.textContent).not.toContain('<ruby>');

    const saveBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(saveBtn.className).toContain('border-transparent');
  });

  it('prevents noisy CommandPalette subsequence matches on secondary text, uses quiet action icons, and pads results bottom', () => {
    const refs: ReferenceEntry[] = [
      {
        key: 'ref-2',
        index: 2,
        title: 'Effective Approaches to Attention-based Neural Machine Translation',
        authors: 'Minh-Thang Luong, Hieu Pham, Christopher D. Manning',
        year: '2015',
        rawText: '[2] Fast iterative training with Szegedy regularization and zooming output hints.',
        pageNumber: 11,
      },
      {
        key: 'ref-12',
        index: 12,
        title: 'Factoring Neural Representations for Shift-Reduce Parsing',
        authors: 'Z. Zhou, Z. Zhang',
        year: '2016',
        rawText: '[12] Szegedy, Zhou, Zhang, Zoph: non-local hidden state iterative training.',
        pageNumber: 12,
      },
    ];

    const { container } = render(
      <CommandPaletteDialog
        open={true}
        onClose={vi.fn()}
        assets={[FIGURE_ASSET, TABLE_ASSET]}
        references={refs}
        numPages={15}
        onJumpPage={vi.fn()}
      />,
    );

    const listbox = container.querySelector('[role="listbox"]') as HTMLElement;
    expect(listbox.className).toContain('pb-3');

    // Action icons use quiet text-paper-muted instead of repeated amber Zap icons
    const actionOptions = container.querySelectorAll('section[aria-label] [role="option"]');
    expect(actionOptions.length).toBeGreaterThan(0);
    const firstActionSvg = actionOptions[0].querySelector('svg');
    expect(firstActionSvg?.getAttribute('class')).toContain('text-paper-muted');

    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;

    // Query "fig 2" -> matches Figure 2 only, NOT Table 1 or noisy references
    act(() => {
      setValue.call(input, 'fig 2');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const figOptions = Array.from(container.querySelectorAll('[role="option"]')).map(
      (el) => el.textContent ?? '',
    );
    expect(figOptions.some((text) => text.includes('Figure 2'))).toBe(true);
    expect(figOptions.some((text) => text.includes('Table 1'))).toBe(false);
    expect(figOptions.some((text) => text.includes('[2]'))).toBe(false);
    expect(figOptions.some((text) => text.includes('[12]'))).toBe(false);

    // Query "zzzznohit" -> zero false positives, clean empty state
    act(() => {
      setValue.call(input, 'zzzznohit');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelectorAll('[role="option"]').length).toBe(0);
  });

  it('keeps EN TermInspectorPane mentions header single-line and ExplainPopover selection badge/body non-duplicated', () => {
    setLocale('en');
    const tabId = seedTab({ canvasStage: 'split' });
    useTabsStore.getState().inspectTerm(tabId, {
      key: 'id:attention',
      sourceKind: 'lexicon',
      termId: 'attention',
      zh: '注意力',
      en: 'attention',
      sourcePage: 1,
    });
    const backlinks = Array.from({ length: 16 }, (_, i) => ({
      pageNumber: (i % 10) + 1,
      rect: { x: 0.1, y: 0.05 + i * 0.05, width: 0.3, height: 0.02 },
      rawText: `attention mention ${i + 1}`,
    }));
    const termView = render(
      <TermInspectorPane
        tabId={tabId}
        paperHash={`hash-${tabId}`}
        backlinksMap={{ 'term-attention': backlinks }}
        onJump={vi.fn()}
      />,
    );
    const mentionsLayer = termView.container.querySelector('[data-term-layer="mentions"]')!;
    const mentionsHeader = mentionsLayer.querySelector('h4')!;
    const showMoreBtn = Array.from(mentionsLayer.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Show all'),
    )!;
    expect(mentionsHeader.className).toContain('whitespace-nowrap');
    expect(mentionsHeader.textContent).toContain('Mentions (16)');
    expect(showMoreBtn).toBeTruthy();
    expect(showMoreBtn.textContent).toBe('Show all (+4)');
    expect(showMoreBtn.className).toContain('whitespace-nowrap');

    // ExplainPopover selection badge & deduplicated short selection text
    const explainEn = render(
      <ExplainPopover
        request={{
          kind: 'selection',
          title: 'Scaled Dot-Product Attention',
          text: 'Scaled Dot-Product Attention',
          pageNumber: 4,
          paperHash: 'hash-1',
          paperTitle: 'Attention',
        }}
        onClose={vi.fn()}
      />,
    );
    expect(explainEn.container.textContent).toContain('Selection');
    expect(explainEn.container.textContent).not.toContain('Selected text actions');
    expect(explainEn.container.textContent?.match(/Scaled Dot-Product Attention/g)).toHaveLength(1);

    act(() => {
      setLocale('zh-CN');
    });
    const explainZh = render(
      <ExplainPopover
        request={{
          kind: 'selection',
          title: '近年来，神经机器翻译',
          text: '近年来，神经机器翻译',
          pageNumber: 1,
          paperHash: 'hash-zh',
          paperTitle: 'Sample ZH',
        }}
        onClose={vi.fn()}
      />,
    );
    expect(explainZh.container.textContent).toContain('选段');
    expect(explainZh.container.textContent).not.toContain('文本选择操作');
    expect(explainZh.container.textContent?.match(/近年来，神经机器翻译/g)).toHaveLength(1);
  });
});
