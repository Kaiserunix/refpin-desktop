// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../../i18n';
import { useCrossCanvasStore } from '../../../state/crossCanvasStore';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import {
  DEFAULT_CANVAS_CARD_WIDTH,
  useTabsStore,
} from '../../../state/tabsStore';
import type { InlineCitation, PaperAsset, PinnedItem } from '../../../types/paper';
import {
  EDGE_SVG_OFFSET,
  computeEdgeGeometry,
  computePortPoint,
} from '../CanvasEdgesLayer';
import { InfinitePinCanvas } from '../InfinitePinCanvas';
import { PinDock } from '../PinDock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MountedView {
  container: HTMLDivElement;
  rerender: (el: ReactElement) => void;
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
  const view: MountedView = {
    container,
    rerender: (nextEl: ReactElement) => {
      act(() => {
        root?.render(nextEl);
      });
    },
    unmount: () => {
      act(() => {
        root?.unmount();
      });
      container.remove();
    },
  };
  activeViews.push(view);
  return view;
}

function firePointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { clientX?: number; clientY?: number; button?: number; shiftKey?: boolean } = {},
) {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  const ev = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
    shiftKey: init.shiftKey ?? false,
  });
  act(() => {
    target.dispatchEvent(ev);
  });
}

function mockViewportRect(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
    toJSON: () => ({}),
  } as DOMRect);
}

function makePin(overrides: Partial<PinnedItem> & { id: string }): PinnedItem {
  return {
    kind: 'figure',
    title: overrides.title ?? 'Figure 2',
    subtitle: 'Scaled dot-product attention diagram',
    pageNumber: 4,
    imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    cropRect: { x: 0.1, y: 0.2, width: 0.6, height: 0.3 },
    originalCropRect: { x: 0.1, y: 0.2, width: 0.6, height: 0.3 },
    canvasX: 100,
    canvasY: 120,
    canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
    canvasZ: 10,
    createdAt: 1000,
    ...overrides,
  };
}

function createTabWithPins(pins: PinnedItem[]): string {
  const tabId = useTabsStore.getState().createTab({
    fileName: 'Attention_Is_All_You_Need.pdf',
    persist: false,
  });
  useTabsStore.setState((state) => ({
    tabs: state.tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            paperHash: 'hash-attention',
            numPages: 15,
            currentPage: 4,
            pinnedItems: pins,
            canvasViewport: { x: 40, y: 60, scale: 1 },
            canvasEdges: [],
            canvasGroups: [],
          }
        : tab,
    ),
  }));
  return tabId;
}

const EMPTY_PINS: PinnedItem[] = [];

/** Reactive wrapper that feeds live tab.pinnedItems into InfinitePinCanvas, matching PaperWorkspace. */
function ConnectedCanvas({
  tabId,
  currentPage = 4,
  citations = [],
  assetsMap = {},
  onPinAsset,
  onUnpin,
  onToggleCollapse,
  onJump = vi.fn(),
  onJumpCrossPaper,
  onExpandCrop = vi.fn(),
  onResetCrop = vi.fn(),
  onRename,
}: {
  tabId: string;
  currentPage?: number;
  citations?: InlineCitation[];
  assetsMap?: Record<string, PaperAsset>;
  onPinAsset?: (asset: PaperAsset) => void;
  onUnpin?: (id: string) => void;
  onToggleCollapse?: (id: string) => void;
  onJump?: (page: number, rect?: { x: number; y: number; width: number; height: number }) => void;
  onJumpCrossPaper?: (
    paperHash: string,
    page: number,
    rect?: { x: number; y: number; width: number; height: number },
  ) => void;
  onExpandCrop?: (id: string, dir: 'up' | 'down') => void;
  onResetCrop?: (id: string) => void;
  onRename?: (id: string, title: string) => void;
}) {
  const items = useTabsStore(
    (s) => s.tabs.find((tab) => tab.id === tabId)?.pinnedItems ?? EMPTY_PINS,
  );
  return (
    <InfinitePinCanvas
      tabId={tabId}
      paperHash="hash-attention"
      paperTitle="Attention Is All You Need"
      currentPage={currentPage}
      citations={citations}
      assetsMap={assetsMap}
      items={items}
      onPinAsset={
        onPinAsset ?? ((asset) => { useTabsStore.getState().pinAsset(tabId, asset); })
      }
      onUnpin={onUnpin ?? ((id) => useTabsStore.getState().unpinItem(tabId, id))}
      onToggleCollapse={
        onToggleCollapse ?? ((id) => useTabsStore.getState().togglePinCollapse(tabId, id))
      }
      onJump={onJump}
      onJumpCrossPaper={onJumpCrossPaper}
      onExpandCrop={onExpandCrop}
      onResetCrop={onResetCrop}
      onRename={onRename}
    />
  );
}

beforeEach(() => {
  setLocale('zh-CN');
  useTabsStore.setState({ tabs: [], activeTabId: null, canvasUndoStacks: {} });
  useCrossCanvasStore.setState({
    cards: [],
    edges: [],
    groups: [],
    viewport: { x: 80, y: 68, scale: 1 },
    undoStack: [],
  });
  useLayoutStore.setState({
    dockCollapsed: false,
    workspaceStage: 'split',
    canvasScope: 'paper',
    termSheetOpen: false,
    followCamera: false,
    returnToCompare: false,
    canvasHintsLearned: false,
    rightSidebarTab: 'pins',
  });
  usePreferencesStore.setState({
    keepFigureColor: true,
    autoSyncEnabled: true,
  });
  useOverlayStore.setState({
    toast: null,
    explainRequest: null,
    lightboxItem: null,
  });
});

afterEach(() => {
  while (activeViews.length > 0) {
    activeViews.pop()?.unmount();
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('CanvasEdgesLayer geometry', () => {
  it('computes tangent-accurate cubic Bézier paths honoring exact port normals (nx, ny)', () => {
    const a = computePortPoint({ x: 100, y: 100, width: 200, height: 120 }, 'r');
    const z = computePortPoint({ x: 460, y: 100, width: 200, height: 120 }, 'l');
    expect(a).toEqual({ x: 300, y: 160, nx: 1, ny: 0 });
    expect(z).toEqual({ x: 460, y: 160, nx: -1, ny: 0 });

    const geom = computeEdgeGeometry(a, z);
    const dist = Math.max(44, 160 * 0.4); // 64
    const ox = EDGE_SVG_OFFSET;
    expect(geom.d).toBe(
      `M ${300 + ox} ${160 + ox} C ${300 + dist + ox} ${160 + ox}, ${460 - dist + ox} ${160 + ox}, ${460 + ox} ${160 + ox}`,
    );
    expect(geom.midX).toBeCloseTo(380, 4);
    expect(geom.midY).toBeCloseTo(160, 4);

    // Top-to-bottom vertical tangents
    const topPt = computePortPoint({ x: 100, y: 300, width: 200, height: 100 }, 't');
    const botPt = computePortPoint({ x: 100, y: 50, width: 200, height: 100 }, 'b');
    expect(topPt).toEqual({ x: 200, y: 300, nx: 0, ny: -1 });
    expect(botPt).toEqual({ x: 200, y: 150, nx: 0, ny: 1 });
  });
});

describe('InfinitePinCanvas core pan, zoom, grid & ResizeObserver', () => {
  it('pans directly via DOM during pointermove and commits viewport to tabsStore once on pointerup', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-2' })]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    const world = container.querySelector<HTMLDivElement>('[data-canvas-world="true"]')!;
    const grid = container.querySelector<HTMLDivElement>('[data-canvas-grid="true"]')!;

    firePointer(viewport, 'pointerdown', { clientX: 200, clientY: 200 });
    firePointer(window, 'pointermove', { clientX: 265, clientY: 240 });

    // Direct DOM mutation happened immediately, store NOT yet updated!
    expect(world.style.transform).toBe('translate3d(105px, 100px, 0) scale(1)');
    expect(grid.style.backgroundPosition).toBe('105px 100px');
    expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual({ x: 40, y: 60, scale: 1 });

    firePointer(window, 'pointerup', { clientX: 265, clientY: 240 });
    expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual({ x: 105, y: 100, scale: 1 });
  });

  it('supports Space + Drag over a card to pan viewport without moving the card', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-2', canvasX: 100, canvasY: 120 })]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const card = container.querySelector<HTMLElement>('[data-card-id="fig-2"]')!;
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    });
    firePointer(card, 'pointerdown', { clientX: 150, clientY: 150 });
    firePointer(window, 'pointermove', { clientX: 210, clientY: 190 });
    firePointer(window, 'pointerup', { clientX: 210, clientY: 190 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    });

    const tab = useTabsStore.getState().tabs[0];
    expect(tab.canvasViewport).toEqual({ x: 100, y: 100, scale: 1 });
    expect(tab.pinnedItems[0].canvasX).toBe(100);
    expect(tab.pinnedItems[0].canvasY).toBe(120);
  });

  it('applies pointer-centered wheel zoom (0.42–1.9), --inv-scale compensation, and double-step dot grid below 0.58', () => {
    vi.useFakeTimers();
    const tabId = createTabWithPins([makePin({ id: 'fig-2' })]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    const world = container.querySelector<HTMLDivElement>('[data-canvas-world="true"]')!;
    const grid = container.querySelector<HTMLDivElement>('[data-canvas-grid="true"]')!;
    const zoomTxt = container.querySelector<HTMLSpanElement>('[data-hud-zoom-text="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 0, width: 800, height: 600 });

    // Zoom out repeatedly past 0.58 down to the 0.42 floor
    for (let i = 0; i < 16; i++) {
      act(() => {
        viewport.dispatchEvent(
          new WheelEvent('wheel', { deltaY: 100, clientX: 400, clientY: 300, cancelable: true }),
        );
      });
    }

    // Floor clamped to 0.42, --inv-scale clamped to 2.350, double-step grid uses 52 * 0.42 = 21.84px
    expect(zoomTxt.textContent).toBe('42%');
    expect(world.style.getPropertyValue('--inv-scale')).toBe('2.350');
    expect(grid.style.backgroundSize).toBe(`${52 * 0.42}px ${52 * 0.42}px`);

    // Store commit is debounced (not spammed per wheel frame)
    expect(useTabsStore.getState().tabs[0].canvasViewport?.scale).toBe(1);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(useTabsStore.getState().tabs[0].canvasViewport?.scale).toBe(0.42);

    // Zoom in past 161% up to 190% -> --inv-scale drops below 1.0 down to 0.540 floor
    for (let i = 0; i < 24; i++) {
      act(() => {
        viewport.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -100, clientX: 400, clientY: 300, cancelable: true }),
        );
      });
    }
    expect(zoomTxt.textContent).toBe('190%');
    expect(world.style.getPropertyValue('--inv-scale')).toBe('0.540');
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(useTabsStore.getState().tabs[0].canvasViewport?.scale).toBe(1.9);
  });

  it('adjusts fitView top padding dynamically based on GhostFollowCard visibility and reacts to ResizeObserver', () => {
    let observedCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observedCallback = cb;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const figAsset: PaperAsset = {
      key: 'fig-3',
      kind: 'figure',
      label: 'Figure 3',
      caption: 'Cross-page referenced chart',
      pageNumber: 6,
      cropRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.3 },
    };
    const citations: InlineCitation[] = [
      {
        id: 'cit-1',
        kind: 'figure',
        rawText: 'Fig. 3',
        targetKeys: ['fig-3'],
        pageNumber: 4,
        rect: { x: 0.2, y: 0.3, width: 0.1, height: 0.02 },
        lineY: 0.3,
      },
    ];

    const tabId = createTabWithPins([makePin({ id: 'fig-2', canvasX: 0, canvasY: 0 })]);
    const { container } = renderIntoDom(
      <ConnectedCanvas
        tabId={tabId}
        currentPage={4}
        citations={citations}
        assetsMap={{ 'fig-3': figAsset }}
      />,
    );

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 0, width: 800, height: 600 });

    // With GhostFollowCard visible, click Fit -> padTop = 132 shifts vertical center lower
    const fitBtn = container.querySelector<HTMLButtonElement>('[data-hud-fit="true"]')!;
    act(() => fitBtn.click());
    const yWithGhost = useTabsStore.getState().tabs[0].canvasViewport!.y;

    // Dismiss GhostFollowCard and click Fit again -> padTop = 48 shifts vertical center higher
    const dismissBtn = container.querySelector<HTMLButtonElement>('[data-ghost-dismiss="true"]')!;
    act(() => dismissBtn.click());
    act(() => fitBtn.click());
    const yWithoutGhost = useTabsStore.getState().tabs[0].canvasViewport!.y;

    expect(yWithGhost).toBeGreaterThan(yWithoutGhost);

    // ResizeObserver callback executes cleanly without errors
    expect(observedCallback).not.toBeNull();
    act(() => {
      observedCallback!([], {} as ResizeObserver);
    });
  });
});

