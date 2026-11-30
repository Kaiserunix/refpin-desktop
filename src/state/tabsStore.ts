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
import { abortTabJob } from '../services/tabJobs';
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
  Math.min(3.0, Math.max(0.3, Number(scale.toFixed(2))));

export const clampCanvasScale = (scale: number) =>
  Math.min(2.4, Math.max(0.25, Number(scale.toFixed(3))));

export const DEFAULT_CANVAS_VIEWPORT: CanvasViewportState = { x: 48, y: 80, scale: 0.92 };
export const DEFAULT_CANVAS_CARD_WIDTH = 256;
export const DEFAULT_CANVAS_NOTE_WIDTH = 236;
export const MAX_CANVAS_UNDO_STEPS = 30;
export const MIN_CANVAS_CARD_Z = 8;
export const CANVAS_SLOT_MIN_DX = 284;
export const CANVAS_SLOT_MIN_DY = 240;
export const CANVAS_SLOT_MIN_Y = 56;
export const CANVAS_SLOT_GHOST_CLEAR_Y = 316;
export const CANVAS_CARD_VERTICAL_GAP = 28;
const CANVAS_CARD_HORIZONTAL_GAP = 28;
const CANVAS_SLOT_STEP_X = 296;
const CANVAS_CARD_IMAGE_MAX_H = 240;
const CANVAS_CARD_IMAGE_MIN_H = 48;
const CANVAS_CARD_CHROME_BASE_H = 72;
const CANVAS_CARD_CHROME_SUBTITLE_H = 112;
const CANVAS_CARD_NOTE_HEIGHT = 168;
const CANVAS_CARD_FALLBACK_HEIGHT = 240;
const CANVAS_CARD_TALL_FALLBACK_HEIGHT = 320;
const CANVAS_CARD_COLLAPSED_HEIGHT = 64;
const PDF_PAGE_DEFAULT_ASPECT = 1.32;
const CANVAS_STATE_SAVE_DEBOUNCE_MS = 200;

const OPEN_TABS_KV_KEY = 'session.openTabs.v1';

export type StoredTabDescriptor = PersistedTabDescriptor & {
  canvasStage?: WorkspaceStage;
};

type PinWithMeasuredHeight = PinnedItem & {
  canvasHeight?: number;
  imageWidth?: number;
  imageHeight?: number;
};

export type CanvasSlotPin = Pick<PinnedItem, 'canvasX' | 'canvasY' | 'sticky'> & {
  id?: string;
  kind?: PinnedItem['kind'];
  title?: string;
  subtitle?: string;
  canvasWidth?: number;
  canvasHeight?: number;
  collapsed?: boolean;
  cropRect?: NormalizedRect;
  imageUrl?: string;
  imageWidth?: number;
  imageHeight?: number;
};

interface PendingRestoredStageEntry {
  filePath?: string | null;
  sampleId?: string | null;
  paperHash?: string | null;
  canvasStage: WorkspaceStage;
}

const pendingRestoredTabStages: PendingRestoredStageEntry[] = [];
const autoPlacedPinKeys = new Set<string>();

function isValidWorkspaceStage(value: unknown): value is WorkspaceStage {
  return value === 'pure' || value === 'split' || value === 'full';
}

function autoPlacedKey(tabId: string, pinId: string): string {
  return `${tabId}:${pinId}`;
}

function markAutoPlacedPin(tabId: string, pinId: string): void {
  autoPlacedPinKeys.add(autoPlacedKey(tabId, pinId));
}

function clearAutoPlacedPin(tabId: string, pinId: string): void {
  autoPlacedPinKeys.delete(autoPlacedKey(tabId, pinId));
}

function clearTabAutoPlacedPins(tabId: string): void {
  const prefix = `${tabId}:`;
  for (const key of autoPlacedPinKeys) {
    if (key.startsWith(prefix)) {
      autoPlacedPinKeys.delete(key);
    }
  }
}

function getMeasuredPinHeight(pin: Partial<CanvasSlotPin>): number | undefined {
  const h = (pin as Partial<PinWithMeasuredHeight>).canvasHeight;
  return typeof h === 'number' && Number.isFinite(h) && h > 0 ? Math.round(h) : undefined;
}

