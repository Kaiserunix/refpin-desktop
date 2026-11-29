import { create } from 'zustand';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { buildBacklinksMap, glossaryPinId } from '../engine/backlinks';
import type { ParsePaperResult } from '../engine/parsePaper';
import { t } from '../i18n/core';
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasViewportState,
  PaperTabSession,
  PaperTermRecord,
  PersistedTabDescriptor,
  TermLookupPayload,
  WorkspaceStage,
} from '../domain/desktop';
import { desktopAdapter, type PersistedCanvasState } from '../platform/desktopAdapter';
import type {
  GlossaryEntry,
  Highlight,
  HighlightSelection,
  JumpPosition,
  NormalizedRect,
  PageLayoutZones,
  PaperAsset,
  PersistedPinnedItem,
  PinnedItem,
  ReferenceEntry,
} from '../types/paper';
import { useTranslationStore } from './translationStore';

export const clampScale = (scale: number) =>
  Math.min(3.0, Math.max(0.5, Number(scale.toFixed(2))));

export const clampCanvasScale = (scale: number) =>
  Math.min(2.4, Math.max(0.3, Number(scale.toFixed(3))));

export const DEFAULT_CANVAS_VIEWPORT: CanvasViewportState = { x: 48, y: 80, scale: 0.92 };
export const DEFAULT_CANVAS_CARD_WIDTH = 256;
export const DEFAULT_CANVAS_NOTE_WIDTH = 236;
export const MAX_CANVAS_UNDO_STEPS = 30;
export const MIN_CANVAS_CARD_Z = 8;
export const CANVAS_SLOT_MIN_DX = 284;
export const CANVAS_SLOT_MIN_DY = 240;
export const CANVAS_SLOT_MIN_Y = 56;
export const CANVAS_SLOT_GHOST_CLEAR_Y = 316;
const CANVAS_SLOT_STEP_X = 296;
const CANVAS_SLOT_STEP_Y = 248;
const CANVAS_STATE_SAVE_DEBOUNCE_MS = 200;

const OPEN_TABS_KV_KEY = 'session.openTabs.v1';

const canvasStateTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingCanvasStates = new Map<string, PersistedCanvasState>();
let canvasUnloadFlushWired = false;

export function flushPendingCanvasStateSaves(paperHash?: string): void {
  if (paperHash) {
    const timer = canvasStateTimers.get(paperHash);
    if (timer !== undefined) {
      clearTimeout(timer);
      canvasStateTimers.delete(paperHash);
    }
    const payload = pendingCanvasStates.get(paperHash);
    if (payload) {
      pendingCanvasStates.delete(paperHash);
      void desktopAdapter.saveCanvasState(paperHash, payload).catch(() => {});
    }
    return;
  }
  for (const [hash, timer] of [...canvasStateTimers.entries()]) {
    clearTimeout(timer);
    canvasStateTimers.delete(hash);
    const payload = pendingCanvasStates.get(hash);
    if (payload) {
      pendingCanvasStates.delete(hash);
      void desktopAdapter.saveCanvasState(hash, payload).catch(() => {});
    }
  }
}

function ensureCanvasUnloadFlushWired(): void {
  if (canvasUnloadFlushWired) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  canvasUnloadFlushWired = true;
  const flushAll = () => flushPendingCanvasStateSaves();
  window.addEventListener('pagehide', flushAll);
  window.addEventListener('beforeunload', flushAll);
}

function scheduleSaveCanvasState(tab: PaperTabSession): void {
  const paperHash = tab.paperHash;
  if (!paperHash) return;
  ensureCanvasUnloadFlushWired();
  const payload: PersistedCanvasState = {
    edges: cloneEdges(tab.canvasEdges),
    groups: cloneGroups(tab.canvasGroups),
    viewport: tab.canvasViewport ? { ...tab.canvasViewport } : undefined,
  };
  pendingCanvasStates.set(paperHash, payload);
  const prev = canvasStateTimers.get(paperHash);
  if (prev !== undefined) clearTimeout(prev);
  const timer = setTimeout(() => {
    canvasStateTimers.delete(paperHash);
    const latest = pendingCanvasStates.get(paperHash);
    if (!latest) return;
    pendingCanvasStates.delete(paperHash);
    void desktopAdapter.saveCanvasState(paperHash, latest).catch(() => {});
  }, CANVAS_STATE_SAVE_DEBOUNCE_MS);
  canvasStateTimers.set(paperHash, timer);
}

export type PinCanvasPatch = Partial<
  Pick<
    PinnedItem,
    | 'canvasX'
    | 'canvasY'
    | 'canvasWidth'
    | 'canvasZ'
    | 'sticky'
    | 'groupId'
    | 'noteText'
    | 'title'
    | 'collapsed'
  >
>;

export interface CanvasUndoSnapshot {
  label: string;
  pinnedItems: PinnedItem[];
  canvasEdges: CanvasEdge[];
  canvasGroups: CanvasGroup[];
}