describe('InfinitePinCanvas notes, card drag, width resize, rename, and popover actions', () => {
  it('double-clicks blank canvas to create a free-form note and auto-reclaims if blurred empty', () => {
    const tabId = createTabWithPins([]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} currentPage={4} />);

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 0, width: 800, height: 600 });

    act(() => {
      viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 300, clientY: 260 }));
    });

    expect(useTabsStore.getState().tabs[0].pinnedItems).toHaveLength(1);
    const created = useTabsStore.getState().tabs[0].pinnedItems[0];
    expect(created.kind).toBe('note');

    const textarea = container.querySelector<HTMLTextAreaElement>(`[data-note-textarea="${created.id}"]`)!;
    expect(textarea).not.toBeNull();
    expect(textarea.placeholder).toBeTruthy();

    // Blur while still empty -> silently auto-reclaimed!
    act(() => {
      textarea.focus();
      textarea.blur();
    });
    expect(useTabsStore.getState().tabs[0].pinnedItems).toHaveLength(0);
  });

  it('drags card via direct DOM style mutation, yields ghost card, resizes width (200-460), and renames inline', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-2', canvasX: 100, canvasY: 120, canvasWidth: 256 })]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const pane = container.querySelector<HTMLElement>('[data-infinite-canvas="true"]')!;
    const card = container.querySelector<HTMLElement>('[data-card-id="fig-2"]')!;

    // Drag card
    firePointer(card, 'pointerdown', { clientX: 150, clientY: 150 });
    firePointer(window, 'pointermove', { clientX: 230, clientY: 200 });
    expect(pane.dataset.draggingCard).toBe('true');
    expect(card.style.left).toBe('180px');
    expect(card.style.top).toBe('170px');
    // Store not mutated until pointerup
    expect(useTabsStore.getState().tabs[0].pinnedItems[0].canvasX).toBe(100);

    firePointer(window, 'pointerup', { clientX: 230, clientY: 200 });
    expect(pane.dataset.draggingCard).toBeUndefined();
    expect(useTabsStore.getState().tabs[0].pinnedItems[0].canvasX).toBe(180);
    expect(useTabsStore.getState().tabs[0].pinnedItems[0].canvasY).toBe(170);

    // Card is now selected -> resize handle is rendered
    const rightHandle = container.querySelector<HTMLDivElement>('[data-resize-handle="right"]')!;
    expect(rightHandle).not.toBeNull();
    firePointer(rightHandle, 'pointerdown', { clientX: 400, clientY: 200 });
    firePointer(window, 'pointermove', { clientX: 720, clientY: 200 });
    expect(card.style.width).toBe('460px'); // Clamped at 460
    firePointer(window, 'pointerup', { clientX: 720, clientY: 200 });
    expect(useTabsStore.getState().tabs[0].pinnedItems[0].canvasWidth).toBe(460);

    // Double-click resize handle resets width to default 256
    act(() => {
      rightHandle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].pinnedItems[0].canvasWidth).toBe(DEFAULT_CANVAS_CARD_WIDTH);

    // Double-click title -> inline borderless rename
    const titleEl = container.querySelector<HTMLElement>('[data-card-title="fig-2"]')!;
    act(() => {
      titleEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    const renameInput = container.querySelector<HTMLInputElement>('[data-card-rename-input="fig-2"]')!;
    expect(renameInput).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(renameInput, 'Renamed Attention Diagram');
      renameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].pinnedItems[0].title).toBe('Renamed Attention Diagram');
  });

  it('wires card hover pill (jump, lightbox, BibTeX, AI) and native overflow popover menu actions', async () => {
    const onJump = vi.fn();
    const onExpandCrop = vi.fn();
    const onResetCrop = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const figCard = makePin({ id: 'fig-2', pageNumber: 4 });
    const refCard = makePin({
      id: 'ref-1',
      kind: 'reference',
      title: 'Vaswani et al.',
      imageUrl: undefined,
      cropRect: undefined,
      originalCropRect: undefined,
      pageNumber: 11,
      canvasX: 420,
      canvasY: 120,
      reference: {
        key: 'ref-1',
        index: 1,
        rawText: 'Vaswani, A. et al. Attention Is All You Need. NeurIPS 2017.',
        title: 'Attention Is All You Need',
        authors: 'Vaswani et al.',
        year: '2017',
        pageNumber: 11,
      },
    });
    const tabId = createTabWithPins([figCard, refCard]);
    const { container } = renderIntoDom(
      <ConnectedCanvas
        tabId={tabId}
        onJump={onJump}
        onExpandCrop={onExpandCrop}
        onResetCrop={onResetCrop}
      />,
    );

    // Jump button
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-jump="fig-2"]')!.click();
    });
    expect(onJump).toHaveBeenCalledWith(4, figCard.cropRect);

    // Lightbox button
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-lightbox="fig-2"]')!.click();
    });
    expect(useOverlayStore.getState().lightboxItem?.title).toBe('Figure 2');

    // AI button
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-ai="fig-2"]')!.click();
    });
    expect(useOverlayStore.getState().explainRequest?.assetKey).toBe('fig-2');

    // Reference BibTeX button
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-card-bibtex="ref-1"]')!.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('Attention Is All You Need');

    // Open overflow popover menu -> crop up, reset, send to cross, stick to corner
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-more="fig-2"]')!.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-menu-crop-up="true"]')!.click();
    });
    expect(onExpandCrop).toHaveBeenCalledWith('fig-2', 'up');

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-more="fig-2"]')!.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-menu-crop-reset="true"]')!.click();
    });
    expect(onResetCrop).toHaveBeenCalledWith('fig-2');

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-more="fig-2"]')!.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-menu-cross="true"]')!.click();
    });
    expect(useCrossCanvasStore.getState().cards).toHaveLength(1);

    // Stick to viewport corner -> appears in StickyCornerDock with visual preview + Jump + Unstick
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-more="fig-2"]')!.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-menu-sticky="true"]')!.click();
    });
    expect(container.querySelector('[data-sticky-card-id="fig-2"]')).not.toBeNull();
    expect(container.querySelector('[data-sticky-card-id="fig-2"] img')).not.toBeNull();
    expect(container.querySelector('[data-card-id="fig-2"]')).toBeNull();

    // Unstick returns it to the world layer
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-sticky-unstick="fig-2"]')!.click();
    });
    expect(container.querySelector('[data-sticky-card-id="fig-2"]')).toBeNull();
    expect(container.querySelector('[data-card-id="fig-2"]')).not.toBeNull();
  });
});