function stripMeasuredPinHeight(pin: PinnedItem): PinnedItem {
  if ((pin as PinWithMeasuredHeight).canvasHeight === undefined) return pin;
  const { canvasHeight: _dropped, ...rest } = pin as PinWithMeasuredHeight;
  return rest;
}

function matchesRestoredStage(
  entry: PendingRestoredStageEntry,
  filePath?: string | null,
  sampleId?: string | null,
  paperHash?: string | null,
): boolean {
  if (filePath && entry.filePath && entry.filePath === filePath) return true;
  if (sampleId && entry.sampleId && entry.sampleId === sampleId) return true;
  if (paperHash && entry.paperHash && entry.paperHash === paperHash) return true;
  return false;
}

function peekRestoredTabStage(
  filePath?: string | null,
  sampleId?: string | null,
): WorkspaceStage | undefined {
  const match = pendingRestoredTabStages.find((entry) =>
    matchesRestoredStage(entry, filePath, sampleId, null),
  );
  return match?.canvasStage;
}

function consumeRestoredTabStage(
  filePath?: string | null,
  sampleId?: string | null,
  paperHash?: string | null,
): WorkspaceStage | undefined {
  const idx = pendingRestoredTabStages.findIndex((entry) =>
    matchesRestoredStage(entry, filePath, sampleId, paperHash),
  );
  if (idx < 0) return undefined;
  const [entry] = pendingRestoredTabStages.splice(idx, 1);
  return entry.canvasStage;
}

const canvasStateTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingCanvasStates = new Map<string, {state: PersistedCanvasState; previous: PersistedCanvasState}>();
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
      void desktopAdapter.saveCanvasState(paperHash, payload.state, payload.previous).catch(() => {});
    }
    return;
  }
  for (const [hash, timer] of [...canvasStateTimers.entries()]) {
    clearTimeout(timer);
    canvasStateTimers.delete(hash);
    const payload = pendingCanvasStates.get(hash);
    if (payload) {
      pendingCanvasStates.delete(hash);
      void desktopAdapter.saveCanvasState(hash, payload.state, payload.previous).catch(() => {});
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

function scheduleSaveCanvasState(tab: PaperTabSession, before: PaperTabSession): void {
  const paperHash = tab.paperHash;
  if (!paperHash) return;
  ensureCanvasUnloadFlushWired();
  const payload: PersistedCanvasState = {
    edges: tab.canvasEdges ?? [],
    groups: tab.canvasGroups ?? [],
    viewport: tab.canvasViewport ? { ...tab.canvasViewport } : undefined,
  };
  pendingCanvasStates.set(paperHash, { state: payload, previous: pendingCanvasStates.get(paperHash)?.previous ?? {
    edges: before.canvasEdges ?? [], groups: before.canvasGroups ?? [],
  } });
  const prev = canvasStateTimers.get(paperHash);
  if (prev !== undefined) clearTimeout(prev);
  const timer = setTimeout(() => {
    canvasStateTimers.delete(paperHash);
    const latest = pendingCanvasStates.get(paperHash);
    if (!latest) return;
    pendingCanvasStates.delete(paperHash);
    void desktopAdapter.saveCanvasState(paperHash, latest.state, latest.previous).catch(() => {});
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

export function getEstimatedCardHeight(pin: Partial<CanvasSlotPin>): number {
  const measured = getMeasuredPinHeight(pin);
  if (measured !== undefined) return measured;
  if (pin.collapsed) return CANVAS_CARD_COLLAPSED_HEIGHT;
  if (pin.kind === 'note') return CANVAS_CARD_NOTE_HEIGHT;
  if (pin.kind === 'reference') return 210;
  if (pin.kind === 'glossary') return 180;

  const width = pin.canvasWidth ?? DEFAULT_CANVAS_CARD_WIDTH;
  const innerImgWidth = Math.max(120, width - 44);
  const trimmedTitle = pin.title?.trim() ?? '';
  const trimmedSubtitle = pin.subtitle?.trim() ?? '';
  const hasSubtitle = Boolean(trimmedSubtitle && trimmedSubtitle !== trimmedTitle);
  const chromeH = hasSubtitle ? CANVAS_CARD_CHROME_SUBTITLE_H : CANVAS_CARD_CHROME_BASE_H;

  if (
    typeof pin.imageWidth === 'number' &&
    Number.isFinite(pin.imageWidth) &&
    pin.imageWidth > 0 &&
    typeof pin.imageHeight === 'number' &&
    Number.isFinite(pin.imageHeight) &&
    pin.imageHeight > 0
  ) {
    const aspectRatio = pin.imageHeight / pin.imageWidth;
    const imgH = Math.min(
      CANVAS_CARD_IMAGE_MAX_H,
      Math.max(CANVAS_CARD_IMAGE_MIN_H, Math.round(innerImgWidth * aspectRatio)),
    );
    return Math.min(380, Math.max(120, imgH + chromeH));
  }

  if (
    pin.cropRect &&
    Number.isFinite(pin.cropRect.width) &&
    pin.cropRect.width > 0 &&
    Number.isFinite(pin.cropRect.height) &&
    pin.cropRect.height > 0
  ) {
    const aspectRatio = (pin.cropRect.height * PDF_PAGE_DEFAULT_ASPECT) / pin.cropRect.width;
    const imgH = Math.min(
      CANVAS_CARD_IMAGE_MAX_H,
      Math.max(CANVAS_CARD_IMAGE_MIN_H, Math.round(innerImgWidth * aspectRatio)),
    );
    return Math.min(380, Math.max(120, imgH + chromeH));
  }

  if (pin.kind === 'figure' || pin.kind === 'snip') {
    return CANVAS_CARD_TALL_FALLBACK_HEIGHT;
  }
  return CANVAS_CARD_FALLBACK_HEIGHT;
}

export function findNextCanvasSlot(
  existingPins: ReadonlyArray<CanvasSlotPin>,
  viewport?: CanvasViewportState,
  candidate?: Partial<CanvasSlotPin>,
): { x: number; y: number } {
  const vp = viewport ?? DEFAULT_CANVAS_VIEWPORT;
  const scale = vp.scale > 0 ? vp.scale : 1;
  const baseX = Math.round((200 - vp.x) / scale - 128);
  const baseY = Math.max(CANVAS_SLOT_MIN_Y, Math.round((CANVAS_SLOT_GHOST_CLEAR_Y - vp.y) / scale));
  const placed = existingPins
    .filter((p) => !p.sticky && typeof p.canvasX === 'number' && typeof p.canvasY === 'number')
    .map((p) => ({
      x: p.canvasX!,
      y: p.canvasY!,
      w: p.canvasWidth ?? (p.kind === 'note' ? DEFAULT_CANVAS_NOTE_WIDTH : DEFAULT_CANVAS_CARD_WIDTH),
      h: getEstimatedCardHeight(p),
    }));

  const candW =
    candidate?.canvasWidth ??
    (candidate?.kind === 'note' ? DEFAULT_CANVAS_NOTE_WIDTH : DEFAULT_CANVAS_CARD_WIDTH);
  const candH = candidate ? getEstimatedCardHeight(candidate) : CANVAS_CARD_FALLBACK_HEIGHT;

  const hasOverlap = (tx: number, ty: number): boolean =>
    placed.some((c) => {
      const xOverlaps =
        tx < c.x + c.w + CANVAS_CARD_HORIZONTAL_GAP &&
        tx + candW + CANVAS_CARD_HORIZONTAL_GAP > c.x;
      const yOverlaps =
        ty < c.y + c.h + CANVAS_CARD_VERTICAL_GAP &&
        ty + candH + CANVAS_CARD_VERTICAL_GAP > c.y;
      return xOverlaps && yOverlaps;
    });

  // Compute shortest-column candidate across tidy 2-column Split layout, guaranteeing real 2D clearance
  const colCount = 2;
  let bestSlot: { x: number; y: number } | null = null;

  for (let col = 0; col < colCount; col++) {
    const colX = Math.round(baseX + col * CANVAS_SLOT_STEP_X);
    let maxBottom = baseY - CANVAS_CARD_VERTICAL_GAP;
    for (const c of placed) {
      const xIntersects =
        colX < c.x + c.w + CANVAS_CARD_HORIZONTAL_GAP &&
        colX + candW + CANVAS_CARD_HORIZONTAL_GAP > c.x;
      if (xIntersects) {
        maxBottom = Math.max(maxBottom, c.y + c.h);
      }
    }
    let ty = Math.max(
      CANVAS_SLOT_MIN_Y,
      Math.max(baseY, Math.round(maxBottom + CANVAS_CARD_VERTICAL_GAP)),
    );

    for (let guard = 0; guard < 120 && hasOverlap(colX, ty); guard++) {
      let nextTy = ty + CANVAS_CARD_VERTICAL_GAP;
      for (const c of placed) {
        const xIntersects =
          colX < c.x + c.w + CANVAS_CARD_HORIZONTAL_GAP &&
          colX + candW + CANVAS_CARD_HORIZONTAL_GAP > c.x;
        const yIntersects =
          ty < c.y + c.h + CANVAS_CARD_VERTICAL_GAP &&
          ty + candH + CANVAS_CARD_VERTICAL_GAP > c.y;
        if (xIntersects && yIntersects) {
          nextTy = Math.max(nextTy, Math.round(c.y + c.h + CANVAS_CARD_VERTICAL_GAP));
        }
      }
      ty = nextTy;
    }

    if (!hasOverlap(colX, ty)) {
      if (!bestSlot || ty < bestSlot.y) {
        bestSlot = { x: colX, y: ty };
      }
    }
  }

  if (bestSlot) {
    return bestSlot;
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
  canvasStage?: WorkspaceStage;
}): PaperTabSession {
  const initialStage = init.canvasStage ?? 'pure';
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
    canvasStage: initialStage,
    canvasRevealed: initialStage === 'full',
    canvasViewport: { ...DEFAULT_CANVAS_VIEWPORT },
    canvasEdges: [],
    canvasGroups: [],
  };
}

function persistOpenTabList(tabs: PaperTabSession[], activeTabId: string | null) {
  const persistable = tabs.filter((tab) => tab.filePath || tab.sampleId);
  const descriptors: StoredTabDescriptor[] = persistable.map((tab) => ({
    filePath: tab.filePath,
    sampleId: tab.sampleId,
    fileName: tab.fileName,
    paperHash: tab.paperHash,
    ...(tab.canvasStage ? { canvasStage: tab.canvasStage } : {}),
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
  canvasStage?: WorkspaceStage;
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
      canvasStage?: WorkspaceStage;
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
  updatePinCanvasHeight: (tabId: string, pinId: string, height: number) => void;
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
  resetVisualZones: (tabId: string) => void;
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
    const restoredStage = isValidWorkspaceStage(init.canvasStage)
      ? init.canvasStage
      : peekRestoredTabStage(init.filePath, init.sampleId);
    const tab = createEmptyTab({
      id,
      fileName: init.fileName,
      filePath: init.filePath,
      sampleId: init.sampleId,
      canvasStage: restoredStage,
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
    abortTabJob(tabId);
    clearTabAutoPlacedPins(tabId);
    if (target.paperHash) {
      if (!tabs.some(other => other.id !== tabId && other.paperHash === target.paperHash)) {
        void desktopAdapter.schedulerCancelPaper(target.paperHash).catch(() => {});
        void desktopAdapter.cancelLayoutParse(target.paperHash).catch(() => {});
      }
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
      clearTabAutoPlacedPins(tab.id);
      if (tab.paperHash) {
        if (keep.paperHash !== tab.paperHash) {
          void desktopAdapter.schedulerCancelPaper(tab.paperHash).catch(() => {});
          void desktopAdapter.cancelLayoutParse(tab.paperHash).catch(() => {});
        }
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
        clearTabAutoPlacedPins(tabId);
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
          const slot = hasCoords ? null : findNextCanvasSlot(restoredPins, vp, item);
          if (!hasCoords) {
            markAutoPlacedPin(tabId, item.id);
          }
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
        const resolvedFilePath = payload.filePath !== undefined ? payload.filePath : tab.filePath;
        const consumedStage = consumeRestoredTabStage(
          resolvedFilePath,
          tab.sampleId,
          payload.paperHash,
        );
        const explicitStage = isValidWorkspaceStage(payload.canvasStage)
          ? payload.canvasStage
          : consumedStage;

        let nextCanvasStage: WorkspaceStage;
        let nextCanvasRevealed: boolean;
        if (explicitStage === 'full') {
          nextCanvasStage = 'full';
          nextCanvasRevealed = true;
        } else if (explicitStage === 'split') {
          nextCanvasStage = hasPins ? 'split' : 'pure';
          nextCanvasRevealed = hasPins;
        } else if (explicitStage === 'pure') {
          nextCanvasStage = 'pure';
          nextCanvasRevealed = false;
        } else {
          nextCanvasStage = tab.canvasRevealed
            ? (tab.canvasStage ?? 'split')
            : hasPins
              ? 'split'
              : 'pure';
          nextCanvasRevealed = Boolean(tab.canvasRevealed || hasPins);
        }

        return {
          ...tab,
          pdfDoc: payload.pdfDoc,
          builtinZonesByPage: undefined,
          zonesByPage: undefined,
          paperHash: payload.paperHash,
          fileName: payload.fileName,
          filePath: resolvedFilePath,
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
          canvasStage: nextCanvasStage,
          canvasRevealed: nextCanvasRevealed,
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
        builtinZonesByPage: result.zonesByPage,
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
    const slot = hasCoords ? null : findNextCanvasSlot(tab.pinnedItems, tab.canvasViewport, input);
    if (!hasCoords) {
      markAutoPlacedPin(tabId, input.id);
    } else {
      clearAutoPlacedPin(tabId, input.id);
    }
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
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
    const candidate: Partial<CanvasSlotPin> = {
      kind: asset.kind,
      title: asset.label,
      subtitle: asset.caption,
      cropRect: asset.cropRect,
      imageUrl: asset.imageUrl,
      canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
    };
    const slot = pos ?? findNextCanvasSlot(tab.pinnedItems, tab.canvasViewport, candidate);
    if (!pos) {
      markAutoPlacedPin(tabId, asset.key);
    } else {
      clearAutoPlacedPin(tabId, asset.key);
    }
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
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
    const slot =
      pos ??
      findNextCanvasSlot(tab.pinnedItems, tab.canvasViewport, {
        kind: 'reference',
        title: reference.title,
        subtitle: reference.authors,
        canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
      });
    if (!pos) {
      markAutoPlacedPin(tabId, reference.key);
    } else {
      clearAutoPlacedPin(tabId, reference.key);
    }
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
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
    const slot =
      pos ??
      findNextCanvasSlot(tab.pinnedItems, tab.canvasViewport, {
        kind: 'glossary',
        title: entry.term,
        subtitle: entry.expansion,
        canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
      });
    if (!pos) {
      markAutoPlacedPin(tabId, id);
    } else {
      clearAutoPlacedPin(tabId, id);
    }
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return true;
  },

  pinSnip: (tabId, { pageNumber, cropRect, imageUrl, title, canvasX, canvasY }) => {
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const hasCoords = typeof canvasX === 'number' && typeof canvasY === 'number';
        const slot = hasCoords
          ? null
          : findNextCanvasSlot(current.pinnedItems, current.canvasViewport, {
              kind: 'snip',
              title,
              cropRect,
              imageUrl,
              canvasWidth: DEFAULT_CANVAS_CARD_WIDTH,
            });
        const id = `snip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        if (!hasCoords) {
          markAutoPlacedPin(tabId, id);
        }
        const item: PinnedItem = {
          id,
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
  },

  unpinItem: (tabId, id) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        clearAutoPlacedPin(tabId, id);
        const nextPins = current.pinnedItems.filter((item) => item.id !== id);
        const prevEdges = current.canvasEdges ?? [];
        const nextEdges = prevEdges.filter((edge) => edge.fromId !== id && edge.toId !== id);
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        const updated: PaperTabSession = {
          ...current,
          pinnedItems: nextPins,
          canvasEdges: nextEdges,
        };
        if (nextEdges.length !== prevEdges.length) {
          scheduleSaveCanvasState(updated, current);
        }
        return updated;
      }),
    })),

  updatePinnedCrop: (tabId, id, cropRect, imageUrl) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.map((item) =>
          item.id === id
            ? stripMeasuredPinHeight({
                ...item,
                originalCropRect: item.originalCropRect ?? item.cropRect,
                originalImageUrl:
                  item.originalImageUrl ?? (item.originalCropRect ? undefined : item.imageUrl),
                cropRect,
                imageUrl,
              })
            : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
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
          item.id === id
            ? stripMeasuredPinHeight({
                ...item,
                cropRect: rect,
                imageUrl: img,
                originalImageUrl: img,
              })
            : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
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
          item.id === id ? stripMeasuredPinHeight({ ...item, collapsed: !item.collapsed }) : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
  },

  movePinnedItem: (tabId, id, delta) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = reorderPins(current.pinnedItems, id, delta);
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        return { ...current, pinnedItems: nextPins };
      }),
    })),

  clearPinnedItems: (tabId) => {
    const previous = get().tabs.find((item) => item.id === tabId)?.pinnedItems ?? [];
    clearTabAutoPlacedPins(tabId);
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, [], current.pinnedItems);
        const updated: PaperTabSession = { ...current, pinnedItems: [], canvasEdges: [] };
        if ((current.canvasEdges ?? []).length > 0) {
          scheduleSaveCanvasState(updated, current);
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, merged, current.pinnedItems);
        return { ...current, pinnedItems: merged };
      }),
    })),

  setTabCanvasStage: (tabId, stage, revealed) =>
    set((state) => {
      const next = patchTab(state, tabId, (current) => {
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
      });
      if ('tabs' in next && next.tabs !== state.tabs) {
        const updatedTab = next.tabs.find((tab) => tab.id === tabId);
        if (updatedTab && (updatedTab.filePath || updatedTab.sampleId)) {
          persistOpenTabList(next.tabs, state.activeTabId);
        }
      }
      return next;
    }),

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
        scheduleSaveCanvasState(updated, current);
        return updated;
      }),
    ),

  updatePinCanvas: (tabId, pinId, patch) =>
    set((state) =>
      patchTab(state, tabId, (current) => {
        let changed = false;
        const movedManually = patch.canvasX !== undefined || patch.canvasY !== undefined;
        const invalidatesHeight =
          patch.canvasWidth !== undefined || patch.collapsed !== undefined;
        const nextPins = current.pinnedItems.map((item) => {
          if (item.id !== pinId) return item;
          const patchKeys = Object.keys(patch) as Array<keyof PinCanvasPatch>;
          const differs =
            patchKeys.some((key) => !Object.is(item[key], patch[key])) ||
            (patch.title !== undefined && item.automaticTitle !== false);
          if (!differs) return item;
          changed = true;
          if (movedManually) {
            clearAutoPlacedPin(tabId, pinId);
          }
          const updated: PinnedItem = {
            ...item,
            ...patch,
            ...(patch.title !== undefined ? { automaticTitle: false } : {}),
          };
          return invalidatesHeight ? stripMeasuredPinHeight(updated) : updated;
        });
        if (!changed) return current;
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        return { ...current, pinnedItems: nextPins };
      }),
    ),

  updatePinCanvasHeight: (tabId, pinId, height) => {
    if (!Number.isFinite(height) || height < 40) return;
    const roundedHeight = Math.round(height);
    set((state) =>
      patchTab(state, tabId, (current) => {
        const target = current.pinnedItems.find((item) => item.id === pinId);
        if (!target) return current;
        const prevMeasured = getMeasuredPinHeight(target);
        if (prevMeasured !== undefined && Math.abs(prevMeasured - roundedHeight) <= 2) {
          return current;
        }

        let nextPins = current.pinnedItems.map((item) =>
          item.id === pinId
            ? ({ ...item, canvasHeight: roundedHeight } as PinnedItem)
            : item,
        );

        let positionsChanged = false;
        if (
          !target.sticky &&
          typeof target.canvasX === 'number' &&
          typeof target.canvasY === 'number'
        ) {
          const worldSorted = nextPins
            .filter(
              (item) =>
                !item.sticky &&
                typeof item.canvasX === 'number' &&
                typeof item.canvasY === 'number',
            )
            .sort((a, b) => (a.canvasY ?? 0) - (b.canvasY ?? 0));

          const yUpdates = new Map<string, number>();
          const getCurY = (item: PinnedItem) => yUpdates.get(item.id) ?? (item.canvasY ?? 0);
          const getCurW = (item: PinnedItem) =>
            item.canvasWidth ??
            (item.kind === 'note' ? DEFAULT_CANVAS_NOTE_WIDTH : DEFAULT_CANVAS_CARD_WIDTH);
          const getCurH = (item: PinnedItem) => getEstimatedCardHeight(item);

          const targetIdx = worldSorted.findIndex((item) => item.id === pinId);
          if (targetIdx >= 0) {
            const shiftedOrTrigger = new Set<string>([pinId]);
            for (let i = targetIdx; i < worldSorted.length; i++) {
              const upper = worldSorted[i];
              if (!shiftedOrTrigger.has(upper.id)) continue;
              const upperX = upper.canvasX ?? 0;
              const upperY = getCurY(upper);
              const upperW = getCurW(upper);
              const upperH = getCurH(upper);
              const requiredTop = Math.round(upperY + upperH + CANVAS_CARD_VERTICAL_GAP);

              for (let j = i + 1; j < worldSorted.length; j++) {
                const lower = worldSorted[j];
                if (!autoPlacedPinKeys.has(autoPlacedKey(tabId, lower.id))) continue;
                const lowerX = lower.canvasX ?? 0;
                const lowerY = getCurY(lower);
                const lowerW = getCurW(lower);
                const sameColumn =
                  lowerX < upperX + upperW + CANVAS_CARD_HORIZONTAL_GAP &&
                  lowerX + lowerW + CANVAS_CARD_HORIZONTAL_GAP > upperX;
                if (!sameColumn) continue;
                if (lowerY < requiredTop) {
                  yUpdates.set(lower.id, requiredTop);
                  shiftedOrTrigger.add(lower.id);
                  positionsChanged = true;
                }
              }
            }
          }

          if (positionsChanged) {
            nextPins = nextPins.map((item) => {
              const updatedY = yUpdates.get(item.id);
              return updatedY !== undefined ? { ...item, canvasY: updatedY } : item;
            });
          }
        }

        if (positionsChanged && current.paperHash) {
          void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        }
        return { ...current, pinnedItems: nextPins };
      }),
    );
  },

  addCanvasNote: (tabId, note) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab) return '';
    const id = `note-${crypto.randomUUID?.() ?? `${Date.now()}-${++canvasEntityCounter}`}`;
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return id;
  },

  addCanvasEdge: (tabId, edge) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || !edge.fromId || !edge.toId || edge.fromId === edge.toId) return '';
    const id = `edge-${crypto.randomUUID?.() ?? `${Date.now()}-${++canvasEntityCounter}`}`;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const updated: PaperTabSession = {
          ...current,
          canvasEdges: [...(current.canvasEdges ?? []), { ...edge, id }],
        };
        scheduleSaveCanvasState(updated, current);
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
        scheduleSaveCanvasState(updated, current);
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
        scheduleSaveCanvasState(updated, current);
        return updated;
      }),
    })),

  addCanvasGroup: (tabId, group) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab) return '';
    const id = `group-${crypto.randomUUID?.() ?? `${Date.now()}-${++canvasEntityCounter}`}`;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const updated: PaperTabSession = {
          ...current,
          canvasGroups: [...(current.canvasGroups ?? []), { ...group, id }],
        };
        scheduleSaveCanvasState(updated, current);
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
        scheduleSaveCanvasState(updated, current);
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
          void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        }
        const updated: PaperTabSession = {
          ...current,
          canvasGroups: nextGroups,
          pinnedItems: pinsChanged ? nextPins : current.pinnedItems,
        };
        scheduleSaveCanvasState(updated, current);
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
          clearAutoPlacedPin(tabId, item.id);
          return {
            ...item,
            canvasX: (item.canvasX ?? 0) + dx,
            canvasY: (item.canvasY ?? 0) + dy,
          };
        });
        if (pinsMoved && current.paperHash) {
          void desktopAdapter.savePins(current.paperHash, nextPins, current.pinnedItems);
        }
        const updated: PaperTabSession = {
          ...current,
          canvasGroups: nextGroups,
          pinnedItems: pinsMoved ? nextPins : current.pinnedItems,
        };
        scheduleSaveCanvasState(updated, current);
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
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, restoredPins, current.pinnedItems);
        const updated: PaperTabSession = {
          ...current,
          pinnedItems: restoredPins,
          canvasEdges: cloneEdges(snapshot.canvasEdges),
          canvasGroups: cloneGroups(snapshot.canvasGroups),
        };
        scheduleSaveCanvasState(updated, current);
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
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next, current.highlights);
        return { ...current, highlights: next };
      }),
    })),

  editHighlight: (tabId, id, color, note) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const next = current.highlights.map((h) =>
          h.id === id ? { ...h, color, note, updatedAt: Date.now() } : h,
        );
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next, current.highlights);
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
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next, current.highlights);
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
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next, current.highlights);
        return { ...current, highlights: next };
      }),
    })),

  restoreHighlight: (tabId, item) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        if (current.highlights.some((h) => h.id === item.id)) return current;
        const next = [...current.highlights, item];
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next, current.highlights);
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

  resetVisualZones: (tabId) => set(state => {
    const tab = state.tabs.find(item => item.id === tabId);
    if (!tab || tab.zonesByPage === tab.builtinZonesByPage) return state;
    return { tabs: updateTabInList(state.tabs, tabId, current => ({ ...current, zonesByPage: current.builtinZonesByPage })) };
  }),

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
  tabs: StoredTabDescriptor[];
  activeIndex: number;
}> {
  pendingRestoredTabStages.length = 0;
  const saved = await desktopAdapter.getKv<{
    tabs?: StoredTabDescriptor[];
    activeIndex?: number;
  }>(OPEN_TABS_KV_KEY);
  const tabs: StoredTabDescriptor[] = Array.isArray(saved?.tabs)
    ? saved.tabs
        .filter((desc): desc is StoredTabDescriptor =>
          Boolean(desc && (desc.filePath || desc.sampleId) && typeof desc.fileName === 'string'),
        )
        .map((desc) => ({
          filePath: desc.filePath,
          sampleId: desc.sampleId,
          fileName: desc.fileName,
          paperHash: desc.paperHash,
          ...(isValidWorkspaceStage(desc.canvasStage) ? { canvasStage: desc.canvasStage } : {}),
        }))
    : [];
  for (const desc of tabs) {
    if (desc.canvasStage) {
      pendingRestoredTabStages.push({
        filePath: desc.filePath,
        sampleId: desc.sampleId,
        paperHash: desc.paperHash,
        canvasStage: desc.canvasStage,
      });
    }
  }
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

/** Refresh open documents after a sync, keeping their PDF handles, thumbnails and viewport. */
export async function refreshSyncedAnnotations(): Promise<void> {
  await Promise.all(useTabsStore.getState().tabs.map(async before => {
    const { paperHash } = before;
    if (!paperHash || !before.pdfDoc) return;
    const [notes, canvas] = await Promise.all([
      desktopAdapter.loadPaperState(paperHash),
      desktopAdapter.loadCanvasState(paperHash),
    ]);
    const existing = new Map(before.pinnedItems.map(item => [item.id, item]));
    useTabsStore.setState(state => ({
      tabs: updateTabInList(state.tabs, before.id, tab => {
        if (tab.pdfDoc !== before.pdfDoc) return tab;
        return {
          ...tab,
          pinnedItems: tab.pinnedItems === before.pinnedItems ? notes.pins.map(pin => {
            const old = existing.get(pin.id);
            return { ...pin, imageUrl: old?.imageUrl, originalImageUrl: old?.originalImageUrl };
          }) : tab.pinnedItems,
          highlights: tab.highlights === before.highlights ? notes.highlights : tab.highlights,
          canvasEdges: tab.canvasEdges === before.canvasEdges && canvas ? canvas.edges : tab.canvasEdges,
          canvasGroups: tab.canvasGroups === before.canvasGroups && canvas ? canvas.groups : tab.canvasGroups,
        };
      }),
    }));
  }));
}
