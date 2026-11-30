import { desktopAdapter } from '../platform/desktopAdapter';
import { create } from 'zustand';
import { t } from '../i18n/core';
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasViewportState,
  PinnedItem,
} from '../types/paper';
import {
  CANVAS_SLOT_MIN_Y,
  clampCanvasScale,
  DEFAULT_CANVAS_CARD_WIDTH,
  DEFAULT_CANVAS_NOTE_WIDTH,
  MAX_CANVAS_UNDO_STEPS,
  MIN_CANVAS_CARD_Z,
} from './tabsStore';

export const CROSS_CANVAS_STORAGE_KEY = 'refpin.crossCanvas.v1';
export const DEFAULT_CROSS_VIEWPORT: CanvasViewportState = { x: 80, y: 68, scale: 0.94 };
export const CROSS_COLUMN_STRIDE_X = 336;
export const CROSS_ROW_STRIDE_Y = 250;
export const CROSS_CARD_VERTICAL_GAP = 28;
export const CROSS_TALL_CARD_FALLBACK_HEIGHT = 370;
export const CROSS_DEFAULT_CARD_FALLBACK_HEIGHT = 220;
const CROSS_COLUMN_BASE_X = 64;
const CROSS_COLUMN_BASE_Y = 64;

export type CrossCardAccent = 'amber' | 'teal';

export interface CrossCanvasCard extends PinnedItem {
  sourcePaperHash: string | null;
  sourceTabId: string | null;
  sourceFileName: string;
  accent: CrossCardAccent;
  canvasHeight?: number;
}

export interface SendCardToCrossInput {
  card: PinnedItem;
  sourcePaperHash: string | null;
  sourceTabId: string | null;
  sourceFileName: string;
  accent?: CrossCardAccent;
  canvasX?: number;
  canvasY?: number;
  canvasHeight?: number;
}

export type CrossCardPatch = Partial<
  Pick<
    CrossCanvasCard,
    | 'canvasX'
    | 'canvasY'
    | 'canvasWidth'
    | 'canvasHeight'
    | 'canvasZ'
    | 'sticky'
    | 'groupId'
    | 'noteText'
    | 'title'
    | 'collapsed'
    | 'accent'
  >
>;

export interface CrossCanvasUndoSnapshot {
  label: string;
  cards: CrossCanvasCard[];
  edges: CanvasEdge[];
  groups: CanvasGroup[];
}

interface PersistedCrossCanvas {
  cards: CrossCanvasCard[];
  edges: CanvasEdge[];
  groups: CanvasGroup[];
  viewport: CanvasViewportState;
}

interface CrossCanvasState {
  cards: CrossCanvasCard[];
  edges: CanvasEdge[];
  groups: CanvasGroup[];
  viewport: CanvasViewportState;
  undoStack: CrossCanvasUndoSnapshot[];

  sendCardToCross: (input: SendCardToCrossInput) => string;
  removeCrossCard: (cardId: string) => void;
  removeCrossCards: (cardIds: string[], undoLabel?: string) => void;
  updateCrossCard: (cardId: string, patch: CrossCardPatch) => void;
  addCrossNote: (note: {
    x: number;
    y: number;
    pageNumber?: number;
    title?: string;
    noteText?: string;
    sourcePaperHash?: string | null;
    sourceTabId?: string | null;
    sourceFileName?: string;
  }) => string;
  addCrossEdge: (edge: Omit<CanvasEdge, 'id'>) => string;
  updateCrossEdge: (edgeId: string, label: string) => void;
  deleteCrossEdge: (edgeId: string) => void;
  addCrossGroup: (group: Omit<CanvasGroup, 'id'>) => string;
  updateCrossGroup: (groupId: string, patch: Partial<Omit<CanvasGroup, 'id'>>) => void;
  ungroupCrossGroup: (groupId: string) => void;
  moveCrossGroupWithCards: (
    groupId: string,
    dx: number,
    dy: number,
    memberIds: string[],
  ) => void;
  setCrossViewport: (vp: CanvasViewportState) => void;
  pushCrossUndo: (label: string) => void;
  undoCrossAction: () => string | null;
  clearCrossCanvas: () => void;
}

function cloneCrossCard(card: CrossCanvasCard): CrossCanvasCard {
  return {
    ...card,
    cropRect: card.cropRect ? { ...card.cropRect } : undefined,
    originalCropRect: card.originalCropRect ? { ...card.originalCropRect } : undefined,
    reference: card.reference ? { ...card.reference } : undefined,
  };
}