describe('InfinitePinCanvas edges, groups, marquee selection & Ctrl+Z undo', () => {
  it('draws Bézier edges from ports, edits edge labels inline without window.prompt, and deletes on empty', () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('should-never-call');
    const tabId = createTabWithPins([
      makePin({ id: 'c1', title: 'Card 1', canvasX: 60, canvasY: 80 }),
      makePin({ id: 'c2', title: 'Card 2', canvasX: 420, canvasY: 80 }),
    ]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const fromPort = container.querySelector<HTMLSpanElement>('[data-port-card="c1"][data-port="r"]')!;
    const targetCard = container.querySelector<HTMLElement>('[data-card-id="c2"]')!;

    // Mock document.elementFromPoint to hit targetCard on drop
    document.elementFromPoint = vi.fn().mockReturnValue(targetCard);

    firePointer(fromPort, 'pointerdown', { clientX: 316, clientY: 150 });
    firePointer(window, 'pointermove', { clientX: 430, clientY: 150 });
    const draftPath = container.querySelector<SVGPathElement>('[data-edge-draft="true"]')!;
    expect(draftPath.getAttribute('d')).toContain('M ');

    firePointer(window, 'pointerup', { clientX: 430, clientY: 150 });
    expect(useTabsStore.getState().tabs[0].canvasEdges).toHaveLength(1);
    const edgeId = useTabsStore.getState().tabs[0].canvasEdges![0].id;

    // Click edge caption -> inline <input> (ZERO window.prompt!)
    const captionBtn = container.querySelector<HTMLButtonElement>(`[data-edge-caption="${edgeId}"]`)!;
    act(() => captionBtn.click());
    expect(promptSpy).not.toHaveBeenCalled();

    const edgeInput = container.querySelector<HTMLInputElement>(`[data-edge-input="${edgeId}"]`)!;
    expect(edgeInput).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(edgeInput, '数学展开');
      edgeInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      edgeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasEdges![0].label).toBe('数学展开');

    // Empty label deletes the edge
    const updatedCaption = container.querySelector<HTMLButtonElement>(`[data-edge-caption="${edgeId}"]`)!;
    act(() => updatedCaption.click());
    const edgeInput2 = container.querySelector<HTMLInputElement>(`[data-edge-input="${edgeId}"]`)!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(edgeInput2, '   ');
      edgeInput2.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      edgeInput2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasEdges).toHaveLength(0);

    // Ctrl+Z restores deleted edge
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasEdges).toHaveLength(1);

    // Pressing Escape mid-port-drag cancels linking cleanly without creating a second edge
    firePointer(fromPort, 'pointerdown', { clientX: 316, clientY: 150 });
    firePointer(window, 'pointermove', { clientX: 430, clientY: 150 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    firePointer(window, 'pointerup', { clientX: 430, clientY: 150 });
    expect(useTabsStore.getState().tabs[0].canvasEdges).toHaveLength(1);

    // Clicking the edge path selects it, and Delete key removes it
    const restoredEdgeId = useTabsStore.getState().tabs[0].canvasEdges![0].id;
    const hitStroke = container.querySelector<SVGPathElement>(
      `[data-edge-path="${restoredEdgeId}"]`,
    )!.previousElementSibling as SVGPathElement;
    act(() => {
      hitStroke.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasEdges).toHaveLength(0);
  });

  it('ignores Ctrl+Z and Delete when focus is inside a note textarea, and follows page when followCamera is enabled', () => {
    const noteCard = makePin({
      id: 'note-1',
      kind: 'note',
      title: 'Note',
      imageUrl: undefined,
      noteText: 'Key derivation',
      pageNumber: 4,
      canvasX: 60,
      canvasY: 60,
    });
    const page8Card = makePin({
      id: 'fig-8',
      title: 'Figure 8',
      pageNumber: 8,
      canvasX: 900,
      canvasY: 500,
    });
    const tabId = createTabWithPins([noteCard, page8Card]);
    const view = renderIntoDom(<ConnectedCanvas tabId={tabId} currentPage={4} />);
    const { container } = view;

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 0, width: 800, height: 600 });

    // Select note card and focus its textarea -> Delete inside textarea must NOT delete the card
    const cardEl = container.querySelector<HTMLElement>('[data-card-id="note-1"]')!;
    firePointer(cardEl, 'pointerdown', { clientX: 80, clientY: 80 });
    firePointer(window, 'pointerup', { clientX: 80, clientY: 80 });
    const ta = container.querySelector<HTMLTextAreaElement>('[data-note-textarea="note-1"]')!;
    act(() => {
      ta.focus();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].pinnedItems).toHaveLength(2);

    // Enable followCamera via HUD button, then flip to page 8 -> camera pans to page 8 card
    const followBtn = container.querySelector<HTMLButtonElement>('[data-hud-follow="true"]')!;
    act(() => followBtn.click());
    expect(useLayoutStore.getState().followCamera).toBe(true);
    const vpBefore = { ...useTabsStore.getState().tabs[0].canvasViewport! };
    view.rerender(<ConnectedCanvas tabId={tabId} currentPage={8} />);
    const vpAfter = useTabsStore.getState().tabs[0].canvasViewport!;
    expect(vpAfter.x).not.toBe(vpBefore.x);
    expect(vpAfter.y).not.toBe(vpBefore.y);
  });

  it('Shift+Drag marquee selects >= 2 cards, groups them, drags center-point members directly, renames & ungroups', () => {
    const tabId = createTabWithPins([
      makePin({ id: 'c1', title: 'Inside 1', canvasX: 50, canvasY: 60 }),
      makePin({ id: 'c2', title: 'Inside 2', canvasX: 350, canvasY: 60 }),
      makePin({ id: 'c3', title: 'Outside', canvasX: 900, canvasY: 700 }),
    ]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 0, width: 1200, height: 900 });

    // Viewport offset is (40, 60, scale=1), so world (0..650, 0..260) is client (40..690, 60..320)
    firePointer(viewport, 'pointerdown', { clientX: 60, clientY: 90, shiftKey: true });
    firePointer(window, 'pointermove', { clientX: 680, clientY: 310, shiftKey: true });
    firePointer(window, 'pointerup', { clientX: 680, clientY: 310, shiftKey: true });

    // Floating multi-select micro-bar appears with group/cross/delete actions
    const groupBtn = container.querySelector<HTMLButtonElement>('[data-marquee-group="true"]')!;
    expect(groupBtn).not.toBeNull();
    act(() => groupBtn.click());

    const groups = useTabsStore.getState().tabs[0].canvasGroups!;
    expect(groups).toHaveLength(1);
    const groupId = groups[0].id;
    const origGroupX = groups[0].x;

    // Drag group header -> moves c1 & c2 (center inside group) directly in DOM, leaving c3 untouched!
    const groupTitle = container.querySelector<HTMLElement>(`[data-group-title="${groupId}"]`)!;
    const card1El = container.querySelector<HTMLElement>('[data-card-id="c1"]')!;
    firePointer(groupTitle, 'pointerdown', { clientX: 100, clientY: 100 });
    firePointer(window, 'pointermove', { clientX: 150, clientY: 130 });
    expect(card1El.style.left).toBe('100px');
    expect(card1El.style.top).toBe('90px');
    // Store not mutated mid-drag
    expect(useTabsStore.getState().tabs[0].canvasGroups![0].x).toBe(origGroupX);

    firePointer(window, 'pointerup', { clientX: 150, clientY: 130 });
    const tabAfterDrag = useTabsStore.getState().tabs[0];
    expect(tabAfterDrag.canvasGroups![0].x).toBe(origGroupX + 50);
    expect(tabAfterDrag.pinnedItems.find((p) => p.id === 'c1')!.canvasX).toBe(100);
    expect(tabAfterDrag.pinnedItems.find((p) => p.id === 'c2')!.canvasX).toBe(400);
    expect(tabAfterDrag.pinnedItems.find((p) => p.id === 'c3')!.canvasX).toBe(900);

    // Double-click group title -> inline rename
    act(() => {
      groupTitle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    const groupInput = container.querySelector<HTMLInputElement>(`[data-group-rename-input="${groupId}"]`)!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(groupInput, '核心注意力机制');
      groupInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      groupInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasGroups![0].title).toBe('核心注意力机制');

    // Ungroup keeps all cards intact
    const ungroupBtn = container.querySelector<HTMLButtonElement>(`[data-group-ungroup="${groupId}"]`)!;
    act(() => ungroupBtn.click());
    expect(useTabsStore.getState().tabs[0].canvasGroups).toHaveLength(0);
    expect(useTabsStore.getState().tabs[0].pinnedItems).toHaveLength(3);
  });
});