export function reorderPins(items: PinnedItem[], id: string, delta: number): PinnedItem[] {
  const index = items.findIndex((item) => item.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function findNextCanvasSlot(
  existingPins: ReadonlyArray<
    Pick<PinnedItem, 'canvasX' | 'canvasY' | 'sticky'> & { canvasWidth?: number }
  >,
  viewport?: CanvasViewportState,
): { x: number; y: number } {
  const vp = viewport ?? DEFAULT_CANVAS_VIEWPORT;
  const scale = vp.scale > 0 ? vp.scale : 1;
  const baseX = Math.round((200 - vp.x) / scale - 128);
  const baseY = Math.max(CANVAS_SLOT_MIN_Y, Math.round((CANVAS_SLOT_GHOST_CLEAR_Y - vp.y) / scale));
  const placed = existingPins.filter(
    (p) => !p.sticky && typeof p.canvasX === 'number' && typeof p.canvasY === 'number',
  );

  const hasOverlap = (tx: number, ty: number) =>
    placed.some((c) => {
      const cx = c.canvasX ?? 0;
      const cy = c.canvasY ?? 0;
      const minDx =
        tx >= cx
          ? Math.max(CANVAS_SLOT_MIN_DX, (c.canvasWidth ?? DEFAULT_CANVAS_CARD_WIDTH) + 28)
          : CANVAS_SLOT_MIN_DX;
      return Math.abs(cx - tx) < minDx && Math.abs(cy - ty) < CANVAS_SLOT_MIN_DY;
    });

  // Search tidy 2-column rows first (fits comfortably inside Split view), expanding to 3 columns below
  const maxCols = 3;
  for (let row = 0; row < 24; row++) {
    const colsThisRow = row < 2 ? 2 : maxCols;
    for (let col = 0; col < colsThisRow; col++) {
      const tx = Math.round(baseX + col * CANVAS_SLOT_STEP_X);
      const ty = Math.max(CANVAS_SLOT_MIN_Y, Math.round(baseY + row * CANVAS_SLOT_STEP_Y));
      if (!hasOverlap(tx, ty)) {
        return { x: tx, y: ty };
      }
    }
  }

  for (let idx = 0; idx < 200; idx++) {
    const tx = Math.round(baseX + ((idx % 6) + maxCols) * CANVAS_SLOT_STEP_X);
    const ty = Math.max(
      CANVAS_SLOT_MIN_Y,
      Math.round(baseY + Math.floor(idx / 6) * CANVAS_SLOT_STEP_Y),
    );
    if (!hasOverlap(tx, ty)) {
      return { x: tx, y: ty };
    }
  }

  return {
    x: Math.round(baseX + placed.length * CANVAS_SLOT_STEP_X),
    y: Math.max(CANVAS_SLOT_MIN_Y, baseY),
  };
}

function nextCanvasZ(items: ReadonlyArray<Pick<PinnedItem, 'canvasZ'>>): number {
  return (
    items.reduce(
      (max, item) => Math.max(max, item.canvasZ ?? MIN_CANVAS_CARD_Z - 1),
      MIN_CANVAS_CARD_Z - 1,
    ) + 1
  );
}

function clonePin(item: PinnedItem): PinnedItem {
  return {
    ...item,
    cropRect: item.cropRect ? { ...item.cropRect } : undefined,
    originalCropRect: item.originalCropRect ? { ...item.originalCropRect } : undefined,
    reference: item.reference ? { ...item.reference } : undefined,
  };
}

function cloneEdges(edges: CanvasEdge[] | undefined): CanvasEdge[] {
  return (edges ?? []).map((edge) => ({ ...edge }));
}

function cloneGroups(groups: CanvasGroup[] | undefined): CanvasGroup[] {
  return (groups ?? []).map((group) => ({ ...group }));
}

function createEmptyTab(init: {
  id: string;
  fileName: string;
  filePath?: string | null;
  sampleId?: string | null;
}): PaperTabSession {
  return {
    id: init.id,
    fileName: init.fileName,
    filePath: init.filePath ?? null,
    sampleId: init.sampleId ?? null,
    paperHash: null,
    pdfDoc: null,
    numPages: 0,
    currentPage: 1,
    scale: 1.25,
    scrollTop: 0,
    isOpening: true,
    isParsing: false,
    parseProgress: 0,
    error: null,
    isImageOnly: false,
    outline: [],
    assetsMap: {},
    referencesMap: {},
    citationsByPage: {},
    glossaryMap: {},
    glossaryMentionsByPage: {},
    backlinksMap: {},
    refRange: null,
    docIsTwoCol: undefined,
    zonesByPage: undefined,
    pinnedItems: [],
    highlights: [],
    jumpHistory: [],
    historyCursor: 0,
    historyVisible: false,
    activeTermLookup: null,
    termHistory: [],
    paperTerms: [],
    canvasStage: 'pure',
    canvasRevealed: false,
    canvasViewport: { ...DEFAULT_CANVAS_VIEWPORT },
    canvasEdges: [],
    canvasGroups: [],
  };
}

function persistOpenTabList(tabs: PaperTabSession[], activeTabId: string | null) {
  const persistable = tabs.filter((tab) => tab.filePath || tab.sampleId);
  const descriptors: PersistedTabDescriptor[] = persistable.map((tab) => ({
    filePath: tab.filePath,
    sampleId: tab.sampleId,
    fileName: tab.fileName,
    paperHash: tab.paperHash,
  }));
  const activeIndex = activeTabId
    ? persistable.findIndex((tab) => tab.id === activeTabId)
    : -1;
  void desktopAdapter
    .setKv(OPEN_TABS_KV_KEY, { tabs: descriptors, activeIndex })
    .catch(() => {});
}

export interface CreateTabOptions {
  fileName: string;
  filePath?: string | null;
  sampleId?: string | null;
  activate?: boolean;
  persist?: boolean;
}

export interface HighlightPatch {
  color?: Highlight['color'];
  note?: string;
}

interface TabsState {
  tabs: PaperTabSession[];
  activeTabId: string | null;
  canvasUndoStacks: Record<string, CanvasUndoSnapshot[]>;

  createTab: (init: CreateTabOptions) => string;
  activateTab: (tabId: string | null) => void;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (keepTabId: string) => void;
  findTabBySource: (filePath?: string | null, sampleId?: string | null) => PaperTabSession | undefined;

  installDocument: (
    tabId: string,
    payload: {
      pdfDoc: PDFDocumentProxy;
      paperHash: string;
      fileName: string;
      filePath?: string | null;
      initialPage?: number;
      initialScrollTop?: number;
      initialScale?: number;
      pins?: PersistedPinnedItem[];
      highlights?: Highlight[];
      canvasEdges?: CanvasEdge[];
      canvasGroups?: CanvasGroup[];
      canvasViewport?: CanvasViewportState;
      skipPersist?: boolean;
    },
  ) => void;
  setTabError: (tabId: string, error: string | null) => void;
  setTabParsing: (tabId: string, isParsing: boolean, progress?: number) => void;
  setTabParseResult: (tabId: string, result: ParsePaperResult) => void;
  restoreTabPinPreview: (tabId: string, pinId: string, cropRect: NormalizedRect, imageUrl?: string) => void;

  setTabViewport: (tabId: string, patch: { currentPage?: number; scale?: number; scrollTop?: number }) => void;

  pinItem: (tabId: string, item: Omit<PinnedItem, 'createdAt'> & { createdAt?: number }) => boolean;
  pinAsset: (tabId: string, asset: PaperAsset, pos?: { x: number; y: number }) => boolean;
  pinReference: (tabId: string, reference: ReferenceEntry, pos?: { x: number; y: number }) => boolean;
  pinGlossary: (tabId: string, entry: GlossaryEntry, pos?: { x: number; y: number }) => boolean;
  pinSnip: (
    tabId: string,
    input: {
      pageNumber: number;
      cropRect: NormalizedRect;
      imageUrl: string;
      title?: string;
      canvasX?: number;
      canvasY?: number;
    },
  ) => void;
  unpinItem: (tabId: string, id: string) => void;
  updatePinnedCrop: (tabId: string, id: string, cropRect: NormalizedRect, imageUrl: string) => void;
  resetPinnedCrop: (tabId: string, id: string, fallbackImageUrl?: string) => void;
  togglePinCollapse: (tabId: string, id: string) => void;
  renamePinnedItem: (tabId: string, pinId: string, nextTitle: string) => void;
  movePinnedItem: (tabId: string, id: string, delta: -1 | 1) => void;
  clearPinnedItems: (tabId: string) => PinnedItem[];
  restorePinnedItems: (tabId: string, items: PinnedItem[]) => void;

  setTabCanvasStage: (tabId: string, stage: WorkspaceStage, revealed?: boolean) => void;
  setCanvasViewport: (tabId: string, vp: CanvasViewportState) => void;
  updatePinCanvas: (tabId: string, pinId: string, patch: PinCanvasPatch) => void;
  addCanvasNote: (
    tabId: string,
    note: { x: number; y: number; pageNumber: number; title?: string; noteText?: string },
  ) => string;
  addCanvasEdge: (tabId: string, edge: Omit<CanvasEdge, 'id'>) => string;
  updateCanvasEdge: (tabId: string, edgeId: string, label: string) => void;
  deleteCanvasEdge: (tabId: string, edgeId: string) => void;
  addCanvasGroup: (tabId: string, group: Omit<CanvasGroup, 'id'>) => string;
  updateCanvasGroup: (
    tabId: string,
    groupId: string,
    patch: Partial<Omit<CanvasGroup, 'id'>>,
  ) => void;
  ungroupCanvasGroup: (tabId: string, groupId: string) => void;
  moveGroupWithCards: (
    tabId: string,
    groupId: string,
    dx: number,
    dy: number,
    memberIds: string[],
  ) => void;
  pushCanvasUndo: (tabId: string, label: string) => void;
  undoCanvasAction: (tabId: string) => string | null;

  addHighlights: (tabId: string, pages: HighlightSelection[], color: Highlight['color'], note?: string) => void;
  editHighlight: (tabId: string, id: string, color: Highlight['color'], note?: string) => void;
  updateHighlight: (tabId: string, id: string, patch: HighlightPatch) => void;
  deleteHighlight: (tabId: string, id: string) => void;
  removeHighlight: (tabId: string, id: string) => void;
  restoreHighlight: (tabId: string, item: Highlight) => void;

  recordJump: (tabId: string, origin: JumpPosition, target: JumpPosition) => void;
  navigateHistory: (tabId: string, direction: 'back' | 'forward') => JumpPosition | undefined;
  dismissHistory: (tabId: string) => void;

  inspectTerm: (tabId: string, payload: TermLookupPayload) => void;
  clearActiveTerm: (tabId: string) => void;

  setPaperTerms: (tabId: string, terms: PaperTermRecord[]) => void;
  upsertPaperTermLocal: (tabId: string, record: PaperTermRecord) => void;
  deletePaperTermLocal: (tabId: string, term: string) => void;
  setPageLayoutZones: (tabId: string, pageNumber: number, pageZones: PageLayoutZones) => void;
}

function updateTabInList(
  tabs: PaperTabSession[],
  tabId: string,
  updater: (tab: PaperTabSession) => PaperTabSession,
): PaperTabSession[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    const updated = updater(tab);
    if (updated !== tab) changed = true;
    return updated;
  });
  return changed ? next : tabs;
}

