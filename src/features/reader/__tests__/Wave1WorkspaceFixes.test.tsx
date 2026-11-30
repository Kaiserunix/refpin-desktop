// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, forwardRef, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DEFAULT_TRANSLATE_PROFILE } from '../../../domain/desktop';
import { setLocale } from '../../../i18n';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import { useDesktopTranslation } from '../../../services/useDesktopTranslation';
import * as highlightsUtils from '../../../utils/highlights';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { useTabsStore } from '../../../state/tabsStore';
import { useTranslationStore } from '../../../state/translationStore';
import type { PaperAsset } from '../../../types/paper';
import { CitationPeekCard } from '../../peek/CitationPeekCard';
import { TermInspectorPane } from '../../terms/TermInspectorPane';
import { TranslateSettingsDialog } from '../../translation/TranslateSettingsDialog';
import { PaperWorkspace } from '../PaperWorkspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockFitWidthScale = 1.03;

vi.mock('../PdfViewport', () => ({
  PdfViewport: forwardRef(function MockPdfViewport(_props: Record<string, unknown>, ref) {
    useImperativeHandle(ref, () => ({
      scrollToPosition: vi.fn(() => ({ scrollTop: 0, scrollLeft: 0 })),
      getScrollTop: () => 0,
      getFitWidthScale: () => mockFitWidthScale,
      getContainerElement: () => null,
    }));
    return <div data-mock-pdf-viewport="true" />;
  }),
}));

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

