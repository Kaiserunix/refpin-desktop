import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { Compass } from 'lucide-react';
import type { ExplainTargetRequest } from '../../domain/desktop';
import { getCachedPageLines } from '../../engine/pageLinesCache';
import { useI18n } from '../../i18n';
import { pinTitle } from '../../i18n/pinTitle';
import { buildExplanationContext } from '../../services/explanationContext';
import {
  DEFAULT_CROSS_VIEWPORT,
  useCrossCanvasStore,
  type CrossCanvasCard,
} from '../../state/crossCanvasStore';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import {
  DEFAULT_CANVAS_CARD_WIDTH,
  DEFAULT_CANVAS_NOTE_WIDTH,
  DEFAULT_CANVAS_VIEWPORT,
  MIN_CANVAS_CARD_Z,
  useTabsStore,
} from '../../state/tabsStore';
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasPortSide,
  CanvasScope,
  CanvasViewportState,
  InlineCitation,
  NormalizedRect,
  PaperAsset,
  PinnedItem,
} from '../../types/paper';
import { CanvasCard, type CanvasCardItem } from './CanvasCard';
import {
  CanvasEdgesLayer,
  FALLBACK_CARD_HEIGHT,
  computePortPoint,
  oppositePort,
  type CanvasEdgesLayerHandle,
  type CardBox,
} from './CanvasEdgesLayer';
import { GhostFollowCard } from './GhostFollowCard';
import { StickyCornerDock } from './StickyCornerDock';

const MIN_INTERACTIVE_SCALE = 0.42;
const MAX_INTERACTIVE_SCALE = 1.9;
const MIN_FIT_SCALE = 0.25;
const MIN_INV_SCALE = 0.54;
const MAX_INV_SCALE = 2.35;
const LOW_ZOOM_GRID_THRESHOLD = 0.58;
const WHEEL_COMMIT_DEBOUNCE_MS = 160;
const RESIZE_REFIT_DEBOUNCE_MS = 160;
const RESIZE_REFIT_THRESHOLD_PX = 24;
const RESTORE_VIEWPORT_GRACE_MS = 750;
const EMPTY_PINS: PinnedItem[] = [];
const EMPTY_EDGES: CanvasEdge[] = [];
const EMPTY_GROUPS: CanvasGroup[] = [];

function computeInvScale(scale: number): number {
  const safeScale = scale > 0 ? scale : 1;
  return Math.max(MIN_INV_SCALE, Math.min(MAX_INV_SCALE, 1 / safeScale));
}

const CANVAS_SCOPED_CSS = `
.refpin-canvas-pane {
  position: relative;
  flex: 1;
  min-height: 0;
  height: 100%;
  background: var(--canvas-bg);
  overflow: hidden;
  container-type: inline-size;
}
.refpin-canvas-viewport {
  position: absolute;
  inset: 0;
  cursor: var(--cursor-grab);
  touch-action: none;
  user-select: none;
}
.refpin-canvas-viewport[data-panning='true'] { cursor: var(--cursor-grabbing); }
.refpin-canvas-viewport[data-linking='true'] { cursor: var(--cursor-crosshair); }
.refpin-canvas-viewport[data-marquee='true'] { cursor: var(--cursor-crosshair); }
.refpin-canvas-viewport[data-space-pan='true'] { cursor: var(--cursor-grab); }
.refpin-canvas-viewport[data-space-pan='true'] .refpin-pin-card,
.refpin-canvas-viewport[data-space-pan='true'] .refpin-note-area { cursor: var(--cursor-grab); }
.refpin-canvas-grid {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.refpin-canvas-world {
  position: absolute;
  left: 0;
  top: 0;
  transform-origin: 0 0;
  will-change: transform;
}
.refpin-canvas-world[data-camera-glide='true'] {
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.refpin-ghost-follow {
  position: absolute;
  top: 18px;
  left: 20px;
  z-index: 16;
  width: 214px;
  padding: 10px 12px;
  border-radius: 11px;
  background: var(--surface-ghost);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--hairline-strong);
  border-left: 2px solid rgb(var(--paper-gold-rgb));
  box-shadow: var(--card-shadow);
  color: var(--paper-ink-2);
  transition: opacity 200ms ease, transform 200ms ease;
  cursor: var(--cursor-grab);
}
.refpin-canvas-pane[data-dragging-card='true'] .refpin-ghost-follow {
  opacity: 0.22;
  pointer-events: none;
}
.refpin-drag-follow-ghost {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 95;
  pointer-events: none;
  width: 210px;
  padding: 9px 11px;
  border-radius: 10px;
  background: rgb(var(--paper-card-rgb));
  border: 1px solid var(--amber-line);
  box-shadow: var(--card-shadow-hover);
  font-size: 11.5px;
  color: var(--paper-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  will-change: transform;
}
.refpin-sticky-corner {
  position: absolute;
  top: 18px;
  right: 18px;
  z-index: 17;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 218px;
  max-height: calc(100% - 84px);
  overflow-y: auto;
  pointer-events: none;
  scrollbar-width: none;
}
@container (max-width: 480px) {
  .refpin-canvas-pane[data-has-ghost-follow='true'] .refpin-sticky-corner {
    top: calc(var(--ghost-follow-bottom, 224px) + 12px);
    max-height: calc(100% - var(--ghost-follow-bottom, 224px) - 78px);
  }
}
.refpin-sticky-chip-card {
  pointer-events: auto;
  padding: 10px 11px;
  border-radius: 11px;
  background: var(--surface-elevated);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--hairline-strong);
  box-shadow: var(--card-shadow);
  font-size: 11.5px;
}
.refpin-edge-path {
  fill: none;
  stroke: var(--canvas-edge);
  stroke-width: 1.3;
  stroke-linecap: round;
  transition: stroke 140ms ease;
}
.refpin-edge-path.cross {
  stroke: var(--teal);
  stroke-opacity: 0.52;
  stroke-dasharray: 4 4;
}
.refpin-edge-path.draft {
  stroke: rgb(var(--paper-gold-rgb));
  stroke-dasharray: 4 4;
}
.refpin-edge-path.selected {
  stroke: rgb(var(--paper-gold-rgb));
  stroke-width: 2;
}
.refpin-edge-caption {
  position: absolute;
  transform: translate(-50%, -50%) scale(var(--inv-scale, 1));
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  color: rgb(var(--paper-muted-rgb));
  background: var(--canvas-bg);
  white-space: nowrap;
  cursor: pointer;
  z-index: 4;
}
.refpin-edge-caption:hover,
.refpin-edge-caption.selected,
.refpin-edge-caption[data-selected='true'] {
  color: var(--paper-ink);
  z-index: 24;
}
.refpin-edge-inline-input {
  position: absolute;
  transform: translate(-50%, -50%) scale(var(--inv-scale, 1));
  z-index: 25;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--amber-line);
  background: var(--surface-elevated);
  color: var(--paper-ink);
  font-size: 11px;
  width: 132px;
  text-align: center;
  outline: none;
  box-shadow: var(--card-shadow);
}
.refpin-canvas-group {
  position: absolute;
  border-radius: 16px;
  background: var(--canvas-group-fill);
  border: 1px solid var(--hairline);
  z-index: 1;
}
.refpin-group-ungroup {
  opacity: 0;
  transition: opacity 140ms ease;
}
.refpin-canvas-group:hover .refpin-group-ungroup,
.refpin-canvas-group:focus-within .refpin-group-ungroup {
  opacity: 1;
}
.refpin-pin-card {
  padding: 12px 13px 11px;
  cursor: var(--cursor-move);
}
.refpin-note-card {
  background: rgb(var(--paper-card-rgb));
}
.refpin-note-area {
  width: 100%;
  min-height: 58px;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 12px;
  line-height: 1.6;
  color: var(--paper-ink-2);
  margin-top: 5px;
}
.refpin-note-area::placeholder {
  color: rgb(var(--paper-muted-rgb));
  opacity: 0.72;
}
.refpin-card-hover-tools {
  position: absolute;
  top: -12px;
  left: 50%;
  right: auto;
  transform-origin: center bottom;
  transform: translateX(-50%) translateY(2px) scale(var(--inv-scale, 1));
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px;
  border-radius: 8px;
  background: var(--surface-elevated);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid var(--hairline-strong);
  box-shadow: var(--card-shadow);
  opacity: 0;
  pointer-events: none;
  transition: opacity 130ms ease, transform 130ms ease;
  font-size: 10.5px;
  color: rgb(var(--paper-muted-rgb));
  white-space: nowrap;
  z-index: 15;
}
.refpin-pin-card:hover .refpin-card-hover-tools,
.refpin-pin-card.selected .refpin-card-hover-tools,
.refpin-pin-card:focus-within .refpin-card-hover-tools {
  opacity: 1;
  transform: translateX(-50%) scale(var(--inv-scale, 1));
  pointer-events: auto;
}
.refpin-card-hover-tools button {
  padding: 2px 6px;
  border-radius: 5px;
  color: var(--paper-ink-2);
}
.refpin-card-hover-tools button:hover {
  background: var(--hover-wash);
  color: var(--paper-ink);
}
.refpin-card-resize-handle {
  position: absolute;
  width: 6px;
  cursor: ew-resize;
  z-index: 11;
  border-radius: 99px;
  transition: background 140ms ease;
}
.refpin-card-resize-handle.top-seg {
  top: 10px;
  bottom: calc(50% + 13px);
}
.refpin-card-resize-handle.bottom-seg {
  top: calc(50% + 13px);
  bottom: 10px;
}
.refpin-card-resize-handle.left { left: -3px; }
.refpin-card-resize-handle.right { right: -3px; }
.refpin-card-resize-handle:hover { background: var(--amber-line); }
.refpin-port {
  position: absolute;
  width: 8px;
  height: 8px;
  border-radius: 99px;
  background: rgb(var(--paper-gold-rgb));
  border: 1.5px solid var(--canvas-bg);
  opacity: 0;
  transform: scale(calc(0.8 * var(--inv-scale, 1)));
  transition: opacity 140ms ease, transform 140ms ease;
  cursor: var(--cursor-crosshair);
  z-index: 12;
}
.refpin-port::after {
  content: "";
  position: absolute;
  inset: -6px;
}
.refpin-pin-card.selected .refpin-port {
  opacity: 0.48;
  transform: scale(var(--inv-scale, 1));
}
.refpin-pin-card:hover .refpin-port,
.refpin-canvas-viewport[data-linking='true'] .refpin-port {
  opacity: 0.92;
  transform: scale(var(--inv-scale, 1));
}
.refpin-port.r { right: -6px; top: 50%; margin-top: -4px; }
.refpin-port.l { left: -6px; top: 50%; margin-top: -4px; }
.refpin-port.t { top: -6px; left: 50%; margin-left: -4px; }
.refpin-port.b { bottom: -6px; left: 50%; margin-left: -4px; }
.refpin-marquee-rect {
  position: absolute;
  display: none;
  pointer-events: none;
  z-index: 18;
  border-radius: 6px;
  border: 1px solid var(--amber-line);
  background: var(--amber-soft);
}
.refpin-onboard-whisper {
  position: absolute;
  left: 20px;
  bottom: 20px;
  z-index: 16;
  font-size: 11px;
  color: rgb(var(--paper-muted-rgb));
  display: inline-flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
  transition: opacity 220ms ease;
}
@container (max-width: 640px) {
  .refpin-onboard-whisper { display: none; }
}
.refpin-return-compare-pill {
  position: absolute;
  left: 20px;
  bottom: 16px;
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 9px;
  background: var(--surface-elevated);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid var(--amber-line);
  color: rgb(var(--paper-goldtext-rgb));
  font-size: 11.5px;
  font-weight: 500;
}
.refpin-canvas-corner-hud {
  position: absolute;
  right: 18px;
  bottom: 16px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100% - 20px);
  font-size: 11px;
  color: rgb(var(--paper-muted-rgb));
  padding: 4px 10px;
  border-radius: 9px;
  background: var(--surface-elevated);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid var(--hairline);
}
.refpin-canvas-corner-hud button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgb(var(--paper-muted-rgb));
  padding: 2px 4px;
  border-radius: 5px;
  white-space: nowrap;
}
.refpin-canvas-corner-hud button:hover {
  color: var(--paper-ink);
  background: var(--hover-wash);
}
.refpin-canvas-corner-hud button[aria-pressed='true'] {
  color: rgb(var(--paper-goldtext-rgb));
  font-weight: 500;
}
.refpin-hud-follow-compact {
  display: none;
}
@container (max-width: 340px) {
  .refpin-canvas-corner-hud {
    right: 10px;
    bottom: 12px;
    gap: 3px;
    padding: 3px 6px;
    font-size: 10.5px;
  }
  .refpin-canvas-corner-hud button {
    padding: 2px 3px;
  }
  .refpin-hud-follow-full {
    display: none;
  }
  .refpin-hud-follow-compact {
    display: inline-flex;
    align-items: center;
  }
  .refpin-hud-sep {
    display: none;
  }
  .refpin-hud-zoom-text {
    min-width: 28px !important;
  }
}
.refpin-card-popover-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12px;
  color: var(--paper-ink-2);
  text-align: left;
}
.refpin-card-popover-row:hover {
  background: var(--hover-wash);
  color: var(--paper-ink);
}
`;

