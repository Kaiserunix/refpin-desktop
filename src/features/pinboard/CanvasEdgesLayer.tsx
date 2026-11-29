import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import clsx from 'clsx';
import { useI18n } from '../../i18n';
import type { CanvasEdge, CanvasPortSide, PinnedItem } from '../../types/paper';

export const EDGE_SVG_OFFSET = 2000;
export const EDGE_SVG_SIZE = 6000;
export const FALLBACK_CARD_HEIGHT = 140;
export const FALLBACK_CARD_WIDTH = 256;

export interface PortPoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

export interface CardBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function oppositePort(side: CanvasPortSide): CanvasPortSide {
  switch (side) {
    case 'r':
      return 'l';
    case 'l':
      return 'r';
    case 't':
      return 'b';
    case 'b':
      return 't';
  }
}

export function computePortPoint(box: CardBox, side: CanvasPortSide): PortPoint {
  switch (side) {
    case 'l':
      return { x: box.x, y: box.y + box.height / 2, nx: -1, ny: 0 };
    case 'r':
      return { x: box.x + box.width, y: box.y + box.height / 2, nx: 1, ny: 0 };
    case 't':
      return { x: box.x + box.width / 2, y: box.y, nx: 0, ny: -1 };
    case 'b':
      return { x: box.x + box.width / 2, y: box.y + box.height, nx: 0, ny: 1 };
  }
}

export interface EdgeGeometry {
  d: string;
  midX: number;
  midY: number;
}

export function computeEdgeGeometry(a: PortPoint, z: PortPoint): EdgeGeometry {
  const dist = Math.max(44, Math.hypot(z.x - a.x, z.y - a.y) * 0.4);
  const c1x = a.x + a.nx * dist;
  const c1y = a.y + a.ny * dist;
  const c2x = z.x + z.nx * dist;
  const c2y = z.y + z.ny * dist;

  const ox = EDGE_SVG_OFFSET;
  const oy = EDGE_SVG_OFFSET;
  const d = `M ${a.x + ox} ${a.y + oy} C ${c1x + ox} ${c1y + oy}, ${c2x + ox} ${c2y + oy}, ${z.x + ox} ${z.y + oy}`;

  // Cubic Bézier midpoint B(0.5) stays cleanly anchored on the curve for all port combinations
  const midX = 0.125 * a.x + 0.375 * c1x + 0.375 * c2x + 0.125 * z.x;
  const midY = 0.125 * a.y + 0.375 * c1y + 0.375 * c2y + 0.125 * z.y;

  return { d, midX, midY };
}

export function computeDraftBezierPath(from: PortPoint, to: { x: number; y: number }): string {
  const dist = Math.max(40, Math.hypot(to.x - from.x, to.y - from.y) * 0.4);
  const c1x = from.x + from.nx * dist;
  const c1y = from.y + from.ny * dist;
  const ox = EDGE_SVG_OFFSET;
  const oy = EDGE_SVG_OFFSET;
  return `M ${from.x + ox} ${from.y + oy} C ${c1x + ox} ${c1y + oy}, ${to.x + ox} ${to.y + oy}, ${to.x + ox} ${to.y + oy}`;
}

export interface CanvasEdgesLayerHandle {
  /** Directly mutates SVG path `d` and caption left/top during 60fps pointermove (zero React re-render). */
  syncEdges: (overrides?: ReadonlyMap<string, Partial<CardBox>>) => void;
  /** Directly mutates draft connection SVG path during port drag (zero React re-render). */
  setDraftEdge: (from: PortPoint | null, to: { x: number; y: number } | null) => void;
}

export interface CanvasEdgesLayerProps {
  edges: CanvasEdge[];
  cards: PinnedItem[];
  cardsLayerRef: React.RefObject<HTMLDivElement | null>;
  selectedEdgeId: string | null;
  getCardFallbackRect: (card: PinnedItem, index: number) => CardBox;
  onSelectEdge: (edgeId: string | null) => void;
  onUpdateEdgeLabel: (edgeId: string, label: string) => void;
  onDeleteEdge: (edgeId: string) => void;
}