describe('GhostFollowCard, Cross-Paper Compare Board & PinDock integration', () => {
  it('pages multi-asset ghost cards and only pins when dragged inside .canvas-viewport', () => {
    const assetA: PaperAsset = {
      key: 'fig-1',
      kind: 'figure',
      label: 'Figure 1',
      caption: 'Transformer architecture',
      pageNumber: 3,
      cropRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.3 },
    };
    const assetB: PaperAsset = {
      key: 'tab-1',
      kind: 'table',
      label: 'Table 1',
      caption: 'Complexity comparison',
      pageNumber: 6,
      cropRect: { x: 0.1, y: 0.2, width: 0.5, height: 0.2 },
    };
    const citations: InlineCitation[] = [
      {
        id: 'cit-a',
        kind: 'figure',
        rawText: 'Fig. 1',
        targetKeys: ['fig-1'],
        pageNumber: 4,
        rect: { x: 0.1, y: 0.1, width: 0.1, height: 0.02 },
        lineY: 0.1,
      },
      {
        id: 'cit-b',
        kind: 'table',
        rawText: 'Table 1',
        targetKeys: ['tab-1'],
        pageNumber: 4,
        rect: { x: 0.2, y: 0.2, width: 0.1, height: 0.02 },
        lineY: 0.2,
      },
    ];

    const onPinAsset = vi.fn((asset: PaperAsset) => {
      useTabsStore.getState().pinAsset(tabId, asset);
    });
    const tabId = createTabWithPins([]);
    const { container } = renderIntoDom(
      <ConnectedCanvas
        tabId={tabId}
        currentPage={4}
        citations={citations}
        assetsMap={{ 'fig-1': assetA, 'tab-1': assetB }}
        onPinAsset={onPinAsset}
      />,
    );

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 400, top: 40, width: 600, height: 600 });

    // Multi-asset pager shows 1/2 -> click next -> 2/2 (Table 1)
    expect(container.querySelector('[data-ghost-count="true"]')?.textContent).toBe('1/2');
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-ghost-next="true"]')!.click();
    });
    expect(container.querySelector('[data-ghost-count="true"]')?.textContent).toBe('2/2');

    // Drag ghost back over paper (clientX = 120 < viewport.left 400) -> cancels cleanly!
    const ghostEl = container.querySelector<HTMLDivElement>('[data-ghost-follow="true"]')!;
    firePointer(ghostEl, 'pointerdown', { clientX: 460, clientY: 100 });
    firePointer(window, 'pointermove', { clientX: 120, clientY: 180 });
    expect(document.querySelector('[data-ghost-drag-preview="true"]')).not.toBeNull();
    firePointer(window, 'pointerup', { clientX: 120, clientY: 180 });
    expect(document.querySelector('[data-ghost-drag-preview="true"]')).toBeNull();
    expect(onPinAsset).not.toHaveBeenCalled();

    // Drag ghost inside .canvas-viewport (clientX = 680, clientY = 300) -> pins at dropped coordinates!
    firePointer(ghostEl, 'pointerdown', { clientX: 460, clientY: 100 });
    firePointer(window, 'pointermove', { clientX: 680, clientY: 300 });
    firePointer(window, 'pointerup', { clientX: 680, clientY: 300 });
    expect(onPinAsset).toHaveBeenCalledWith(assetB);
    expect(useTabsStore.getState().tabs[0].pinnedItems).toHaveLength(1);
    expect(useTabsStore.getState().tabs[0].pinnedItems[0].id).toBe('tab-1');
  });

  it('switches to Cross-Paper Compare Board, jumps back via onJumpCrossPaper, and shows return-to-compare pill', () => {
    const onJumpCrossPaper = vi.fn();
    const tabId = createTabWithPins([makePin({ id: 'fig-2' })]);

    const crossId = useCrossCanvasStore.getState().sendCardToCross({
      card: makePin({ id: 'res-fig3', title: 'Fig. 3 Residual Block', pageNumber: 4 }),
      sourcePaperHash: 'hash-resnet',
      sourceTabId: 'tab-resnet',
      sourceFileName: 'ResNet.pdf',
      accent: 'teal',
    });

    const { container } = renderIntoDom(
      <ConnectedCanvas tabId={tabId} onJumpCrossPaper={onJumpCrossPaper} />,
    );

    // Switch scope via bottom-right corner HUD button
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-hud-scope="true"]')!.click();
    });
    expect(useLayoutStore.getState().canvasScope).toBe('cross');
    expect(container.querySelector(`[data-card-id="${crossId}"]`)).not.toBeNull();

    // Jump from cross-paper card -> calls onJumpCrossPaper + returns to paper scope with return pill
    act(() => {
      container.querySelector<HTMLButtonElement>(`[data-card-jump="${crossId}"]`)!.click();
    });
    expect(onJumpCrossPaper).toHaveBeenCalledWith(
      'hash-resnet',
      4,
      { x: 0.1, y: 0.2, width: 0.6, height: 0.3 },
    );
    expect(useLayoutStore.getState().canvasScope).toBe('paper');
    expect(useLayoutStore.getState().returnToCompare).toBe(true);

    const returnBtn = container.querySelector<HTMLButtonElement>('[data-return-compare="true"]')!;
    expect(returnBtn).not.toBeNull();
    act(() => returnBtn.click());
    expect(useLayoutStore.getState().canvasScope).toBe('cross');
    expect(useLayoutStore.getState().workspaceStage).toBe('full');
    expect(useLayoutStore.getState().returnToCompare).toBe(false);
  });

  it('dismisses onboarding whisper permanently and hosts InfinitePinCanvas directly through PinDock', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-2' })]);
    useLayoutStore.setState({ dockCollapsed: false, workspaceStage: 'split', rightSidebarTab: 'pins' });

    const { container } = renderIntoDom(
      <PinDock
        tabId={tabId}
        currentPage={4}
        citations={[]}
        assetsMap={{}}
        items={useTabsStore.getState().tabs[0].pinnedItems}
        onPinAsset={vi.fn()}
        onUnpin={vi.fn()}
        onToggleCollapse={vi.fn()}
        onMove={vi.fn()}
        onJump={vi.fn()}
        onExpandCrop={vi.fn()}
        onResetCrop={vi.fn()}
        onClear={vi.fn()}
      />,
    );

    // PinDock renders InfinitePinCanvas directly without legacy sidebar tablist
    expect(container.querySelector('[data-infinite-canvas="true"]')).not.toBeNull();
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(container.querySelector('[data-onboard-whisper="true"]')).not.toBeNull();

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-dismiss-whisper="true"]')!.click();
    });
    expect(useLayoutStore.getState().canvasHintsLearned).toBe(true);
    expect(container.querySelector('[data-onboard-whisper="true"]')).toBeNull();
  });
});