function patchTab(
  state: TabsState,
  tabId: string,
  updater: (tab: PaperTabSession) => PaperTabSession,
): TabsState | { tabs: PaperTabSession[] } {
  const nextTabs = updateTabInList(state.tabs, tabId, updater);
  return nextTabs === state.tabs ? state : { tabs: nextTabs };
}

let tabCounter = 0;
let canvasEntityCounter = 0;

export const useTabsStore = create<TabsState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  canvasUndoStacks: {},

  createTab: (init) => {
    const id = `tab-${Date.now()}-${++tabCounter}`;
    const tab = createEmptyTab({
      id,
      fileName: init.fileName,
      filePath: init.filePath,
      sampleId: init.sampleId,
    });
    const shouldActivate = init.activate ?? true;
    const shouldPersist = init.persist ?? true;
    set((state) => {
      const tabs = [...state.tabs, tab];
      const nextActive = shouldActivate ? id : state.activeTabId;
      if (shouldPersist) {
        persistOpenTabList(tabs, nextActive);
      }
      return { tabs, activeTabId: nextActive };
    });
    return id;
  },

  activateTab: (activeTabId) => {
    set({ activeTabId });
    persistOpenTabList(get().tabs, activeTabId);
  },

  closeTab: (tabId) => {
    const { tabs, activeTabId, canvasUndoStacks } = get();
    const index = tabs.findIndex((item) => item.id === tabId);
    if (index < 0) return;
    const target = tabs[index];
    if (target.paperHash) {
      flushPendingCanvasStateSaves(target.paperHash);
    }
    if (target.pdfDoc) {
      void target.pdfDoc.destroy().catch(() => {});
    }
    useTranslationStore.getState().clearTabTranslation(tabId);
    const nextTabs = tabs.filter((item) => item.id !== tabId);
    let nextActive = activeTabId;
    if (activeTabId === tabId) {
      nextActive = nextTabs[index]?.id ?? nextTabs[index - 1]?.id ?? null;
    }
    const nextUndo = { ...canvasUndoStacks };
    delete nextUndo[tabId];
    set({ tabs: nextTabs, activeTabId: nextActive, canvasUndoStacks: nextUndo });
    persistOpenTabList(nextTabs, nextActive);
  },

  closeOtherTabs: (keepTabId) => {
    const { tabs, canvasUndoStacks } = get();
    const keep = tabs.find((item) => item.id === keepTabId);
    if (!keep) return;
    const translationStore = useTranslationStore.getState();
    for (const tab of tabs) {
      if (tab.id === keepTabId) continue;
      if (tab.paperHash) {
        flushPendingCanvasStateSaves(tab.paperHash);
      }
      if (tab.pdfDoc) {
        void tab.pdfDoc.destroy().catch(() => {});
      }
      translationStore.clearTabTranslation(tab.id);
    }
    const nextTabs = [keep];
    const nextUndo = canvasUndoStacks[keepTabId]
      ? { [keepTabId]: canvasUndoStacks[keepTabId] }
      : {};
    set({ tabs: nextTabs, activeTabId: keepTabId, canvasUndoStacks: nextUndo });
    persistOpenTabList(nextTabs, keepTabId);
  },

  findTabBySource: (filePath, sampleId) => {
    const { tabs } = get();
    if (filePath) return tabs.find((tab) => tab.filePath === filePath);
    if (sampleId) return tabs.find((tab) => tab.sampleId === sampleId);
    return undefined;
  },

  installDocument: (tabId, payload) => {
    set((state) => {
      const tabs = updateTabInList(state.tabs, tabId, (tab) => {
        const savedVp = payload.canvasViewport;
        const vp: CanvasViewportState =
          savedVp &&
          typeof savedVp.x === 'number' &&
          Number.isFinite(savedVp.x) &&
          typeof savedVp.y === 'number' &&
          Number.isFinite(savedVp.y) &&
          typeof savedVp.scale === 'number' &&
          Number.isFinite(savedVp.scale)
            ? {
                x: savedVp.x,
                y: savedVp.y,
                scale: clampCanvasScale(savedVp.scale),
              }
            : (tab.canvasViewport ?? { ...DEFAULT_CANVAS_VIEWPORT });
        const restoredPins: PinnedItem[] = [];
        for (const item of payload.pins ?? []) {
          const hasCoords = typeof item.canvasX === 'number' && typeof item.canvasY === 'number';
          const slot = hasCoords ? null : findNextCanvasSlot(restoredPins, vp);
          restoredPins.push({
            ...item,
            canvasX: item.canvasX ?? slot?.x,
            canvasY: item.canvasY ?? slot?.y,
            canvasWidth:
              item.canvasWidth ??
              (item.kind === 'note' ? DEFAULT_CANVAS_NOTE_WIDTH : DEFAULT_CANVAS_CARD_WIDTH),
            canvasZ:
              typeof item.canvasZ === 'number' && item.canvasZ >= MIN_CANVAS_CARD_Z
                ? item.canvasZ
                : MIN_CANVAS_CARD_Z + restoredPins.length,
            paperHash: item.paperHash ?? payload.paperHash,
            paperTitle: item.paperTitle ?? payload.fileName,
            previewStatus:
              item.kind !== 'reference' &&
              item.kind !== 'glossary' &&
              item.kind !== 'note' &&
              item.cropRect
                ? 'restoring'
                : undefined,
          });
        }
        const restoredEdges = payload.canvasEdges
          ? cloneEdges(payload.canvasEdges)
          : (tab.canvasEdges ?? []);
        const restoredGroups = payload.canvasGroups
          ? cloneGroups(payload.canvasGroups)
          : (tab.canvasGroups ?? []);
        const hasPins = restoredPins.length > 0 || restoredGroups.length > 0;
        return {
          ...tab,
          pdfDoc: payload.pdfDoc,
          paperHash: payload.paperHash,
          fileName: payload.fileName,
          filePath: payload.filePath !== undefined ? payload.filePath : tab.filePath,
          numPages: payload.pdfDoc.numPages,
          currentPage: Math.min(
            payload.pdfDoc.numPages,
            Math.max(1, payload.initialPage ?? 1),
          ),
          scrollTop: payload.initialScrollTop ?? 0,
          scale: payload.initialScale ? clampScale(payload.initialScale) : tab.scale,
          isOpening: false,
          error: null,
          highlights: payload.highlights ?? [],
          pinnedItems: restoredPins,
          canvasStage: tab.canvasRevealed ? tab.canvasStage ?? 'split' : hasPins ? 'split' : 'pure',
          canvasRevealed: tab.canvasRevealed || hasPins,
          canvasViewport: vp,
          canvasEdges: restoredEdges,
          canvasGroups: restoredGroups,
        };
      });
      if (!payload.skipPersist) {
        persistOpenTabList(tabs, state.activeTabId);
      }
      return { tabs };
    });
  },

  setTabError: (tabId, error) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        isOpening: false,
        isParsing: false,
        error,
      })),
    })),

  setTabParsing: (tabId, isParsing, progress) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        isParsing,
        parseProgress: progress !== undefined ? Math.min(100, Math.max(0, progress)) : tab.parseProgress,
      })),
    })),

  setTabParseResult: (tabId, result) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        outline: result.outline ?? [],
        assetsMap: result.assetsMap,
        referencesMap: result.referencesMap,
        citationsByPage: result.citationsByPage,
        glossaryMap: result.glossaryMap ?? {},
        glossaryMentionsByPage: result.glossaryMentionsByPage ?? {},
        isImageOnly: result.isImageOnly ?? false,
        refRange: result.refRange ?? null,
        docIsTwoCol: result.docIsTwoCol,
        zonesByPage: result.zonesByPage,
        backlinksMap:
          result.backlinksMap ??
          buildBacklinksMap(result.citationsByPage, result.glossaryMentionsByPage),
      })),
    })),

  restoreTabPinPreview: (tabId, pinId, cropRect, imageUrl) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        pinnedItems: tab.pinnedItems.map((item) =>
          item.id === pinId && item.cropRect === cropRect && item.previewStatus === 'restoring'
            ? { ...item, imageUrl, previewStatus: imageUrl ? undefined : 'unavailable' }
            : item,
        ),
      })),
    })),

  setTabViewport: (tabId, patch) =>
    set((state) =>
      patchTab(state, tabId, (tab) => {
        const nextPage = patch.currentPage ?? tab.currentPage;
        const nextScale = patch.scale !== undefined ? clampScale(patch.scale) : tab.scale;
        const nextScrollTop = patch.scrollTop ?? tab.scrollTop;
        if (
          nextPage === tab.currentPage &&
          nextScale === tab.scale &&
          nextScrollTop === tab.scrollTop
        ) {
          return tab;
        }
        return {
          ...tab,
          currentPage: nextPage,
          scale: nextScale,
          scrollTop: nextScrollTop,
        };
      }),
    ),

  pinItem: (tabId, input) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab) return false;
    if (
      tab.pinnedItems.some(
        (existing) =>
          existing.id === input.id ||
          (input.assetKey !== undefined && existing.assetKey === input.assetKey),
      )
    ) {
      return false;
    }
    const hasCoords = typeof input.canvasX === 'number' && typeof input.canvasY === 'number';
    const slot = hasCoords ? null : findNextCanvasSlot(tab.pinnedItems, tab.canvasViewport);
    const item: PinnedItem = {
      ...input,
      createdAt: input.createdAt ?? Date.now(),
      canvasX: input.canvasX ?? slot?.x,
      canvasY: input.canvasY ?? slot?.y,
      canvasWidth:
        input.canvasWidth ??
        (input.kind === 'note' ? DEFAULT_CANVAS_NOTE_WIDTH : DEFAULT_CANVAS_CARD_WIDTH),
      canvasZ:
        typeof input.canvasZ === 'number' && input.canvasZ >= MIN_CANVAS_CARD_Z
          ? input.canvasZ
          : nextCanvasZ(tab.pinnedItems),
      paperHash: input.paperHash ?? tab.paperHash ?? undefined,
      paperTitle: input.paperTitle ?? tab.fileName,
    };
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return true;
  },

  pinAsset: (tabId, asset, pos) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (
      !tab ||
      tab.pinnedItems.some((item) => item.id === asset.key || item.assetKey === asset.key)
    ) {
      return false;
    }
    const slot = pos ?? findNextCanvasSlot(tab.pinnedItems, tab.canvasViewport);
    const item: PinnedItem = {
      id: asset.key,
      assetKey: asset.key,
      kind: asset.kind,
      title: asset.label,
      subtitle: asset.caption,
      pageNumber: asset.pageNumber,
      imageUrl: asset.imageUrl,
      cropRect: asset.cropRect,
      originalCropRect: asset.cropRect,
      originalImageUrl: asset.imageUrl,
      canvasX: Math.round(slot.x),
      canvasY: Math.round(slot.y),
      canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
      canvasZ: nextCanvasZ(tab.pinnedItems),
      paperHash: tab.paperHash ?? undefined,
      paperTitle: tab.fileName,
      createdAt: Date.now(),
    };
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return true;
  },

  pinReference: (tabId, reference, pos) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (
      !tab ||
      tab.pinnedItems.some((item) => item.id === reference.key || item.assetKey === reference.key)
    ) {
      return false;
    }
    const slot = pos ?? findNextCanvasSlot(tab.pinnedItems, tab.canvasViewport);
    const item: PinnedItem = {
      id: reference.key,
      assetKey: reference.key,
      kind: 'reference',
      automaticTitle: !reference.title,
      title: reference.title || t('reference.number', { index: reference.index }),
      subtitle: reference.authors,
      pageNumber: reference.pageNumber,
      reference,
      canvasX: Math.round(slot.x),
      canvasY: Math.round(slot.y),
      canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
      canvasZ: nextCanvasZ(tab.pinnedItems),
      paperHash: tab.paperHash ?? undefined,
      paperTitle: tab.fileName,
      createdAt: Date.now(),
    };
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return true;
  },

  pinGlossary: (tabId, entry, pos) => {
    const id = glossaryPinId(entry.term);
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || tab.pinnedItems.some((item) => item.id === id || item.assetKey === id)) {
      return false;
    }
    const slot = pos ?? findNextCanvasSlot(tab.pinnedItems, tab.canvasViewport);
    const item: PinnedItem = {
      id,
      assetKey: id,
      kind: 'glossary',
      title: entry.term,
      subtitle: entry.expansion,
      textPreview: entry.contextSentence,
      pageNumber: entry.definedPage,
      cropRect: entry.definedRect,
      canvasX: Math.round(slot.x),
      canvasY: Math.round(slot.y),
      canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
      canvasZ: nextCanvasZ(tab.pinnedItems),
      paperHash: tab.paperHash ?? undefined,
      paperTitle: tab.fileName,
      createdAt: Date.now(),
    };
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return true;
  },

  pinSnip: (tabId, { pageNumber, cropRect, imageUrl, title, canvasX, canvasY }) => {
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const hasCoords = typeof canvasX === 'number' && typeof canvasY === 'number';
        const slot = hasCoords ? null : findNextCanvasSlot(current.pinnedItems, current.canvasViewport);
        const item: PinnedItem = {
          id: `snip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'snip',
          automaticTitle: !title,
          title: title || t('snip.pageTitle', { page: pageNumber }),
          pageNumber,
          imageUrl,
          cropRect,
          originalCropRect: cropRect,
          originalImageUrl: imageUrl,
          canvasX: Math.round(canvasX ?? slot?.x ?? 0),
          canvasY: Math.round(canvasY ?? slot?.y ?? 0),
          canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
          canvasZ: nextCanvasZ(current.pinnedItems),
          paperHash: current.paperHash ?? undefined,
          paperTitle: current.fileName,
          createdAt: Date.now(),
        };
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
  },

  unpinItem: (tabId, id) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.filter((item) => item.id !== id);
        const prevEdges = current.canvasEdges ?? [];
        const nextEdges = prevEdges.filter((edge) => edge.fromId !== id && edge.toId !== id);
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        const updated: PaperTabSession = {
          ...current,
          pinnedItems: nextPins,
          canvasEdges: nextEdges,
        };
        if (nextEdges.length !== prevEdges.length) {
          scheduleSaveCanvasState(updated);
        }
        return updated;
      }),
    })),

  updatePinnedCrop: (tabId, id, cropRect, imageUrl) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.map((item) =>
          item.id === id
            ? {
                ...item,
                originalCropRect: item.originalCropRect ?? item.cropRect,
                originalImageUrl:
                  item.originalImageUrl ?? (item.originalCropRect ? undefined : item.imageUrl),
                cropRect,
                imageUrl,
              }
            : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return {
          ...current,
          pinnedItems: nextPins,
          assetsMap: current.assetsMap[id]
            ? { ...current.assetsMap, [id]: { ...current.assetsMap[id], cropRect, imageUrl } }
            : current.assetsMap,
        };
      }),
    })),

  resetPinnedCrop: (tabId, id, fallbackImageUrl) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const target = current.pinnedItems.find((item) => item.id === id);
        if (!target?.originalCropRect) return current;
        const rect = target.originalCropRect;
        const img = target.originalImageUrl ?? fallbackImageUrl ?? target.imageUrl;
        const nextPins = current.pinnedItems.map((item) =>
          item.id === id ? { ...item, cropRect: rect, imageUrl: img, originalImageUrl: img } : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return {
          ...current,
          pinnedItems: nextPins,
          assetsMap: current.assetsMap[id]
            ? { ...current.assetsMap, [id]: { ...current.assetsMap[id], cropRect: rect, imageUrl: img } }
            : current.assetsMap,
        };
      }),
    })),

  togglePinCollapse: (tabId, id) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.map((item) =>
          item.id === id ? { ...item, collapsed: !item.collapsed } : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    })),

  renamePinnedItem: (tabId, pinId, nextTitle) => {
    const trimmed = nextTitle.trim();
    if (!trimmed) return;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.map((item) =>
          item.id === pinId ? { ...item, title: trimmed, automaticTitle: false } : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
  },

  movePinnedItem: (tabId, id, delta) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = reorderPins(current.pinnedItems, id, delta);
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    })),

  clearPinnedItems: (tabId) => {
    const previous = get().tabs.find((item) => item.id === tabId)?.pinnedItems ?? [];
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, []);
        const updated: PaperTabSession = { ...current, pinnedItems: [], canvasEdges: [] };
        if ((current.canvasEdges ?? []).length > 0) {
          scheduleSaveCanvasState(updated);
        }
        return updated;
      }),
    }));
    return previous;
  },

  restorePinnedItems: (tabId, items) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const merged = [
          ...items,
          ...current.pinnedItems.filter((p) => !items.some((old) => old.id === p.id)),
        ];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, merged);
        return { ...current, pinnedItems: merged };
      }),
    })),

  setTabCanvasStage: (tabId, stage, revealed) =>
    set((state) =>
      patchTab(state, tabId, (current) => {
        const nextRevealed =
          revealed !== undefined ? revealed : Boolean(current.canvasRevealed || stage !== 'pure');
        if (current.canvasStage === stage && Boolean(current.canvasRevealed) === nextRevealed) {
          return current;
        }
        return {
          ...current,
          canvasStage: stage,
          canvasRevealed: nextRevealed,
        };
      }),
    ),

  setCanvasViewport: (tabId, vp) =>
    set((state) =>
      patchTab(state, tabId, (current) => {
        const prev = current.canvasViewport ?? DEFAULT_CANVAS_VIEWPORT;
        const nextX = Number.isFinite(vp.x) ? vp.x : prev.x;
        const nextY = Number.isFinite(vp.y) ? vp.y : prev.y;
        const nextScale = Number.isFinite(vp.scale) ? clampCanvasScale(vp.scale) : prev.scale;
        if (
          current.canvasViewport &&
          prev.x === nextX &&
          prev.y === nextY &&
          prev.scale === nextScale
        ) {
          return current;
        }
        const updated: PaperTabSession = {
          ...current,
          canvasViewport: {
            x: nextX,
            y: nextY,
            scale: nextScale,
          },
        };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    ),

  updatePinCanvas: (tabId, pinId, patch) =>
    set((state) =>
      patchTab(state, tabId, (current) => {
        let changed = false;
        const nextPins = current.pinnedItems.map((item) => {
          if (item.id !== pinId) return item;
          const patchKeys = Object.keys(patch) as Array<keyof PinCanvasPatch>;
          const differs =
            patchKeys.some((key) => !Object.is(item[key], patch[key])) ||
            (patch.title !== undefined && item.automaticTitle !== false);
          if (!differs) return item;
          changed = true;
          return {
            ...item,
            ...patch,
            ...(patch.title !== undefined ? { automaticTitle: false } : {}),
          };
        });
        if (!changed) return current;
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    ),

  addCanvasNote: (tabId, note) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab) return '';
    const id = `note-${Date.now()}-${++canvasEntityCounter}`;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const item: PinnedItem = {
          id,
          kind: 'note',
          automaticTitle: !note.title,
          title: note.title || t('canvas.noteDefaultTitle', { page: note.pageNumber }),
          pageNumber: note.pageNumber,
          noteText: note.noteText ?? '',
          canvasX: Math.round(note.x),
          canvasY: Math.round(note.y),
          canvasWidth: DEFAULT_CANVAS_NOTE_WIDTH,
          canvasZ: nextCanvasZ(current.pinnedItems),
          paperHash: current.paperHash ?? undefined,
          paperTitle: current.fileName,
          createdAt: Date.now(),
        };
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return id;
  },

  addCanvasEdge: (tabId, edge) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || !edge.fromId || !edge.toId || edge.fromId === edge.toId) return '';
    const id = `edge-${Date.now()}-${++canvasEntityCounter}`;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const updated: PaperTabSession = {
          ...current,
          canvasEdges: [...(current.canvasEdges ?? []), { ...edge, id }],
        };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    }));
    return id;
  },

  updateCanvasEdge: (tabId, edgeId, label) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const edges = current.canvasEdges ?? [];
        if (!edges.some((edge) => edge.id === edgeId)) return current;
        const trimmed = label.trim();
        const updated: PaperTabSession = {
          ...current,
          canvasEdges: edges.map((edge) =>
            edge.id === edgeId ? { ...edge, label: trimmed || undefined } : edge,
          ),
        };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    })),

  deleteCanvasEdge: (tabId, edgeId) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const edges = current.canvasEdges ?? [];
        const nextEdges = edges.filter((edge) => edge.id !== edgeId);
        if (nextEdges.length === edges.length) return current;
        const updated: PaperTabSession = { ...current, canvasEdges: nextEdges };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    })),

  addCanvasGroup: (tabId, group) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab) return '';
    const id = `group-${Date.now()}-${++canvasEntityCounter}`;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const updated: PaperTabSession = {
          ...current,
          canvasGroups: [...(current.canvasGroups ?? []), { ...group, id }],
        };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    }));
    return id;
  },

  updateCanvasGroup: (tabId, groupId, patch) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const groups = current.canvasGroups ?? [];
        if (!groups.some((group) => group.id === groupId)) return current;
        const updated: PaperTabSession = {
          ...current,
          canvasGroups: groups.map((group) =>
            group.id === groupId ? { ...group, ...patch } : group,
          ),
        };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    })),

  ungroupCanvasGroup: (tabId, groupId) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const groups = current.canvasGroups ?? [];
        const nextGroups = groups.filter((group) => group.id !== groupId);
        if (nextGroups.length === groups.length) return current;
        let pinsChanged = false;
        const nextPins = current.pinnedItems.map((item) => {
          if (item.groupId !== groupId) return item;
          pinsChanged = true;
          const { groupId: _removed, ...rest } = item;
          return rest;
        });
        if (pinsChanged && current.paperHash) {
          void desktopAdapter.savePins(current.paperHash, nextPins);
        }
        const updated: PaperTabSession = {
          ...current,
          canvasGroups: nextGroups,
          pinnedItems: pinsChanged ? nextPins : current.pinnedItems,
        };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    })),

  moveGroupWithCards: (tabId, groupId, dx, dy, memberIds) => {
    if (dx === 0 && dy === 0) return;
    const memberSet = new Set(memberIds);
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const groups = current.canvasGroups ?? [];
        if (!groups.some((group) => group.id === groupId)) return current;
        const nextGroups = groups.map((group) =>
          group.id === groupId ? { ...group, x: group.x + dx, y: group.y + dy } : group,
        );
        let pinsMoved = false;
        const nextPins = current.pinnedItems.map((item) => {
          if (item.sticky || !memberSet.has(item.id)) return item;
          pinsMoved = true;
          return {
            ...item,
            canvasX: (item.canvasX ?? 0) + dx,
            canvasY: (item.canvasY ?? 0) + dy,
          };
        });
        if (pinsMoved && current.paperHash) {
          void desktopAdapter.savePins(current.paperHash, nextPins);
        }
        const updated: PaperTabSession = {
          ...current,
          canvasGroups: nextGroups,
          pinnedItems: pinsMoved ? nextPins : current.pinnedItems,
        };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    }));
  },

  pushCanvasUndo: (tabId, label) =>
    set((state) => {
      const tab = state.tabs.find((item) => item.id === tabId);
      if (!tab) return state;
      const snapshot: CanvasUndoSnapshot = {
        label,
        pinnedItems: tab.pinnedItems.map(clonePin),
        canvasEdges: cloneEdges(tab.canvasEdges),
        canvasGroups: cloneGroups(tab.canvasGroups),
      };
      const prevStack = state.canvasUndoStacks[tabId] ?? [];
      const nextStack = [...prevStack, snapshot].slice(-MAX_CANVAS_UNDO_STEPS);
      return {
        canvasUndoStacks: {
          ...state.canvasUndoStacks,
          [tabId]: nextStack,
        },
      };
    }),

  undoCanvasAction: (tabId) => {
    const stack = get().canvasUndoStacks[tabId];
    if (!stack || stack.length === 0) return null;
    const snapshot = stack[stack.length - 1];
    const remaining = stack.slice(0, -1);
    set((state) => ({
      canvasUndoStacks: {
        ...state.canvasUndoStacks,
        [tabId]: remaining,
      },
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const restoredPins = snapshot.pinnedItems.map(clonePin);
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, restoredPins);
        const updated: PaperTabSession = {
          ...current,
          pinnedItems: restoredPins,
          canvasEdges: cloneEdges(snapshot.canvasEdges),
          canvasGroups: cloneGroups(snapshot.canvasGroups),
        };
        scheduleSaveCanvasState(updated);
        return updated;
      }),
    }));
    return snapshot.label;
  },

  addHighlights: (tabId, pages, color, note) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const now = Date.now();
        const added: Highlight[] = pages.map((page) => ({
          ...page,
          id: crypto.randomUUID?.() ?? `hl-${now}-${Math.random().toString(36).slice(2, 7)}`,
          color,
          note,
          createdAt: now,
          updatedAt: now,
        }));
        const next = [...current.highlights, ...added];
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  editHighlight: (tabId, id, color, note) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const next = current.highlights.map((h) =>
          h.id === id ? { ...h, color, note, updatedAt: Date.now() } : h,
        );
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  updateHighlight: (tabId, id, patch) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        let matched = false;
        const next = current.highlights.map((h) => {
          if (h.id !== id) return h;
          matched = true;
          return {
            ...h,
            ...(patch.color !== undefined ? { color: patch.color } : {}),
            ...(patch.note !== undefined ? { note: patch.note } : {}),
            updatedAt: Date.now(),
          };
        });
        if (!matched) return current;
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  deleteHighlight: (tabId, id) => {
    get().removeHighlight(tabId, id);
  },

  removeHighlight: (tabId, id) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const next = current.highlights.filter((h) => h.id !== id);
        if (next.length === current.highlights.length) return current;
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  restoreHighlight: (tabId, item) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        if (current.highlights.some((h) => h.id === item.id)) return current;
        const next = [...current.highlights, item];
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  recordJump: (tabId, origin, target) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const jumpHistory = [
          ...current.jumpHistory.slice(0, current.historyCursor),
          { origin, target },
        ].slice(-20);
        return {
          ...current,
          jumpHistory,
          historyCursor: jumpHistory.length,
          historyVisible: true,
        };
      }),
    })),

  navigateHistory: (tabId, direction) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab) return undefined;
    const back = direction === 'back';
    const step = tab.jumpHistory[back ? tab.historyCursor - 1 : tab.historyCursor];
    if (!step) return undefined;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        historyCursor: current.historyCursor + (back ? -1 : 1),
        historyVisible: true,
      })),
    }));
    return back ? step.origin : step.target;
  },

  dismissHistory: (tabId) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        historyVisible: false,
      })),
    })),

  inspectTerm: (tabId, payload) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const deduped = current.termHistory.filter((item) => item.key !== payload.key);
        const termHistory = [payload, ...deduped].slice(0, 24);
        return {
          ...current,
          activeTermLookup: payload,
          termHistory,
        };
      }),
    })),

  clearActiveTerm: (tabId) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) =>
        current.activeTermLookup === null
          ? current
          : {
              ...current,
              activeTermLookup: null,
            },
      ),
    })),

  setPaperTerms: (tabId, paperTerms) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        paperTerms,
      })),
    })),

  upsertPaperTermLocal: (tabId, record) => {
    const stamped: PaperTermRecord = {
      ...record,
      term: record.term.trim(),
      translation: record.translation.trim(),
      updatedAt: record.updatedAt > 0 ? record.updatedAt : Date.now(),
    };
    if (!stamped.term || !stamped.translation) return;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const rest = (current.paperTerms ?? []).filter(
          (item) => item.term.toLowerCase() !== stamped.term.toLowerCase(),
        );
        return {
          ...current,
          paperTerms: [stamped, ...rest],
        };
      }),
    }));
    if (stamped.paperHash) {
      void desktopAdapter.upsertPaperTerm(stamped).catch(() => {});
    }
  },

  deletePaperTermLocal: (tabId, term) => {
    const trimmed = term.trim();
    if (!trimmed) return;
    const targetTab = get().tabs.find((item) => item.id === tabId);
    const matched = (targetTab?.paperTerms ?? []).find(
      (item) => item.term.toLowerCase() === trimmed.toLowerCase(),
    );
    const exactKey = matched?.term ?? trimmed;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        paperTerms: (current.paperTerms ?? []).filter(
          (item) => item.term.toLowerCase() !== trimmed.toLowerCase(),
        ),
      })),
    }));
    if (targetTab?.paperHash) {
      void desktopAdapter.deletePaperTerm(targetTab.paperHash, exactKey).catch(() => {});
    }
  },

  setPageLayoutZones: (tabId, pageNumber, pageZones) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        zonesByPage: {
          ...(current.zonesByPage ?? {}),
          [pageNumber]: pageZones,
        },
      })),
    })),
}));

export async function loadSavedSessionTabs(): Promise<{
  tabs: PersistedTabDescriptor[];
  activeIndex: number;
}> {
  const saved = await desktopAdapter.getKv<{
    tabs?: PersistedTabDescriptor[];
    activeIndex?: number;
  }>(OPEN_TABS_KV_KEY);
  const tabs = Array.isArray(saved?.tabs)
    ? saved.tabs.filter((desc): desc is PersistedTabDescriptor =>
        Boolean(desc && (desc.filePath || desc.sampleId) && typeof desc.fileName === 'string'),
      )
    : [];
  if (tabs.length === 0) {
    return { tabs: [], activeIndex: -1 };
  }
  const rawIndex = saved?.activeIndex;
  if (typeof rawIndex !== 'number' || !Number.isFinite(rawIndex)) {
    return { tabs, activeIndex: 0 };
  }
  if (rawIndex < 0) {
    return { tabs, activeIndex: -1 };
  }
  return {
    tabs,
    activeIndex: Math.min(tabs.length - 1, Math.trunc(rawIndex)),
  };
}
