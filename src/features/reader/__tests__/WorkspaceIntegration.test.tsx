// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, forwardRef, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { WindowDragDropEvent } from '../../../domain/desktop';
import { DEFAULT_TRANSLATE_PROFILE } from '../../../domain/desktop';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import * as paperSession from '../../../services/paperSession';
import { useCrossCanvasStore } from '../../../state/crossCanvasStore';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { useTabsStore } from '../../../state/tabsStore';
import type { PaperAsset, PinnedItem } from '../../../types/paper';
import App from '../../../App';
import { PaperWorkspace } from '../PaperWorkspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const scrollToPositionSpy = vi.fn(() => ({ pageNumber: 1, scrollTop: 0 }));

vi.mock('../PdfViewport', () => ({
  PdfViewport: forwardRef(function MockPdfViewport(_props: Record<string, unknown>, ref) {
    useImperativeHandle(ref, () => ({
      scrollToPosition: scrollToPositionSpy,
      getScrollTop: () => 0,
      getFitWidthScale: () => 1.25,
    }));
    return <div data-mock-pdf-viewport="true" />;
  }),
}));

vi.mock('../../../services/useDesktopTranslation', () => ({
  useDesktopTranslation: () => ({
    blocksByPage: {},
    running: false,
    donePages: 0,
    error: null,
    retryBlock: vi.fn(),
    translatePage: vi.fn(),
    retranslatePage: vi.fn(),
    cancelAll: vi.fn(),
  }),
}));

const MOCK_PDF = {
  numPages: 12,
  destroy: vi.fn(),
} as unknown as PDFDocumentProxy;

const SAMPLE_ASSET: PaperAsset = {
  key: 'figure-1',
  kind: 'figure',
  label: 'Figure 1: Scaled Dot-Product Attention',
  caption: 'Overview of attention weights.',
  pageNumber: 3,
  cropRect: { x: 0.1, y: 0.2, width: 0.8, height: 0.3 },
};

const activeCleanups: Array<() => void> = [];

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
  activeCleanups.push(unmount);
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

function seedOpenTab(opts?: {
  fileName?: string;
  paperHash?: string;
  pins?: PinnedItem[];
  canvasStage?: 'pure' | 'split' | 'full';
  withPageCitation?: boolean;
}) {
  const store = useTabsStore.getState();
  const tabId = store.createTab({
    fileName: opts?.fileName ?? 'Attention.pdf',
    persist: false,
  });
  store.installDocument(tabId, {
    pdfDoc: MOCK_PDF,
    paperHash: opts?.paperHash ?? `hash-${tabId}`,
    fileName: opts?.fileName ?? 'Attention.pdf',
    pins: opts?.pins ?? [],
    skipPersist: true,
  });
  if (opts?.canvasStage) {
    store.setTabCanvasStage(tabId, opts.canvasStage, opts.canvasStage !== 'pure');
  }
  if (opts?.withPageCitation) {
    useTabsStore.setState((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === tabId
          ? {
              ...tab,
              currentPage: 1,
              assetsMap: { [SAMPLE_ASSET.key]: SAMPLE_ASSET },
              citationsByPage: {
                1: [
                  {
                    id: 'cit-1',
                    kind: 'figure',
                    targetKeys: [SAMPLE_ASSET.key],
                    rawText: 'Figure 1',
                    pageNumber: 1,
                    lineY: 0.3,
                    rect: { x: 0.2, y: 0.3, width: 0.1, height: 0.02 },
                  },
                ],
              },
            }
          : tab,
      ),
    }));
  }
  return tabId;
}