describe('Wave-1 Hydrogen regressions: z-index, resize/ports, group drag, Space+Drag, HUD/refit, micro-taste', () => {
  it('supports Space + Drag starting over a Note card textarea and prevents PDF scroll leak while hovering canvas', () => {
    const noteCard = makePin({
      id: 'note-space',
      kind: 'note',
      title: '便签 · p.4',
      imageUrl: undefined,
      noteText: 'Existing note',
      pageNumber: 4,
      canvasX: 100,
      canvasY: 120,
    });
    const tabId = createTabWithPins([noteCard]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    const textarea = container.querySelector<HTMLTextAreaElement>('[data-note-textarea="note-space"]')!;

    // Outside canvas in split stage -> Space should NOT call preventDefault (PDF can still page-scroll)
    const outsideSpace = new KeyboardEvent('keydown', {
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(outsideSpace);
    });
    expect(outsideSpace.defaultPrevented).toBe(false);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    });

    // Hover canvas -> Space MUST call preventDefault() so left PDF never scrolls!
    act(() => {
      const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
      viewport.dispatchEvent(new EventCtor('pointerover', { bubbles: true }));
    });
    const overSpace = new KeyboardEvent('keydown', {
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(overSpace);
    });
    expect(overSpace.defaultPrevented).toBe(true);

    // Drag starting directly on the Note card <textarea> -> pans canvas via capture phase!
    firePointer(textarea, 'pointerdown', { clientX: 150, clientY: 150 });
    firePointer(window, 'pointermove', { clientX: 230, clientY: 200 });
    firePointer(window, 'pointerup', { clientX: 230, clientY: 200 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    });

    const tab = useTabsStore.getState().tabs[0];
    expect(tab.canvasViewport).toEqual({ x: 120, y: 110, scale: 1 });
    expect(tab.pinnedItems[0].canvasX).toBe(100);
    expect(tab.pinnedItems[0].canvasY).toBe(120);
  });

  it('drags groups from anywhere on [data-group-head], splits side resize handles clear of ports, and keeps cards above edge captions', () => {
    const tabId = createTabWithPins([
      makePin({ id: 'c1', title: 'Card 1', canvasX: 60, canvasY: 80, canvasZ: 2 }),
      makePin({ id: 'c2', title: 'Card 2', canvasX: 380, canvasY: 80, canvasZ: 3 }),
    ]);
    const groupId = useTabsStore.getState().addCanvasGroup(tabId, {
      title: 'Attention',
      x: 36,
      y: 38,
      width: 640,
      height: 260,
    });
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    // Cards are clamped to zIndex >= 8 while .refpin-edge-caption stays at z-index: 4
    const styleEl = container.querySelector<HTMLStyleElement>('#refpin-infinite-canvas-styles')!;
    expect(styleEl.textContent).toContain('z-index: 4;');
    expect(styleEl.textContent).not.toMatch(/\.refpin-canvas-pane\s*\{[^}]*min-width:\s*0/);
    expect(styleEl.textContent).toContain('@container (max-width: 340px)');
    expect(styleEl.textContent).toContain('.refpin-port.r { right: -6px;');
    expect(styleEl.textContent).toContain('.refpin-port.l { left: -6px;');

    const card1 = container.querySelector<HTMLElement>('[data-card-id="c1"]')!;
    expect(Number(card1.style.zIndex)).toBeGreaterThanOrEqual(8);

    // Select card1 -> renders disjoint top & bottom resize segments on both left and right
    firePointer(card1, 'pointerdown', { clientX: 80, clientY: 100 });
    firePointer(window, 'pointerup', { clientX: 80, clientY: 100 });
    expect(container.querySelectorAll('[data-resize-handle="right"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-resize-handle="left"]')).toHaveLength(2);
    expect(container.querySelector('[data-resize-handle="right"][data-resize-segment="top"]')).not.toBeNull();
    expect(container.querySelector('[data-resize-handle="right"][data-resize-segment="bottom"]')).not.toBeNull();

    // Drag the group head container itself (not just [data-group-title]) -> moves group + member cards
    const groupHead = container.querySelector<HTMLElement>(`[data-group-head="${groupId}"]`)!;
    firePointer(groupHead, 'pointerdown', { clientX: 250, clientY: 50 });
    firePointer(window, 'pointermove', { clientX: 310, clientY: 90 });
    firePointer(window, 'pointerup', { clientX: 310, clientY: 90 });
    expect(useTabsStore.getState().tabs[0].canvasGroups![0].x).toBe(96);
    expect(useTabsStore.getState().tabs[0].pinnedItems.find((p) => p.id === 'c1')!.canvasX).toBe(120);
  });

  it('auto-re-fits on termSheetOpen toggle and reserves StickyCornerDock right margin in fitView', () => {
    let observedCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observedCallback = cb;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const worldPin = makePin({ id: 'fig-world', canvasX: 60, canvasY: 80 });
    const stickyPin = makePin({ id: 'fig-sticky', canvasX: 400, canvasY: 80, sticky: true });
    const tabId = createTabWithPins([worldPin]);
    const view = renderIntoDom(<ConnectedCanvas tabId={tabId} />);
    const { container } = view;

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 0, width: 760, height: 600 });

    const fitBtn = container.querySelector<HTMLButtonElement>('[data-hud-fit="true"]')!;
    act(() => fitBtn.click());
    const xWithoutSticky = useTabsStore.getState().tabs[0].canvasViewport!.x;

    // Add a sticky card -> fitView reserves StickyCornerDock right clearance, shifting world card left
    act(() => {
      useTabsStore.getState().pinItem(tabId, stickyPin);
    });
    act(() => fitBtn.click());
    const xWithSticky = useTabsStore.getState().tabs[0].canvasViewport!.x;
    expect(xWithSticky).toBeLessThan(xWithoutSticky);

    // Opening TermInspectorPane shrinks viewport width -> ResizeObserver triggers automatic re-fit
    mockViewportRect(viewport, { left: 0, top: 0, width: 440, height: 600 });
    act(() => {
      useLayoutStore.getState().setTermSheetOpen(true);
    });
    expect(observedCallback).not.toBeNull();
    act(() => {
      observedCallback!([], {} as ResizeObserver);
    });
    const vpAfterTermOpen = useTabsStore.getState().tabs[0].canvasViewport!;
    expect(vpAfterTermOpen.x).not.toBe(xWithSticky);
  });

  it('applies micro-taste polish: empty hint balance, note page dedup, duplicate text omission, Dark matte gating, crop reset styling, cross meta, and GhostFollowCard AA link', () => {
    usePreferencesStore.setState({ theme: 'dark', keepFigureColor: true, autoSyncEnabled: true });

    // 1. Empty hint widened to max-w-[340px] with text-balance
    const emptyTabId = createTabWithPins([]);
    const emptyView = renderIntoDom(<ConnectedCanvas tabId={emptyTabId} />);
    const emptyHint = emptyView.container.querySelector('[data-canvas-empty="true"] p:nth-of-type(2)')!;
    expect(emptyHint.className).toContain('max-w-[340px]');
    expect(emptyHint.className).toContain('text-balance');
    emptyView.unmount();

    // 2. Cards: figure (dark matte #e8e3da), section (dark pdf-image on bg-paper-bg, duplicate subtitle omitted), note (no duplicate p.4)
    const figCard = makePin({
      id: 'fig-dark',
      kind: 'figure',
      title: 'Figure 1',
      subtitle: 'Model architecture',
      cropRect: { x: 0.1, y: 0.2, width: 0.6, height: 0.3 },
      originalCropRect: { x: 0.1, y: 0.2, width: 0.6, height: 0.3 },
    });
    const sectionCard = makePin({
      id: 'sec-322',
      kind: 'section',
      title: '3.2.2 Multi-Head Attention',
      subtitle: '3.2.2 Multi-Head Attention',
      textPreview: '3.2.2 Multi-Head Attention',
      imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
      cropRect: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 },
      originalCropRect: { x: 0.1, y: 0.15, width: 0.8, height: 0.2 },
      canvasX: 400,
      canvasY: 120,
    });
    const noteCard = makePin({
      id: 'note-dedup',
      kind: 'note',
      title: '便签 · p.4',
      imageUrl: undefined,
      pageNumber: 4,
      noteText: 'Check scaling factor',
      canvasX: 700,
      canvasY: 120,
    });

    const sectionAsset: PaperAsset = {
      key: 'sec-54',
      kind: 'section',
      label: '5.4 Regularization',
      caption: '5.4 Regularization',
      pageNumber: 7,
      imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
      cropRect: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 },
    };
    const citations: InlineCitation[] = [
      {
        id: 'cit-sec',
        kind: 'section',
        rawText: 'Section 5.4',
        targetKeys: ['sec-54'],
        pageNumber: 4,
        rect: { x: 0.1, y: 0.1, width: 0.1, height: 0.02 },
        lineY: 0.1,
      },
    ];

    const tabId = createTabWithPins([figCard, sectionCard, noteCard]);
    const { container } = renderIntoDom(
      <ConnectedCanvas
        tabId={tabId}
        currentPage={4}
        citations={citations}
        assetsMap={{ 'sec-54': sectionAsset }}
      />,
    );

    // Figure uses dark matte bg-[#e8e3da]; section uses bg-paper-bg + .pdf-image
    const figBox = container.querySelector('[data-card-id="fig-dark"] [data-figure-matte="true"]')!;
    expect(figBox.className).toContain('bg-[#e8e3da]');
    expect(figBox.querySelector('img')!.className).not.toContain('pdf-image');

    const secBox = container.querySelector('[data-card-id="sec-322"] [data-figure-matte="false"]')!;
    expect(secBox.className).toContain('bg-paper-bg');
    expect(secBox.querySelector('img')!.className).toContain('pdf-image');
    // Duplicate subtitle equal to title is omitted
    expect(container.querySelector('[data-card-subtitle="sec-322"]')).toBeNull();

    // Note card omits redundant right-side p.4 meta badge
    expect(container.querySelector('[data-card-page-meta="note-dedup"]')).toBeNull();

    // GhostFollowCard gates matte backing to figures, omits duplicate caption, and uses text-paper-goldtext on Pin button
    const ghostEl = container.querySelector('[data-ghost-follow="true"]')!;
    expect(ghostEl.querySelector('[data-figure-matte="false"]')).not.toBeNull();
    expect(ghostEl.querySelector('p')).toBeNull();
    expect(ghostEl.querySelector('[data-ghost-pin="true"]')!.className).toContain('text-paper-goldtext');

    // Popover Reset Crop button is neutral when unmodified, amber only when modified
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-more="fig-dark"]')!.click();
    });
    const resetUnmodified = container.querySelector<HTMLButtonElement>('[data-card-menu-crop-reset="true"]')!;
    expect(resetUnmodified.dataset.cropModified).toBe('false');
    expect(resetUnmodified.className).not.toContain('var(--amber-soft)');

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-more="sec-322"]')!.click();
    });
    const resetModified = container.querySelector<HTMLButtonElement>('[data-card-menu-crop-reset="true"]')!;
    expect(resetModified.dataset.cropModified).toBe('true');
    expect(resetModified.className).toContain('var(--amber-soft)');

    // Cross-paper compare card shows both paper name and p.X
    let crossId = '';
    act(() => {
      crossId = useCrossCanvasStore.getState().sendCardToCross({
        card: figCard,
        sourcePaperHash: 'hash-att',
        sourceTabId: tabId,
        sourceFileName: 'Attention Is All You Need.pdf',
      });
      useLayoutStore.getState().setCanvasScope('cross');
    });
    const crossMeta = container.querySelector(`[data-card-cross-meta="${crossId}"]`)!;
    expect(crossMeta.textContent).toContain('Attention Is All You Need');
    expect(crossMeta.textContent).toContain('p.4');

    // PinDock keeps safe min-w-[300px] in split mode
    act(() => {
      useLayoutStore.setState({ workspaceStage: 'split', dockCollapsed: false });
    });
    const dockView = renderIntoDom(
      <PinDock
        tabId={tabId}
        currentPage={4}
        citations={[]}
        assetsMap={{}}
        items={[figCard]}
        className="max-[1199px]:min-w-[280px]"
        onPinAsset={vi.fn()}
        onUnpin={vi.fn()}
        onToggleCollapse={vi.fn()}
        onMove={vi.fn()}
        onJump={vi.fn()}
        onExpandCrop={vi.fn()}
        onResetCrop={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    const dockCanvas = dockView.container.querySelector('[data-infinite-canvas="true"]')!;
    expect(dockCanvas.className).toContain('max-[1199px]:!min-w-[300px]');
  });
});

