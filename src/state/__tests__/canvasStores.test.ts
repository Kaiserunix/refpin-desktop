import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaperAsset, PinnedItem } from '../../types/paper';
import { setLocale } from '../../i18n/core';
import {
  CROSS_CANVAS_STORAGE_KEY,
  CROSS_COLUMN_STRIDE_X,
  CROSS_ROW_STRIDE_Y,
  DEFAULT_CROSS_VIEWPORT,
  useCrossCanvasStore,
} from '../crossCanvasStore';
import { useLayoutStore } from '../layoutStore';
import {
  CANVAS_SLOT_MIN_DX,
  CANVAS_SLOT_MIN_DY,
  CANVAS_SLOT_MIN_Y,
  DEFAULT_CANVAS_VIEWPORT,
  findNextCanvasSlot,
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

    // Distinct papers land in clean side-by-side columns (stride 336), stacked vertically by 250px, y >= 56, z >= 8
    expect(cardB1.canvasX! - cardA1.canvasX!).toBe(CROSS_COLUMN_STRIDE_X);
    expect(cardA2.canvasX).toBe(cardA1.canvasX);
    expect(cardA2.canvasY! - cardA1.canvasY!).toBe(CROSS_ROW_STRIDE_Y);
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
});
