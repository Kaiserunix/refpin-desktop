import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaperAsset, PinnedItem } from '../../types/paper';
import { setLocale } from '../../i18n/core';
import { desktopAdapter } from '../../platform/desktopAdapter';
import {
  CROSS_CANVAS_STORAGE_KEY,
  CROSS_CARD_VERTICAL_GAP,
  CROSS_COLUMN_STRIDE_X,
  CROSS_DEFAULT_CARD_FALLBACK_HEIGHT,
  CROSS_TALL_CARD_FALLBACK_HEIGHT,
  DEFAULT_CROSS_VIEWPORT,
  useCrossCanvasStore,
  hydrateCrossCanvas,
} from '../crossCanvasStore';
import { useLayoutStore } from '../layoutStore';
import {
  CANVAS_CARD_VERTICAL_GAP,
  CANVAS_SLOT_GHOST_CLEAR_Y,
  CANVAS_SLOT_MIN_DX,
  CANVAS_SLOT_MIN_DY,
  CANVAS_SLOT_MIN_Y,
  clampCanvasScale,
  DEFAULT_CANVAS_CARD_WIDTH,
  DEFAULT_CANVAS_VIEWPORT,
  findNextCanvasSlot,
  flushPendingCanvasStateSaves,
  getEstimatedCardHeight,
  loadSavedSessionTabs,
  MAX_CANVAS_UNDO_STEPS,
  MIN_CANVAS_CARD_Z,
  useTabsStore,
} from '../tabsStore';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeAsset(key: string, pageNumber = 4): PaperAsset {
  return {
    key,
    kind: 'figure',
    label: `Figure ${key}`,
    caption: `Caption for ${key}`,
    pageNumber,
    cropRect: { x: 0.1, y: 0.1, width: 0.8, height: 0.3 },
  };
}

let memoryStorage: Storage;