describe('Wave-2 Hydrogen regressions: fitView ghost measurement, ResizeObserver refit, group rename undo, HUD & Space scroll', () => {
  it('measures live .refpin-ghost-follow height in fitView so top-left card never overlaps GhostFollowCard', () => {
    const figAsset: PaperAsset = {
      key: 'fig-3',
      kind: 'figure',
      label: 'Figure 3',
      caption: 'Residual architecture overview',
      pageNumber: 6,
      cropRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.3 },
    };
    const citations: InlineCitation[] = [
      {
        id: 'cit-1',
        kind: 'figure',
        rawText: 'Fig. 3',
        targetKeys: ['fig-3'],
        pageNumber: 4,
        rect: { x: 0.2, y: 0.3, width: 0.1, height: 0.02 },
        lineY: 0.3,
      },
    ];

    const tabId = createTabWithPins([
      makePin({ id: 'fig-1', canvasX: 37, canvasY: 126 }),
      makePin({ id: 'fig-2', canvasX: 333, canvasY: 126 }),
      makePin({ id: 'fig-4', canvasX: 37, canvasY: 420 }),
      makePin({ id: 'fig-5', canvasX: 333, canvasY: 420 }),
    ]);
    const { container } = renderIntoDom(
      <ConnectedCanvas
        tabId={tabId}
        currentPage={4}
        citations={citations}
        assetsMap={{ 'fig-3': figAsset }}
      />,
    );

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    const ghostEl = container.querySelector<HTMLDivElement>('.refpin-ghost-follow')!;
    mockViewportRect(viewport, { left: 700, top: 40, width: 720, height: 860 });
    mockViewportRect(ghostEl, { left: 720, top: 58, width: 214, height: 192 }); // bottom = 250

    const fitBtn = container.querySelector<HTMLButtonElement>('[data-hud-fit="true"]')!;
    act(() => fitBtn.click());

    const vp = useTabsStore.getState().tabs[0].canvasViewport!;
    const topCardScreenTop = 40 + vp.y + 126 * vp.scale;
    expect(topCardScreenTop).toBeGreaterThanOrEqual(250 + 18);
  });

  it('preserves persisted viewport on initial ResizeObserver mount and auto-refits after 160ms window/splitter resize', () => {
    vi.useFakeTimers();
    let observedCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observedCallback = cb;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const tabId = createTabWithPins([
      makePin({ id: 'n1', canvasX: 40, canvasY: 260 }),
      makePin({ id: 'n2', canvasX: 360, canvasY: 260 }),
    ]);
    // Simulate a persisted/restored viewport from reload
    useTabsStore.getState().setCanvasViewport(tabId, { x: 185, y: 140, scale: 0.88 });

    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);
    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 0, width: 720, height: 860 });

    // Initial ResizeObserver observation on mount must NOT overwrite restored viewport
    act(() => {
      observedCallback!([], {} as ResizeObserver);
      vi.advanceTimersByTime(800);
    });
    expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual({
      x: 185,
      y: 140,
      scale: 0.88,
    });

    // Shrink viewport (e.g. 1440->1100 window resize or splitter drag) -> debounced 160ms refit
    mockViewportRect(viewport, { left: 0, top: 0, width: 460, height: 760 });
    act(() => {
      observedCallback!([], {} as ResizeObserver);
    });
    // Not refitted immediately before debounce expires
    expect(useTabsStore.getState().tabs[0].canvasViewport?.x).toBe(185);
    act(() => {
      vi.advanceTimersByTime(170);
    });
    const refittedVp = useTabsStore.getState().tabs[0].canvasViewport!;
    expect(refittedVp.x).not.toBe(185);
    // Rightmost card (360 + 256 = 616) must fit within 460px viewport width
    expect(refittedVp.x + 616 * refittedVp.scale).toBeLessThanOrEqual(460);

    // Resize while user is actively panning skips refit
    const beforePanResize = { ...useTabsStore.getState().tabs[0].canvasViewport! };
    viewport.dataset.panning = 'true';
    mockViewportRect(viewport, { left: 0, top: 0, width: 640, height: 760 });
    act(() => {
      observedCallback!([], {} as ResizeObserver);
      vi.advanceTimersByTime(200);
    });
    expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual(beforePanResize);
    delete viewport.dataset.panning;
  });

  it('pushes undo snapshot on group rename so Ctrl+Z cleanly reverts ungroup -> rename -> move', () => {
    const tabId = createTabWithPins([
      makePin({ id: 'c1', title: 'Card 1', canvasX: 60, canvasY: 260 }),
      makePin({ id: 'c2', title: 'Card 2', canvasX: 360, canvasY: 260 }),
    ]);
    const groupId = useTabsStore.getState().addCanvasGroup(tabId, {
      title: '新分组',
      x: 36,
      y: 220,
      width: 620,
      height: 260,
    });
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    // 1. Move group (+40, +20)
    const groupHead = container.querySelector<HTMLElement>(`[data-group-head="${groupId}"]`)!;
    firePointer(groupHead, 'pointerdown', { clientX: 100, clientY: 230 });
    firePointer(window, 'pointermove', { clientX: 140, clientY: 250 });
    firePointer(window, 'pointerup', { clientX: 140, clientY: 250 });
    expect(useTabsStore.getState().tabs[0].canvasGroups![0]).toMatchObject({
      x: 76,
      y: 240,
      title: '新分组',
    });

    // 2. Rename group -> "Attention Block"
    const groupTitle = container.querySelector<HTMLElement>(`[data-group-title="${groupId}"]`)!;
    act(() => {
      groupTitle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    const groupInput = container.querySelector<HTMLInputElement>(
      `[data-group-rename-input="${groupId}"]`,
    )!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(groupInput, 'Attention Block');
      groupInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      groupInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasGroups![0].title).toBe('Attention Block');

    // 3. Ungroup
    const ungroupBtn = container.querySelector<HTMLButtonElement>(`[data-group-ungroup="${groupId}"]`)!;
    act(() => ungroupBtn.click());
    expect(useTabsStore.getState().tabs[0].canvasGroups).toHaveLength(0);

    // Ctrl+Z #1 -> undoes ungroup, keeping renamed title "Attention Block" and moved coords
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasGroups![0]).toMatchObject({
      title: 'Attention Block',
      x: 76,
      y: 240,
    });

    // Ctrl+Z #2 -> undoes rename ONLY, keeping moved coords
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasGroups![0]).toMatchObject({
      title: '新分组',
      x: 76,
      y: 240,
    });

    // Ctrl+Z #3 -> undoes move
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    });
    expect(useTabsStore.getState().tabs[0].canvasGroups![0]).toMatchObject({
      title: '新分组',
      x: 36,
      y: 220,
    });
  });

  it('keeps Cross-Paper HUD return button neutral, hides Follow page in cross scope, preserves separator, and gates Space preventDefault on hover/full stage', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-1', canvasX: 60, canvasY: 260 })]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    // Paper scope: Follow page button visible, persistent separator present
    expect(container.querySelector('[data-hud-follow="true"]')).not.toBeNull();
    expect(container.querySelector('[data-hud-sep-keep="true"]')).not.toBeNull();
    const scopeBtn = container.querySelector<HTMLButtonElement>('[data-hud-scope="true"]')!;
    expect(scopeBtn.getAttribute('aria-pressed')).toBeNull();

    // Switch to Cross-Paper scope: return button stays neutral (no aria-pressed="true"), Follow page hidden
    act(() => scopeBtn.click());
    expect(useLayoutStore.getState().canvasScope).toBe('cross');
    expect(scopeBtn.getAttribute('aria-pressed')).toBeNull();
    expect(container.querySelector('[data-hud-follow="true"]')).toBeNull();
    expect(container.querySelector('[data-hud-sep-keep="true"]')).not.toBeNull();

    // Switch back to paper scope and verify Space preventDefault gating when pointer leaves canvas
    act(() => scopeBtn.click());
    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    const jumpBtn = container.querySelector<HTMLButtonElement>('[data-card-jump="fig-1"]')!;
    act(() => {
      const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
      viewport.dispatchEvent(new EventCtor('pointerover', { bubbles: true }));
      jumpBtn.focus();
      viewport.dispatchEvent(new EventCtor('pointerout', { bubbles: true }));
    });

    // Pointer left canvas in split view even though activeElement is inside canvas -> Space must NOT preventDefault
    const spaceAfterLeave = new KeyboardEvent('keydown', {
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      jumpBtn.dispatchEvent(spaceAfterLeave);
    });
    expect(spaceAfterLeave.defaultPrevented).toBe(false);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    });

    // In Full Canvas stage (when no interactive button is focused) -> Space DOES preventDefault
    act(() => {
      jumpBtn.blur();
      useLayoutStore.getState().setWorkspaceStage('full');
    });
    const spaceInFull = new KeyboardEvent('keydown', {
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(spaceInFull);
    });
    expect(spaceInFull.defaultPrevented).toBe(true);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
    });
  });

  it('measures card DOM offsetHeight when sending tall figure to Cross-Paper Compare board', () => {
    const tabId = createTabWithPins([
      makePin({ id: 'fig-tall', title: 'Figure 1', canvasX: 60, canvasY: 260 }),
      makePin({ id: 'fig-next', title: 'Figure 2', canvasX: 360, canvasY: 260 }),
    ]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const tallCardEl = container.querySelector<HTMLElement>('[data-card-id="fig-tall"]')!;
    Object.defineProperty(tallCardEl, 'offsetHeight', { configurable: true, value: 350 });

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-more="fig-tall"]')!.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-menu-cross="true"]')!.click();
    });

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-more="fig-next"]')!.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-menu-cross="true"]')!.click();
    });

    const crossCards = useCrossCanvasStore.getState().cards;
    expect(crossCards).toHaveLength(2);
    expect(crossCards[0].canvasHeight).toBe(350);
    expect(crossCards[1].canvasY).toBe(crossCards[0].canvasY! + 350 + 28);
  });
});