export const CanvasEdgesLayer = forwardRef<CanvasEdgesLayerHandle, CanvasEdgesLayerProps>(
  function CanvasEdgesLayer(
    {
      edges,
      cards,
      cardsLayerRef,
      selectedEdgeId,
      getCardFallbackRect,
      onSelectEdge,
      onUpdateEdgeLabel,
      onDeleteEdge,
    },
    ref,
  ) {
    const { t } = useI18n();
    const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
    const [draftLabel, setDraftLabel] = useState('');

    const pathRefs = useRef(new Map<string, SVGPathElement>());
    const hitPathRefs = useRef(new Map<string, SVGPathElement>());
    const captionRefs = useRef(new Map<string, HTMLElement>());
    const draftPathRef = useRef<SVGPathElement | null>(null);

    const editCancelledRef = useRef(false);
    const editCommittedRef = useRef(false);

    // Clear editing state if the edge disappears
    useEffect(() => {
      if (editingEdgeId && !edges.some((e) => e.id === editingEdgeId)) {
        setEditingEdgeId(null);
      }
    }, [edges, editingEdgeId]);

    const measureCardBox = useCallback(
      (
        cardId: string,
        overrides?: ReadonlyMap<string, Partial<CardBox>>,
      ): CardBox | null => {
        const idx = cards.findIndex((c) => c.id === cardId);
        if (idx < 0) return null;
        const card = cards[idx];
        if (card.sticky) return null;

        const base = getCardFallbackRect(card, idx);
        const safeId =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(cardId)
            : cardId.replace(/"/g, '\\"');
        const domEl = cardsLayerRef.current?.querySelector<HTMLElement>(
          `[data-card-id="${safeId}"]`,
        );
        const measuredHeight =
          domEl && domEl.offsetHeight > 0 ? domEl.offsetHeight : base.height;
        const measuredWidth =
          domEl && domEl.offsetWidth > 0 ? domEl.offsetWidth : base.width;

        const override = overrides?.get(cardId);
        return {
          x: override?.x ?? base.x,
          y: override?.y ?? base.y,
          width: override?.width ?? measuredWidth,
          height: override?.height ?? measuredHeight,
        };
      },
      [cards, cardsLayerRef, getCardFallbackRect],
    );

    const syncEdgesDom = useCallback(
      (overrides?: ReadonlyMap<string, Partial<CardBox>>) => {
        for (const edge of edges) {
          const fromBox = measureCardBox(edge.fromId, overrides);
          const toBox = measureCardBox(edge.toId, overrides);
          const pathEl = pathRefs.current.get(edge.id);
          const hitEl = hitPathRefs.current.get(edge.id);
          const capEl = captionRefs.current.get(edge.id);

          if (!fromBox || !toBox) {
            if (pathEl) pathEl.style.display = 'none';
            if (hitEl) hitEl.style.display = 'none';
            if (capEl) capEl.style.display = 'none';
            continue;
          }

          const a = computePortPoint(fromBox, edge.fromPort || 'r');
          const z = computePortPoint(toBox, edge.toPort || 'l');
          const geom = computeEdgeGeometry(a, z);

          if (pathEl) {
            pathEl.style.display = '';
            pathEl.setAttribute('d', geom.d);
          }
          if (hitEl) {
            hitEl.style.display = '';
            hitEl.setAttribute('d', geom.d);
          }
          if (capEl) {
            capEl.style.display = '';
            capEl.style.left = `${geom.midX}px`;
            capEl.style.top = `${geom.midY}px`;
          }
        }
      },
      [edges, measureCardBox],
    );

    useImperativeHandle(
      ref,
      () => ({
        syncEdges: syncEdgesDom,
        setDraftEdge: (from, to) => {
          const el = draftPathRef.current;
          if (!el) return;
          if (!from || !to) {
            el.setAttribute('d', '');
            el.style.display = 'none';
            return;
          }
          el.style.display = '';
          el.setAttribute('d', computeDraftBezierPath(from, to));
        },
      }),
      [syncEdgesDom],
    );

    // Re-sync measured card heights after cards or edges change
    useEffect(() => {
      syncEdgesDom();
    }, [syncEdgesDom, cards, edges]);

    const startEditing = (edge: CanvasEdge) => {
      editCancelledRef.current = false;
      editCommittedRef.current = false;
      onSelectEdge(edge.id);
      setDraftLabel(edge.label ?? '');
      setEditingEdgeId(edge.id);
    };

    const commitEdit = (edgeId: string, rawValue: string) => {
      if (editCancelledRef.current || editCommittedRef.current) return;
      editCommittedRef.current = true;
      const trimmed = rawValue.trim();
      setEditingEdgeId(null);
      onSelectEdge(null);
      if (!trimmed) {
        onDeleteEdge(edgeId);
      } else {
        onUpdateEdgeLabel(edgeId, trimmed);
      }
    };

    const computedEdges = edges
      .map((edge) => {
        const fromBox = measureCardBox(edge.fromId);
        const toBox = measureCardBox(edge.toId);
        if (!fromBox || !toBox) return null;
        const a = computePortPoint(fromBox, edge.fromPort || 'r');
        const z = computePortPoint(toBox, edge.toPort || 'l');
        return { edge, geom: computeEdgeGeometry(a, z) };
      })
      .filter((entry): entry is { edge: CanvasEdge; geom: EdgeGeometry } => entry !== null);

    return (
      <>
        <svg
          className="refpin-edges-svg"
          data-edges-svg="true"
          style={{
            position: 'absolute',
            left: -EDGE_SVG_OFFSET,
            top: -EDGE_SVG_OFFSET,
            width: EDGE_SVG_SIZE,
            height: EDGE_SVG_SIZE,
            overflow: 'visible',
            pointerEvents: 'none',
            zIndex: 2,
          }}
          aria-hidden="true"
        >
          {computedEdges.map(({ edge, geom }) => {
            const isSelected = selectedEdgeId === edge.id;
            return (
              <g key={edge.id}>
                <path
                  ref={(node) => {
                    if (node) hitPathRefs.current.set(edge.id, node);
                    else hitPathRefs.current.delete(edge.id);
                  }}
                  d={geom.d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectEdge(edge.id);
                  }}
                />
                <path
                  ref={(node) => {
                    if (node) pathRefs.current.set(edge.id, node);
                    else pathRefs.current.delete(edge.id);
                  }}
                  data-edge-path={edge.id}
                  data-selected={isSelected ? 'true' : 'false'}
                  data-cross={edge.cross ? 'true' : 'false'}
                  className={clsx(
                    'refpin-edge-path',
                    edge.cross && 'cross',
                    isSelected && 'selected',
                  )}
                  d={geom.d}
                />
              </g>
            );
          })}
          <path
            ref={draftPathRef}
            data-edge-draft="true"
            className="refpin-edge-path draft"
            d=""
            style={{ display: 'none' }}
          />
        </svg>

        <div data-edge-captions="true">
          {computedEdges.map(({ edge, geom }) => {
            const isEditing = editingEdgeId === edge.id;
            if (isEditing) {
              return (
                <input
                  key={edge.id}
                  ref={(node) => {
                    if (node) captionRefs.current.set(edge.id, node);
                    else captionRefs.current.delete(edge.id);
                  }}
                  type="text"
                  autoFocus
                  data-edge-input={edge.id}
                  className="refpin-edge-inline-input"
                  style={{ left: geom.midX, top: geom.midY }}
                  value={draftLabel}
                  placeholder={t('canvas.edgePlaceholder')}
                  aria-label={t('canvas.edgeEditHint')}
                  onPointerDown={(e) => e.stopPropagation()}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setDraftLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitEdit(edge.id, draftLabel);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      editCancelledRef.current = true;
                      setEditingEdgeId(null);
                      onSelectEdge(null);
                    }
                  }}
                  onBlur={() => commitEdit(edge.id, draftLabel)}
                />
              );
            }

            return (
              <button
                key={edge.id}
                ref={(node) => {
                  if (node) captionRefs.current.set(edge.id, node);
                  else captionRefs.current.delete(edge.id);
                }}
                type="button"
                data-edge-caption={edge.id}
                className={clsx(
                  'refpin-edge-caption',
                  selectedEdgeId === edge.id && 'selected',
                )}
                style={{ left: geom.midX, top: geom.midY }}
                title={t('canvas.edgeEditHint')}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  startEditing(edge);
                }}
              >
                {edge.label || '·'}
              </button>
            );
          })}
        </div>
      </>
    );
  },
);