function clampInteractiveScale(scale: number, currentScale = MIN_INTERACTIVE_SCALE): number {
  const floor = Math.min(MIN_INTERACTIVE_SCALE, Math.max(MIN_FIT_SCALE, currentScale));
  return Math.min(MAX_INTERACTIVE_SCALE, Math.max(floor, Number(scale.toFixed(3))));
}

function escapeAttr(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/"/g, '\\"');
}

const INTERACTIVE_ELEMENT_SELECTOR =
  'button, a, summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="checkbox"], [role="switch"], [role="radio"]';

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function isInteractiveElement(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (typeof document !== 'undefined' && (el === document.body || el === document.documentElement)) {
    return false;
  }
  return el.closest(INTERACTIVE_ELEMENT_SELECTOR) !== null;
}

function isCropModified(crop?: NormalizedRect, original?: NormalizedRect): boolean {
  if (!crop || !original) return false;
  const eps = 1e-4;
  return (
    Math.abs(crop.x - original.x) > eps ||
    Math.abs(crop.y - original.y) > eps ||
    Math.abs(crop.width - original.width) > eps ||
    Math.abs(crop.height - original.height) > eps
  );
}

const HAS_NATIVE_POPOVER =
  typeof HTMLElement !== 'undefined' &&
  typeof (HTMLElement.prototype as HTMLElement & { showPopover?: unknown }).showPopover === 'function';

function supportsNativePopover(el: HTMLElement | null): boolean {
  return Boolean(HAS_NATIVE_POPOVER && el);
}

export interface InfinitePinCanvasProps {
  tabId?: string;
  paperHash?: string | null;
  paperTitle?: string;
  currentPage: number;
  citations: InlineCitation[];
  assetsMap: Record<string, PaperAsset>;
  items: PinnedItem[];
  onPinAsset: (asset: PaperAsset) => void;
  onUnpin: (id: string) => void;
  onToggleCollapse: (id: string) => void;
  onJump: (pageNumber: number, rect?: NormalizedRect) => void;
  onJumpCrossPaper?: (paperHash: string, pageNumber: number, rect?: NormalizedRect) => void;
  onExpandCrop: (id: string, direction: 'up' | 'down') => void;
  onResetCrop: (id: string) => void;
  onRename?: (id: string, title: string) => void;
  className?: string;
}

interface CardMenuState {
  card: CanvasCardItem;
  top: number;
  left: number;
}

