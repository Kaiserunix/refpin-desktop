import { create } from 'zustand';
import { t } from '../i18n/core';
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasViewportState,
  PinnedItem,
} from '../types/paper';
import {
  clampCanvasScale,
  DEFAULT_CANVAS_CARD_WIDTH,
  DEFAULT_CANVAS_NOTE_WIDTH,
  findNextCanvasSlot,
  MAX_CANVAS_UNDO_STEPS,
} from './tabsStore';

export const CROSS_CANVAS_STORAGE_KEY = 'refpin.crossCanvas.v1';
export const DEFAULT_CROSS_VIEWPORT: CanvasViewportState = { x: 80, y: 68, scale: 0.94 };

export type CrossCardAccent = 'amber' | 'teal';

export interface CrossCanvasCard extends PinnedItem {
  sourcePaperHash: string | null;
  sourceTabId: string | null;
  sourceFileName: string;
  accent: CrossCardAccent;
}

export interface SendCardToCrossInput {
  card: PinnedItem;
  sourcePaperHash: string | null;
  sourceTabId: string | null;
  sourceFileName: string;
  accent?: CrossCardAccent;
  canvasX?: number;
  canvasY?: number;
}

export type CrossCardPatch = Partial<
  Pick<
    CrossCanvasCard,
    | 'canvasX'
    | 'canvasY'
    | 'canvasWidth'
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
  return cards.reduce((max, card) => Math.max(max, card.canvasZ ?? 0), 0) + 1;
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
      ? parsed.cards.filter(
          (c): c is CrossCanvasCard =>
            Boolean(c && typeof c.id === 'string' && typeof c.title === 'string'),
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
  }) => {
    const id = `cross-${Date.now()}-${++crossEntityCounter}`;
    set((state) => {
      const hasCoords = typeof canvasX === 'number' && typeof canvasY === 'number';
      const slot = hasCoords ? null : findNextCanvasSlot(state.cards, state.viewport);
      const resolvedAccent =
        accent ?? resolveCrossAccent(state.cards, sourcePaperHash, sourceFileName);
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

  updateCrossCard: (cardId, patch) => {
    set((state) => {
      let matched = false;
      const nextCards = state.cards.map((card) => {
        if (card.id !== cardId) return card;
        matched = true;
        return {
          ...card,
          ...patch,
          ...(patch.title !== undefined ? { automaticTitle: false } : {}),
        };
      });
      if (!matched) return state;
      const next = { ...state, cards: nextCards };
      persistCrossCanvas(next);
      return { cards: nextCards };
    });
  },

  addCrossNote: (note) => {
    const id = `xnote-${Date.now()}-${++crossEntityCounter}`;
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
    const id = `xedge-${Date.now()}-${++crossEntityCounter}`;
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
    const id = `xgroup-${Date.now()}-${++crossEntityCounter}`;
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
      const viewport: CanvasViewportState = {
        x: Number.isFinite(vp.x) ? vp.x : state.viewport.x,
        y: Number.isFinite(vp.y) ? vp.y : state.viewport.y,
        scale: Number.isFinite(vp.scale) ? clampCanvasScale(vp.scale) : state.viewport.scale,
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