describe('Wave-3 Hydrogen regressions: reload viewport guard, 0.25 fitView floor, lightbox kind & card height push-down', () => {
  it('never clobbers restored viewport during post-reload layout settle or <=24px jitter, yet refits on genuine >24px shifts', () => {
    vi.useFakeTimers();
    let viewportRoCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        viewportRoCallback = cb;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const tabId = createTabWithPins([
      makePin({ id: 'c1', canvasX: 80, canvasY: 90 }),
      makePin({ id: 'c2', canvasX: 640, canvasY: 320 }),
    ]);
    // Simulate persisted zoom/pan restored from reload
    useTabsStore.getState().setCanvasViewport(tabId, { x: 118.1, y: -110.7, scale: 1.17 });

    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);
    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;

    // 1. During 750ms mount grace (e.g. PaperWorkspace 260ms pane width transition 310 -> 743 -> 747),
    // restored viewport must NOT be clobbered!
    mockViewportRect(viewport, { left: 0, top: 0, width: 310, height: 860 });
    act(() => {
      viewportRoCallback!([], {} as ResizeObserver);
      vi.advanceTimersByTime(250);
    });
    mockViewportRect(viewport, { left: 0, top: 0, width: 743, height: 860 });
    act(() => {
      viewportRoCallback!([], {} as ResizeObserver);
      vi.advanceTimersByTime(160);
    });
    mockViewportRect(viewport, { left: 0, top: 0, width: 747, height: 860 });
    act(() => {
      viewportRoCallback!([], {} as ResizeObserver);
      vi.advanceTimersByTime(500);
    });
    expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual({
      x: 118.1,
      y: -110.7,
      scale: 1.17,
    });

    // 2. After grace window, small <=24px scrollbar/border settle (747 -> 763, +16px) still preserves viewport
    mockViewportRect(viewport, { left: 0, top: 0, width: 763, height: 860 });
    act(() => {
      viewportRoCallback!([], {} as ResizeObserver);
      vi.advanceTimersByTime(250);
    });
    expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual({
      x: 118.1,
      y: -110.7,
      scale: 1.17,
    });

    // 3. Genuine >24px layout shift after mount (e.g. splitter narrowed 763 -> 440) refits cleanly
    mockViewportRect(viewport, { left: 0, top: 0, width: 440, height: 860 });
    act(() => {
      viewportRoCallback!([], {} as ResizeObserver);
      vi.advanceTimersByTime(180);
    });
    const refitted = useTabsStore.getState().tabs[0].canvasViewport!;
    expect(refitted.scale).not.toBe(1.17);
    expect(refitted.x + (640 + 256) * refitted.scale).toBeLessThanOrEqual(440);
  });

  it('allows fitView to scale down to 0.25 on narrow Split+Terms spreads without clipping and preserves --inv-scale clamp', () => {
    const tabId = createTabWithPins([
      makePin({ id: 'c1', canvasX: 40, canvasY: 120 }),
      makePin({ id: 'c2', canvasX: 340, canvasY: 120 }),
      makePin({ id: 'c3', canvasX: 640, canvasY: 120 }),
      makePin({ id: 'n1', kind: 'note', title: 'Note', imageUrl: undefined, canvasX: 840, canvasY: 120, canvasWidth: 236 }),
    ]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    const world = container.querySelector<HTMLDivElement>('[data-canvas-world="true"]')!;
    const zoomTxt = container.querySelector<HTMLSpanElement>('[data-hud-zoom-text="true"]')!;
    // Narrow 324px Split+Terms pane width against 1036px card span (40..1076)
    mockViewportRect(viewport, { left: 0, top: 0, width: 324, height: 760 });

    const fitBtn = container.querySelector<HTMLButtonElement>('[data-hud-fit="true"]')!;
    act(() => fitBtn.click());

    const vp = useTabsStore.getState().tabs[0].canvasViewport!;
    // Scale drops below old 0.45 floor (and below 0.42 interactive floor) without being clamped back up!
    expect(vp.scale).toBeGreaterThanOrEqual(0.25);
    expect(vp.scale).toBeLessThan(0.35);
    // Rightmost edge of note card (840 + 236 = 1076) fits strictly inside 324px pane
    expect(vp.x + 1076 * vp.scale).toBeLessThanOrEqual(324);
    expect(vp.x + 40 * vp.scale).toBeGreaterThanOrEqual(0);
    // --inv-scale stays safely clamped at MAX_INV_SCALE (2.350)
    expect(world.style.getPropertyValue('--inv-scale')).toBe('2.350');
    expect(zoomTxt.textContent).toBe(`${Math.round(vp.scale * 100)}%`);
  });

  it('forwards true item.kind into setLightboxItem on renamed world and sticky cards', () => {
    const renamedTable = makePin({
      id: 'table:1',
      kind: 'table',
      title: 'Figure comparison',
      canvasX: 60,
      canvasY: 120,
    });
    const renamedFigure = makePin({
      id: 'figure:1',
      kind: 'figure',
      title: 'Transformer Architecture',
      canvasX: 380,
      canvasY: 120,
    });
    const stickyRenamedTable = makePin({
      id: 'table:2',
      kind: 'table',
      title: 'Figure summary',
      sticky: true,
    });
    const tabId = createTabWithPins([renamedTable, renamedFigure, stickyRenamedTable]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);

    // 1. Renamed Table ("Figure comparison") -> kind MUST remain 'table'
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-lightbox="table:1"]')!.click();
    });
    expect(useOverlayStore.getState().lightboxItem).toMatchObject({
      title: 'Figure comparison',
      kind: 'table',
    });

    // 2. Renamed Figure ("Transformer Architecture") -> kind MUST remain 'figure'
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-card-lightbox="figure:1"]')!.click();
    });
    expect(useOverlayStore.getState().lightboxItem).toMatchObject({
      title: 'Transformer Architecture',
      kind: 'figure',
    });

    // 3. Sticky renamed Table ("Figure summary") -> kind MUST remain 'table'
    const stickyImg = container.querySelector<HTMLImageElement>('[data-sticky-card-id="table:2"] img')!;
    act(() => {
      stickyImg.click();
    });
    expect(useOverlayStore.getState().lightboxItem).toMatchObject({
      title: 'Figure summary',
      kind: 'table',
    });
  });

  it('measures rendered single-paper card height via ResizeObserver and pushes down overlapping auto-placed lower cards', () => {
    const roCallbacks: ResizeObserverCallback[] = [];
    class MultiMockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(cb);
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', MultiMockResizeObserver);

    const tabId = createTabWithPins([]);
    const store = useTabsStore.getState();
    // Auto-place 3 cards without cropRect so card #1 initially gets conservative estimate
    store.pinItem(tabId, {
      id: 'fig-a',
      kind: 'table',
      title: 'Tall Table',
      pageNumber: 3,
      imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });
    store.pinItem(tabId, {
      id: 'fig-b',
      kind: 'table',
      title: 'Right Table',
      pageNumber: 4,
      imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });
    store.pinItem(tabId, {
      id: 'tab-below',
      kind: 'table',
      title: 'Below Tall Table',
      pageNumber: 6,
      imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });

    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);
    const figAEl = container.querySelector<HTMLElement>('[data-card-id="fig-a"]')!;
    const figABefore = useTabsStore.getState().tabs[0].pinnedItems.find((p) => p.id === 'fig-a')!;
    const tabBelowBefore = useTabsStore.getState().tabs[0].pinnedItems.find((p) => p.id === 'tab-below')!;
    expect(tabBelowBefore.canvasX).toBe(figABefore.canvasX);

    // Simulate Tall Table image finishing decode and expanding DOM offsetHeight to 390px
    Object.defineProperty(figAEl, 'offsetHeight', { configurable: true, value: 390 });
    act(() => {
      // First ResizeObserver instance is the shared card-height observer
      roCallbacks[0](
        [{ target: figAEl, contentRect: { height: 390 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });

    const tabBelowAfter = useTabsStore.getState().tabs[0].pinnedItems.find((p) => p.id === 'tab-below')!;
    expect(tabBelowAfter.canvasY).toBeGreaterThanOrEqual(figABefore.canvasY! + 390 + 28);
  });
});

describe('Wave-4 Hydrogen regressions: PinDock min-w, hover tools centering, edge caption z, empty-note undo, and 5th-card auto-fit', () => {
  it('uses min-w-[310px] on PinDock canvas host to prevent right-edge clipping at 1200-1270px Split+Terms', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-1' })]);
    const items = useTabsStore.getState().tabs[0].pinnedItems;
    const { container } = renderIntoDom(
      <PinDock
        tabId={tabId}
        currentPage={4}
        citations={[]}
        assetsMap={{}}
        items={items}
        onPinAsset={vi.fn()}
        onUnpin={vi.fn()}
        onToggleCollapse={vi.fn()}
        onMove={vi.fn()}
        onJump={vi.fn()}
        onExpandCrop={vi.fn()}
        onResetCrop={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    const canvasPane = container.querySelector<HTMLElement>('[data-infinite-canvas="true"]')!;
    expect(canvasPane.className).toContain('min-w-[310px]');
    expect(canvasPane.className).not.toContain('min-w-[340px]');
  });

  it('centers .refpin-card-hover-tools horizontally and lifts .refpin-edge-caption z-index only on hover/selected', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-1' })]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);
    const styleTag = container.querySelector('#refpin-infinite-canvas-styles')!;
    const css = styleTag.textContent ?? '';

    expect(css).toContain('.refpin-card-hover-tools {');
    expect(css).toContain('left: 50%;');
    expect(css).toContain('right: auto;');
    expect(css).toContain('transform-origin: center bottom;');
    expect(css).toContain('transform: translateX(-50%) scale(var(--inv-scale, 1));');

    // Resting edge caption stays strictly below cards (z-index: 4), lifts to 24 on hover/selected
    expect(css).toMatch(/\.refpin-edge-caption\s*\{[^}]*z-index:\s*4;/);
    expect(css).toMatch(
      /\.refpin-edge-caption:hover,[\s\S]*?\.refpin-edge-caption\.selected,[\s\S]*?\.refpin-edge-caption\[data-selected='true'\]\s*\{[^}]*z-index:\s*24;/,
    );
  });

  it('leaves 0 phantom undo entries after 4 auto-reclaimed empty notes while preserving real note undo', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-1', canvasX: 40, canvasY: 80 })]);
    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} currentPage={4} />);
    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 0, width: 900, height: 700 });

    // Seed one real prior undo entry so we can verify blank notes never bury it
    useTabsStore.getState().pushCanvasUndo(tabId, 'Prior action');
    expect(useTabsStore.getState().canvasUndoStacks[tabId]).toHaveLength(1);

    // 4 rapid blank dblclick + blur auto-reclaims
    for (let i = 0; i < 4; i++) {
      act(() => {
        viewport.dispatchEvent(
          new MouseEvent('dblclick', { bubbles: true, clientX: 420 + i * 20, clientY: 240 }),
        );
      });
      const note = useTabsStore.getState().tabs[0].pinnedItems.find((p) => p.kind === 'note');
      expect(note).toBeTruthy();
      const textarea = container.querySelector<HTMLTextAreaElement>(
        `[data-note-textarea="${note!.id}"]`,
      )!;
      act(() => {
        textarea.focus();
        textarea.blur();
      });
      expect(useTabsStore.getState().tabs[0].pinnedItems).toHaveLength(1);
    }

    // 0 phantom "New note" undo entries left behind
    const stackAfterBlank = useTabsStore.getState().canvasUndoStacks[tabId] ?? [];
    expect(stackAfterBlank).toHaveLength(1);
    expect(stackAfterBlank[0].label).toBe('Prior action');

    // A non-empty note MUST still push and retain its undo entry
    act(() => {
      viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 500, clientY: 260 }));
    });
    const realNote = useTabsStore.getState().tabs[0].pinnedItems.find((p) => p.kind === 'note')!;
    act(() => {
      useTabsStore.getState().updatePinCanvas(tabId, realNote.id, { noteText: 'Key insight' });
    });
    const realTextarea = container.querySelector<HTMLTextAreaElement>(
      `[data-note-textarea="${realNote.id}"]`,
    )!;
    act(() => {
      realTextarea.focus();
      realTextarea.blur();
    });
    expect(useTabsStore.getState().tabs[0].pinnedItems).toHaveLength(2);
    expect(useTabsStore.getState().canvasUndoStacks[tabId]).toHaveLength(2);
  });

  it('auto-fits when a newly appended 5th card overflows below viewport HUD while respecting the 750ms reload guard', () => {
    vi.useFakeTimers();

    // 1. Mount with 4 cards and default 92% viewport (x:48, y:80)
    const tabId = createTabWithPins([
      makePin({ id: 'fig-1', canvasX: 37, canvasY: 257 }),
      makePin({ id: 'fig-2', canvasX: 333, canvasY: 257 }),
      makePin({ id: 'tab-1', canvasX: 333, canvasY: 485 }),
      makePin({ id: 'eq-1', kind: 'equation', canvasX: 37, canvasY: 565 }),
    ]);
    useTabsStore.getState().setCanvasViewport(tabId, { x: 48, y: 80, scale: 0.92 });

    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);
    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 700, top: 40, width: 740, height: 860 });

    // Advance past 750ms reload grace window
    act(() => {
      vi.advanceTimersByTime(850);
    });
    expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual({ x: 48, y: 80, scale: 0.92 });

    // Append 5th card (`Table 2`) extending below safe viewport bottom (80 + (691 + 185)*0.92 = 885.9 > 860 - 64)
    act(() => {
      useTabsStore.getState().pinItem(tabId, {
        id: 'tab-2',
        kind: 'table',
        title: 'Table 2',
        pageNumber: 8,
        canvasX: 333,
        canvasY: 691,
      });
    });

    const fitted = useTabsStore.getState().tabs[0].canvasViewport!;
    expect(fitted).not.toEqual({ x: 48, y: 80, scale: 0.92 });
    // Table 2 bottom now sits cleanly above the HUD (<= 860 - 64 = 796)
    expect(fitted.y + (691 + 185) * fitted.scale).toBeLessThanOrEqual(860 - 64);

    vi.useRealTimers();
  });

  it('never disturbs restored viewport during 750ms reload hydration when pins populate after mount', () => {
    vi.useFakeTimers();

    const tabId = createTabWithPins([]);
    const restoredVp = { x: 303.5, y: -83.1, scale: 1.254 };
    useTabsStore.getState().setCanvasViewport(tabId, restoredVp);

    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);
    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;
    mockViewportRect(viewport, { left: 0, top: 40, width: 1440, height: 860 });

    // Simulate reload hydration populating 2 restoring pins within 750ms grace window
    act(() => {
      vi.advanceTimersByTime(150);
      useTabsStore.getState().restorePinnedItems(tabId, [
        makePin({ id: 'r1', canvasX: 37, canvasY: 257, previewStatus: 'restoring' }),
        makePin({ id: 'r2', canvasX: 333, canvasY: 691, previewStatus: 'restoring' }),
      ]);
      vi.advanceTimersByTime(1200);
    });

    expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual(restoredVp);
    vi.useRealTimers();
  });
});