function cloneEdges(edges: CanvasEdge[]): CanvasEdge[] {
  return edges.map((edge) => ({ ...edge }));
}

function cloneGroups(groups: CanvasGroup[]): CanvasGroup[] {
  return groups.map((group) => ({ ...group }));
}

function nextCrossZ(cards: ReadonlyArray<CrossCanvasCard>): number {
  return (
    cards.reduce(
      (max, card) => Math.max(max, card.canvasZ ?? MIN_CANVAS_CARD_Z - 1),
      MIN_CANVAS_CARD_Z - 1,
    ) + 1
  );
}

export function estimateCrossCardHeight(
  card: Pick<CrossCanvasCard, 'kind' | 'canvasHeight' | 'collapsed'>,
): number {
  if (
    typeof card.canvasHeight === 'number' &&
    Number.isFinite(card.canvasHeight) &&
    card.canvasHeight > 0
  ) {
    return Math.round(card.canvasHeight);
  }
  if (card.collapsed) return 64;
  return card.kind === 'figure' || card.kind === 'snip'
    ? CROSS_TALL_CARD_FALLBACK_HEIGHT
    : CROSS_DEFAULT_CARD_FALLBACK_HEIGHT;
}

export function findNextCrossCanvasSlot(
  existingCards: ReadonlyArray<CrossCanvasCard>,
  sourcePaperHash: string | null,
  sourceFileName: string,
): { x: number; y: number } {
  const sourceKey = sourcePaperHash ?? sourceFileName;
  const orderedSources: string[] = [];
  for (const c of existingCards) {
    if (c.kind === 'note') continue;
    const key = c.sourcePaperHash ?? c.sourceFileName;
    if (!orderedSources.includes(key)) {
      orderedSources.push(key);
    }
  }

  let columnIndex = orderedSources.indexOf(sourceKey);
  if (columnIndex < 0) {
    columnIndex = orderedSources.length;
  }

  const colX = CROSS_COLUMN_BASE_X + columnIndex * CROSS_COLUMN_STRIDE_X;
  const placed = existingCards.filter(
    (c) => !c.sticky && typeof c.canvasX === 'number' && typeof c.canvasY === 'number',
  );

  const columnCards = placed.filter((c) => {
    const cx = c.canvasX ?? 0;
    const cw = c.canvasWidth ?? DEFAULT_CANVAS_CARD_WIDTH;
    return (
      cx < colX + DEFAULT_CANVAS_CARD_WIDTH + CROSS_CARD_VERTICAL_GAP &&
      cx + cw + CROSS_CARD_VERTICAL_GAP > colX
    );
  });

  if (columnCards.length === 0) {
    return {
      x: colX,
      y: Math.max(CANVAS_SLOT_MIN_Y, CROSS_COLUMN_BASE_Y),
    };
  }

  let maxBottom = CROSS_COLUMN_BASE_Y - CROSS_CARD_VERTICAL_GAP;
  for (const c of columnCards) {
    const cy = c.canvasY ?? 0;
    const ch = estimateCrossCardHeight(c);
    maxBottom = Math.max(maxBottom, cy + ch);
  }

  return {
    x: colX,
    y: Math.max(CANVAS_SLOT_MIN_Y, Math.round(maxBottom + CROSS_CARD_VERTICAL_GAP)),
  };
}

function resolveCrossAccent(
  existingCards: ReadonlyArray<CrossCanvasCard>,
  sourcePaperHash: string | null,
  sourceFileName: string,
): CrossCardAccent {
  const sourceKey = sourcePaperHash ?? sourceFileName;
  const existingFromSamePaper = existingCards.find(
    (card) => card.kind !== 'note' && (card.sourcePaperHash ?? card.sourceFileName) === sourceKey,
  );
  if (existingFromSamePaper) {
    return existingFromSamePaper.accent;
  }
  const distinctSources = new Set(
    existingCards
      .filter((card) => card.kind !== 'note')
      .map((card) => card.sourcePaperHash ?? card.sourceFileName),
  );
  return distinctSources.size % 2 === 0 ? 'amber' : 'teal';
}