export function InfinitePinCanvas({
  tabId,
  paperHash,
  paperTitle,
  currentPage,
  citations,
  assetsMap,
  items,
  onPinAsset,
  onUnpin,
  onToggleCollapse,
  onJump,
  onJumpCrossPaper,
  onExpandCrop,
  onResetCrop,
  onRename,
  className,
}: InfinitePinCanvasProps) {
  const { t } = useI18n();

  const workspaceStage = useLayoutStore((s) => s.workspaceStage);
  const canvasScope = useLayoutStore((s) => s.canvasScope);
  const termSheetOpen = useLayoutStore((s) => s.termSheetOpen);
  const followCamera = useLayoutStore((s) => s.followCamera);
  const returnToCompare = useLayoutStore((s) => s.returnToCompare);
  const canvasHintsLearned = useLayoutStore((s) => s.canvasHintsLearned);
  const theme = usePreferencesStore((s) => s.theme);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);

  const activeTabId = useTabsStore((s) => s.activeTabId);
  const resolvedTabId = tabId ?? activeTabId ?? null;

  const tabCanvasEdges = useTabsStore(
    (s) => s.tabs.find((tab) => tab.id === resolvedTabId)?.canvasEdges ?? EMPTY_EDGES,
  );
  const tabCanvasGroups = useTabsStore(
    (s) => s.tabs.find((tab) => tab.id === resolvedTabId)?.canvasGroups ?? EMPTY_GROUPS,
  );
  const tabCanvasViewport = useTabsStore(
    (s) => s.tabs.find((tab) => tab.id === resolvedTabId)?.canvasViewport ?? DEFAULT_CANVAS_VIEWPORT,
  );

  const crossCards = useCrossCanvasStore((s) => s.cards);
  const crossEdges = useCrossCanvasStore((s) => s.edges);
  const crossGroups = useCrossCanvasStore((s) => s.groups);
  const crossViewport = useCrossCanvasStore((s) => s.viewport);

  const scope: CanvasScope = canvasScope;
  const stableItems = items ?? EMPTY_PINS;

  const activeCards: CanvasCardItem[] = useMemo(
    () => (scope === 'cross' ? crossCards : stableItems),
    [scope, crossCards, stableItems],
  );
  const activeEdges: CanvasEdge[] = scope === 'cross' ? crossEdges : tabCanvasEdges;
  const activeGroups: CanvasGroup[] = scope === 'cross' ? crossGroups : tabCanvasGroups;
  const storeViewport: CanvasViewportState =
    scope === 'cross' ? crossViewport ?? DEFAULT_CROSS_VIEWPORT : tabCanvasViewport;

  const stickyCards = useMemo(() => activeCards.filter((c) => Boolean(c.sticky)), [activeCards]);
  const worldCards = useMemo(() => activeCards.filter((c) => !c.sticky), [activeCards]);

  const paneRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const cardsLayerRef = useRef<HTMLDivElement | null>(null);
  const edgesLayerRef = useRef<CanvasEdgesLayerHandle | null>(null);
  const marqueeRef = useRef<HTMLDivElement | null>(null);
  const zoomTxtRef = useRef<HTMLSpanElement | null>(null);
  const cardPopoverRef = useRef<HTMLDivElement | null>(null);

  const vpRef = useRef<CanvasViewportState>({ ...storeViewport });
  const wheelCommitTimerRef = useRef<number>();
  const cameraGlideTimerRef = useRef<number>();
  const termFitTimerRef = useRef<number>();
  const resizeFitTimerRef = useRef<number>();
  const newCardFitTimerRef = useRef<number>();
  const ghostVisibleRef = useRef(false);
  const spaceHeldRef = useRef(false);
  const pointerOverCanvasRef = useRef(false);
  const activeInteractionCountRef = useRef(0);
  const lastWheelZoomAtRef = useRef(0);
  const prevTermSheetOpenRef = useRef(termSheetOpen);
  const termRefitUntilRef = useRef(0);
  const lastFittedWidthRef = useRef(0);
  const lastFittedSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const lastMeasuredSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const restoreGraceUntilRef = useRef<number>(Date.now() + RESTORE_VIEWPORT_GRACE_MS);
  const prevWorkspaceStageRef = useRef(workspaceStage);
  const prevTabOrScopeRef = useRef<string>(`${scope}:${resolvedTabId ?? ''}`);
  const lastCommittedVpRef = useRef<CanvasViewportState | null>(null);
  const scopeRef = useRef<CanvasScope>(scope);
  scopeRef.current = scope;
  const resolvedTabIdRef = useRef<string | null>(resolvedTabId);
  resolvedTabIdRef.current = resolvedTabId;
  const worldCardsRef = useRef<CanvasCardItem[]>(worldCards);
  worldCardsRef.current = worldCards;
  const stickyCountRef = useRef<number>(stickyCards.length);
  stickyCountRef.current = stickyCards.length;
  const prevWorldCardsMetaRef = useRef<{ tabScopeKey: string; ids: Set<string> } | null>(null);
  const recentPinnedCardRef = useRef<{ id: string; until: number } | null>(null);
  const lastManualNoteIdRef = useRef<string | null>(null);
  const freshNoteUndoRef = useRef<{
    cardId: string;
    scope: CanvasScope;
    tabId: string | null;
    snapshot: unknown;
  } | null>(null);
  const cardHeightRoRef = useRef<ResizeObserver | null>(null);
  const observedCardElsRef = useRef<Set<HTMLElement>>(new Set());
  const pendingFitRef = useRef<{ needed: boolean; card: CanvasCardItem | null; animate?: boolean }>({
    needed: false,
    card: null,
    animate: false,
  });
  const zTopRef = useRef<number>(12);
  const groupRenameCancelledRef = useRef(false);
  const groupRenameCommittedRef = useRef(false);
  const prevPageRef = useRef<number>(currentPage);
  const cancelActiveLinkRef = useRef<(() => void) | null>(null);

  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [freshNoteId, setFreshNoteId] = useState<string | null>(null);
  const [cardMenu, setCardMenu] = useState<CardMenuState | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [draftGroupTitle, setDraftGroupTitle] = useState('');
  const [ghostFollowVisible, setGhostFollowVisible] = useState(false);

  // Keep zTop monotonic above existing cards
  const maxExistingZ = activeCards.reduce((m, c) => Math.max(m, c.canvasZ ?? 0), 10);
  if (maxExistingZ > zTopRef.current) {
    zTopRef.current = maxExistingZ;
  }

  const selectedCardSet = useMemo(() => new Set(selectedCardIds), [selectedCardIds]);

  const getCardFallbackRect = useCallback((card: PinnedItem, index: number): CardBox => {
    const defaultWidth =
      card.kind === 'note' ? DEFAULT_CANVAS_NOTE_WIDTH : DEFAULT_CANVAS_CARD_WIDTH;
    const width = card.canvasWidth ?? defaultWidth;
    const x =
      typeof card.canvasX === 'number' ? card.canvasX : 36 + (index % 2) * (defaultWidth + 44);
    const y =
      typeof card.canvasY === 'number' ? card.canvasY : 48 + Math.floor(index / 2) * 210;
    return { x, y, width, height: FALLBACK_CARD_HEIGHT };
  }, []);

  /** Directly applies transform, --inv-scale, phase-locked dot grid, and zoom readout (0 React renders). */
  const applyViewportDom = useCallback((vp: CanvasViewportState) => {
    const { x, y, scale } = vp;
    if (viewportRef.current) {
      viewportRef.current.dataset.vpX = String(x);
      viewportRef.current.dataset.vpY = String(y);
      viewportRef.current.dataset.vpScale = String(scale);
    }
    if (worldRef.current) {
      worldRef.current.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
      const inv = computeInvScale(scale);
      worldRef.current.style.setProperty('--inv-scale', inv.toFixed(3));
    }
    if (gridRef.current) {
      const base = scale < LOW_ZOOM_GRID_THRESHOLD ? 52 : 26;
      const step = base * scale;
      gridRef.current.style.backgroundSize = `${step}px ${step}px`;
      gridRef.current.style.backgroundPosition = `${x}px ${y}px`;
    }
    if (zoomTxtRef.current) {
      zoomTxtRef.current.textContent = `${Math.round(scale * 100)}%`;
    }
  }, []);

  const commitViewportToStore = useCallback(
    (vp: CanvasViewportState) => {
      const clean: CanvasViewportState = {
        x: Math.round(vp.x * 10) / 10,
        y: Math.round(vp.y * 10) / 10,
        scale: Math.min(2.4, Math.max(MIN_FIT_SCALE, Number(vp.scale.toFixed(3)))),
      };
      lastCommittedVpRef.current = clean;
      if (scope === 'cross') {
        useCrossCanvasStore.getState().setCrossViewport(clean);
      } else if (resolvedTabId) {
        useTabsStore.getState().setCanvasViewport(resolvedTabId, clean);
      }
    },
    [scope, resolvedTabId],
  );

  const scheduleViewportCommit = useCallback(() => {
    window.clearTimeout(wheelCommitTimerRef.current);
    wheelCommitTimerRef.current = window.setTimeout(() => {
      commitViewportToStore(vpRef.current);
    }, WHEEL_COMMIT_DEBOUNCE_MS);
  }, [commitViewportToStore]);

  const triggerCameraGlide = useCallback(() => {
    const world = worldRef.current;
    if (!world) return;
    world.dataset.cameraGlide = 'true';
    window.clearTimeout(cameraGlideTimerRef.current);
    cameraGlideTimerRef.current = window.setTimeout(() => {
      if (worldRef.current) delete worldRef.current.dataset.cameraGlide;
    }, 260);
  }, []);

  // Sync DOM viewport whenever store viewport or scope/tab changes
  useEffect(() => {
    const tabScopeKey = `${scope}:${resolvedTabId ?? ''}`;
    const tabOrScopeChanged = prevTabOrScopeRef.current !== tabScopeKey;
    prevTabOrScopeRef.current = tabScopeKey;

    const lastCommitted = lastCommittedVpRef.current;
    const isExternalViewportHydration =
      !lastCommitted ||
      Math.abs(lastCommitted.x - storeViewport.x) > 0.5 ||
      Math.abs(lastCommitted.y - storeViewport.y) > 0.5 ||
      Math.abs(lastCommitted.scale - storeViewport.scale) > 0.005;

    if (tabOrScopeChanged || isExternalViewportHydration) {
      window.clearTimeout(resizeFitTimerRef.current);
      window.clearTimeout(newCardFitTimerRef.current);
      recentPinnedCardRef.current = null;
      restoreGraceUntilRef.current = Date.now() + RESTORE_VIEWPORT_GRACE_MS;
      if (tabOrScopeChanged) {
        lastMeasuredSizeRef.current = { width: 0, height: 0 };
        lastFittedSizeRef.current = { width: 0, height: 0 };
      }
    }

    vpRef.current = { ...storeViewport };
    applyViewportDom(vpRef.current);
  }, [storeViewport.x, storeViewport.y, storeViewport.scale, scope, resolvedTabId, applyViewportDom]);

  // Explicit split <-> full stage toggle while mounted clears post-mount restore grace
  useEffect(() => {
    const prevStage = prevWorkspaceStageRef.current;
    prevWorkspaceStageRef.current = workspaceStage;
    if (prevStage !== workspaceStage && prevStage !== 'pure' && workspaceStage !== 'pure') {
      restoreGraceUntilRef.current = 0;
    }
  }, [workspaceStage]);

  // Clear stale selection & menu when switching scope or tab
  useEffect(() => {
    setSelectedCardIds((prev) => (prev.length === 0 ? prev : []));
    setSelectedEdgeId(null);
    setCardMenu(null);
    setEditingGroupId(null);
  }, [scope, resolvedTabId]);

  useEffect(
    () => () => {
      window.clearTimeout(wheelCommitTimerRef.current);
      window.clearTimeout(cameraGlideTimerRef.current);
      window.clearTimeout(termFitTimerRef.current);
      window.clearTimeout(resizeFitTimerRef.current);
      window.clearTimeout(newCardFitTimerRef.current);
      cancelActiveLinkRef.current?.();
    },
    [],
  );

  const toWorld = useCallback((clientX: number, clientY: number) => {
    const r = viewportRef.current?.getBoundingClientRect();
    const left = r?.left ?? 0;
    const top = r?.top ?? 0;
    const { x, y, scale } = vpRef.current;
    return {
      x: (clientX - left - x) / scale,
      y: (clientY - top - y) / scale,
    };
  }, []);

  const getViewportScale = useCallback(() => vpRef.current.scale, []);

  const fitView = useCallback(
    (focusCard: CanvasCardItem | null = null, animate = false) => {
      const vpEl = viewportRef.current;
      if (!vpEl) return;
      const r = vpEl.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) return;

      const hasSticky = stickyCards.length > 0;
      const padLeft = r.width < 420 ? 24 : 48;
      const padRight = hasSticky
        ? Math.max(padLeft, Math.min(252, Math.round(r.width - padLeft - 160)))
        : padLeft;

      if (focusCard && !focusCard.sticky) {
        const idx = worldCards.findIndex((c) => c.id === focusCard.id);
        const box = getCardFallbackRect(focusCard, Math.max(0, idx));
        const domEl = cardsLayerRef.current?.querySelector<HTMLElement>(
          `[data-card-id="${escapeAttr(focusCard.id)}"]`,
        );
        const h =
          domEl && domEl.offsetHeight > 0 ? domEl.offsetHeight : (focusCard.canvasHeight ?? 170);
        const scale = Math.max(0.76, Math.min(1.0, vpRef.current.scale));
        const centerRegionX = padLeft + Math.max(140, r.width - padLeft - padRight) * 0.5;
        const nextVp: CanvasViewportState = {
          scale,
          x: Math.round(centerRegionX - (box.x + box.width / 2) * scale),
          y: Math.round(r.height * 0.48 - (box.y + h / 2) * scale),
        };
        if (animate) triggerCameraGlide();
        vpRef.current = nextVp;
        applyViewportDom(nextVp);
        commitViewportToStore(nextVp);
        return;
      }

      if (worldCards.length === 0 && activeGroups.length === 0) return;

      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      worldCards.forEach((c, idx) => {
        const box = getCardFallbackRect(c, idx);
        const domEl = cardsLayerRef.current?.querySelector<HTMLElement>(
          `[data-card-id="${escapeAttr(c.id)}"]`,
        );
        const h = domEl && domEl.offsetHeight > 0 ? domEl.offsetHeight : (c.canvasHeight ?? 185);
        minX = Math.min(minX, box.x);
        minY = Math.min(minY, box.y);
        maxX = Math.max(maxX, box.x + box.width);
        maxY = Math.max(maxY, box.y + h);
      });

      activeGroups.forEach((g) => {
        minX = Math.min(minX, g.x);
        minY = Math.min(minY, g.y);
        maxX = Math.max(maxX, g.x + g.width);
        maxY = Math.max(maxY, g.y + g.height);
      });

      if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return;

      let padTop = 48;
      const ghostEl = paneRef.current?.querySelector<HTMLElement>('.refpin-ghost-follow');
      if (ghostEl) {
        const ghostRect = ghostEl.getBoundingClientRect();
        if (ghostRect.height > 0) {
          padTop = Math.max(48, Math.round(ghostRect.bottom - r.top + 18));
        } else if (ghostVisibleRef.current) {
          padTop = 228;
        }
      } else if (ghostVisibleRef.current) {
        padTop = 228;
      }

      const padBot = 66;
      const availW = Math.max(140, r.width - padLeft - padRight);
      const availH = Math.max(160, r.height - padTop - padBot);
      const spanW = Math.max(1, maxX - minX);
      const spanH = Math.max(1, maxY - minY);
      const scale = Math.max(
        MIN_FIT_SCALE,
        Math.min(1.0, Math.min(availW / spanW, availH / spanH)),
      );
      const nextVp: CanvasViewportState = {
        scale: Number(scale.toFixed(3)),
        x: Math.round(padLeft + Math.max(0, (availW - spanW * scale) / 2) - minX * scale),
        y: Math.round(padTop + Math.max(0, (availH - spanH * scale) / 2) - minY * scale),
      };

      lastMeasuredSizeRef.current = { width: r.width, height: r.height };
      lastFittedSizeRef.current = { width: r.width, height: r.height };
      lastFittedWidthRef.current = r.width;

      if (animate) triggerCameraGlide();
      vpRef.current = nextVp;
      applyViewportDom(nextVp);
      commitViewportToStore(nextVp);
    },
    [
      worldCards,
      stickyCards.length,
      activeGroups,
      getCardFallbackRect,
      applyViewportDom,
      commitViewportToStore,
      triggerCameraGlide,
    ],
  );

  const fitViewRef = useRef(fitView);
  fitViewRef.current = fitView;

  // Auto-re-fit cleanly when TermInspectorPane slides open or closed
  useEffect(() => {
    if (prevTermSheetOpenRef.current === termSheetOpen) return;
    prevTermSheetOpenRef.current = termSheetOpen;
    pendingFitRef.current = { needed: true, card: null, animate: true };
    termRefitUntilRef.current = Date.now() + 360;
    window.clearTimeout(termFitTimerRef.current);
    termFitTimerRef.current = window.setTimeout(() => {
      const vpEl = viewportRef.current;
      if (!vpEl) return;
      const rect = vpEl.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 80) return;
      if (
        pendingFitRef.current.needed ||
        Math.abs(rect.width - lastFittedWidthRef.current) > 2
      ) {
        const focusCard = pendingFitRef.current.card;
        pendingFitRef.current = { needed: false, card: null, animate: false };
        lastFittedWidthRef.current = rect.width;
        fitViewRef.current(focusCard, true);
      }
    }, 280);
  }, [termSheetOpen]);

  // Shared card-height ResizeObserver (single instance, mounted before viewport observer)
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const tabsStore = useTabsStore.getState();
      const canUpdateCards = scopeRef.current === 'paper' && Boolean(resolvedTabIdRef.current);
      const tabIdToUpdate = resolvedTabIdRef.current;
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (el.dataset.ghostFollow === 'true') {
          const paneEl = paneRef.current;
          if (paneEl) {
            const h = Math.ceil(el.offsetHeight || entry.contentRect.height);
            if (h > 0) {
              const top = el.offsetTop || 18;
              paneEl.style.setProperty('--ghost-follow-bottom', `${top + h}px`);
            }
          }
          continue;
        }
        if (!canUpdateCards || !tabIdToUpdate) continue;
        const cardId = el.dataset.cardId;
        if (!cardId) continue;
        const measured = Math.round(el.offsetHeight || entry.contentRect.height);
        if (measured >= 40) {
          tabsStore.updatePinCanvasHeight(tabIdToUpdate, cardId, measured);
        }
      }
    });
    cardHeightRoRef.current = ro;
    const observed = observedCardElsRef.current;
    return () => {
      ro.disconnect();
      cardHeightRoRef.current = null;
      observed.clear();
    };
  }, []);

  // Observe rendered single-paper world cards so actual decoded heights prevent column overlap
  useEffect(() => {
    const layer = cardsLayerRef.current;
    const ro = cardHeightRoRef.current;
    const observed = observedCardElsRef.current;
    if (!layer || scope !== 'paper' || !resolvedTabId) {
      if (ro) {
        for (const el of observed) ro.unobserve(el);
      }
      observed.clear();
      return;
    }

    const currentEls = new Set(
      Array.from(layer.querySelectorAll<HTMLElement>('[data-card-id]')),
    );
    if (ro) {
      for (const el of [...observed]) {
        if (!currentEls.has(el)) {
          ro.unobserve(el);
          observed.delete(el);
        }
      }
    }
    const tabsStore = useTabsStore.getState();
    for (const el of currentEls) {
      if (ro && !observed.has(el)) {
        ro.observe(el);
        observed.add(el);
      }
      const cardId = el.dataset.cardId;
      const measured = Math.round(el.offsetHeight);
      if (cardId && measured >= 40) {
        tabsStore.updatePinCanvasHeight(resolvedTabId, cardId, measured);
      }
    }
  }, [scope, resolvedTabId, worldCards]);

  // Measure GhostFollowCard bottom offset so narrow <=480px StickyCornerDock never overlaps it
  useEffect(() => {
    const paneEl = paneRef.current;
    if (!paneEl) return;
    if (!ghostFollowVisible) {
      paneEl.style.removeProperty('--ghost-follow-bottom');
      return;
    }
    const ghostEl = paneEl.querySelector<HTMLElement>('.refpin-ghost-follow');
    if (!ghostEl) return;

    const syncGhostBottom = () => {
      const top = ghostEl.offsetTop || 18;
      const height = ghostEl.offsetHeight;
      if (height > 0) {
        paneEl.style.setProperty('--ghost-follow-bottom', `${Math.ceil(top + height)}px`);
      } else {
        const pr = paneEl.getBoundingClientRect();
        const gr = ghostEl.getBoundingClientRect();
        if (gr.height > 0) {
          paneEl.style.setProperty('--ghost-follow-bottom', `${Math.ceil(gr.bottom - pr.top)}px`);
        }
      }
    };

    syncGhostBottom();
    const ro = cardHeightRoRef.current;
    if (ro) {
      ro.observe(ghostEl);
      return () => {
        ro.unobserve(ghostEl);
      };
    }
  }, [ghostFollowVisible, currentPage, items.length]);

  const checkCardOverflowAndFit = useCallback(
    (cardId: string) => {
      const vpEl = viewportRef.current;
      if (!vpEl) return false;
      const r = vpEl.getBoundingClientRect();
      if (r.width < 120 || r.height < 80) return false;
      if (
        Date.now() < restoreGraceUntilRef.current ||
        activeInteractionCountRef.current > 0 ||
        Date.now() - lastWheelZoomAtRef.current < 300 ||
        vpEl.dataset.panning === 'true' ||
        vpEl.dataset.linking === 'true' ||
        vpEl.dataset.marquee === 'true' ||
        paneRef.current?.dataset.draggingCard === 'true'
      ) {
        return false;
      }

      const cards = worldCardsRef.current;
      const idx = cards.findIndex((c) => c.id === cardId);
      if (idx < 0) return false;
      const card = cards[idx];
      const box = getCardFallbackRect(card, idx);
      const domEl = cardsLayerRef.current?.querySelector<HTMLElement>(
        `[data-card-id="${escapeAttr(card.id)}"]`,
      );
      const w = domEl && domEl.offsetWidth > 0 ? domEl.offsetWidth : box.width;
      const h =
        domEl && domEl.offsetHeight > 0
          ? domEl.offsetHeight
          : (card.canvasHeight ?? FALLBACK_CARD_HEIGHT);
      const { x: vpX, y: vpY, scale } = vpRef.current;
      const screenLeft = vpX + box.x * scale;
      const screenTop = vpY + box.y * scale;
      const screenRight = vpX + (box.x + w) * scale;
      const screenBottom = vpY + (box.y + h) * scale;
      const padLeft = r.width < 420 ? 16 : 24;
      const hasSticky = stickyCountRef.current > 0;
      const safeRight = hasSticky
        ? Math.max(padLeft + 120, r.width - Math.min(252, Math.round(r.width - padLeft - 160)))
        : r.width - 16;
      const safeBottom = r.height - 64;

      if (
        screenBottom > safeBottom ||
        screenRight > safeRight ||
        screenLeft < 8 ||
        screenTop < 8
      ) {
        fitViewRef.current(null, true);
        return true;
      }
      return false;
    },
    [getCardFallbackRect],
  );

  // Auto-fit when a newly pinned card (or its height push-down) extends below HUD or right edge
  useEffect(() => {
    const tabScopeKey = `${scope}:${resolvedTabId ?? ''}`;
    const currentIds = new Set(worldCards.map((c) => c.id));
    const prevMeta = prevWorldCardsMetaRef.current;

    if (!prevMeta || prevMeta.tabScopeKey !== tabScopeKey) {
      prevWorldCardsMetaRef.current = { tabScopeKey, ids: currentIds };
      recentPinnedCardRef.current = null;
      window.clearTimeout(newCardFitTimerRef.current);
      return;
    }

    const added = worldCards.filter((c) => !prevMeta.ids.has(c.id));
    prevWorldCardsMetaRef.current = { tabScopeKey, ids: currentIds };

    if (added.length > 0) {
      // Never auto-fit during initial reload hydration or restoring previews
      const isRestoringBatch =
        added.some((c) => c.previewStatus === 'restoring') ||
        (prevMeta.ids.size === 0 &&
          (Date.now() < restoreGraceUntilRef.current || added.length > 1));
      if (isRestoringBatch) {
        return;
      }

      const candidate = added.find((c) => c.id !== lastManualNoteIdRef.current) ?? null;
      if (!candidate) return;

      recentPinnedCardRef.current = { id: candidate.id, until: Date.now() + 1800 };
      window.clearTimeout(newCardFitTimerRef.current);

      const graceRemaining = restoreGraceUntilRef.current - Date.now();
      if (graceRemaining > 0) {
        // Respect the 750ms reload viewport guard; re-check right after grace expires for rapid pinning
        if (prevMeta.ids.size > 0 && added.length === 1) {
          newCardFitTimerRef.current = window.setTimeout(() => {
            const recent = recentPinnedCardRef.current;
            if (recent && recent.id === candidate.id && Date.now() <= recent.until) {
              checkCardOverflowAndFit(candidate.id);
            }
          }, graceRemaining + 20);
        }
        return;
      }

      checkCardOverflowAndFit(candidate.id);
      return;
    }

    // Re-check a recently pinned card if ResizeObserver height measurement pushed it outside viewport
    const recent = recentPinnedCardRef.current;
    if (recent) {
      if (Date.now() > recent.until || !currentIds.has(recent.id)) {
        recentPinnedCardRef.current = null;
      } else if (Date.now() >= restoreGraceUntilRef.current) {
        checkCardOverflowAndFit(recent.id);
      }
    }
  }, [worldCards, scope, resolvedTabId, checkCardOverflowAndFit]);

  // ResizeObserver viewport sync (ref-backed fitView prevents teardown/re-observe loops)
  useEffect(() => {
    const vpEl = viewportRef.current;
    if (!vpEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const rect = vpEl.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 80) return;
      applyViewportDom(vpRef.current);

      if (pendingFitRef.current.needed) {
        const { card: focusCard, animate } = pendingFitRef.current;
        pendingFitRef.current = { needed: false, card: null, animate: false };
        lastFittedWidthRef.current = rect.width;
        lastMeasuredSizeRef.current = { width: rect.width, height: rect.height };
        lastFittedSizeRef.current = { width: rect.width, height: rect.height };
        fitViewRef.current(focusCard, Boolean(animate));
        return;
      }

      const prev = lastMeasuredSizeRef.current;
      // Record initial measurement & absorb post-mount/tab-switch settle without clobbering restored viewport
      if (
        (prev.width === 0 && prev.height === 0) ||
        Date.now() < restoreGraceUntilRef.current
      ) {
        window.clearTimeout(resizeFitTimerRef.current);
        lastMeasuredSizeRef.current = { width: rect.width, height: rect.height };
        lastFittedSizeRef.current = { width: rect.width, height: rect.height };
        lastFittedWidthRef.current = rect.width;
        return;
      }

      const widthChanged = Math.abs(rect.width - prev.width) > RESIZE_REFIT_THRESHOLD_PX;
      const heightChanged = Math.abs(rect.height - prev.height) > RESIZE_REFIT_THRESHOLD_PX;
      if (!widthChanged && !heightChanged) return;

      lastMeasuredSizeRef.current = { width: rect.width, height: rect.height };

      if (Date.now() <= termRefitUntilRef.current) {
        window.clearTimeout(termFitTimerRef.current);
      }
      window.clearTimeout(resizeFitTimerRef.current);
      resizeFitTimerRef.current = window.setTimeout(() => {
        const settled = vpEl.getBoundingClientRect();
        if (settled.width < 120 || settled.height < 80) return;
        lastMeasuredSizeRef.current = { width: settled.width, height: settled.height };
        if (
          Date.now() < restoreGraceUntilRef.current ||
          activeInteractionCountRef.current > 0 ||
          Date.now() - lastWheelZoomAtRef.current < 300 ||
          vpEl.dataset.panning === 'true' ||
          vpEl.dataset.linking === 'true' ||
          vpEl.dataset.marquee === 'true' ||
          paneRef.current?.dataset.draggingCard === 'true'
        ) {
          return;
        }
        const fitted = lastFittedSizeRef.current;
        if (
          fitted.width > 0 &&
          Math.abs(settled.width - fitted.width) <= RESIZE_REFIT_THRESHOLD_PX &&
          Math.abs(settled.height - fitted.height) <= RESIZE_REFIT_THRESHOLD_PX
        ) {
          return;
        }
        lastFittedWidthRef.current = settled.width;
        fitViewRef.current(null, true);
      }, RESIZE_REFIT_DEBOUNCE_MS);
    });
    ro.observe(vpEl);
    return () => {
      window.clearTimeout(resizeFitTimerRef.current);
      ro.disconnect();
    };
  }, [applyViewportDom]);

  // Follow-page camera cruise (随读巡航)
  useEffect(() => {
    if (prevPageRef.current === currentPage) return;
    prevPageRef.current = currentPage;
    if (!followCamera || scope !== 'paper') return;
    const target = worldCards.find((c) => c.pageNumber === currentPage);
    if (target) {
      fitView(target, true);
    }
  }, [currentPage, followCamera, scope, worldCards, fitView]);

  // Non-passive pointer-centered wheel zoom (0.42–1.9)
  useEffect(() => {
    const vpEl = viewportRef.current;
    if (!vpEl) return;

    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const r = vpEl.getBoundingClientRect();
      const mx = ev.clientX - r.left;
      const my = ev.clientY - r.top;
      const prev = vpRef.current;
      const factor = ev.deltaY < 0 ? 1.08 : 0.92;
      const nextScale = clampInteractiveScale(prev.scale * factor, prev.scale);
      if (nextScale === prev.scale) return;

      const nextX = mx - ((mx - prev.x) / prev.scale) * nextScale;
      const nextY = my - ((my - prev.y) / prev.scale) * nextScale;
      lastWheelZoomAtRef.current = Date.now();
      recentPinnedCardRef.current = null;
      window.clearTimeout(newCardFitTimerRef.current);
      vpRef.current = { x: nextX, y: nextY, scale: nextScale };
      applyViewportDom(vpRef.current);
      scheduleViewportCommit();
    };

    vpEl.addEventListener('wheel', onWheel, { passive: false });
    return () => vpEl.removeEventListener('wheel', onWheel);
  }, [applyViewportDom, scheduleViewportCommit]);

  const markLearned = useCallback(() => {
    useLayoutStore.getState().markCanvasHintsLearned();
  }, []);

  const performUndo = useCallback(() => {
    const label =
      scope === 'cross'
        ? useCrossCanvasStore.getState().undoCrossAction()
        : resolvedTabId
          ? useTabsStore.getState().undoCanvasAction(resolvedTabId)
          : null;
    if (label) {
      useOverlayStore.getState().showToast({
        key: 'canvas.undone',
        params: { label },
      });
    }
  }, [scope, resolvedTabId]);

  const closeCardMenu = useCallback(() => {
    const pop = cardPopoverRef.current;
    if (supportsNativePopover(pop)) {
      try {
        if (pop?.matches(':popover-open')) {
          (pop as HTMLElement & { hidePopover: () => void }).hidePopover();
        }
      } catch {
        // Ignore popover close errors
      }
    }
    setCardMenu(null);
  }, []);

  // Native popover lifecycle & jsdom outside-click fallback
  useEffect(() => {
    const pop = cardPopoverRef.current;
    if (!pop) return;

    if (supportsNativePopover(pop)) {
      const onToggle = (ev: Event) => {
        const toggleEv = ev as Event & { newState?: string };
        if (toggleEv.newState === 'closed') {
          setCardMenu(null);
        }
      };
      pop.addEventListener('toggle', onToggle);
      return () => pop.removeEventListener('toggle', onToggle);
    }

    if (!cardMenu) return;
    const onOutsidePointerDown = (ev: PointerEvent) => {
      if (pop.contains(ev.target as Node)) return;
      setCardMenu(null);
    };
    window.addEventListener('pointerdown', onOutsidePointerDown);
    return () => window.removeEventListener('pointerdown', onOutsidePointerDown);
  }, [cardMenu]);

  useEffect(() => {
    const pop = cardPopoverRef.current;
    if (!cardMenu || !pop) return;
    if (supportsNativePopover(pop)) {
      try {
        if (!pop.matches(':popover-open')) {
          (pop as HTMLElement & { showPopover: () => void }).showPopover();
        }
      } catch {
        // Ignore popover open errors
      }
    }
  }, [cardMenu]);

  const removeCardsById = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const firstCard = activeCards.find((c) => c.id === ids[0]);
      const firstTitle = firstCard ? pinTitle(firstCard) : '';

      if (scope === 'cross') {
        const cross = useCrossCanvasStore.getState();
        if (ids.length > 1) {
          cross.removeCrossCards(
            ids,
            t('canvas.undoRemove', { title: `${firstTitle} (+${ids.length - 1})` }),
          );
        } else {
          cross.removeCrossCard(ids[0]);
        }
      } else {
        if (resolvedTabId) {
          useTabsStore
            .getState()
            .pushCanvasUndo(resolvedTabId, t('canvas.undoRemove', { title: firstTitle }));
        }
        for (const id of ids) {
          onUnpin(id);
        }
      }

      setSelectedCardIds((prev) => prev.filter((id) => !ids.includes(id)));
      useOverlayStore.getState().showToast(
        { key: 'canvas.cardRemoved', params: { title: firstTitle } },
        {
          label: { key: 'common.undo' },
          run: () => {
            performUndo();
            useOverlayStore.getState().clearToast();
          },
        },
      );
    },
    [activeCards, scope, resolvedTabId, onUnpin, performUndo, t],
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      if (scope === 'cross') {
        useCrossCanvasStore.getState().deleteCrossEdge(edgeId);
      } else if (resolvedTabId) {
        const tabs = useTabsStore.getState();
        tabs.pushCanvasUndo(resolvedTabId, t('canvas.undoUnlink'));
        tabs.deleteCanvasEdge(resolvedTabId, edgeId);
      }
      setSelectedEdgeId((prev) => (prev === edgeId ? null : prev));
      useOverlayStore.getState().showToast(
        { key: 'canvas.edgeDeleted' },
        {
          label: { key: 'common.undo' },
          run: () => {
            performUndo();
            useOverlayStore.getState().clearToast();
          },
        },
      );
    },
    [scope, resolvedTabId, performUndo, t],
  );

  const handleUpdateEdgeLabel = useCallback(
    (edgeId: string, label: string) => {
      if (scope === 'cross') {
        useCrossCanvasStore.getState().updateCrossEdge(edgeId, label);
      } else if (resolvedTabId) {
        useTabsStore.getState().updateCanvasEdge(resolvedTabId, edgeId, label);
      }
    },
    [scope, resolvedTabId],
  );

  // Global keyboard shortcuts: Space pan, Ctrl+Z undo, Delete/Backspace, single-layer Esc
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const inField = isEditableTarget(e.target);
      const modalOpen = Boolean(
        typeof document !== 'undefined' && document.querySelector('dialog[open]'),
      );
      if (modalOpen) return;
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      const focusInExternalControl = Boolean(
        activeEl &&
          activeEl !== document.body &&
          activeEl !== document.documentElement &&
          !paneRef.current?.contains(activeEl),
      );

      if (e.code === 'Space' && !inField && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (
          isInteractiveElement(e.target) ||
          isInteractiveElement(activeEl)
        ) {
          return;
        }
        const shouldCaptureSpace = pointerOverCanvasRef.current || workspaceStage === 'full';
        if (shouldCaptureSpace) {
          e.preventDefault();
        }
        spaceHeldRef.current = true;
        if (viewportRef.current) {
          viewportRef.current.dataset.spacePan = 'true';
        }
        return;
      }

      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'z' &&
        !e.shiftKey &&
        !inField &&
        !focusInExternalControl
      ) {
        e.preventDefault();
        performUndo();
        return;
      }

      if (!inField && !focusInExternalControl && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          if (selectedEdgeId) {
            e.preventDefault();
            handleDeleteEdge(selectedEdgeId);
            return;
          }
          if (selectedCardIds.length > 0) {
            e.preventDefault();
            removeCardsById(selectedCardIds);
            return;
          }
        }
      }

      if (e.key === 'Escape') {
        if (cardMenu) {
          e.stopPropagation();
          closeCardMenu();
          return;
        }
        if (cancelActiveLinkRef.current) {
          e.stopPropagation();
          cancelActiveLinkRef.current();
          return;
        }
        if (viewportRef.current?.dataset.linking === 'true') {
          e.stopPropagation();
          delete viewportRef.current.dataset.linking;
          edgesLayerRef.current?.setDraftEdge(null, null);
          return;
        }
        if (selectedEdgeId || selectedCardIds.length > 0) {
          setSelectedEdgeId(null);
          setSelectedCardIds([]);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceHeldRef.current = false;
        if (viewportRef.current) {
          delete viewportRef.current.dataset.spacePan;
        }
      }
    };

    const onBlur = () => {
      spaceHeldRef.current = false;
      if (viewportRef.current) {
        delete viewportRef.current.dataset.spacePan;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    workspaceStage,
    performUndo,
    selectedEdgeId,
    selectedCardIds,
    cardMenu,
    closeCardMenu,
    handleDeleteEdge,
    removeCardsById,
  ]);

  /** Starts 60fps direct-DOM pan of the canvas viewport; commits once on pointerup. */
  const startViewportPan = useCallback(
    (startEvent: React.PointerEvent<HTMLElement>) => {
      const vpEl = viewportRef.current;
      if (!vpEl) return;
      vpEl.dataset.panning = 'true';
      recentPinnedCardRef.current = null;
      window.clearTimeout(newCardFitTimerRef.current);
      activeInteractionCountRef.current += 1;
      const sx = startEvent.clientX;
      const sy = startEvent.clientY;
      const ox = vpRef.current.x;
      const oy = vpRef.current.y;
      let moved = false;

      const onMove = (m: PointerEvent) => {
        const dx = m.clientX - sx;
        const dy = m.clientY - sy;
        if (dx !== 0 || dy !== 0) moved = true;
        vpRef.current = { ...vpRef.current, x: ox + dx, y: oy + dy };
        applyViewportDom(vpRef.current);
      };

      const onUp = () => {
        delete vpEl.dataset.panning;
        activeInteractionCountRef.current = Math.max(0, activeInteractionCountRef.current - 1);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (moved) {
          commitViewportToStore(vpRef.current);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [applyViewportDom, commitViewportToStore],
  );

  /** Starts 60fps direct-DOM Shift+Drag marquee selection; commits matched card IDs on pointerup. */
  const startMarqueeSelection = useCallback(
    (startEvent: React.PointerEvent<HTMLDivElement>) => {
      const vpEl = viewportRef.current;
      const mqEl = marqueeRef.current;
      if (!vpEl || !mqEl) return;

      const vr = vpEl.getBoundingClientRect();
      const startLocalX = startEvent.clientX - vr.left;
      const startLocalY = startEvent.clientY - vr.top;
      const startWorld = toWorld(startEvent.clientX, startEvent.clientY);

      vpEl.dataset.marquee = 'true';
      mqEl.style.display = 'block';
      mqEl.style.left = `${startLocalX}px`;
      mqEl.style.top = `${startLocalY}px`;
      mqEl.style.width = '0px';
      mqEl.style.height = '0px';

      let latestWorld = { ...startWorld };

      const onMove = (m: PointerEvent) => {
        const curLocalX = m.clientX - vr.left;
        const curLocalY = m.clientY - vr.top;
        const left = Math.min(startLocalX, curLocalX);
        const top = Math.min(startLocalY, curLocalY);
        const width = Math.abs(curLocalX - startLocalX);
        const height = Math.abs(curLocalY - startLocalY);
        mqEl.style.left = `${left}px`;
        mqEl.style.top = `${top}px`;
        mqEl.style.width = `${width}px`;
        mqEl.style.height = `${height}px`;
        latestWorld = toWorld(m.clientX, m.clientY);
      };

      const cleanupMarquee = () => {
        delete vpEl.dataset.marquee;
        mqEl.style.display = 'none';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
      };

      const onCancel = () => {
        cleanupMarquee();
      };

      const onUp = () => {
        cleanupMarquee();

        const minX = Math.min(startWorld.x, latestWorld.x);
        const maxX = Math.max(startWorld.x, latestWorld.x);
        const minY = Math.min(startWorld.y, latestWorld.y);
        const maxY = Math.max(startWorld.y, latestWorld.y);

        if (maxX - minX < 6 && maxY - minY < 6) {
          setSelectedCardIds([]);
          return;
        }

        const matched: string[] = [];
        worldCards.forEach((card, idx) => {
          const box = getCardFallbackRect(card, idx);
          const domEl = cardsLayerRef.current?.querySelector<HTMLElement>(
            `[data-card-id="${escapeAttr(card.id)}"]`,
          );
          const h = domEl && domEl.offsetHeight > 0 ? domEl.offsetHeight : box.height;
          const w = domEl && domEl.offsetWidth > 0 ? domEl.offsetWidth : box.width;
          const intersects =
            box.x <= maxX && box.x + w >= minX && box.y <= maxY && box.y + h >= minY;
          if (intersects) {
            matched.push(card.id);
          }
        });
        setSelectedEdgeId(null);
        setSelectedCardIds(matched);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [toWorld, worldCards, getCardFallbackRect],
  );

  const handleViewportPointerDownCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !spaceHeldRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    startViewportPan(event);
  };

  const handleViewportPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (spaceHeldRef.current) {
      event.preventDefault();
      startViewportPan(event);
      return;
    }

    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        '[data-card-id], [data-group-head], [data-edge-caption], [data-edge-input], [data-marquee-bar]',
      )
    ) {
      return;
    }

    closeCardMenu();
    setSelectedEdgeId(null);

    if (event.shiftKey) {
      event.preventDefault();
      startMarqueeSelection(event);
      return;
    }

    setSelectedCardIds([]);
    startViewportPan(event);
  };

  /** Double-click blank canvas -> creates a free-form optical note card (auto-reclaimed if empty on blur). */
  const handleViewportDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        '[data-card-id], [data-group-head], [data-edge-caption], [data-edge-input], [data-marquee-bar]',
      )
    ) {
      return;
    }

    const pt = toWorld(event.clientX, event.clientY);
    const noteX = Math.round(pt.x - DEFAULT_CANVAS_NOTE_WIDTH / 2);
    const noteY = Math.round(pt.y - 42);
    let newId = '';
    let pushedUndoSnapshot: unknown = null;

    if (scope === 'cross') {
      newId = useCrossCanvasStore.getState().addCrossNote({
        x: noteX,
        y: noteY,
        pageNumber: currentPage,
      });
      const crossStack = useCrossCanvasStore.getState().undoStack;
      pushedUndoSnapshot = crossStack.length > 0 ? crossStack[crossStack.length - 1] : null;
    } else if (resolvedTabId) {
      const tabs = useTabsStore.getState();
      tabs.pushCanvasUndo(resolvedTabId, t('canvas.undoNote'));
      const tabStack = useTabsStore.getState().canvasUndoStacks[resolvedTabId];
      pushedUndoSnapshot = tabStack && tabStack.length > 0 ? tabStack[tabStack.length - 1] : null;
      newId = tabs.addCanvasNote(resolvedTabId, {
        x: noteX,
        y: noteY,
        pageNumber: currentPage,
      });
    }

    if (newId) {
      lastManualNoteIdRef.current = newId;
      freshNoteUndoRef.current = {
        cardId: newId,
        scope,
        tabId: resolvedTabId,
        snapshot: pushedUndoSnapshot,
      };
      setFreshNoteId(newId);
      setSelectedEdgeId(null);
      setSelectedCardIds([newId]);
      markLearned();
    }
  };

  /** 60fps direct-DOM card drag (supports single card & multi-selected group drag); commits once on pointerup. */
  const handleCardPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>, item: CanvasCardItem, cardEl: HTMLElement) => {
      if (event.button !== 0) return;

      if (spaceHeldRef.current) {
        event.preventDefault();
        startViewportPan(event);
        return;
      }

      event.stopPropagation();
      closeCardMenu();
      setSelectedEdgeId(null);

      if (event.shiftKey) {
        setSelectedCardIds((prev) =>
          prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id],
        );
        return;
      }

      const movingIds =
        selectedCardSet.has(item.id) && selectedCardIds.length > 1
          ? selectedCardIds
          : [item.id];
      if (!selectedCardSet.has(item.id) || selectedCardIds.length !== movingIds.length) {
        setSelectedCardIds(movingIds);
      }

      const nextZ = ++zTopRef.current;
      cardEl.style.zIndex = String(nextZ);

      const snapshots = movingIds
        .map((id) => {
          const idx = worldCards.findIndex((c) => c.id === id);
          if (idx < 0) return null;
          const card = worldCards[idx];
          const rect = getCardFallbackRect(card, idx);
          const el =
            id === item.id
              ? cardEl
              : cardsLayerRef.current?.querySelector<HTMLElement>(
                  `[data-card-id="${escapeAttr(id)}"]`,
                ) ?? null;
          return { id, card, origX: rect.x, origY: rect.y, el };
        })
        .filter((s): s is NonNullable<typeof s> => s !== null);

      const sx = event.clientX;
      const sy = event.clientY;
      let dx = 0;
      let dy = 0;
      let draggingMarked = false;
      activeInteractionCountRef.current += 1;

      const onMove = (m: PointerEvent) => {
        const s = Math.max(0.1, vpRef.current.scale);
        dx = Math.round((m.clientX - sx) / s);
        dy = Math.round((m.clientY - sy) / s);

        if (!draggingMarked && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
          draggingMarked = true;
          if (paneRef.current) paneRef.current.dataset.draggingCard = 'true';
        }

        const overrides = new Map<string, Partial<CardBox>>();
        for (const snap of snapshots) {
          const nx = snap.origX + dx;
          const ny = snap.origY + dy;
          if (snap.el) {
            snap.el.style.left = `${nx}px`;
            snap.el.style.top = `${ny}px`;
          }
          overrides.set(snap.id, { x: nx, y: ny });
        }
        edgesLayerRef.current?.syncEdges(overrides);
      };

      const cleanupCardDrag = () => {
        if (paneRef.current) delete paneRef.current.dataset.draggingCard;
        activeInteractionCountRef.current = Math.max(0, activeInteractionCountRef.current - 1);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
      };

      const onCancel = () => {
        cleanupCardDrag();
        const reverted = new Map<string, { x: number; y: number }>();
        for (const snap of snapshots) {
          if (snap.el) {
            snap.el.style.left = `${snap.origX}px`;
            snap.el.style.top = `${snap.origY}px`;
          }
          reverted.set(snap.id, { x: snap.origX, y: snap.origY });
        }
        edgesLayerRef.current?.syncEdges(reverted);
      };

      const onUp = () => {
        cleanupCardDrag();

        if (dx !== 0 || dy !== 0) {
          const moveLabel = t('canvas.undoMove', { title: pinTitle(item) });
          if (scope === 'cross') {
            const cross = useCrossCanvasStore.getState();
            cross.pushCrossUndo(moveLabel);
            for (const snap of snapshots) {
              cross.updateCrossCard(snap.id, {
                canvasX: snap.origX + dx,
                canvasY: snap.origY + dy,
                ...(snap.id === item.id ? { canvasZ: nextZ } : {}),
              });
            }
          } else if (resolvedTabId) {
            const tabs = useTabsStore.getState();
            tabs.pushCanvasUndo(resolvedTabId, moveLabel);
            for (const snap of snapshots) {
              tabs.updatePinCanvas(resolvedTabId, snap.id, {
                canvasX: snap.origX + dx,
                canvasY: snap.origY + dy,
                ...(snap.id === item.id ? { canvasZ: nextZ } : {}),
              });
            }
          }
          markLearned();
        } else if (nextZ !== item.canvasZ) {
          if (scope === 'cross') {
            useCrossCanvasStore.getState().updateCrossCard(item.id, { canvasZ: nextZ });
          } else if (resolvedTabId) {
            useTabsStore.getState().updatePinCanvas(resolvedTabId, item.id, { canvasZ: nextZ });
          }
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [
      scope,
      resolvedTabId,
      worldCards,
      selectedCardSet,
      selectedCardIds,
      getCardFallbackRect,
      startViewportPan,
      closeCardMenu,
      markLearned,
      t,
    ],
  );

  /** 60fps direct-DOM live Bézier edge preview when dragging out of any 4-side port. */
  const handlePortPointerDown = useCallback(
    (
      event: React.PointerEvent<HTMLSpanElement>,
      fromId: string,
      fromPort: CanvasPortSide,
    ) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const vpEl = viewportRef.current;
      const fromIdx = worldCards.findIndex((c) => c.id === fromId);
      if (!vpEl || fromIdx < 0) return;

      const fromCard = worldCards[fromIdx];
      const baseRect = getCardFallbackRect(fromCard, fromIdx);
      const fromEl = cardsLayerRef.current?.querySelector<HTMLElement>(
        `[data-card-id="${escapeAttr(fromId)}"]`,
      );
      const fromBox: CardBox = {
        x: baseRect.x,
        y: baseRect.y,
        width: fromEl && fromEl.offsetWidth > 0 ? fromEl.offsetWidth : baseRect.width,
        height: fromEl && fromEl.offsetHeight > 0 ? fromEl.offsetHeight : baseRect.height,
      };
      const startPortPt = computePortPoint(fromBox, fromPort);

      vpEl.dataset.linking = 'true';
      edgesLayerRef.current?.setDraftEdge(startPortPt, toWorld(event.clientX, event.clientY));

      const onMove = (m: PointerEvent) => {
        edgesLayerRef.current?.setDraftEdge(startPortPt, toWorld(m.clientX, m.clientY));
      };

      const finish = (u?: PointerEvent) => {
        cancelActiveLinkRef.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        delete vpEl.dataset.linking;
        edgesLayerRef.current?.setDraftEdge(null, null);

        if (!u) return;
        const hitEl =
          typeof document.elementFromPoint === 'function'
            ? document.elementFromPoint(u.clientX, u.clientY)
            : (u.target as Element | null);
        const targetPortEl = hitEl?.closest<HTMLElement>('[data-port]');
        const targetCardEl = hitEl?.closest<HTMLElement>('[data-card-id]');
        const toId = targetPortEl?.dataset.portCard || targetCardEl?.dataset.cardId;
        const rawToPort = targetPortEl?.dataset.port as CanvasPortSide | undefined;
        const toPort: CanvasPortSide =
          rawToPort === 't' || rawToPort === 'r' || rawToPort === 'b' || rawToPort === 'l'
            ? rawToPort
            : oppositePort(fromPort);

        if (toId && toId !== fromId) {
          const defaultLabel = t('canvas.edgeDefaultLabel');
          if (scope === 'cross') {
            useCrossCanvasStore.getState().addCrossEdge({
              fromId,
              fromPort,
              toId,
              toPort,
              label: defaultLabel,
            });
          } else if (resolvedTabId) {
            const tabs = useTabsStore.getState();
            tabs.pushCanvasUndo(resolvedTabId, t('canvas.undoLink'));
            tabs.addCanvasEdge(resolvedTabId, {
              fromId,
              fromPort,
              toId,
              toPort,
              label: defaultLabel,
            });
          }
          markLearned();
          useOverlayStore.getState().showToast(
            { key: 'canvas.edgeCreated' },
            {
              label: { key: 'common.undo' },
              run: () => {
                performUndo();
                useOverlayStore.getState().clearToast();
              },
            },
          );
        }
      };

      const onUp = (u: PointerEvent) => finish(u);
      const onCancel = () => finish();
      cancelActiveLinkRef.current = () => finish();

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [worldCards, getCardFallbackRect, toWorld, scope, resolvedTabId, markLearned, performUndo, t],
  );

  /** Center-Point Group Drag — direct DOM style.left/top mutation with zero DOM rebuilds! */
  const handleGroupPointerDown = (
    event: React.PointerEvent<HTMLElement>,
    group: CanvasGroup,
  ) => {
    if (event.button !== 0 || editingGroupId === group.id) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input')) return;
    if (spaceHeldRef.current) {
      event.preventDefault();
      startViewportPan(event);
      return;
    }

    event.stopPropagation();
    const groupEl = (event.currentTarget as HTMLElement).closest<HTMLElement>(
      `[data-group-id="${escapeAttr(group.id)}"]`,
    );
    if (!groupEl) return;

    const members: Array<{ id: string; origX: number; origY: number; el: HTMLElement | null }> = [];
    worldCards.forEach((card, idx) => {
      const box = getCardFallbackRect(card, idx);
      const el =
        cardsLayerRef.current?.querySelector<HTMLElement>(
          `[data-card-id="${escapeAttr(card.id)}"]`,
        ) ?? null;
      const w = el && el.offsetWidth > 0 ? el.offsetWidth : box.width;
      const h = el && el.offsetHeight > 0 ? el.offsetHeight : box.height;
      const cx = box.x + w / 2;
      const cy = box.y + h / 2;
      if (
        cx >= group.x &&
        cx <= group.x + group.width &&
        cy >= group.y &&
        cy <= group.y + group.height
      ) {
        members.push({ id: card.id, origX: box.x, origY: box.y, el });
      }
    });

    const sx = event.clientX;
    const sy = event.clientY;
    const ox = group.x;
    const oy = group.y;
    let dx = 0;
    let dy = 0;
    activeInteractionCountRef.current += 1;

    const onMove = (m: PointerEvent) => {
      const s = Math.max(0.1, vpRef.current.scale);
      dx = Math.round((m.clientX - sx) / s);
      dy = Math.round((m.clientY - sy) / s);
      groupEl.style.left = `${ox + dx}px`;
      groupEl.style.top = `${oy + dy}px`;

      const overrides = new Map<string, Partial<CardBox>>();
      for (const member of members) {
        const nx = member.origX + dx;
        const ny = member.origY + dy;
        if (member.el) {
          member.el.style.left = `${nx}px`;
          member.el.style.top = `${ny}px`;
        }
        overrides.set(member.id, { x: nx, y: ny });
      }
      edgesLayerRef.current?.syncEdges(overrides);
    };

    const cleanupGroupDrag = () => {
      activeInteractionCountRef.current = Math.max(0, activeInteractionCountRef.current - 1);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };

    const onCancel = () => {
      cleanupGroupDrag();
      if (groupEl) {
        groupEl.style.left = `${group.x}px`;
        groupEl.style.top = `${group.y}px`;
      }
      const reverted = new Map<string, { x: number; y: number }>();
      for (const member of members) {
        if (member.el) {
          member.el.style.left = `${member.origX}px`;
          member.el.style.top = `${member.origY}px`;
        }
        reverted.set(member.id, { x: member.origX, y: member.origY });
      }
      edgesLayerRef.current?.syncEdges(reverted);
    };

    const onUp = () => {
      cleanupGroupDrag();

      if (dx !== 0 || dy !== 0) {
        const memberIds = members.map((m) => m.id);
        const label = t('canvas.undoMove', { title: group.title });
        if (scope === 'cross') {
          const cross = useCrossCanvasStore.getState();
          cross.pushCrossUndo(label);
          cross.moveCrossGroupWithCards(group.id, dx, dy, memberIds);
        } else if (resolvedTabId) {
          const tabs = useTabsStore.getState();
          tabs.pushCanvasUndo(resolvedTabId, label);
          tabs.moveGroupWithCards(resolvedTabId, group.id, dx, dy, memberIds);
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const handleUngroup = (group: CanvasGroup) => {
    if (scope === 'cross') {
      useCrossCanvasStore.getState().ungroupCrossGroup(group.id);
    } else if (resolvedTabId) {
      const tabs = useTabsStore.getState();
      tabs.pushCanvasUndo(resolvedTabId, t('canvas.undoUngroup', { title: group.title }));
      tabs.ungroupCanvasGroup(resolvedTabId, group.id);
    }
    useOverlayStore.getState().showToast(
      { key: 'canvas.groupUngrouped' },
      {
        label: { key: 'common.undo' },
        run: () => {
          performUndo();
          useOverlayStore.getState().clearToast();
        },
      },
    );
  };

  const commitGroupRename = (group: CanvasGroup, rawValue: string) => {
    if (groupRenameCancelledRef.current || groupRenameCommittedRef.current) return;
    groupRenameCommittedRef.current = true;
    const trimmed = rawValue.trim();
    setEditingGroupId(null);
    if (!trimmed || trimmed === group.title) return;
    if (scope === 'cross') {
      const cross = useCrossCanvasStore.getState();
      cross.pushCrossUndo(trimmed);
      cross.updateCrossGroup(group.id, { title: trimmed });
    } else if (resolvedTabId) {
      const tabs = useTabsStore.getState();
      tabs.pushCanvasUndo(resolvedTabId, trimmed);
      tabs.updateCanvasGroup(resolvedTabId, group.id, { title: trimmed });
    }
  };

  /** Creates a CanvasGroup frame enclosing the current multi-selection (>= 2 cards). */
  const handleGroupSelection = () => {
    if (selectedCardIds.length < 2) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    selectedCardIds.forEach((id) => {
      const idx = worldCards.findIndex((c) => c.id === id);
      if (idx < 0) return;
      const box = getCardFallbackRect(worldCards[idx], idx);
      const domEl = cardsLayerRef.current?.querySelector<HTMLElement>(
        `[data-card-id="${escapeAttr(id)}"]`,
      );
      const w = domEl && domEl.offsetWidth > 0 ? domEl.offsetWidth : box.width;
      const h = domEl && domEl.offsetHeight > 0 ? domEl.offsetHeight : box.height;
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + w);
      maxY = Math.max(maxY, box.y + h);
    });

    if (!Number.isFinite(minX)) return;
    const groupPayload: Omit<CanvasGroup, 'id'> = {
      title: t('canvas.groupDefaultTitle'),
      x: Math.round(minX - 24),
      y: Math.round(minY - 42),
      width: Math.round(maxX - minX + 48),
      height: Math.round(maxY - minY + 66),
    };

    if (scope === 'cross') {
      const gid = useCrossCanvasStore.getState().addCrossGroup(groupPayload);
      for (const id of selectedCardIds) {
        useCrossCanvasStore.getState().updateCrossCard(id, { groupId: gid });
      }
    } else if (resolvedTabId) {
      const tabs = useTabsStore.getState();
      tabs.pushCanvasUndo(resolvedTabId, groupPayload.title);
      const gid = tabs.addCanvasGroup(resolvedTabId, groupPayload);
      for (const id of selectedCardIds) {
        tabs.updatePinCanvas(resolvedTabId, id, { groupId: gid });
      }
    }

    setSelectedCardIds([]);
  };

  const sendCardsToCrossBoard = useCallback(
    (cardsToSend: CanvasCardItem[]) => {
      if (cardsToSend.length === 0) return;
      const cross = useCrossCanvasStore.getState();
      const activeTab = resolvedTabId
        ? useTabsStore.getState().tabs.find((tab) => tab.id === resolvedTabId)
        : undefined;
      const srcHash = paperHash ?? activeTab?.paperHash ?? null;
      const srcFile = paperTitle || activeTab?.fileName || '';

      cardsToSend.forEach((card) => {
        const domEl = cardsLayerRef.current?.querySelector<HTMLElement>(
          `[data-card-id="${escapeAttr(card.id)}"]`,
        );
        const measuredHeight =
          domEl && domEl.offsetHeight > 0 ? Math.round(domEl.offsetHeight) : undefined;
        cross.sendCardToCross({
          card,
          sourcePaperHash: srcHash,
          sourceTabId: resolvedTabId,
          sourceFileName: srcFile || card.paperTitle || '',
          ...(measuredHeight !== undefined ? { canvasHeight: measuredHeight } : {}),
        });
      });

      const firstTitle = pinTitle(cardsToSend[0]);
      useOverlayStore.getState().showToast({
        key: 'canvas.sentToCross',
        params: {
          title:
            cardsToSend.length > 1 ? `${firstTitle} (+${cardsToSend.length - 1})` : firstTitle,
        },
      });
    },
    [paperHash, paperTitle, resolvedTabId],
  );

  const handleCardLiveGeometry = useCallback(
    (cardId: string, x: number, y: number, width: number) => {
      const overrides = new Map<string, Partial<CardBox>>([[cardId, { x, y, width }]]);
      edgesLayerRef.current?.syncEdges(overrides);
    },
    [],
  );

  const handleCardResizeCommit = useCallback(
    (cardId: string, width: number, x: number) => {
      const card = activeCards.find((c) => c.id === cardId);
      const label = t('canvas.undoMove', { title: card ? pinTitle(card) : cardId });
      if (scope === 'cross') {
        const domEl = cardsLayerRef.current?.querySelector<HTMLElement>(
          `[data-card-id="${escapeAttr(cardId)}"]`,
        );
        const measuredHeight =
          domEl && domEl.offsetHeight > 0 ? Math.round(domEl.offsetHeight) : undefined;
        const cross = useCrossCanvasStore.getState();
        cross.pushCrossUndo(label);
        cross.updateCrossCard(cardId, {
          canvasWidth: width,
          canvasX: x,
          ...(measuredHeight !== undefined ? { canvasHeight: measuredHeight } : {}),
        });
      } else if (resolvedTabId) {
        const tabs = useTabsStore.getState();
        tabs.pushCanvasUndo(resolvedTabId, label);
        tabs.updatePinCanvas(resolvedTabId, cardId, { canvasWidth: width, canvasX: x });
      }
    },
    [activeCards, scope, resolvedTabId, t],
  );

  const handleCardRename = useCallback(
    (cardId: string, nextTitle: string) => {
      if (scope === 'cross') {
        useCrossCanvasStore.getState().updateCrossCard(cardId, { title: nextTitle });
      } else if (onRename) {
        onRename(cardId, nextTitle);
      } else if (resolvedTabId) {
        useTabsStore.getState().renamePinnedItem(resolvedTabId, cardId, nextTitle);
      }
    },
    [scope, onRename, resolvedTabId],
  );

  const handleUpdateNote = useCallback(
    (cardId: string, nextText: string) => {
      if (scope === 'cross') {
        useCrossCanvasStore.getState().updateCrossCard(cardId, { noteText: nextText });
      } else if (resolvedTabId) {
        useTabsStore.getState().updatePinCanvas(resolvedTabId, cardId, { noteText: nextText });
      }
      if (nextText.trim()) {
        markLearned();
      }
    },
    [scope, resolvedTabId, markLearned],
  );

  const handleAutoReclaimEmptyNote = useCallback(
    (cardId: string) => {
      setFreshNoteId((cur) => (cur === cardId ? null : cur));
      setSelectedCardIds((prev) => prev.filter((id) => id !== cardId));
      const pendingUndo = freshNoteUndoRef.current;
      if (pendingUndo?.cardId === cardId) {
        freshNoteUndoRef.current = null;
      }

      if (scope === 'cross') {
        const cross = useCrossCanvasStore.getState();
        const top = cross.undoStack.length > 0 ? cross.undoStack[cross.undoStack.length - 1] : null;
        if (
          pendingUndo &&
          pendingUndo.cardId === cardId &&
          pendingUndo.scope === 'cross' &&
          pendingUndo.snapshot &&
          top === pendingUndo.snapshot
        ) {
          cross.undoCrossAction();
        } else {
          cross.removeCrossCard(cardId);
        }
      } else if (resolvedTabId) {
        useTabsStore.getState().unpinItem(resolvedTabId, cardId);
        if (
          pendingUndo &&
          pendingUndo.cardId === cardId &&
          pendingUndo.scope === 'paper' &&
          pendingUndo.tabId === resolvedTabId &&
          pendingUndo.snapshot
        ) {
          useTabsStore.setState((state) => {
            const stack = state.canvasUndoStacks[resolvedTabId];
            if (!stack || stack.length === 0) return state;
            if (stack[stack.length - 1] !== pendingUndo.snapshot) return state;
            return {
              canvasUndoStacks: {
                ...state.canvasUndoStacks,
                [resolvedTabId]: stack.slice(0, -1),
              },
            };
          });
        }
      }
    },
    [scope, resolvedTabId],
  );

  const handleNoteBlur = useCallback((cardId: string) => {
    setFreshNoteId((cur) => (cur === cardId ? null : cur));
    if (freshNoteUndoRef.current?.cardId === cardId) {
      freshNoteUndoRef.current = null;
    }
  }, []);

  const handleJumpCard = useCallback(
    (card: CanvasCardItem) => {
      if (scope === 'cross') {
        const crossCard = card as CrossCanvasCard;
        const targetHash = crossCard.sourcePaperHash ?? card.paperHash ?? null;
        const targetTabId = crossCard.sourceTabId ?? null;
        const layout = useLayoutStore.getState();
        layout.setReturnToCompare(true);
        layout.setCanvasScope('paper');
        layout.setWorkspaceStage('split');
        pendingFitRef.current = { needed: true, card: null };

        if (onJumpCrossPaper && targetHash) {
          onJumpCrossPaper(targetHash, card.pageNumber, card.cropRect);
        } else {
          const tabs = useTabsStore.getState();
          const matchedTab =
            (targetTabId ? tabs.tabs.find((tab) => tab.id === targetTabId) : undefined) ??
            (targetHash ? tabs.tabs.find((tab) => tab.paperHash === targetHash) : undefined);
          if (matchedTab) {
            if (matchedTab.id !== tabs.activeTabId) {
              tabs.activateTab(matchedTab.id);
              tabs.setTabViewport(matchedTab.id, { currentPage: card.pageNumber });
            } else {
              onJump(card.pageNumber, card.cropRect);
            }
          } else {
            onJump(card.pageNumber, card.cropRect);
          }
        }

        const displayPaper =
          (crossCard.sourceFileName || card.paperTitle || '').replace(/\.pdf$/i, '') ||
          t('site.currentPaper');
        useOverlayStore.getState().showToast({
          key: 'canvas.jumpedPaper',
          params: { title: displayPaper, page: card.pageNumber },
        });
        return;
      }

      onJump(card.pageNumber, card.cropRect);
    },
    [scope, onJump, onJumpCrossPaper, t],
  );

  const handleExplainCard = useCallback(
    (item: CanvasCardItem) => {
      const tabsState = useTabsStore.getState();
      const targetTab =
        (resolvedTabId ? tabsState.tabs.find((tab) => tab.id === resolvedTabId) : undefined) ??
        tabsState.tabs.find((tab) => tab.id === tabsState.activeTabId);

      const displayTitle = pinTitle(item);
      const asset = assetsMap[item.id] ?? targetTab?.assetsMap[item.id];
      const captionText = asset?.caption || item.subtitle || item.textPreview || displayTitle;

      let contextLines: string[] | undefined;
      const cachedLines = targetTab?.pdfDoc ? getCachedPageLines(targetTab.pdfDoc) : undefined;
      if (cachedLines && targetTab) {
        const ctx = buildExplanationContext(
          {
            asset: {
              key: item.id,
              label: displayTitle,
              caption: captionText,
              pageNumber: item.pageNumber,
            },
            rect: item.cropRect,
          },
          cachedLines,
          targetTab.backlinksMap,
          targetTab.glossaryMap,
        );
        if (ctx.text) {
          contextLines = [ctx.text];
        }
      }

      const searchHaystack = `${displayTitle} ${captionText}`;
      const glossaryTerms = targetTab
        ? Object.values(targetTab.glossaryMap)
            .filter((entry) => entry.term && searchHaystack.includes(entry.term))
            .slice(0, 12)
        : undefined;

      const request: ExplainTargetRequest = {
        kind: item.kind === 'equation' ? 'equation' : 'asset',
        title: displayTitle,
        text: captionText,
        pageNumber: item.pageNumber,
        anchorRect: item.cropRect,
        assetKey: item.assetKey ?? item.id,
        paperHash: item.sourcePaperHash ?? item.paperHash ?? paperHash ?? targetTab?.paperHash ?? 'local',
        paperTitle:
          item.sourceFileName ||
          item.paperTitle ||
          paperTitle ||
          targetTab?.fileName.replace(/\.pdf$/i, '') ||
          '',
        contextLines,
        glossaryTerms: glossaryTerms?.length ? glossaryTerms : undefined,
      };
      useOverlayStore.getState().setExplainRequest(request);
    },
    [resolvedTabId, assetsMap, paperHash, paperTitle],
  );

  const handleOpenCardMenu = useCallback(
    (anchorEl: HTMLButtonElement, card: CanvasCardItem) => {
      const r = anchorEl.getBoundingClientRect();
      const top = Math.max(8, Math.min(window.innerHeight - 236, r.bottom + 6));
      const left = Math.max(8, Math.min(window.innerWidth - 224, r.right - 214));
      setCardMenu({ card, top, left });
    },
    [],
  );

  const handleStickCard = (card: CanvasCardItem) => {
    closeCardMenu();
    if (scope === 'cross') {
      useCrossCanvasStore.getState().updateCrossCard(card.id, { sticky: true });
    } else if (resolvedTabId) {
      useTabsStore.getState().updatePinCanvas(resolvedTabId, card.id, { sticky: true });
    }
    setSelectedCardIds((prev) => prev.filter((id) => id !== card.id));
    useOverlayStore.getState().showToast({ key: 'canvas.stickyEnabled' });
  };

  const handleUnstickCard = useCallback(
    (card: PinnedItem) => {
      if (scope === 'cross') {
        useCrossCanvasStore.getState().updateCrossCard(card.id, { sticky: false });
      } else if (resolvedTabId) {
        useTabsStore.getState().updatePinCanvas(resolvedTabId, card.id, { sticky: false });
      }
      pendingFitRef.current = { needed: true, card: { ...card, sticky: false } };
      requestAnimationFrame(() => {
        if (pendingFitRef.current.needed) {
          const focus = pendingFitRef.current.card;
          pendingFitRef.current = { needed: false, card: null };
          fitView(focus, true);
        }
      });
    },
    [scope, resolvedTabId, fitView],
  );

  const handleToggleCardCollapse = (card: CanvasCardItem) => {
    closeCardMenu();
    if (scope === 'cross') {
      useCrossCanvasStore.getState().updateCrossCard(card.id, {
        collapsed: !card.collapsed,
        canvasHeight: undefined,
      });
    } else {
      onToggleCollapse(card.id);
    }
  };

  const handleGhostPinAsset = useCallback(
    (asset: PaperAsset, dropPos?: { x: number; y: number }) => {
      onPinAsset(asset);
      if (dropPos && resolvedTabId) {
        useTabsStore.getState().updatePinCanvas(resolvedTabId, asset.key, {
          canvasX: Math.round(dropPos.x),
          canvasY: Math.round(dropPos.y),
        });
      }
      markLearned();
    },
    [resolvedTabId, onPinAsset, markLearned],
  );

  const handleGhostVisibilityChange = useCallback((shown: boolean) => {
    ghostVisibleRef.current = shown;
    setGhostFollowVisible(shown);
  }, []);

  const handleZoomStep = (factor: number) => {
    const vpEl = viewportRef.current;
    const prev = vpRef.current;
    const nextScale = clampInteractiveScale(prev.scale * factor, prev.scale);
    if (nextScale === prev.scale) return;

    let nextX = prev.x;
    let nextY = prev.y;
    if (vpEl) {
      const r = vpEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const cx = r.width / 2;
        const cy = r.height / 2;
        nextX = cx - ((cx - prev.x) / prev.scale) * nextScale;
        nextY = cy - ((cy - prev.y) / prev.scale) * nextScale;
      }
    }
    vpRef.current = { x: nextX, y: nextY, scale: nextScale };
    applyViewportDom(vpRef.current);
    commitViewportToStore(vpRef.current);
  };

  const handleToggleScope = () => {
    const nextScope: CanvasScope = scope === 'cross' ? 'paper' : 'cross';
    const layout = useLayoutStore.getState();
    layout.setReturnToCompare(false);
    layout.setCanvasScope(nextScope);
    pendingFitRef.current = { needed: true, card: null };
  };

  const handleReturnToCompare = () => {
    const layout = useLayoutStore.getState();
    layout.setReturnToCompare(false);
    layout.setCanvasScope('cross');
    layout.setWorkspaceStage('full');
    pendingFitRef.current = { needed: true, card: null };
  };

  const handleToggleFollowCamera = () => {
    const next = !followCamera;
    useLayoutStore.getState().setFollowCamera(next);
    useOverlayStore.getState().showToast({
      key: next ? 'canvas.followCameraOn' : 'canvas.followCameraOff',
    });
  };

  const handleOpenStickyLightbox = useCallback((item: PinnedItem) => {
    if (!item.imageUrl) return;
    useOverlayStore.getState().setLightboxItem({
      imageUrl: item.imageUrl,
      title: pinTitle(item),
      subtitle: item.subtitle,
      pageNumber: item.pageNumber,
      kind: item.kind,
    });
  }, []);

  const isEmpty = worldCards.length === 0 && stickyCards.length === 0 && activeGroups.length === 0;
  const showReturnToCompare = returnToCompare && scope === 'paper';
  const showOnboardingWhisper = !canvasHintsLearned && !showReturnToCompare;
  const showMultiSelectBar = selectedCardIds.length >= 2;
  const initScale = storeViewport.scale;
  const initInvScale = computeInvScale(initScale).toFixed(3);
  const initGridStep = (initScale < LOW_ZOOM_GRID_THRESHOLD ? 52 : 26) * initScale;

  return (
    <section
      ref={paneRef}
      aria-label={t('canvas.label')}
      data-infinite-canvas="true"
      data-canvas-scope={scope}
      data-has-ghost-follow={ghostFollowVisible ? 'true' : 'false'}
      className={clsx('refpin-canvas-pane', className)}
    >
      <style id="refpin-infinite-canvas-styles">{CANVAS_SCOPED_CSS}</style>

      {/* Multi-Asset Non-Blocking Ghost Follow Card */}
      <GhostFollowCard
        currentPage={currentPage}
        citations={citations}
        assetsMap={assetsMap}
        items={items}
        paperKey={resolvedTabId ?? paperHash ?? 'default'}
        visible={scope === 'paper' && !termSheetOpen}
        viewportRef={viewportRef}
        toWorld={toWorld}
        onPinAsset={handleGhostPinAsset}
        onVisibilityChange={handleGhostVisibilityChange}
      />

      {/* Top-Right Viewport-Sticky Dock */}
      <StickyCornerDock
        items={stickyCards}
        keepFigureColor={keepFigureColor}
        theme={theme}
        onJump={handleJumpCard}
        onUnstick={handleUnstickCard}
        onOpenLightbox={handleOpenStickyLightbox}
      />

      {/* Multi-select floating action micro-bar (Shift+Drag marquee >= 2 cards) */}
      {showMultiSelectBar && (
        <div
          data-marquee-bar="true"
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute left-1/2 top-4 z-20 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-[10px] border border-[color:var(--hairline-strong)] bg-[color:var(--surface-elevated)] px-2.5 py-1 text-[11.5px] text-paper-ink shadow-[var(--card-shadow)] backdrop-blur-md"
        >
          <span className="font-mono text-[10.5px] text-paper-muted">
            {selectedCardIds.length}
          </span>
          <span className="text-[color:var(--paper-faint)]">·</span>
          <button
            type="button"
            data-marquee-group="true"
            onClick={handleGroupSelection}
            className="rounded px-2 py-0.5 text-[color:var(--paper-ink-2)] transition hover:bg-[color:var(--hover-wash)] hover:text-paper-ink"
          >
            {t('canvas.groupCreate')}
          </button>
          {scope === 'paper' && (
            <button
              type="button"
              data-marquee-cross="true"
              onClick={() => {
                const picked = worldCards.filter((c) => selectedCardSet.has(c.id));
                sendCardsToCrossBoard(picked);
                setSelectedCardIds([]);
              }}
              className="rounded px-2 py-0.5 text-[color:var(--paper-ink-2)] transition hover:bg-[color:var(--hover-wash)] hover:text-paper-ink"
            >
              {t('canvas.sendToCross')}
            </button>
          )}
          <button
            type="button"
            data-marquee-delete="true"
            onClick={() => removeCardsById(selectedCardIds)}
            className="rounded px-2 py-0.5 text-paper-goldtext transition hover:bg-[color:var(--amber-soft)]"
          >
            {t('common.remove')}
          </button>
        </div>
      )}

      {/* Infinite Tabletop Viewport */}
      <div
        ref={viewportRef}
        data-canvas-viewport="true"
        data-vp-x={storeViewport.x}
        data-vp-y={storeViewport.y}
        data-vp-scale={initScale}
        className="canvas-viewport refpin-canvas-viewport"
        onPointerEnter={() => {
          pointerOverCanvasRef.current = true;
        }}
        onPointerLeave={() => {
          pointerOverCanvasRef.current = false;
        }}
        onPointerDownCapture={handleViewportPointerDownCapture}
        onPointerDown={handleViewportPointerDown}
        onDoubleClick={handleViewportDoubleClick}
      >
        <div
          ref={gridRef}
          data-canvas-grid="true"
          className="canvas-dot-grid refpin-canvas-grid"
          style={{
            backgroundSize: `${initGridStep}px ${initGridStep}px`,
            backgroundPosition: `${storeViewport.x}px ${storeViewport.y}px`,
          }}
        />

        {/* Quiet empty canvas prompt (pointer-events-none so double-click anywhere creates a note) */}
        {isEmpty && (
          <div
            data-canvas-empty="true"
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-8 text-center"
          >
            <p className="text-[12.5px] font-medium text-paper-ink">
              {scope === 'cross' ? t('canvas.crossEmptyTitle') : t('canvas.emptyTitle')}
            </p>
            <p className="mt-1.5 max-w-[340px] text-balance text-[11.5px] leading-relaxed text-paper-muted">
              {scope === 'cross' ? t('canvas.crossEmptyHint') : t('canvas.emptyHint')}
            </p>
            {scope === 'paper' && <span className="sr-only">{t('dock.empty')}</span>}
          </div>
        )}

        {/* Shift+Drag Marquee Selection Overlay */}
        <div ref={marqueeRef} data-marquee-rect="true" className="refpin-marquee-rect" />

        {/* Transformed World Layer */}
        <div
          ref={worldRef}
          data-canvas-world="true"
          className="refpin-canvas-world"
          style={
            {
              transform: `translate3d(${storeViewport.x}px, ${storeViewport.y}px, 0) scale(${initScale})`,
              '--inv-scale': initInvScale,
            } as React.CSSProperties
          }
        >
          {/* Tangent-Accurate Cubic Bézier Edges & Inline Editable Captions */}
          <CanvasEdgesLayer
            ref={edgesLayerRef}
            edges={activeEdges}
            cards={worldCards}
            cardsLayerRef={cardsLayerRef}
            selectedEdgeId={selectedEdgeId}
            getCardFallbackRect={getCardFallbackRect}
            onSelectEdge={(edgeId) => {
              setSelectedEdgeId(edgeId);
              if (edgeId) setSelectedCardIds([]);
            }}
            onUpdateEdgeLabel={handleUpdateEdgeLabel}
            onDeleteEdge={handleDeleteEdge}
          />

          {/* Group Frames */}
          <div data-groups-layer="true">
            {activeGroups.map((group) => {
              const isRenamingGroup = editingGroupId === group.id;
              return (
                <div
                  key={group.id}
                  data-group-id={group.id}
                  className="refpin-canvas-group"
                  style={{
                    left: group.x,
                    top: group.y,
                    width: group.width,
                    height: group.height,
                  }}
                >
                  <div
                    data-group-head={group.id}
                    onPointerDown={(e) => handleGroupPointerDown(e, group)}
                    className="refpin-cursor-move absolute inset-x-3.5 top-2.5 flex items-center justify-between gap-2 text-[11px] font-medium text-paper-muted"
                  >
                    {isRenamingGroup ? (
                      <input
                        type="text"
                        autoFocus
                        data-group-rename-input={group.id}
                        value={draftGroupTitle}
                        aria-label={t('pin.renameHint')}
                        onPointerDown={(e) => e.stopPropagation()}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setDraftGroupTitle(e.target.value)}
                        onBlur={() => commitGroupRename(group, draftGroupTitle)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitGroupRename(group, draftGroupTitle);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            groupRenameCancelledRef.current = true;
                            setEditingGroupId(null);
                          }
                        }}
                        className="min-w-0 max-w-[200px] rounded bg-[color:var(--hover-wash)] px-1.5 py-0.5 text-[11px] font-medium text-paper-ink outline-none"
                      />
                    ) : (
                      <span
                        data-group-title={group.id}
                        title={t('pin.renameHint')}
                        onDoubleClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          groupRenameCancelledRef.current = false;
                          groupRenameCommittedRef.current = false;
                          setDraftGroupTitle(group.title);
                          setEditingGroupId(group.id);
                        }}
                        className="refpin-cursor-move truncate rounded px-1 py-0.5 transition hover:text-paper-ink"
                      >
                        {group.title}
                      </span>
                    )}

                    <button
                      type="button"
                      data-group-ungroup={group.id}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleUngroup(group)}
                      className="refpin-group-ungroup shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-paper-muted hover:bg-[color:var(--hover-wash)] hover:text-paper-ink"
                    >
                      {t('canvas.groupUngroup')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* World Cards Layer */}
          <div ref={cardsLayerRef} data-cards-layer="true">
            {worldCards.map((card, idx) => {
              const box = getCardFallbackRect(card, idx);
              return (
                <CanvasCard
                  key={card.id}
                  item={card}
                  x={box.x}
                  y={box.y}
                  width={box.width}
                  zIndex={Math.max(MIN_CANVAS_CARD_Z, card.canvasZ ?? idx + MIN_CANVAS_CARD_Z)}
                  scope={scope}
                  theme={theme}
                  selected={selectedCardSet.has(card.id)}
                  keepFigureColor={keepFigureColor}
                  isFreshNote={freshNoteId === card.id}
                  getViewportScale={getViewportScale}
                  onCardPointerDown={handleCardPointerDown}
                  onPortPointerDown={handlePortPointerDown}
                  onLiveGeometry={handleCardLiveGeometry}
                  onResizeCommit={handleCardResizeCommit}
                  onRename={handleCardRename}
                  onUpdateNote={handleUpdateNote}
                  onAutoReclaimEmptyNote={handleAutoReclaimEmptyNote}
                  onNoteBlur={handleNoteBlur}
                  onJump={handleJumpCard}
                  onExplain={handleExplainCard}
                  onOpenCardMenu={handleOpenCardMenu}
                />
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom-Left: Return to Compare Board anchor after cross-paper jump */}
      {showReturnToCompare && (
        <button
          type="button"
          data-return-compare="true"
          onClick={handleReturnToCompare}
          className="refpin-return-compare-pill"
        >
          {t('canvas.returnToCompare')}
        </button>
      )}

      {/* Bottom-Left: Self-Dismissing Onboarding Whisper (auto-hides <= 640px via @container) */}
      {showOnboardingWhisper && (
        <div data-onboard-whisper="true" className="refpin-onboard-whisper">
          <span>{t('canvas.onboardWhisper')}</span>
          <button
            type="button"
            data-dismiss-whisper="true"
            onClick={markLearned}
            className="text-[color:var(--paper-ink-2)] underline hover:text-paper-ink"
          >
            {t('canvas.onboardDismiss')}
          </button>
        </div>
      )}

      {/* Bottom-Right Quiet Corner HUD */}
      <div data-canvas-hud="true" className="refpin-canvas-corner-hud">
        <button
          type="button"
          data-hud-scope="true"
          title={t('canvas.hudScopeHint')}
          onClick={handleToggleScope}
        >
          {scope === 'cross' ? t('canvas.hudBackPaper') : t('canvas.hudCross')}
        </button>
        {scope === 'paper' && (
          <>
            <span aria-hidden="true" className="refpin-hud-sep text-[color:var(--paper-faint)]">
              ·
            </span>
            <button
              type="button"
              data-hud-follow="true"
              aria-pressed={followCamera}
              aria-label={t('canvas.followCamera')}
              title={t('canvas.followCameraHint')}
              onClick={handleToggleFollowCamera}
            >
              <span className="refpin-hud-follow-full">{t('canvas.followCamera')}</span>
              <span className="refpin-hud-follow-compact" aria-hidden="true">
                <Compass className="h-3.5 w-3.5" />
              </span>
            </button>
          </>
        )}
        <span
          aria-hidden="true"
          data-hud-sep-keep="true"
          className="refpin-hud-sep-keep text-[color:var(--paper-faint)]"
        >
          ·
        </span>
        <button
          type="button"
          data-hud-zoom-out="true"
          aria-label={t('canvas.zoomOut')}
          onClick={() => handleZoomStep(1 / 1.12)}
        >
          −
        </button>
        <span
          ref={zoomTxtRef}
          data-hud-zoom-text="true"
          className="refpin-hud-zoom-text min-w-[34px] text-center font-mono"
        >
          {Math.round(initScale * 100)}%
        </span>
        <button
          type="button"
          data-hud-zoom-in="true"
          aria-label={t('canvas.zoomIn')}
          onClick={() => handleZoomStep(1.12)}
        >
          ＋
        </button>
        <button
          type="button"
          data-hud-fit="true"
          title={t('canvas.fitViewHint')}
          onClick={() => fitView(null, true)}
        >
          {t('canvas.fitView')}
        </button>
      </div>

      {/* Native Card Overflow Popover (positioned outside transformed world layer) */}
      <div
        ref={cardPopoverRef}
        {...({ popover: 'auto' } as Record<string, string>)}
        role="menu"
        data-card-popover="true"
        className="quiet-popover"
        style={{
          position: 'fixed',
          inset: 'auto',
          top: cardMenu?.top ?? 0,
          left: cardMenu?.left ?? 0,
          zIndex: 60,
          ...(HAS_NATIVE_POPOVER
            ? {}
            : { display: cardMenu ? 'block' : 'none' }),
        }}
      >
        {cardMenu && (
          <>
            <button
              type="button"
              role="menuitem"
              data-card-menu-sticky="true"
              onClick={() => handleStickCard(cardMenu.card)}
              className="refpin-card-popover-row"
            >
              <span>{t('canvas.stickyAction')}</span>
            </button>

            {scope === 'paper' && cardMenu.card.cropRect && (
              <div className="px-2.5 py-1.5">
                <div className="mb-1 text-[10.5px] text-paper-muted">
                  {t('canvas.cardCropExtend')}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    role="menuitem"
                    data-card-menu-crop-up="true"
                    onClick={() => {
                      const id = cardMenu.card.id;
                      closeCardMenu();
                      onExpandCrop(id, 'up');
                    }}
                    className="flex-1 rounded-md border border-[color:var(--hairline)] px-2 py-1 text-[11px] text-[color:var(--paper-ink-2)] transition hover:bg-[color:var(--hover-wash)] hover:text-paper-ink"
                  >
                    {t('crop.upArrow')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-card-menu-crop-down="true"
                    onClick={() => {
                      const id = cardMenu.card.id;
                      closeCardMenu();
                      onExpandCrop(id, 'down');
                    }}
                    className="flex-1 rounded-md border border-[color:var(--hairline)] px-2 py-1 text-[11px] text-[color:var(--paper-ink-2)] transition hover:bg-[color:var(--hover-wash)] hover:text-paper-ink"
                  >
                    {t('crop.downArrow')}
                  </button>
                  {cardMenu.card.originalCropRect && (() => {
                    const cropModified = isCropModified(
                      cardMenu.card.cropRect,
                      cardMenu.card.originalCropRect,
                    );
                    return (
                      <button
                        type="button"
                        role="menuitem"
                        data-card-menu-crop-reset="true"
                        data-crop-modified={cropModified ? 'true' : 'false'}
                        onClick={() => {
                          const id = cardMenu.card.id;
                          closeCardMenu();
                          onResetCrop(id);
                        }}
                        className={clsx(
                          'rounded-md border px-2 py-1 text-[11px] transition',
                          cropModified
                            ? 'border-[color:var(--amber-line)] bg-[color:var(--amber-soft)] text-paper-goldtext'
                            : 'border-[color:var(--hairline)] text-paper-muted hover:bg-[color:var(--hover-wash)] hover:text-paper-ink',
                        )}
                      >
                        {t('crop.reset')}
                      </button>
                    );
                  })()}
                </div>
              </div>
            )}

            {scope === 'paper' && (
              <button
                type="button"
                role="menuitem"
                data-card-menu-cross="true"
                onClick={() => {
                  const targetCard = cardMenu.card;
                  closeCardMenu();
                  sendCardsToCrossBoard([targetCard]);
                }}
                className="refpin-card-popover-row"
              >
                <span>{t('canvas.sendToCross')}</span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              data-card-menu-collapse="true"
              onClick={() => handleToggleCardCollapse(cardMenu.card)}
              className="refpin-card-popover-row"
            >
              <span>
                {cardMenu.card.collapsed ? t('common.expand') : t('common.collapse')}
              </span>
            </button>

            <hr className="my-1 h-px border-0 bg-[color:var(--hairline-strong)]" />

            <button
              type="button"
              role="menuitem"
              data-card-menu-remove="true"
              onClick={() => {
                const id = cardMenu.card.id;
                closeCardMenu();
                removeCardsById([id]);
              }}
              className="refpin-card-popover-row !text-paper-goldtext"
            >
              <span>{t('canvas.cardRemove')}</span>
            </button>
          </>
        )}
      </div>
    </section>
  );
}