const SAMPLE_ASSET: PaperAsset = {
  key: 'fig-2',
  kind: 'figure',
  label: 'Figure 2: Attention Architecture',
  caption: 'Scaled Dot-Product and Multi-Head Attention.',
  pageNumber: 4,
  cropRect: { x: 0.15, y: 0.1, width: 0.7, height: 0.25 },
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
  sampleId?: string | null;
  canvasStage?: 'pure' | 'split' | 'full';
  scale?: number;
}) {
  const store = useTabsStore.getState();
  const tabId = store.createTab({
    fileName: opts?.fileName ?? 'Attention Is All You Need.pdf',
    sampleId: opts?.sampleId === undefined ? 'attention' : opts.sampleId,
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
  if (opts?.canvasStage) {
    store.setTabCanvasStage(tabId, opts.canvasStage, opts.canvasStage !== 'pure');
  }
  return tabId;
}

beforeEach(() => {
  setLocale('zh-CN');
  mockFitWidthScale = 1.03;
  vi.spyOn(desktopAdapter, 'getJson').mockResolvedValue({ ok: false, status: 0, body: '', data: null });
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
    theme: 'light',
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

describe('Wave 1 Hydrogen Workspace, Translation, Settings & Popover Fixes', () => {
  it('places floating PaperIndexDrawer below TopBar and BilingualSidePane flush beside the TopBar+main column', async () => {
    const tabId = seedTab({ canvasStage: 'pure' });
    useLayoutStore.setState({ drawerOpen: true, workspaceStage: 'pure' });
    usePreferencesStore.setState({ translateViewMode: 'split' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container } = render(<PaperWorkspace tab={getTab()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const paperPane = container.querySelector('[data-paper-pane="true"]') as HTMLElement;
    const topBar = paperPane.querySelector('[data-paper-whisper-header="true"]') as HTMLElement;
    const drawer = paperPane.querySelector('[data-index-drawer-floating="true"]') as HTMLElement;
    const main = paperPane.querySelector('main') as HTMLElement;
    const bilingual = paperPane.querySelector('aside[aria-label*="双语"], aside[aria-label*="Bilingual"]') ??
      Array.from(paperPane.children).find((el) => el.tagName === 'ASIDE');

    expect(topBar).toBeTruthy();
    expect(drawer).toBeTruthy();
    expect(main).toBeTruthy();
    expect(bilingual).toBeTruthy();

    // Floating drawer shares the relative body wrapper with <main>, BELOW TopBar (not a sibling above TopBar)
    expect(drawer.parentElement).toBe(main.parentElement);
    expect(drawer.parentElement).not.toBe(topBar.parentElement);

    // TopBar and body wrapper live inside the left column; BilingualSidePane is a flush direct child of paperPane
    expect(topBar.parentElement?.parentElement).toBe(paperPane);
    expect(bilingual?.parentElement).toBe(paperPane);
  });

  it('does not ambush with TranslateSettingsDialog in Bilingual mode and restores prior off mode on ]', async () => {
    const tabId = seedTab({ canvasStage: 'split', fileName: 'CustomUserPaper.pdf', sampleId: null });
    useLayoutStore.setState({ workspaceStage: 'split' });
    usePreferencesStore.setState({ translateViewMode: 'off' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender } = render(<PaperWorkspace tab={getTab()} />);

    // Click 双语 (split) while unconfigured
    const splitBtn = container.querySelector<HTMLButtonElement>('[data-translate-mode="split"]');
    expect(splitBtn).toBeTruthy();
    await act(async () => {
      splitBtn!.click();
      await Promise.resolve();
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(usePreferencesStore.getState().translateViewMode).toBe('split');
    expect(useLayoutStore.getState().workspaceStage).toBe('pure');
    expect(useOverlayStore.getState().translateSettingsOpen).toBe(false);

    // Press ] to return to Split Canvas -> restores prior 'off' mode without popping Settings modal
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(usePreferencesStore.getState().translateViewMode).toBe('off');
    expect(useOverlayStore.getState().translateSettingsOpen).toBe(false);
  });

  it('auto-fits PDF width when transitioning pure -> split and clamps paper pane when termSheetOpen', () => {
    vi.useFakeTimers();
    const tabId = seedTab({ canvasStage: 'pure', scale: 1.25 });
    useLayoutStore.setState({ workspaceStage: 'pure', termSheetOpen: true });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender } = render(<PaperWorkspace tab={getTab()} />);
    expect(getTab().scale).toBe(1.25);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    act(() => {
      vi.advanceTimersByTime(320);
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(getTab().scale).toBe(1.03);

    const paperPane = container.querySelector('[data-paper-pane="true"]') as HTMLElement;
    expect(paperPane.className).toContain('max-w-[calc(100%-633px)]');
    expect(paperPane.className).toContain('max-[1199px]:max-w-[calc(100%-601px)]');
  });

  it('selects existing Ctrl+F query on focus so reopening replaces instead of appending', () => {
    const tabId = seedTab({ canvasStage: 'pure' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender } = render(<PaperWorkspace tab={getTab()} />);

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    const input = container.querySelector<HTMLInputElement>('[data-paper-search-float="true"] input');
    expect(input).toBeTruthy();
    const selectSpy = vi.spyOn(input!, 'select');
    act(() => {
      input!.blur();
      input!.focus();
    });
    expect(selectSpy).toHaveBeenCalledTimes(1);
  });

  it('suppresses onMissingConfig in useDesktopTranslation for split mode and sample offline fallback', async () => {
    const onMissingConfigSplit = vi.fn();
    const onMissingConfigSample = vi.fn();

    function HookHarness({
      mode,
      allowOfflineFallback,
      onMissingConfig,
    }: {
      mode: 'split' | 'overlay';
      allowOfflineFallback: boolean;
      onMissingConfig: () => void;
    }) {
      useDesktopTranslation({
        tabId: `tab-${mode}-${allowOfflineFallback}`,
        pdfDoc: MOCK_PDF,
        paperHash: `hash-${mode}-${allowOfflineFallback}`,
        paperTitle: 'Attention Is All You Need',
        numPages: 1,
        currentPage: 1,
        mode,
        profile: { ...DEFAULT_TRANSLATE_PROFILE, apiKey: '' },
        glossaryMap: {},
        allowOfflineFallback,
        onMissingConfig,
      });
      return null;
    }

    render(
      <>
        <HookHarness mode="split" allowOfflineFallback={false} onMissingConfig={onMissingConfigSplit} />
        <HookHarness mode="overlay" allowOfflineFallback={true} onMissingConfig={onMissingConfigSample} />
      </>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onMissingConfigSplit).not.toHaveBeenCalled();
    expect(onMissingConfigSample).not.toHaveBeenCalled();
  });

  it('renders TranslateSettingsDialog with flex-col scrollable body, pinned footer, no QA stress jargon, and non-truncating WebDAV label', async () => {
    setLocale('en');
    usePreferencesStore.setState({
      translateProfile: {
        ...DEFAULT_TRANSLATE_PROFILE,
        providerKind: 'deterministic_eval',
        stressFactor: 1.08,
      },
      cloudSyncConfig: {
        mode: 'webdav',
        folderPath: '',
        webdavUrl: '',
        webdavUsername: '',
        webdavPassword: '',
        encryptE2e: false,
        syncNotes: true,
        syncTranslations: true,
        syncPdfCache: false,
        lastSyncedAt: null,
      },
    });

    const { container } = render(
      <TranslateSettingsDialog open={true} initialTab="translation" onClose={vi.fn()} />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const form = container.querySelector('form')!;
    expect(form.className).toContain('flex');
    expect(form.className).toContain('max-h-[85vh]');
    expect(form.className).toContain('flex-col');

    // No developer QA stress-factor jargon anywhere in Offline Preview UI
    expect(form.textContent).not.toContain('1.08×');
    expect(form.textContent).not.toContain('1.25×');
    expect(form.textContent).not.toContain('Verbose Stress');
    expect(form.textContent).not.toContain('stress factor');

    // Pinned footer contains Cancel + Save settings without flex-wrap overflow
    const footer = form.lastElementChild as HTMLElement;
    expect(footer.className).toContain('shrink-0');
    expect(footer.className).toContain('justify-end');
    expect(footer.textContent).toContain('Cancel');
    expect(footer.textContent).toContain('Save settings');

    // Provider tabs do not apply truncate
    const providerTabs = container.querySelectorAll('[role="tablist"][aria-label="Translation provider"] [role="tab"] span');
    expect(providerTabs.length).toBeGreaterThanOrEqual(3);
    providerTabs.forEach((span) => {
      expect(span.className).not.toContain('truncate');
    });

    // Cloud Sync WebDAV password label does not truncate
    const syncTab = Array.from(container.querySelectorAll<HTMLButtonElement>('.refpin-tab-btn'))[3];
    act(() => {
      syncTab.click();
    });
    const passLabel = Array.from(container.querySelectorAll('span')).find((el) =>
      el.textContent?.includes('App password'),
    );
    expect(passLabel).toBeTruthy();
    expect(passLabel?.className).not.toContain('truncate');
  });

  it('shows Cancel on TermInspectorPane lock toggle while editing and wraps long locked English terms cleanly', () => {
    const tabId = seedTab({ canvasStage: 'split' });
    useTabsStore.getState().inspectTerm(tabId, {
      key: 'id:scaled-dot-product-attention',
      sourceKind: 'lexicon',
      zh: '缩放点积注意力',
      en: 'scaled dot-product attention',
      sourcePage: 4,
    });
    useTabsStore.getState().upsertPaperTermLocal(tabId, {
      paperHash: `hash-${tabId}`,
      term: 'scaled dot-product attention',
      translation: '缩放点积注意力',
      locked: true,
      updatedAt: Date.now(),
    });

    const { container } = render(
      <TermInspectorPane tabId={tabId} paperHash={`hash-${tabId}`} onJump={vi.fn()} />,
    );

    // Locked term display wraps cleanly without truncate
    const lockPanel = container.querySelector('[data-term-lock-panel="true"]') as HTMLElement;
    expect(lockPanel).toBeTruthy();
    const termSpan = Array.from(lockPanel.querySelectorAll('span')).find(
      (el) => el.textContent?.includes('scaled dot-product attention') && el.className.includes('break-words'),
    );
    expect(termSpan).toBeTruthy();
    expect(termSpan?.className).not.toContain('truncate');

    // Locked toggle shows concise 修改 (never repeats truncated locked translation) and switches to 取消 when editing
    const toggleBtn = container.querySelector<HTMLButtonElement>('[data-term-lock-toggle="true"]')!;
    expect(toggleBtn.textContent).toContain('修改');
    expect(toggleBtn.textContent).not.toContain('缩放点积注意力');
    act(() => {
      toggleBtn.click();
    });
    expect(toggleBtn.textContent).toContain('取消');
  });

  it('widens CitationPeekCard to 396px with single-row buttons and auto-dismisses when pinning in pure mode', () => {
    setLocale('en');
    useLayoutStore.setState({ workspaceStage: 'pure' });
    const anchorEl = document.createElement('span');
    document.body.appendChild(anchorEl);
    const onPinAsset = vi.fn();
    const onDismiss = vi.fn();

    render(
      <CitationPeekCard
        trigger={{
          mention: {
            id: 'cit-fig-2',
            kind: 'figure',
            targetKeys: ['fig-2'],
            rawText: 'Figure 2',
            pageNumber: 4,
            lineY: 0.4,
            rect: { x: 0.2, y: 0.4, width: 0.08, height: 0.02 },
          },
          anchorEl,
          locked: true,
        }}
        assetsMap={{ 'fig-2': SAMPLE_ASSET }}
        referencesMap={{}}
        glossaryMap={{}}
        pinnedIds={[]}
        onPinAsset={onPinAsset}
        onPinReference={vi.fn()}
        onPinGlossary={vi.fn()}
        onJump={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    const card = document.body.querySelector<HTMLElement>('[style*="width: 396px"]');
    expect(card).toBeTruthy();

    const pinBtn = Array.from(card!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Pin to dock'),
    );
    expect(pinBtn).toBeTruthy();
    expect(pinBtn?.className).toContain('whitespace-nowrap');

    act(() => {
      pinBtn!.click();
    });
    expect(onPinAsset).toHaveBeenCalledWith(SAMPLE_ASSET);
    expect(onDismiss).toHaveBeenCalled();
    expect(document.body.querySelector('[style*="width: 396px"]')).toBeNull();

    anchorEl.remove();
  });

  it('pins short selections without duplicating text into noteText/textPreview and widens SelectionToolbar to 36rem', () => {
    vi.useFakeTimers();
    const shortSelection = {
      rawText: 'Scaled Dot-Product Attention',
      cleanText: 'Scaled Dot-Product Attention',
      pages: [
        {
          pageNumber: 4,
          text: 'Scaled Dot-Product Attention',
          rects: [{ x: 0.2, y: 0.2, width: 0.3, height: 0.03 }],
        },
      ],
      anchorRect: {
        left: 150,
        top: 200,
        right: 320,
        bottom: 218,
        width: 170,
        height: 18,
      },
    };
    const longText =
      'We propose a new simple network architecture, the Transformer, based solely on attention mechanisms.';
    const longSelection = {
      ...shortSelection,
      rawText: longText,
      cleanText: longText,
      pages: [{ pageNumber: 4, text: longText, rects: [{ x: 0.2, y: 0.3, width: 0.5, height: 0.04 }] }],
    };

    const extractSpy = vi
      .spyOn(highlightsUtils, 'extractSelectionFromContainer')
      .mockReturnValueOnce(shortSelection)
      .mockReturnValueOnce(longSelection);

    const tabId = seedTab({ canvasStage: 'pure' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;
    render(<PaperWorkspace tab={getTab()} />);

    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
      vi.advanceTimersByTime(50);
    });

    const toolbar = document.body.querySelector<HTMLElement>('[data-selection-toolbar]');
    expect(toolbar).toBeTruthy();
    expect(toolbar?.className).toContain('max-w-[min(36rem,calc(100vw-24px))]');

    const pinBtn = toolbar!.querySelector<HTMLButtonElement>('[data-selection-pin="true"]')!;
    expect(pinBtn).toBeTruthy();
    expect(pinBtn.className).toContain('whitespace-nowrap');

    act(() => {
      pinBtn.click();
    });

    const shortPin = getTab().pinnedItems[0];
    expect(shortPin).toBeTruthy();
    expect(shortPin.title).toBe('Scaled Dot-Product Attention');
    expect(shortPin.noteText).toBe('');
    expect(shortPin.textPreview).toBeUndefined();

    // Now trigger a long selection (> 42 chars): keeps concise title + full noteText & textPreview
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
      vi.advanceTimersByTime(50);
    });
    const pinBtn2 = document.body.querySelector<HTMLButtonElement>('[data-selection-pin="true"]')!;
    expect(pinBtn2).toBeTruthy();
    act(() => {
      pinBtn2.click();
    });

    const longPin = getTab().pinnedItems.find((p) => p.noteText === longText);
    expect(longPin).toBeTruthy();
    expect(longPin!.title.endsWith('…')).toBe(true);
    expect(longPin!.title.length).toBeLessThanOrEqual(42);
    expect(longPin!.noteText).toBe(longText);
    expect(longPin!.textPreview).toBe(longText);
    expect(extractSpy).toHaveBeenCalledTimes(2);
  });
});