function loadCrossCanvas(): PersistedCrossCanvas {
  const defaults: PersistedCrossCanvas = {
    cards: [],
    edges: [],
    groups: [],
    viewport: { ...DEFAULT_CROSS_VIEWPORT },
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(CROSS_CANVAS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedCrossCanvas>;
    const cards = Array.isArray(parsed.cards)
      ? parsed.cards
          .filter(
            (c): c is CrossCanvasCard =>
              Boolean(c && typeof c.id === 'string' && typeof c.title === 'string'),
          )
          .map((c, idx) =>
            typeof c.canvasZ === 'number' && c.canvasZ >= MIN_CANVAS_CARD_Z
              ? c
              : { ...c, canvasZ: MIN_CANVAS_CARD_Z + idx },
          )
      : [];
    const edges = Array.isArray(parsed.edges)
      ? parsed.edges.filter(
          (e): e is CanvasEdge =>
            Boolean(e && typeof e.id === 'string' && typeof e.fromId === 'string' && typeof e.toId === 'string'),
        )
      : [];
    const groups = Array.isArray(parsed.groups)
      ? parsed.groups.filter(
          (g): g is CanvasGroup =>
            Boolean(
              g &&
                typeof g.id === 'string' &&
                typeof g.title === 'string' &&
                typeof g.x === 'number' &&
                typeof g.y === 'number',
            ),
        )
      : [];
    const vp = parsed.viewport;
    const viewport: CanvasViewportState =
      vp &&
      typeof vp.x === 'number' &&
      Number.isFinite(vp.x) &&
      typeof vp.y === 'number' &&
      Number.isFinite(vp.y) &&
      typeof vp.scale === 'number' &&
      Number.isFinite(vp.scale)
        ? { x: vp.x, y: vp.y, scale: clampCanvasScale(vp.scale) }
        : { ...DEFAULT_CROSS_VIEWPORT };
    return { cards, edges, groups, viewport };
  } catch {
    return defaults;
  }
}

function persistCrossCanvas(state: Pick<CrossCanvasState, 'cards' | 'edges' | 'groups' | 'viewport'>) {
  if (typeof window === 'undefined') return;
  const payload: PersistedCrossCanvas = {
    cards: state.cards,
    edges: state.edges,
    groups: state.groups,
    viewport: state.viewport,
  };
  if (desktopAdapter.isDesktop()) {
    const {cards, edges, groups} = useCrossCanvasStore.getState();
    void desktopAdapter.saveCanvasState('', payload, { cards, edges, groups }).catch(() =>
      desktopAdapter.logDiagnosticEvent('warn', 'canvas', 'Could not save comparison canvas'));
    return;
  }
  try {
    window.localStorage.setItem(CROSS_CANVAS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Retry without large inline image data URLs if localStorage quota is tight
    try {
      const compact: PersistedCrossCanvas = {
        ...payload,
        cards: payload.cards.map(({ imageUrl: _img, originalImageUrl: _orig, ...rest }) => rest),
      };
      window.localStorage.setItem(CROSS_CANVAS_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // Ignore unrecoverable storage errors
    }
  }
}

let crossEntityCounter = 0;

function appendUndoSnapshot(
  state: Pick<CrossCanvasState, 'cards' | 'edges' | 'groups' | 'undoStack'>,
  label: string,
): CrossCanvasUndoSnapshot[] {
  const snapshot: CrossCanvasUndoSnapshot = {
    label,
    cards: state.cards.map(cloneCrossCard),
    edges: cloneEdges(state.edges),
    groups: cloneGroups(state.groups),
  };
  return [...state.undoStack, snapshot].slice(-MAX_CANVAS_UNDO_STEPS);
}

const initial = loadCrossCanvas();

export const useCrossCanvasStore = create<CrossCanvasState>((set, get) => ({
  cards: initial.cards,
  edges: initial.edges,
  groups: initial.groups,
  viewport: initial.viewport,
  undoStack: [],

  sendCardToCross: ({
    card,
    sourcePaperHash,
    sourceTabId,
    sourceFileName,
    accent,
    canvasX,
    canvasY,
    canvasHeight,
  }) => {
    const id = `cross-${crypto.randomUUID?.() ?? `${Date.now()}-${++crossEntityCounter}`}`;
    set((state) => {
      const hasCoords = typeof canvasX === 'number' && typeof canvasY === 'number';
      const slot = hasCoords
        ? null
        : findNextCrossCanvasSlot(state.cards, sourcePaperHash, sourceFileName);
      const resolvedAccent =
        accent ?? resolveCrossAccent(state.cards, sourcePaperHash, sourceFileName);
      const rawHeight = canvasHeight ?? (card as Partial<CrossCanvasCard>).canvasHeight;
      const resolvedHeight =
        typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > 0
          ? Math.round(rawHeight)
          : undefined;
      const crossCard: CrossCanvasCard = {
        ...cloneCrossCard({
          ...card,
          sourcePaperHash,
          sourceTabId,
          sourceFileName,
          accent: resolvedAccent,
        }),
        id,
        assetKey: card.assetKey ?? (card.kind !== 'snip' && card.kind !== 'note' ? card.id : undefined),
        sticky: false,
        groupId: undefined,
        canvasX: Math.round(canvasX ?? slot?.x ?? 0),
        canvasY: Math.round(canvasY ?? slot?.y ?? 0),
        canvasWidth: card.canvasWidth ?? DEFAULT_CANVAS_CARD_WIDTH,
        ...(resolvedHeight !== undefined ? { canvasHeight: resolvedHeight } : {}),
        canvasZ: nextCrossZ(state.cards),
        paperHash: sourcePaperHash ?? card.paperHash,
        paperTitle: sourceFileName || card.paperTitle,
        createdAt: Date.now(),
      };
      const nextCards = [...state.cards, crossCard];
      const undoStack = appendUndoSnapshot(
        state,
        t('canvas.undoPin', { title: crossCard.title }),
      );
      const next = { ...state, cards: nextCards, undoStack };
      persistCrossCanvas(next);
      return { cards: nextCards, undoStack };
    });
    return id;
  },

  removeCrossCard: (cardId) => {
    set((state) => {
      const target = state.cards.find((card) => card.id === cardId);
      if (!target) return state;
      const nextCards = state.cards.filter((card) => card.id !== cardId);
      const nextEdges = state.edges.filter(
        (edge) => edge.fromId !== cardId && edge.toId !== cardId,
      );
      const undoStack = appendUndoSnapshot(
        state,
        t('canvas.undoRemove', { title: target.title }),
      );
      const next = { ...state, cards: nextCards, edges: nextEdges, undoStack };
      persistCrossCanvas(next);
      return { cards: nextCards, edges: nextEdges, undoStack };
    });
  },

  removeCrossCards: (cardIds, undoLabel) => {
    if (cardIds.length === 0) return;
    if (cardIds.length === 1 && !undoLabel) {
      get().removeCrossCard(cardIds[0]);
      return;
    }
    const idSet = new Set(cardIds);
    set((state) => {
      const removed = state.cards.filter((card) => idSet.has(card.id));
      if (removed.length === 0) return state;
      const nextCards = state.cards.filter((card) => !idSet.has(card.id));
      const nextEdges = state.edges.filter(
        (edge) => !idSet.has(edge.fromId) && !idSet.has(edge.toId),
      );
      const label =
        undoLabel ??
        t('canvas.undoRemove', {
          title:
            removed.length > 1
              ? `${removed[0].title} (+${removed.length - 1})`
              : removed[0].title,
        });
      const undoStack = appendUndoSnapshot(state, label);
      const next = { ...state, cards: nextCards, edges: nextEdges, undoStack };
      persistCrossCanvas(next);
      return { cards: nextCards, edges: nextEdges, undoStack };
    });
  },

  updateCrossCard: (cardId, patch) => {
    set((state) => {
      let changed = false;
      const nextCards = state.cards.map((card) => {
        if (card.id !== cardId) return card;
        const patchKeys = Object.keys(patch) as Array<keyof CrossCardPatch>;
        const differs =
          patchKeys.some((key) => !Object.is(card[key], patch[key])) ||
          (patch.title !== undefined && card.automaticTitle !== false);
        if (!differs) return card;
        changed = true;
        return {
          ...card,
          ...patch,
          ...(patch.title !== undefined ? { automaticTitle: false } : {}),
        };
      });
      if (!changed) return state;
      const next = { ...state, cards: nextCards };
      persistCrossCanvas(next);
      return { cards: nextCards };
    });
  },

  addCrossNote: (note) => {
    const id = `xnote-${crypto.randomUUID?.() ?? `${Date.now()}-${++crossEntityCounter}`}`;
    set((state) => {
      const pageNumber = note.pageNumber ?? 1;
      const newCard: CrossCanvasCard = {
        id,
        kind: 'note',
        automaticTitle: !note.title,
        title: note.title || t('canvas.noteCrossTitle'),
        pageNumber,
        noteText: note.noteText ?? '',
        canvasX: Math.round(note.x),
        canvasY: Math.round(note.y),
        canvasWidth: DEFAULT_CANVAS_NOTE_WIDTH,
        canvasZ: nextCrossZ(state.cards),
        sourcePaperHash: note.sourcePaperHash ?? null,
        sourceTabId: note.sourceTabId ?? null,
        sourceFileName: note.sourceFileName ?? t('canvas.noteCrossTitle'),
        paperHash: note.sourcePaperHash ?? undefined,
        paperTitle: note.sourceFileName ?? t('canvas.noteCrossTitle'),
        accent: 'amber',
        createdAt: Date.now(),
      };
      const nextCards = [...state.cards, newCard];
      const undoStack = appendUndoSnapshot(state, t('canvas.undoNote'));
      const next = { ...state, cards: nextCards, undoStack };
      persistCrossCanvas(next);
      return { cards: nextCards, undoStack };
    });
    return id;
  },

  addCrossEdge: (edge) => {
    if (!edge.fromId || !edge.toId || edge.fromId === edge.toId) return '';
    const id = `xedge-${crypto.randomUUID?.() ?? `${Date.now()}-${++crossEntityCounter}`}`;
    set((state) => {
      const fromCard = state.cards.find((c) => c.id === edge.fromId);
      const toCard = state.cards.find((c) => c.id === edge.toId);
      const inferredCross =
        edge.cross !== undefined
          ? edge.cross
          : Boolean(
              fromCard &&
                toCard &&
                (fromCard.sourcePaperHash ?? fromCard.sourceFileName) !==
                  (toCard.sourcePaperHash ?? toCard.sourceFileName),
            );
      const nextEdges = [...state.edges, { ...edge, id, cross: inferredCross }];
      const undoStack = appendUndoSnapshot(state, t('canvas.undoLink'));
      const next = { ...state, edges: nextEdges, undoStack };
      persistCrossCanvas(next);
      return { edges: nextEdges, undoStack };
    });
    return id;
  },

  updateCrossEdge: (edgeId, label) => {
    set((state) => {
      if (!state.edges.some((edge) => edge.id === edgeId)) return state;
      const trimmed = label.trim();
      const nextEdges = state.edges.map((edge) =>
        edge.id === edgeId ? { ...edge, label: trimmed || undefined } : edge,
      );
      const next = { ...state, edges: nextEdges };
      persistCrossCanvas(next);
      return { edges: nextEdges };
    });
  },

  deleteCrossEdge: (edgeId) => {
    set((state) => {
      const nextEdges = state.edges.filter((edge) => edge.id !== edgeId);
      if (nextEdges.length === state.edges.length) return state;
      const undoStack = appendUndoSnapshot(state, t('canvas.undoUnlink'));
      const next = { ...state, edges: nextEdges, undoStack };
      persistCrossCanvas(next);
      return { edges: nextEdges, undoStack };
    });
  },

  addCrossGroup: (group) => {
    const id = `xgroup-${crypto.randomUUID?.() ?? `${Date.now()}-${++crossEntityCounter}`}`;
    set((state) => {
      const nextGroups = [...state.groups, { ...group, id }];
      const undoStack = appendUndoSnapshot(state, group.title || t('canvas.groupDefaultTitle'));
      const next = { ...state, groups: nextGroups, undoStack };
      persistCrossCanvas(next);
      return { groups: nextGroups, undoStack };
    });
    return id;
  },

  updateCrossGroup: (groupId, patch) => {
    set((state) => {
      if (!state.groups.some((group) => group.id === groupId)) return state;
      const nextGroups = state.groups.map((group) =>
        group.id === groupId ? { ...group, ...patch } : group,
      );
      const next = { ...state, groups: nextGroups };
      persistCrossCanvas(next);
      return { groups: nextGroups };
    });
  },

  ungroupCrossGroup: (groupId) => {
    set((state) => {
      const target = state.groups.find((group) => group.id === groupId);
      if (!target) return state;
      const nextGroups = state.groups.filter((group) => group.id !== groupId);
      const nextCards = state.cards.map((card) => {
        if (card.groupId !== groupId) return card;
        const { groupId: _removed, ...rest } = card;
        return rest;
      });
      const undoStack = appendUndoSnapshot(
        state,
        t('canvas.undoUngroup', { title: target.title }),
      );
      const next = { ...state, groups: nextGroups, cards: nextCards, undoStack };
      persistCrossCanvas(next);
      return { groups: nextGroups, cards: nextCards, undoStack };
    });
  },

  moveCrossGroupWithCards: (groupId, dx, dy, memberIds) => {
    if (dx === 0 && dy === 0) return;
    const memberSet = new Set(memberIds);
    set((state) => {
      if (!state.groups.some((group) => group.id === groupId)) return state;
      const nextGroups = state.groups.map((group) =>
        group.id === groupId ? { ...group, x: group.x + dx, y: group.y + dy } : group,
      );
      const nextCards = state.cards.map((card) =>
        card.sticky || !memberSet.has(card.id)
          ? card
          : {
              ...card,
              canvasX: (card.canvasX ?? 0) + dx,
              canvasY: (card.canvasY ?? 0) + dy,
            },
      );
      const next = { ...state, groups: nextGroups, cards: nextCards };
      persistCrossCanvas(next);
      return { groups: nextGroups, cards: nextCards };
    });
  },

  setCrossViewport: (vp) => {
    set((state) => {
      const nextX = Number.isFinite(vp.x) ? vp.x : state.viewport.x;
      const nextY = Number.isFinite(vp.y) ? vp.y : state.viewport.y;
      const nextScale = Number.isFinite(vp.scale)
        ? clampCanvasScale(vp.scale)
        : state.viewport.scale;
      if (
        nextX === state.viewport.x &&
        nextY === state.viewport.y &&
        nextScale === state.viewport.scale
      ) {
        return state;
      }
      const viewport: CanvasViewportState = {
        x: nextX,
        y: nextY,
        scale: nextScale,
      };
      const next = { ...state, viewport };
      persistCrossCanvas(next);
      return { viewport };
    });
  },

  pushCrossUndo: (label) => {
    set((state) => ({
      undoStack: appendUndoSnapshot(state, label),
    }));
  },

  undoCrossAction: () => {
    const stack = get().undoStack;
    if (stack.length === 0) return null;
    const snapshot = stack[stack.length - 1];
    const remaining = stack.slice(0, -1);
    set((state) => {
      const nextCards = snapshot.cards.map(cloneCrossCard);
      const nextEdges = cloneEdges(snapshot.edges);
      const nextGroups = cloneGroups(snapshot.groups);
      persistCrossCanvas({
        cards: nextCards,
        edges: nextEdges,
        groups: nextGroups,
        viewport: state.viewport,
      });
      return {
        cards: nextCards,
        edges: nextEdges,
        groups: nextGroups,
        undoStack: remaining,
      };
    });
    return snapshot.label;
  },

  clearCrossCanvas: () => {
    set((state) => {
      if (state.cards.length === 0 && state.edges.length === 0 && state.groups.length === 0) {
        return state;
      }
      const undoStack = appendUndoSnapshot(state, t('dock.clearAll'));
      const next = { ...state, cards: [], edges: [], groups: [], undoStack };
      persistCrossCanvas(next);
      return { cards: [], edges: [], groups: [], undoStack };
    });
  },
}));

export async function hydrateCrossCanvas(): Promise<void> {
  if (!desktopAdapter.isDesktop()) return;
  const before = useCrossCanvasStore.getState();
  const legacy = window.localStorage.getItem(CROSS_CANVAS_STORAGE_KEY);
  const stored = legacy
    ? await desktopAdapter.importCrossCanvas(loadCrossCanvas())
    : await desktopAdapter.loadCanvasState('');
  const current = useCrossCanvasStore.getState();
  if (!stored || current.cards !== before.cards || current.edges !== before.edges || current.groups !== before.groups) return;
  useCrossCanvasStore.setState({
    cards: stored.cards ?? [],
    edges: stored.edges,
    groups: stored.groups,
    viewport: current.viewport !== before.viewport ? current.viewport : stored.viewport ?? { ...DEFAULT_CROSS_VIEWPORT },
  });
  if (legacy) window.localStorage.removeItem(CROSS_CANVAS_STORAGE_KEY);
}