describe('RefPin v3 Stage 2 Workspace & App Integration', () => {
  beforeEach(() => {
    scrollToPositionSpy.mockClear();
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
      translateViewMode: 'overlay',
      translateProfile: { ...DEFAULT_TRANSLATE_PROFILE },
    });
  });

  afterEach(() => {
    while (activeCleanups.length > 0) {
      activeCleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it('orchestrates 3-stage layout (pure/split/full), collapses Paper Whisper Header in full, steps via [ / ], and snaps splitter edges (<18% / >82%)', () => {
    const tabId = seedOpenTab({ canvasStage: 'pure' });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender, unmount } = render(<PaperWorkspace tab={getTab()} />);

    // Stage 1: pure — centered paper pane with TopBar inside; no canvas or splitter
    const ws = container.querySelector('[data-workspace-stage]') as HTMLElement;
    const paperPane = container.querySelector('[data-paper-pane="true"]') as HTMLElement;
    expect(ws.getAttribute('data-workspace-stage')).toBe('pure');
    expect(paperPane.querySelector('[data-paper-whisper-header="true"]')).toBeTruthy();
    expect(container.querySelector('[data-workspace-splitter="true"]')).toBeNull();
    expect(container.querySelector('[data-canvas-viewport="true"]')).toBeNull();

    // Press ] -> split
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(getTab().canvasStage).toBe('split');
    expect(container.querySelector('[data-workspace-splitter="true"]')).toBeTruthy();
    expect(container.querySelector('[data-canvas-viewport="true"]')).toBeTruthy();

    // Direct-DOM resize via hairline splitter + commit on pointerup
    vi.spyOn(ws, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 800,
      width: 1000,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const splitter = container.querySelector('[data-workspace-splitter="true"]') as HTMLElement;

    act(() => {
      const down = new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 480,
      });
      splitter.dispatchEvent(down);
    });
    expect(paperPane.dataset.resizing).toBe('true');

    act(() => {
      const move = new MouseEvent('pointermove', { bubbles: true, clientX: 365 });
      window.dispatchEvent(move);
    });
    expect(parseFloat(paperPane.style.width)).toBeCloseTo(36.5, 1);

    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    });
    expect(paperPane.dataset.resizing).toBeUndefined();
    expect(paperPane.style.width).toBe('37%');

    // Drag left past <18% -> snaps to full canvas, collapsing Paper Pane + TopBar cleanly
    act(() => {
      splitter.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 370 }),
      );
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 120 }));
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().workspaceStage).toBe('full');
    expect(paperPane.getAttribute('aria-hidden')).toBe('true');
    expect(paperPane.className).toContain('w-0');
    expect(paperPane.className).toContain('opacity-0');
    expect(paperPane.className).toContain('pointer-events-none');
    expect((paperPane as HTMLElement & { inert?: boolean }).inert).toBe(true);
    expect(container.querySelector('[data-canvas-viewport="true"]')).toBeTruthy();

    // Press [ -> back to split, then drag right past >82% -> snaps to pure
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(useLayoutStore.getState().workspaceStage).toBe('split');

    const splitter2 = container.querySelector('[data-workspace-splitter="true"]') as HTMLElement;
    act(() => {
      splitter2.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 370 }),
      );
      window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 900 }));
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().workspaceStage).toBe('pure');
    expect(container.querySelector('[data-canvas-viewport="true"]')).toBeNull();

    unmount();
  });

  it('shows Pure-Read right-margin ghost trigger for unpinned page assets and pins + auto-reveals split on click', () => {
    const tabId = seedOpenTab({ canvasStage: 'pure', withPageCitation: true });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender, unmount } = render(<PaperWorkspace tab={getTab()} />);

    const ghost = container.querySelector('[data-pure-margin-ghost="true"]');
    expect(ghost).toBeTruthy();
    expect(ghost?.textContent).toContain('Figure 1');

    const pinBtn = container.querySelector<HTMLButtonElement>('[data-pure-ghost-pin="true"]');
    expect(pinBtn).toBeTruthy();
    act(() => {
      pinBtn?.click();
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(getTab().pinnedItems.some((item) => item.id === SAMPLE_ASSET.key)).toBe(true);
    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(getTab().canvasStage).toBe('split');
    expect(container.querySelector('[data-pure-margin-ghost="true"]')).toBeNull();
    expect(container.querySelector('[data-canvas-viewport="true"]')).toBeTruthy();

    unmount();
  });

  it('renders TermInspectorPane as a push-layout right sidebar and auto-reveals split when pinning a term', () => {
    const tabId = seedOpenTab({ canvasStage: 'pure' });
    useTabsStore.getState().inspectTerm(tabId, {
      key: 'id:attention',
      sourceKind: 'lexicon',
      zh: '注意力',
      en: 'Attention',
      sourcePage: 1,
    });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender, unmount } = render(<PaperWorkspace tab={getTab()} />);

    const termAside = container.querySelector('[data-term-sidebar="true"]') as HTMLElement;
    expect(termAside).toBeTruthy();
    expect(termAside.getAttribute('data-open')).toBe('false');
    expect((termAside as HTMLElement & { inert?: boolean }).inert).toBe(true);

    // Open push-layout Term Inspector via shortcut 'i'
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().termSheetOpen).toBe(true);
    expect(termAside.getAttribute('data-open')).toBe('true');
    expect(termAside.className).toContain('w-[320px]');
    expect((termAside as HTMLElement & { inert?: boolean }).inert).toBe(false);
    expect(useLayoutStore.getState().workspaceStage).toBe('pure');

    // Pin term from TermInspectorPane -> pins item AND auto-reveals split stage
    const pinTermBtn = Array.from(termAside.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => /钉|pin/i.test(btn.textContent ?? ''),
    );
    expect(pinTermBtn).toBeTruthy();
    act(() => {
      pinTermBtn?.click();
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(getTab().pinnedItems.length).toBe(1);
    expect(useLayoutStore.getState().workspaceStage).toBe('split');

    // Close TermInspectorPane via its header close button
    const closeBtn = Array.from(termAside.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => /关闭|close/i.test(btn.getAttribute('aria-label') ?? ''),
    );
    expect(closeBtn).toBeTruthy();
    act(() => {
      closeBtn?.click();
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().termSheetOpen).toBe(false);
    expect(termAside.getAttribute('data-open')).toBe('false');

    unmount();
  });

  it('enforces bilingual (translateMode === split) and canvas mutual exclusion in both directions', () => {
    const tabId = seedOpenTab({ canvasStage: 'split' });
    useLayoutStore.getState().setWorkspaceStage('split');
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender, unmount } = render(<PaperWorkspace tab={getTab()} />);

    // Switching translateMode to split while in canvas split auto-collapses canvas to pure + toast
    const splitTransBtn = container.querySelector<HTMLButtonElement>(
      '[data-translate-mode="split"]',
    );
    expect(splitTransBtn).toBeTruthy();
    act(() => {
      splitTransBtn?.click();
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(usePreferencesStore.getState().translateViewMode).toBe('split');
    expect(useLayoutStore.getState().workspaceStage).toBe('pure');
    expect(getTab().canvasStage).toBe('pure');
    expect(useOverlayStore.getState().toast?.notice).toEqual({
      key: 'stage.bilingualPausedCanvas',
    });

    // Opening canvas split while in bilingual split switches translateMode back to overlay
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);

    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(usePreferencesStore.getState().translateViewMode).toBe('overlay');

    unmount();
  });

  it('pops strictly ONE layer per Escape press, handles refpin:workspace-action, and guards single-key shortcuts against modifiers', () => {
    const tabId = seedOpenTab({ canvasStage: 'pure' });
    useLayoutStore.setState({
      workspaceStage: 'pure',
      snipMode: true,
      drawerOpen: true,
      termSheetOpen: true,
    });
    useOverlayStore.setState({ paletteOpen: true });
    const getTab = () => useTabsStore.getState().tabs.find((item) => item.id === tabId)!;

    const { container, rerender, unmount } = render(<PaperWorkspace tab={getTab()} />);

    // Ignore workspace action targeted to a different tab
    act(() => {
      window.dispatchEvent(
        new CustomEvent('refpin:workspace-action', {
          detail: { action: 'open-search', tabId: 'non-matching-tab' },
        }),
      );
    });
    expect(container.querySelector('[data-paper-search-float="true"]')).toBeNull();

    // Open search float via refpin:workspace-action for active tab
    act(() => {
      window.dispatchEvent(
        new CustomEvent('refpin:workspace-action', {
          detail: { action: 'open-search', tabId },
        }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(container.querySelector('[data-paper-search-float="true"]')).toBeTruthy();

    // Esc 1: closes ONLY open <dialog> (CommandPalette)
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(useOverlayStore.getState().paletteOpen).toBe(false);
    expect(useLayoutStore.getState().snipMode).toBe(true);
    expect(container.querySelector('[data-paper-search-float="true"]')).toBeTruthy();
    expect(useLayoutStore.getState().drawerOpen).toBe(true);
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);

    // Esc 2: closes ONLY snipMode
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(useLayoutStore.getState().snipMode).toBe(false);
    expect(container.querySelector('[data-paper-search-float="true"]')).toBeTruthy();
    expect(useLayoutStore.getState().drawerOpen).toBe(true);
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);

    // Esc 3: closes ONLY searchOpen
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(container.querySelector('[data-paper-search-float="true"]')).toBeNull();
    expect(useLayoutStore.getState().drawerOpen).toBe(true);
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);

    // Esc 4: closes ONLY drawerOpen
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(useLayoutStore.getState().drawerOpen).toBe(false);
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);

    // Esc 5: closes termSheetOpen
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    rerender(<PaperWorkspace tab={getTab()} />);
    expect(useLayoutStore.getState().termSheetOpen).toBe(false);

    // Modifier guards: Shift+T / Shift+S / Shift+G must NOT trigger single-key shortcuts
    const modeBefore = usePreferencesStore.getState().translateViewMode;
    const figureColorBefore = usePreferencesStore.getState().keepFigureColor;
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'T',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'S',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'G',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(usePreferencesStore.getState().translateViewMode).toBe(modeBefore);
    expect(useLayoutStore.getState().snipMode).toBe(false);
    expect(usePreferencesStore.getState().keepFigureColor).toBe(figureColorBefore);

    // Unmodified s / g DO trigger
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }),
      );
    });
    expect(useLayoutStore.getState().snipMode).toBe(true);
    expect(usePreferencesStore.getState().keepFigureColor).toBe(!figureColorBefore);

    unmount();
  });

  it('syncs per-tab cold-start stage in App, supports global workspace drag-drop without breaking LandingView, and handles cross-paper jump-back', async () => {
    vi.spyOn(desktopAdapter, 'listRecentPapers').mockResolvedValue([]);
    vi.spyOn(desktopAdapter, 'getLaunchFiles').mockResolvedValue([]);
    vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(false);
    const dragListeners: Array<(ev: WindowDragDropEvent) => void> = [];
    vi.spyOn(desktopAdapter, 'subscribeWindowDragDrop').mockImplementation(async (cb) => {
      dragListeners.push(cb);
      return () => {
        const idx = dragListeners.indexOf(cb);
        if (idx >= 0) dragListeners.splice(idx, 1);
      };
    });
    const openFileSpy = vi
      .spyOn(paperSession, 'openPdfFromFile')
      .mockResolvedValue('dropped-tab-1');
    const openPathSpy = vi
      .spyOn(paperSession, 'openPdfFromPath')
      .mockResolvedValue('dropped-tab-2');
    const reopenRecentSpy = vi
      .spyOn(paperSession, 'openRecentLibraryPaper')
      .mockImplementation(async (hash) => {
        const reopenedId = seedOpenTab({
          fileName: 'ReopenedPaper.pdf',
          paperHash: hash,
          canvasStage: 'pure',
        });
        return reopenedId;
      });

    const tabPureId = seedOpenTab({
      fileName: 'PurePaper.pdf',
      paperHash: 'hash-pure',
      pins: [],
      canvasStage: 'pure',
    });
    const tabPinnedId = seedOpenTab({
      fileName: 'PinnedPaper.pdf',
      paperHash: 'hash-pinned',
      pins: [
        {
          id: 'figure-1',
          kind: 'figure',
          title: 'Figure 1',
          pageNumber: 2,
          createdAt: 1,
        },
      ],
      canvasStage: 'split',
    });
    useTabsStore.getState().activateTab(tabPureId);

    const { container, unmount } = render(<App />);

    await act(async () => {
      await Promise.resolve();
    });

    // Cold-start sync: tabPureId (0 pins) -> pure
    expect(useLayoutStore.getState().workspaceStage).toBe('pure');

    // Switch to tabPinnedId (has pin, canvasStage split) -> layoutStore syncs to split
    act(() => {
      useTabsStore.getState().activateTab(tabPinnedId);
    });
    expect(useLayoutStore.getState().workspaceStage).toBe('split');

    // Switch back to tabPureId -> syncs back to pure
    act(() => {
      useTabsStore.getState().activateTab(tabPureId);
    });
    expect(useLayoutStore.getState().workspaceStage).toBe('pure');

    // Global HTML5 drag-drop over active workspace shows optical drop overlay & opens dropped PDF
    const appRoot = container.firstElementChild as HTMLElement;
    const droppedFile = new File(['%PDF-1.7'], 'DroppedPaper.pdf', { type: 'application/pdf' });
    act(() => {
      const enterEvt = new Event('dragenter', { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(enterEvt, 'dataTransfer', {
        value: { files: [droppedFile], types: ['Files'], items: [{ kind: 'file' }] },
      });
      appRoot.dispatchEvent(enterEvt);
    });
    const dropOverlay = container.querySelector('[data-workspace-drop-overlay="true"]');
    expect(dropOverlay).toBeTruthy();
    expect(dropOverlay?.textContent).toContain('DroppedPaper.pdf');

    act(() => {
      const dropEvt = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(dropEvt, 'dataTransfer', {
        value: { files: [droppedFile], types: ['Files'], items: [{ kind: 'file' }] },
      });
      appRoot.dispatchEvent(dropEvt);
    });
    expect(container.querySelector('[data-workspace-drop-overlay="true"]')).toBeNull();
    expect(openFileSpy).toHaveBeenCalledWith(droppedFile);

    // Native Tauri drag-drop over active workspace shows overlay and opens path
    act(() => {
      for (const listener of dragListeners) {
        listener({ type: 'enter', paths: ['C:/papers/NativeDrop.pdf'] });
      }
    });
    expect(container.querySelector('[data-workspace-drop-overlay="true"]')?.textContent).toContain(
      'NativeDrop.pdf',
    );
    act(() => {
      for (const listener of dragListeners) {
        listener({ type: 'drop', paths: ['C:/papers/NativeDrop.pdf'] });
      }
    });
    expect(openPathSpy).toHaveBeenCalledWith('C:/papers/NativeDrop.pdf');

    // Cross-paper jump-back (Case 1: target tab is ALREADY open)
    act(() => {
      useCrossCanvasStore.getState().sendCardToCross({
        card: {
          id: 'figure-1',
          kind: 'figure',
          title: 'Figure 1',
          pageNumber: 5,
          createdAt: 1,
        },
        sourcePaperHash: 'hash-pinned',
        sourceTabId: tabPinnedId,
        sourceFileName: 'PinnedPaper.pdf',
      });
      useLayoutStore.getState().setWorkspaceStage('full');
      useLayoutStore.getState().setCanvasScope('cross');
    });

    const jumpBtn = container.querySelector<HTMLButtonElement>('[data-card-jump]');
    expect(jumpBtn).toBeTruthy();
    await act(async () => {
      jumpBtn?.click();
      await Promise.resolve();
    });

    expect(useTabsStore.getState().activeTabId).toBe(tabPinnedId);
    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(useLayoutStore.getState().canvasScope).toBe('paper');
    expect(useLayoutStore.getState().returnToCompare).toBe(true);
    expect(useTabsStore.getState().tabs.find((t) => t.id === tabPinnedId)?.currentPage).toBe(5);

    // Cross-paper jump-back (Case 2: target paper is CLOSED -> reopens via openRecentLibraryPaper)
    act(() => {
      useCrossCanvasStore.setState({ cards: [], edges: [], groups: [] });
      useCrossCanvasStore.getState().sendCardToCross({
        card: {
          id: 'figure-closed',
          kind: 'figure',
          title: 'Figure Closed',
          pageNumber: 7,
          createdAt: 2,
        },
        sourcePaperHash: 'hash-closed',
        sourceTabId: null,
        sourceFileName: 'ReopenedPaper.pdf',
      });
      useLayoutStore.getState().setWorkspaceStage('full');
      useLayoutStore.getState().setCanvasScope('cross');
    });

    const jumpClosedBtn = container.querySelector<HTMLButtonElement>('[data-card-jump]');
    expect(jumpClosedBtn).toBeTruthy();
    await act(async () => {
      jumpClosedBtn?.click();
      await Promise.resolve();
    });

    expect(reopenRecentSpy).toHaveBeenCalledWith('hash-closed', {
      initialPage: 7,
      activate: true,
    });
    expect(useLayoutStore.getState().workspaceStage).toBe('split');
    expect(useLayoutStore.getState().canvasScope).toBe('paper');
    expect(useLayoutStore.getState().returnToCompare).toBe(true);

    // Switching to Home (activeTabId === null): App global drag overlay yields to LandingView Logo D
    act(() => {
      useTabsStore.getState().activateTab(null);
    });
    act(() => {
      for (const listener of dragListeners) {
        listener({
          type: 'enter',
          paths: ['C:/papers/HomeDrop.pdf'],
          position: { x: 400, y: 200 },
        });
      }
    });
    expect(container.querySelector('[data-workspace-drop-overlay="true"]')).toBeNull();
    expect(container.querySelector('[data-logo-state="hovering"]')).toBeTruthy();

    unmount();
  });

  it('closes TabBar overflow popover before lower workspace layers on Escape and wires TopBar jump-back (Alt+Left)', async () => {
    vi.spyOn(desktopAdapter, 'listRecentPapers').mockResolvedValue([]);
    vi.spyOn(desktopAdapter, 'getLaunchFiles').mockResolvedValue([]);

    const tabId = seedOpenTab({ fileName: 'JumpPaper.pdf', paperHash: 'hash-jump', canvasStage: 'pure' });
    useTabsStore.getState().activateTab(tabId);
    useTabsStore.getState().recordJump(
      tabId,
      { pageNumber: 2, scrollTop: 120 },
      { pageNumber: 8, scrollTop: 900 },
    );
    useLayoutStore.setState({ workspaceStage: 'pure', termSheetOpen: true });

    const { container, unmount } = render(<App />);

    await act(async () => {
      await Promise.resolve();
    });

    // TopBar jump-back button renders and triggers history back navigation
    const jumpBackBtn = container.querySelector<HTMLButtonElement>('[data-jump-back-btn="true"]');
    expect(jumpBackBtn).toBeTruthy();
    expect(jumpBackBtn?.textContent).toContain('2');
    act(() => {
      jumpBackBtn?.click();
    });
    expect(scrollToPositionSpy).toHaveBeenCalledWith(2, 120, true, undefined);

    // Open TabBar ⋯ overflow menu above termSheetOpen
    const moreBtn = container.querySelector<HTMLButtonElement>('[data-shell-more-btn="true"]');
    expect(moreBtn).toBeTruthy();
    act(() => {
      moreBtn?.click();
    });
    expect(moreBtn?.getAttribute('aria-expanded')).toBe('true');

    // Esc 1: closes ONLY the ⋯ overflow menu, leaving termSheetOpen untouched
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(moreBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);

    // Esc 2: now closes termSheetOpen
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(useLayoutStore.getState().termSheetOpen).toBe(false);

    unmount();
  });
});