describe('Wave-5 Hydrogen regressions: Space interactive-element guard and narrow StickyCornerDock vs GhostFollowCard offset', () => {
  it('never calls preventDefault or arms Space-pan when Space is pressed on focused buttons/tabs in Full Canvas or Split while hovering canvas', () => {
    const tabId = createTabWithPins([makePin({ id: 'fig-1', canvasX: 100, canvasY: 120 })]);
    useLayoutStore.setState({ workspaceStage: 'full' });

    const { container } = renderIntoDom(<ConnectedCanvas tabId={tabId} />);
    const viewport = container.querySelector<HTMLDivElement>('[data-canvas-viewport="true"]')!;

    // Create external TabBar/TopBar interactive controls outside canvas
    const stageBtn = document.createElement('button');
    stageBtn.type = 'button';
    stageBtn.setAttribute('data-workspace-stage', 'split');
    stageBtn.textContent = 'Split';
    document.body.appendChild(stageBtn);

    const roleTab = document.createElement('div');
    roleTab.setAttribute('role', 'tab');
    roleTab.tabIndex = 0;
    document.body.appendChild(roleTab);

    try {
      // 1. Full Canvas: Tab onto button[data-workspace-stage="split"] -> Space must NOT be prevented
      stageBtn.focus();
      const fullBtnEv = new KeyboardEvent('keydown', {
        code: 'Space',
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        stageBtn.dispatchEvent(fullBtnEv);
      });
      expect(fullBtnEv.defaultPrevented).toBe(false);
      expect(viewport.dataset.spacePan).toBeUndefined();

      // 2. Full Canvas: focused [role="tab"] -> Space must NOT be prevented
      roleTab.focus();
      const tabEv = new KeyboardEvent('keydown', {
        code: 'Space',
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        roleTab.dispatchEvent(tabEv);
      });
      expect(tabEv.defaultPrevented).toBe(false);
      expect(viewport.dataset.spacePan).toBeUndefined();

      // 3. Split stage with pointer actively hovering [data-canvas-viewport="true"]:
      //    Space on focused TopBar button must NOT be prevented
      act(() => {
        useLayoutStore.setState({ workspaceStage: 'split' });
      });
      const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
      act(() => {
        viewport.dispatchEvent(new EventCtor('pointerover', { bubbles: true }));
      });
      stageBtn.focus();
      const splitHoverEv = new KeyboardEvent('keydown', {
        code: 'Space',
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        stageBtn.dispatchEvent(splitHoverEv);
      });
      expect(splitHoverEv.defaultPrevented).toBe(false);
      expect(viewport.dataset.spacePan).toBeUndefined();

      // 4. After blurring interactive control, Space+Drag over canvas still prevents default & pans
      stageBtn.blur();
      const canvasSpaceEv = new KeyboardEvent('keydown', {
        code: 'Space',
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        window.dispatchEvent(canvasSpaceEv);
      });
      expect(canvasSpaceEv.defaultPrevented).toBe(true);
      expect(viewport.dataset.spacePan).toBe('true');

      const card = container.querySelector<HTMLElement>('[data-card-id="fig-1"]')!;
      firePointer(card, 'pointerdown', { clientX: 150, clientY: 150 });
      firePointer(window, 'pointermove', { clientX: 200, clientY: 185 });
      firePointer(window, 'pointerup', { clientX: 200, clientY: 185 });
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
      });
      expect(useTabsStore.getState().tabs[0].canvasViewport).toEqual({ x: 90, y: 95, scale: 1 });
      expect(viewport.dataset.spacePan).toBeUndefined();
    } finally {
      stageBtn.remove();
      roleTab.remove();
    }
  });

  it('exposes data-has-ghost-follow and narrow @container StickyCornerDock offset rule so Sticky never overlaps GhostFollowCard', () => {
    const figAsset: PaperAsset = {
      key: 'tab-3',
      kind: 'table',
      label: 'Table 3',
      caption: 'Ablation study results on page 6',
      pageNumber: 6,
      cropRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.3 },
    };
    const citations: InlineCitation[] = [
      {
        id: 'cit-tab-3',
        kind: 'table',
        rawText: 'Table 3',
        targetKeys: ['tab-3'],
        pageNumber: 8,
        rect: { x: 0.2, y: 0.3, width: 0.1, height: 0.02 },
        lineY: 0.3,
      },
    ];

    const tabId = createTabWithPins([
      makePin({ id: 'tab-2', kind: 'table', title: 'Table 2', sticky: true, pageNumber: 8 }),
    ]);
    const { container } = renderIntoDom(
      <ConnectedCanvas
        tabId={tabId}
        currentPage={8}
        citations={citations}
        assetsMap={{ 'tab-3': figAsset }}
      />,
    );

    const pane = container.querySelector<HTMLElement>('[data-infinite-canvas="true"]')!;
    const styleCss = container.querySelector('#refpin-infinite-canvas-styles')?.textContent ?? '';

    // GhostFollowCard is visible -> data-has-ghost-follow="true" and narrow @container offset rule exists
    expect(container.querySelector('[data-ghost-follow="true"]')).not.toBeNull();
    expect(container.querySelector('[data-sticky-corner="true"]')).not.toBeNull();
    expect(pane.getAttribute('data-has-ghost-follow')).toBe('true');
    expect(styleCss).toContain('@container (max-width: 480px)');
    expect(styleCss).toContain(
      ".refpin-canvas-pane[data-has-ghost-follow='true'] .refpin-sticky-corner",
    );
    expect(styleCss).toContain('top: calc(var(--ghost-follow-bottom, 224px) + 12px);');

    // Dismiss GhostFollowCard -> data-has-ghost-follow flips to "false" so Sticky returns to top: 18px
    const dismissBtn = container.querySelector<HTMLButtonElement>('[data-ghost-dismiss="true"]')!;
    act(() => {
      dismissBtn.click();
    });
    expect(pane.getAttribute('data-has-ghost-follow')).toBe('false');
  });
});