beforeEach(() => {
  memoryStorage = createMemoryStorage();
  vi.stubGlobal('window', { localStorage: memoryStorage });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('layoutStore v3 stage & legacy dock synchronization', () => {
  beforeEach(() => {
    useLayoutStore.setState({
      drawerOpen: false,
      drawerSection: 'assets',
      dockCollapsed: false,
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
  });

  it('synchronizes dockCollapsed and workspaceStage bidirectionally', () => {
    const store = useLayoutStore.getState();

    store.setDockCollapsed(true);
    expect(useLayoutStore.getState().dockCollapsed).toBe(true);
    expect(useLayoutStore.getState().workspaceStage).toBe('pure');

    store.setDockCollapsed(false);
    expect(useLayoutStore.getState().dockCollapsed).toBe(false);
    expect(useLayoutStore.getState().workspaceStage).toBe('split');

    store.setWorkspaceStage('full');
    expect(useLayoutStore.getState().workspaceStage).toBe('full');
    expect(useLayoutStore.getState().dockCollapsed).toBe(false);

    // Calling setDockCollapsed(false) while already in full keeps full stage
    store.setDockCollapsed(false);
    expect(useLayoutStore.getState().workspaceStage).toBe('full');

    store.setWorkspaceStage('pure');
    expect(useLayoutStore.getState().dockCollapsed).toBe(true);
  });

  it('opens termSheetOpen and rightSidebarTab on openTermSidebar, and persists canvasHintsLearned', () => {
    const store = useLayoutStore.getState();

    store.openTermSidebar();
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);
    expect(useLayoutStore.getState().rightSidebarTab).toBe('terms');
    expect(useLayoutStore.getState().dockCollapsed).toBe(false);

    store.openPinSidebar();
    expect(useLayoutStore.getState().rightSidebarTab).toBe('pins');
    expect(useLayoutStore.getState().workspaceStage).toBe('split');

    store.setCanvasScope('cross');
    store.setFollowCamera(true);
    store.setReturnToCompare(true);
    store.markCanvasHintsLearned();

    const state = useLayoutStore.getState();
    expect(state.canvasScope).toBe('cross');
    expect(state.followCamera).toBe(true);
    expect(state.returnToCompare).toBe(true);
    expect(state.canvasHintsLearned).toBe(true);

    const persisted = JSON.parse(memoryStorage.getItem('refpin.desktop.layout.v1') ?? '{}');
    expect(persisted.canvasHintsLearned).toBe(true);
  });
});

describe('tabsStore infinite canvas mutations & 30-step per-tab undo', () => {
  beforeEach(() => {
    setLocale('en');
    useTabsStore.setState({ tabs: [], activeTabId: null, canvasUndoStacks: {} });
  });

  it('auto-assigns non-overlapping spiral coordinates when pinning multiple assets', () => {
    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'attention.pdf', persist: false });

    for (let i = 1; i <= 6; i++) {
      expect(store.pinAsset(tabId, makeAsset(`figure:${i}`, i))).toBe(true);
    }

    // Duplicate assetKey is rejected
    expect(store.pinAsset(tabId, makeAsset('figure:1', 1))).toBe(false);

    const tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.pinnedItems).toHaveLength(6);

    // Every pair of auto-placed cards must satisfy >= 284x240 clearance, y >= 56, and z >= 8
    for (let i = 0; i < tab.pinnedItems.length; i++) {
      const a = tab.pinnedItems[i];
      expect(typeof a.canvasX).toBe('number');
      expect(typeof a.canvasY).toBe('number');
      expect(a.canvasY!).toBeGreaterThanOrEqual(CANVAS_SLOT_MIN_Y);
      expect(a.canvasZ!).toBeGreaterThanOrEqual(MIN_CANVAS_CARD_Z);
      expect(a.assetKey).toBe(a.id);
      for (let j = i + 1; j < tab.pinnedItems.length; j++) {
        const b = tab.pinnedItems[j];
        const overlaps =
          Math.abs((a.canvasX ?? 0) - (b.canvasX ?? 0)) < CANVAS_SLOT_MIN_DX &&
          Math.abs((a.canvasY ?? 0) - (b.canvasY ?? 0)) < CANVAS_SLOT_MIN_DY;
        expect(overlaps, `Pins ${a.id} and ${b.id} should not overlap`).toBe(false);
      }
    }

    // Even when viewport is panned far downward, findNextCanvasSlot clamps y >= 56
    const clampedSlot = findNextCanvasSlot([], { x: 40, y: 420, scale: 1 });
    expect(clampedSlot.y).toBeGreaterThanOrEqual(CANVAS_SLOT_MIN_Y);
  });

  it('bails out on no-op viewport updates without notifying subscribers', () => {
    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'stable.pdf', persist: false });
    const listener = vi.fn();
    const unsub = useTabsStore.subscribe(listener);

    store.setCanvasViewport(tabId, { ...DEFAULT_CANVAS_VIEWPORT });
    expect(listener).not.toHaveBeenCalled();

    store.setCanvasViewport(tabId, { x: 100, y: 120, scale: 1 });
    expect(listener).toHaveBeenCalledTimes(1);

    store.setCanvasViewport(tabId, { x: 100, y: 120, scale: 1 });
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
  });

  it('manages canvas stage, viewport clamping, pin patches, notes, edges, and orphan edge pruning', () => {
    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'paper.pdf', persist: false });

    store.setTabCanvasStage(tabId, 'split');
    store.setCanvasViewport(tabId, { x: 120, y: -40, scale: 9.5 });

    let tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.canvasStage).toBe('split');
    expect(tab.canvasRevealed).toBe(true);
    expect(tab.canvasViewport).toEqual({ x: 120, y: -40, scale: 2.4 });

    store.pinAsset(tabId, makeAsset('figure:2', 4));
    const noteId = store.addCanvasNote(tabId, {
      x: 420,
      y: 200,
      pageNumber: 4,
      noteText: 'Why divide by sqrt(d_k)?',
    });
    expect(noteId).toBeTruthy();

    store.updatePinCanvas(tabId, noteId, {
      title: 'Scaling intuition',
      canvasX: 460,
      canvasY: 220,
      sticky: true,
    });

    const edgeId = store.addCanvasEdge(tabId, {
      fromId: 'figure:2',
      fromPort: 'r',
      toId: noteId,
      toPort: 'l',
      label: 'derives',
    });
    expect(edgeId).toBeTruthy();

    // Self-loop is ignored
    expect(
      store.addCanvasEdge(tabId, {
        fromId: noteId,
        fromPort: 'r',
        toId: noteId,
        toPort: 'l',
      }),
    ).toBe('');

    store.updateCanvasEdge(tabId, edgeId, 'explains');
    tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.canvasEdges).toHaveLength(1);
    expect(tab.canvasEdges?.[0].label).toBe('explains');

    // Unpinning a card automatically prunes edges referencing it
    store.unpinItem(tabId, 'figure:2');
    tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.pinnedItems.map((p) => p.id)).toEqual([noteId]);
    expect(tab.canvasEdges).toEqual([]);
  });

  it('moves groups with non-sticky member cards and ungroups without deleting cards', () => {
    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'group.pdf', persist: false });

    store.pinItem(tabId, {
      id: 'card-a',
      kind: 'figure',
      title: 'Card A',
      pageNumber: 2,
      canvasX: 100,
      canvasY: 100,
    });
    store.pinItem(tabId, {
      id: 'card-sticky',
      kind: 'equation',
      title: 'Sticky Eq',
      pageNumber: 2,
      canvasX: 140,
      canvasY: 140,
      sticky: true,
    });

    const groupId = store.addCanvasGroup(tabId, {
      title: 'Attention Block',
      x: 80,
      y: 60,
      width: 400,
      height: 300,
    });
    store.updatePinCanvas(tabId, 'card-a', { groupId });

    store.moveGroupWithCards(tabId, groupId, 50, -25, ['card-a', 'card-sticky']);
    let tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.canvasGroups?.[0]).toMatchObject({ x: 130, y: 35 });
    expect(tab.pinnedItems.find((p) => p.id === 'card-a')).toMatchObject({
      canvasX: 150,
      canvasY: 75,
    });
    // Sticky cards are not shifted when dragging a group
    expect(tab.pinnedItems.find((p) => p.id === 'card-sticky')).toMatchObject({
      canvasX: 140,
      canvasY: 140,
    });

    store.updateCanvasGroup(tabId, groupId, { title: 'Renamed Group' });
    expect(useTabsStore.getState().tabs[0].canvasGroups?.[0].title).toBe('Renamed Group');

    store.ungroupCanvasGroup(tabId, groupId);
    tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.canvasGroups).toEqual([]);
    expect(tab.pinnedItems).toHaveLength(2);
    expect(tab.pinnedItems.find((p) => p.id === 'card-a')?.groupId).toBeUndefined();
  });

  it('caps per-tab undo history at 30 steps and restores pins, edges, and groups cleanly', () => {
    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'undo.pdf', persist: false });

    store.pinItem(tabId, {
      id: 'c1',
      kind: 'figure',
      title: 'Fig 1',
      pageNumber: 1,
      canvasX: 10,
      canvasY: 20,
    });
    store.pinItem(tabId, {
      id: 'c2',
      kind: 'table',
      title: 'Tab 1',
      pageNumber: 2,
      canvasX: 300,
      canvasY: 20,
    });
    const e1 = store.addCanvasEdge(tabId, {
      fromId: 'c1',
      fromPort: 'r',
      toId: 'c2',
      toPort: 'l',
      label: 'supports',
    });
    const g1 = store.addCanvasGroup(tabId, {
      title: 'Group 1',
      x: 0,
      y: 0,
      width: 600,
      height: 300,
    });

    // Push 35 snapshots to verify 30-step ring cap
    for (let step = 1; step <= 35; step++) {
      store.pushCanvasUndo(tabId, `Step ${step}`);
      store.updatePinCanvas(tabId, 'c1', { canvasX: 10 + step * 5 });
    }
    expect(useTabsStore.getState().canvasUndoStacks[tabId]).toHaveLength(MAX_CANVAS_UNDO_STEPS);

    // Push one more snapshot, then destructively remove card, edge, and group
    store.pushCanvasUndo(tabId, 'Delete all');
    store.unpinItem(tabId, 'c1');
    store.ungroupCanvasGroup(tabId, g1);

    let tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.pinnedItems.map((p) => p.id)).toEqual(['c2']);
    expect(tab.canvasEdges).toEqual([]);
    expect(tab.canvasGroups).toEqual([]);

    const undoneLabel = store.undoCanvasAction(tabId);
    expect(undoneLabel).toBe('Delete all');

    tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.pinnedItems.map((p) => p.id).sort()).toEqual(['c1', 'c2']);
    expect(tab.canvasEdges?.map((e) => e.id)).toEqual([e1]);
    expect(tab.canvasGroups?.map((g) => g.id)).toEqual([g1]);

    // Closing the tab cleans up its undo stack
    store.closeTab(tabId);
    expect(useTabsStore.getState().canvasUndoStacks[tabId]).toBeUndefined();
    expect(DEFAULT_CANVAS_VIEWPORT.scale).toBeGreaterThan(0);
  });

  it('places card #1 strictly below top-left GhostFollowCard in Split view', () => {
    const firstSlot = findNextCanvasSlot([], DEFAULT_CANVAS_VIEWPORT);
    const screenTop =
      DEFAULT_CANVAS_VIEWPORT.y + firstSlot.y * DEFAULT_CANVAS_VIEWPORT.scale;
    expect(firstSlot.y).toBeGreaterThanOrEqual(256);
    expect(screenTop).toBeGreaterThanOrEqual(CANVAS_SLOT_GHOST_CLEAR_Y - 1);
  });

  it('persists and restores card coordinates, widths, notes, edges, groups, and viewport across full reload', async () => {
    vi.useFakeTimers();
    const paperHash = 'hash-reload-stress';
    const fakePdfDoc = { numPages: 12, destroy: vi.fn().mockResolvedValue(undefined) } as unknown as PDFDocumentProxy;

    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'Attention.pdf', persist: false });
    store.installDocument(tabId, {
      pdfDoc: fakePdfDoc,
      paperHash,
      fileName: 'Attention.pdf',
      skipPersist: true,
    });

    store.pinAsset(tabId, makeAsset('figure:1', 3), { x: 180, y: 290 });
    store.pinAsset(tabId, makeAsset('figure:2', 4), { x: 520, y: 310 });
    const noteId = store.addCanvasNote(tabId, {
      x: 860,
      y: 340,
      pageNumber: 4,
      title: 'Attention note',
      noteText: 'Divide by sqrt(d_k)',
    });
    store.updatePinCanvas(tabId, 'figure:1', {
      canvasX: 245,
      canvasY: 365,
      canvasWidth: 332,
      canvasZ: 21,
    });
    store.updatePinCanvas(tabId, 'figure:2', { sticky: true });

    const groupId = store.addCanvasGroup(tabId, {
      title: 'New group',
      x: 190,
      y: 310,
      width: 440,
      height: 300,
    });
    store.updatePinCanvas(tabId, 'figure:1', { groupId });
    store.updateCanvasGroup(tabId, groupId, { title: 'Attention Block' });
    store.moveGroupWithCards(tabId, groupId, 30, -15, ['figure:1']);

    const edgeId = store.addCanvasEdge(tabId, {
      fromId: 'figure:1',
      fromPort: 'r',
      toId: noteId,
      toPort: 'l',
      label: 'explains',
    });
    store.setCanvasViewport(tabId, { x: 142, y: 96, scale: 0.78 });

    // Debounced 200ms save writes edges, groups, and viewport
    vi.advanceTimersByTime(220);
    flushPendingCanvasStateSaves(paperHash);

    // Simulate full page reload: reset Zustand store completely and reload from desktopAdapter
    useTabsStore.setState({ tabs: [], activeTabId: null, canvasUndoStacks: {} });
    const [savedPaper, savedCanvas] = await Promise.all([
      desktopAdapter.loadPaperState(paperHash),
      desktopAdapter.loadCanvasState(paperHash),
    ]);

    expect(savedPaper.pins).toHaveLength(3);
    expect(savedCanvas).not.toBeNull();
    expect(savedCanvas!.edges).toHaveLength(1);
    expect(savedCanvas!.groups).toHaveLength(1);
    expect(savedCanvas!.viewport).toEqual({ x: 142, y: 96, scale: 0.78 });

    const reloadedTabId = useTabsStore.getState().createTab({ fileName: 'Attention.pdf', persist: false });
    useTabsStore.getState().installDocument(reloadedTabId, {
      pdfDoc: fakePdfDoc,
      paperHash,
      fileName: 'Attention.pdf',
      pins: savedPaper.pins,
      highlights: savedPaper.highlights,
      canvasEdges: savedCanvas?.edges,
      canvasGroups: savedCanvas?.groups,
      canvasViewport: savedCanvas?.viewport,
      skipPersist: true,
    });

    const reloadedTab = useTabsStore.getState().tabs.find((t) => t.id === reloadedTabId)!;
    const fig1 = reloadedTab.pinnedItems.find((p) => p.id === 'figure:1')!;
    const fig2 = reloadedTab.pinnedItems.find((p) => p.id === 'figure:2')!;
    const note = reloadedTab.pinnedItems.find((p) => p.id === noteId)!;

    expect(fig1).toMatchObject({
      assetKey: 'figure:1',
      canvasX: 275,
      canvasY: 350,
      canvasWidth: 332,
      canvasZ: 21,
      groupId,
    });
    expect(fig2.sticky).toBe(true);
    expect(note).toMatchObject({
      canvasX: 860,
      canvasY: 340,
      noteText: 'Divide by sqrt(d_k)',
    });
    expect(reloadedTab.canvasEdges).toEqual([
      {
        id: edgeId,
        fromId: 'figure:1',
        fromPort: 'r',
        toId: noteId,
        toPort: 'l',
        label: 'explains',
      },
    ]);
    expect(reloadedTab.canvasGroups).toEqual([
      {
        id: groupId,
        title: 'Attention Block',
        x: 220,
        y: 295,
        width: 440,
        height: 300,
      },
    ]);
    expect(reloadedTab.canvasViewport).toEqual({ x: 142, y: 96, scale: 0.78 });
    vi.useRealTimers();
  });

  it('stacks tall single-paper figures and mixed cards with zero 2D overlap and cascades height push-down', () => {
    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'Attention.pdf', persist: false });

    // Tall portrait Figure 1 (e.g. Transformer architecture, actual DOM ~349px)
    const tallFig1: PaperAsset = {
      key: 'figure:1',
      kind: 'figure',
      label: 'Figure 1',
      caption: 'The Transformer - model architecture.',
      pageNumber: 3,
      cropRect: { x: 0.22, y: 0.08, width: 0.56, height: 0.48 },
    };
    // Tall portrait Figure 2 so both columns are tall before Table 1 lands in Col 0
    const tallFig2: PaperAsset = {
      key: 'figure:2',
      kind: 'figure',
      label: 'Figure 2',
      caption: 'Scaled Dot-Product and Multi-Head Attention.',
      pageNumber: 4,
      cropRect: { x: 0.22, y: 0.1, width: 0.56, height: 0.48 },
    };
    const table1: PaperAsset = {
      key: 'table:1',
      kind: 'table',
      label: 'Table 1',
      caption: 'Maximum path lengths and per-layer complexity.',
      pageNumber: 6,
      cropRect: { x: 0.1, y: 0.12, width: 0.8, height: 0.14 },
    };
    const table2: PaperAsset = {
      key: 'table:2',
      kind: 'table',
      label: 'Table 2',
      caption: 'BLEU scores on WMT 2014 translation tasks.',
      pageNumber: 8,
      cropRect: { x: 0.1, y: 0.12, width: 0.8, height: 0.16 },
    };

    expect(getEstimatedCardHeight({ kind: 'note' })).toBe(168);
    expect(getEstimatedCardHeight({ kind: 'table' })).toBe(240);
    expect(
      getEstimatedCardHeight({
        kind: 'figure',
        title: tallFig1.label,
        subtitle: tallFig1.caption,
        cropRect: tallFig1.cropRect,
      }),
    ).toBeGreaterThanOrEqual(340);

    store.pinAsset(tabId, tallFig1);
    store.pinAsset(tabId, tallFig2);
    store.pinAsset(tabId, table1);
    store.pinAsset(tabId, table2);

    const assertZeroOverlap = (pins: PinnedItem[], heightById: Record<string, number>) => {
      for (let i = 0; i < pins.length; i++) {
        const a = pins[i];
        const ax = a.canvasX ?? 0;
        const ay = a.canvasY ?? 0;
        const aw = a.canvasWidth ?? DEFAULT_CANVAS_CARD_WIDTH;
        const ah = heightById[a.id] ?? getEstimatedCardHeight(a);
        for (let j = i + 1; j < pins.length; j++) {
          const b = pins[j];
          const bx = b.canvasX ?? 0;
          const by = b.canvasY ?? 0;
          const bw = b.canvasWidth ?? DEFAULT_CANVAS_CARD_WIDTH;
          const bh = heightById[b.id] ?? getEstimatedCardHeight(b);
          const xOverlap = ax < bx + bw + 28 && ax + aw + 28 > bx;
          const yOverlap = ay < by + bh + 28 && ay + ah + 28 > by;
          expect(xOverlap && yOverlap, `Cards ${a.id} and ${b.id} must have >=28px clearance`).toBe(
            false,
          );
        }
      }
    };

    let tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    assertZeroOverlap(tab.pinnedItems, {
      'figure:1': 349,
      'figure:2': 349,
      'table:1': 156,
      'table:2': 164,
    });

    // If Figure 1's actual DOM height grows even taller after image decode (e.g. 420px),
    // auto-placed cards below it in Col 0 automatically push down to prevBottom + 28
    const fig1Before = tab.pinnedItems.find((p) => p.id === 'figure:1')!;
    store.updatePinCanvasHeight(tabId, 'figure:1', 420);
    tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    const tab1After = tab.pinnedItems.find((p) => p.id === 'table:1')!;
    expect(tab1After.canvasX).toBe(fig1Before.canvasX);
    expect(tab1After.canvasY).toBeGreaterThanOrEqual(
      fig1Before.canvasY! + 420 + CANVAS_CARD_VERTICAL_GAP,
    );
    assertZeroOverlap(tab.pinnedItems, {
      'figure:1': 420,
      'figure:2': 349,
      'table:1': 156,
      'table:2': 164,
    });

    // Manually positioned cards are NOT shifted when an upper card changes height
    store.updatePinCanvas(tabId, 'table:1', { canvasX: fig1Before.canvasX!, canvasY: 700 });
    store.updatePinCanvasHeight(tabId, 'figure:1', 500);
    tab = useTabsStore.getState().tabs.find((t) => t.id === tabId)!;
    expect(tab.pinnedItems.find((p) => p.id === 'table:1')!.canvasY).toBe(700);
  });

  it('persists and restores canvasStage (full / split / pure) across full page reload and allows 0.25 scale', async () => {
    expect(clampCanvasScale(0.25)).toBe(0.25);
    expect(clampCanvasScale(0.1)).toBe(0.25);

    const fakePdfDoc = { numPages: 15, destroy: vi.fn().mockResolvedValue(undefined) } as unknown as PDFDocumentProxy;
    const store = useTabsStore.getState();

    // Tab 1: sample paper switched to Full Canvas
    const tabId = store.createTab({
      fileName: 'Attention Is All You Need.pdf',
      sampleId: 'attention',
      persist: true,
    });
    store.installDocument(tabId, {
      pdfDoc: fakePdfDoc,
      paperHash: 'hash-att-stage',
      fileName: 'Attention Is All You Need.pdf',
      pins: [
        {
          id: 'figure:1',
          kind: 'figure',
          title: 'Figure 1',
          pageNumber: 3,
          canvasX: 80,
          canvasY: 90,
          createdAt: 1,
        },
      ],
    });
    expect(useTabsStore.getState().tabs[0].canvasStage).toBe('split');

    store.setTabCanvasStage(tabId, 'full', true);
    expect(useTabsStore.getState().tabs[0].canvasStage).toBe('full');

    // Simulate full page reload: reset Zustand store completely and run App.tsx hydration sequence
    useTabsStore.setState({ tabs: [], activeTabId: null, canvasUndoStacks: {} });
    const session = await loadSavedSessionTabs();
    expect(session.tabs).toHaveLength(1);
    expect(session.tabs[0].canvasStage).toBe('full');

    // App.tsx calls createTab(..., { activate: false, persist: false }) -> activateTab(id) -> installDocument(...)
    const restoredId = useTabsStore.getState().createTab({
      fileName: session.tabs[0].fileName,
      sampleId: session.tabs[0].sampleId,
      activate: false,
      persist: false,
    });
    useTabsStore.getState().activateTab(restoredId);
    expect(useTabsStore.getState().tabs[0].canvasStage).toBe('full');

    // installDocument WITHOUT explicit canvasStage consumes restored stage from loadSavedSessionTabs()
    useTabsStore.getState().installDocument(restoredId, {
      pdfDoc: fakePdfDoc,
      paperHash: 'hash-att-stage',
      fileName: 'Attention Is All You Need.pdf',
      pins: [
        {
          id: 'figure:1',
          kind: 'figure',
          title: 'Figure 1',
          pageNumber: 3,
          canvasX: 80,
          canvasY: 90,
          createdAt: 1,
        },
      ],
    });
    expect(useTabsStore.getState().tabs[0].canvasStage).toBe('full');
    expect(useTabsStore.getState().tabs[0].canvasRevealed).toBe(true);

    // Restoring 'split' with 0 pins defaults cleanly to 'pure', while 'full' with 0 pins stays 'full'
    const splitEmptyId = useTabsStore.getState().createTab({
      fileName: 'EmptySplit.pdf',
      persist: false,
    });
    useTabsStore.getState().installDocument(splitEmptyId, {
      pdfDoc: fakePdfDoc,
      paperHash: 'hash-empty-split',
      fileName: 'EmptySplit.pdf',
      pins: [],
      canvasStage: 'split',
      skipPersist: true,
    });
    expect(
      useTabsStore.getState().tabs.find((t) => t.id === splitEmptyId)?.canvasStage,
    ).toBe('pure');

    const fullEmptyId = useTabsStore.getState().createTab({
      fileName: 'EmptyFull.pdf',
      persist: false,
    });
    useTabsStore.getState().installDocument(fullEmptyId, {
      pdfDoc: fakePdfDoc,
      paperHash: 'hash-empty-full',
      fileName: 'EmptyFull.pdf',
      pins: [],
      canvasStage: 'full',
      skipPersist: true,
    });
    expect(
      useTabsStore.getState().tabs.find((t) => t.id === fullEmptyId)?.canvasStage,
    ).toBe('full');
  });
});

describe('crossCanvasStore persistence, accents, and undo', () => {
  beforeEach(() => {
    setLocale('en');
    useCrossCanvasStore.setState({
      cards: [],
      edges: [],
      groups: [],
      viewport: { ...DEFAULT_CROSS_VIEWPORT },
      undoStack: [],
    });
  });

  it('assigns consistent per-paper accents, links cross-paper cards, persists to localStorage, and undoes', () => {
    const store = useCrossCanvasStore.getState();

    const baseCardA: PinnedItem = {
      id: 'figure:2',
      kind: 'figure',
      title: 'Multi-Head Attention',
      pageNumber: 4,
      createdAt: 1,
    };
    const baseCardB: PinnedItem = {
      id: 'figure:3',
      kind: 'figure',
      title: '34-layer Residual Block',
      pageNumber: 4,
      createdAt: 2,
    };

    const idA1 = store.sendCardToCross({
      card: baseCardA,
      sourcePaperHash: 'hash-att',
      sourceTabId: 'tab-1',
      sourceFileName: 'Attention.pdf',
    });
    const idB1 = store.sendCardToCross({
      card: baseCardB,
      sourcePaperHash: 'hash-res',
      sourceTabId: 'tab-2',
      sourceFileName: 'ResNet.pdf',
    });
    const idA2 = store.sendCardToCross({
      card: { ...baseCardA, id: 'eq:1', title: 'Eq. (1)' },
      sourcePaperHash: 'hash-att',
      sourceTabId: 'tab-1',
      sourceFileName: 'Attention.pdf',
    });

    const cards = useCrossCanvasStore.getState().cards;
    const cardA1 = cards.find((c) => c.id === idA1)!;
    const cardB1 = cards.find((c) => c.id === idB1)!;
    const cardA2 = cards.find((c) => c.id === idA2)!;
    expect(cardA1.accent).toBe('amber');
    expect(cardB1.accent).toBe('teal');
    expect(cardA2.accent).toBe('amber');

    // Distinct papers land in clean side-by-side columns (stride 336), stacked vertically below true/fallback bottom + 28px
    expect(cardB1.canvasX! - cardA1.canvasX!).toBe(CROSS_COLUMN_STRIDE_X);
    expect(cardA2.canvasX).toBe(cardA1.canvasX);
    expect(cardA2.canvasY! - cardA1.canvasY!).toBe(
      CROSS_TALL_CARD_FALLBACK_HEIGHT + CROSS_CARD_VERTICAL_GAP,
    );
    expect(cardA1.canvasY!).toBeGreaterThanOrEqual(CANVAS_SLOT_MIN_Y);
    expect(cardB1.canvasY!).toBeGreaterThanOrEqual(CANVAS_SLOT_MIN_Y);
    expect(cardA1.canvasZ!).toBeGreaterThanOrEqual(MIN_CANVAS_CARD_Z);
    expect(cardB1.canvasZ!).toBeGreaterThanOrEqual(MIN_CANVAS_CARD_Z);

    const edgeId = store.addCrossEdge({
      fromId: idA1,
      fromPort: 'r',
      toId: idB1,
      toPort: 'l',
      label: 'shared residual path',
    });
    expect(useCrossCanvasStore.getState().edges.find((e) => e.id === edgeId)?.cross).toBe(true);

    const noteId = store.addCrossNote({ x: 260, y: 420, noteText: 'Synthesis note' });
    const groupId = store.addCrossGroup({
      title: 'Residual Paradigm',
      x: 20,
      y: 20,
      width: 500,
      height: 400,
    });
    store.updateCrossCard(noteId, { groupId });
    store.setCrossViewport({ x: 110, y: 75, scale: 1.05 });

    // Verify localStorage persistence under refpin.crossCanvas.v1
    const raw = memoryStorage.getItem(CROSS_CANVAS_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const saved = JSON.parse(raw!);
    expect(saved.cards).toHaveLength(4);
    expect(saved.edges).toHaveLength(1);
    expect(saved.groups).toHaveLength(1);
    expect(saved.viewport).toEqual({ x: 110, y: 75, scale: 1.05 });

    // Remove card B1 -> prunes edge -> undo restores card B1 + edge
    store.removeCrossCard(idB1);
    expect(useCrossCanvasStore.getState().cards).toHaveLength(3);
    expect(useCrossCanvasStore.getState().edges).toEqual([]);

    const undone = store.undoCrossAction();
    expect(undone).toBeTruthy();
    expect(useCrossCanvasStore.getState().cards).toHaveLength(4);
    expect(useCrossCanvasStore.getState().edges).toHaveLength(1);

    // Ungroup keeps all cards
    store.ungroupCrossGroup(groupId);
    expect(useCrossCanvasStore.getState().groups).toEqual([]);
    expect(useCrossCanvasStore.getState().cards).toHaveLength(4);

    // Batch removeCrossCards removes multiple cards atomically, persists, and supports undo
    store.removeCrossCards([idA1, idA2]);
    expect(useCrossCanvasStore.getState().cards).toHaveLength(2);
    expect(JSON.parse(memoryStorage.getItem(CROSS_CANVAS_STORAGE_KEY)!).cards).toHaveLength(2);
    store.undoCrossAction();
    expect(useCrossCanvasStore.getState().cards).toHaveLength(4);
  });

  it('falls back gracefully if localStorage quota is exceeded with large image URLs', () => {
    const origSetItem = memoryStorage.setItem.bind(memoryStorage);
    let callCount = 0;
    memoryStorage.setItem = (key: string, value: string) => {
      callCount += 1;
      if (callCount === 1) {
        throw new Error('QuotaExceededError');
      }
      origSetItem(key, value);
    };

    const store = useCrossCanvasStore.getState();
    store.sendCardToCross({
      card: {
        id: 'fig:big',
        kind: 'figure',
        title: 'Big Figure',
        pageNumber: 1,
        imageUrl: 'data:image/png;base64,AAAA',
        createdAt: 1,
      },
      sourcePaperHash: 'hash-big',
      sourceTabId: 'tab-big',
      sourceFileName: 'big.pdf',
    });

    expect(callCount).toBe(2);
    const saved = JSON.parse(memoryStorage.getItem(CROSS_CANVAS_STORAGE_KEY) ?? '{}');
    expect(saved.cards).toHaveLength(1);
    expect(saved.cards[0].imageUrl).toBeUndefined();
  });

  it('stacks tall figures and mixed cards in cross-paper columns with zero vertical overlap', () => {
    const store = useCrossCanvasStore.getState();

    // Send a 350px tall Figure 1 first (measured DOM height)
    const fig1Id = store.sendCardToCross({
      card: {
        id: 'figure:1',
        kind: 'figure',
        title: 'Figure 1',
        pageNumber: 3,
        createdAt: 1,
      },
      sourcePaperHash: 'hash-att',
      sourceTabId: 'tab-att',
      sourceFileName: 'Attention.pdf',
      canvasHeight: 350,
    });
    // Send Figure 2 next (measured 210px height)
    const fig2Id = store.sendCardToCross({
      card: {
        id: 'figure:2',
        kind: 'figure',
        title: 'Figure 2',
        pageNumber: 4,
        createdAt: 2,
      },
      sourcePaperHash: 'hash-att',
      sourceTabId: 'tab-att',
      sourceFileName: 'Attention.pdf',
      canvasHeight: 210,
    });
    // Send Equation 1 (no measured height -> conservative 220px fallback)
    const eq1Id = store.sendCardToCross({
      card: {
        id: 'eq:1',
        kind: 'equation',
        title: 'Eq. (1)',
        pageNumber: 4,
        createdAt: 3,
      },
      sourcePaperHash: 'hash-att',
      sourceTabId: 'tab-att',
      sourceFileName: 'Attention.pdf',
    });
    // Send Table 1 after Equation 1 -> clears Equation 1's conservative 220px height + 28px gap
    const tab1Id = store.sendCardToCross({
      card: {
        id: 'table:1',
        kind: 'table',
        title: 'Table 1',
        pageNumber: 6,
        createdAt: 4,
      },
      sourcePaperHash: 'hash-att',
      sourceTabId: 'tab-att',
      sourceFileName: 'Attention.pdf',
    });

    const cards = useCrossCanvasStore.getState().cards;
    const fig1 = cards.find((c) => c.id === fig1Id)!;
    const fig2 = cards.find((c) => c.id === fig2Id)!;
    const eq1 = cards.find((c) => c.id === eq1Id)!;
    const tab1 = cards.find((c) => c.id === tab1Id)!;

    expect(fig1.canvasHeight).toBe(350);
    expect(fig2.canvasY).toBe(fig1.canvasY! + 350 + CROSS_CARD_VERTICAL_GAP);
    expect(eq1.canvasY).toBe(fig2.canvasY! + 210 + CROSS_CARD_VERTICAL_GAP);
    expect(tab1.canvasY).toBe(
      eq1.canvasY! + CROSS_DEFAULT_CARD_FALLBACK_HEIGHT + CROSS_CARD_VERTICAL_GAP,
    );
  });
});

describe('desktop comparison canvas', () => {
  it('hydrates SQLite entities and sends a deletion with the original entity baseline', async () => {
    const edge = {id:'comparison', fromId:'left', fromPort:'r' as const, toId:'right', toPort:'l' as const};
    vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true);
    vi.spyOn(desktopAdapter, 'loadCanvasState').mockResolvedValue({ cards:[], edges:[edge], groups:[] });
    const save = vi.spyOn(desktopAdapter, 'saveCanvasState').mockResolvedValue();
    await hydrateCrossCanvas();
    expect(useCrossCanvasStore.getState().edges).toEqual([edge]);
    useCrossCanvasStore.getState().clearCrossCanvas();
    expect(save).toHaveBeenCalledWith('', expect.objectContaining({edges: []}), expect.objectContaining({edges:[edge]}));
    expect(memoryStorage.getItem(CROSS_CANVAS_STORAGE_KEY)).toBeNull();
  });
});
