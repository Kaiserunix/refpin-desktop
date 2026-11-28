import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CornerDownRight, Pin, X } from 'lucide-react';
import clsx from 'clsx';
import { findAssetForCitation, glossaryPinId } from '../../engine/backlinks';
import { useI18n } from '../../i18n';
import type {
  GlossaryEntry,
  InlineCitation,
  NormalizedRect,
  PaperAsset,
  ReaderMention,
  ReferenceEntry,
} from '../../types/paper';

export interface PeekTrigger {
  mention: ReaderMention;
  anchorEl: HTMLElement;
  locked?: boolean;
}

interface CitationPeekCardProps {
  trigger: PeekTrigger | null;
  assetsMap: Record<string, PaperAsset>;
  referencesMap: Record<string, ReferenceEntry>;
  glossaryMap: Record<string, GlossaryEntry>;
  pinnedIds: string[];
  onPinAsset: (asset: PaperAsset) => void;
  onPinReference: (ref: ReferenceEntry) => void;
  onPinGlossary: (entry: GlossaryEntry) => void;
  onJump: (pageNumber: number, rect?: NormalizedRect, sourceRect?: NormalizedRect, sourcePage?: number) => void;
  onDismiss: () => void;
}

const SHOW_DELAY = 110;
const HIDE_DELAY = 240;

export function CitationPeekCard({
  trigger,
  assetsMap,
  referencesMap,
  glossaryMap,
  pinnedIds,
  onPinAsset,
  onPinReference,
  onPinGlossary,
  onJump,
  onDismiss,
}: CitationPeekCardProps) {
  const { t } = useI18n();
  const [active, setActive] = useState<PeekTrigger | null>(null);
  const [refIdx, setRefIdx] = useState(0);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const cardRef = useRef<HTMLDivElement>(null);
  const hoveringCard = useRef(false);
  const enterTimer = useRef<number>();
  const leaveTimer = useRef<number>();
  const activeRef = useRef<PeekTrigger | null>(null);
  activeRef.current = active;

  useEffect(() => {
    const onOutside = (e: PointerEvent) => {
      if (e.target instanceof Node && cardRef.current?.contains(e.target)) return;
      window.clearTimeout(enterTimer.current);
      window.clearTimeout(leaveTimer.current);
      hoveringCard.current = false;
      if (activeRef.current) onDismiss();
      setActive(null);
    };
    document.addEventListener('pointerdown', onOutside, true);
    return () => {
      document.removeEventListener('pointerdown', onOutside, true);
      window.clearTimeout(enterTimer.current);
      window.clearTimeout(leaveTimer.current);
    };
  }, [onDismiss]);

  useEffect(() => {
    window.clearTimeout(enterTimer.current);
    window.clearTimeout(leaveTimer.current);
    if (!trigger) {
      if (activeRef.current?.locked) setActive(null);
      else if (!hoveringCard.current) {
        leaveTimer.current = window.setTimeout(() => setActive(null), HIDE_DELAY);
      }
      return;
    }
    const show = () => {
      const same = activeRef.current?.mention.id === trigger.mention.id;
      setActive(trigger);
      if (!same) setRefIdx(0);
    };
    if (trigger.locked) {
      show();
      return;
    }
    enterTimer.current = window.setTimeout(show, SHOW_DELAY);
    return () => window.clearTimeout(enterTimer.current);
  }, [trigger]);

  const mention = active?.mention;
  const citation = mention && 'kind' in mention ? (mention as InlineCitation) : null;
  const definition = mention && 'term' in mention ? glossaryMap[mention.term] : undefined;

  const asset = useMemo(
    () => (citation ? findAssetForCitation(citation, assetsMap) : undefined),
    [citation, assetsMap],
  );
  const references = useMemo(() => {
    if (!citation || citation.kind !== 'reference') return [];
    return citation.targetKeys
      .map((k) => referencesMap[k])
      .filter((item): item is ReferenceEntry => Boolean(item));
  }, [citation, referencesMap]);
  const activeRefItem = references[Math.min(refIdx, Math.max(0, references.length - 1))];

  const recalc = useCallback(() => {
    if (!active || !cardRef.current) return;
    const rect = active.anchorEl.getBoundingClientRect();
    const h = cardRef.current.offsetHeight || 260;
    const w = cardRef.current.offsetWidth || 344;
    const below = rect.bottom + 10 + h < window.innerHeight - 12;
    const top = below ? rect.bottom + 10 : Math.max(12, rect.top - h - 10);
    const left = Math.min(Math.max(12, rect.left - 16), Math.max(12, window.innerWidth - w - 12));
    setPos({ left, top });
  }, [active]);

  useEffect(() => {
    recalc();
    if (!cardRef.current) return;
    const obs = new ResizeObserver(recalc);
    obs.observe(cardRef.current);
    return () => obs.disconnect();
  }, [recalc, asset, activeRefItem, definition]);

  if (!active || !mention || (!citation && !definition)) return null;

  const closeNow = () => {
    hoveringCard.current = false;
    setActive(null);
    onDismiss();
  };

  return createPortal(
    <div
      ref={cardRef}
      onMouseEnter={() => {
        hoveringCard.current = true;
        window.clearTimeout(leaveTimer.current);
      }}
      onMouseLeave={() => {
        hoveringCard.current = false;
        if (!active.locked) {
          leaveTimer.current = window.setTimeout(() => setActive(null), HIDE_DELAY);
        }
      }}
      style={{ left: pos.left, top: pos.top, width: 350 }}
      className="animate-fade-in-up fixed z-50 max-h-[calc(100vh-24px)] max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-paper-border bg-paper-card shadow-float"
    >
      {definition && (
        <div className="p-3">
          <div className="mb-2 flex items-center gap-2">
            <span className="rounded border border-paper-goldborder bg-paper-goldbg px-1.5 py-0.5 font-mono text-xs font-semibold text-paper-goldtext">
              {definition.term}
            </span>
            <span className="ml-auto font-mono text-[11px] text-paper-muted">
              P.{definition.definedPage}
            </span>
            <button type="button" onClick={closeNow} className="p-0.5 text-paper-muted hover:text-paper-ink">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="text-xs font-semibold text-paper-ink">{definition.expansion}</p>
          <p className="mt-1.5 text-xs leading-relaxed text-paper-muted">
            {definition.contextSentence}
          </p>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => onPinGlossary(definition)}
              className="inline-flex items-center gap-1 rounded-lg bg-paper-gold px-2.5 py-1.5 text-xs font-medium text-paper-card"
            >
              {pinnedIds.includes(glossaryPinId(definition.term)) ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Pin className="h-3.5 w-3.5" />
              )}
              {pinnedIds.includes(glossaryPinId(definition.term)) ? t('pin.pinned') : '钉入钉板'}
            </button>
            <button
              type="button"
              onClick={() => {
                closeNow();
                onJump(definition.definedPage, definition.definedRect, mention.rect, mention.pageNumber);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-paper-border px-2.5 py-1.5 text-xs text-paper-ink hover:bg-paper-bg"
            >
              <CornerDownRight className="h-3.5 w-3.5" />
              跳转定义处
            </button>
          </div>
        </div>
      )}

      {citation && (
        <>
          <div className="flex items-center gap-2 border-b border-paper-border bg-paper-bg/60 px-3 py-2">
            <span className="rounded bg-paper-goldbg px-1.5 py-0.5 text-[11px] font-semibold uppercase text-paper-goldtext">
              {t(`kind.${citation.kind}`)}
            </span>
            <span className="font-mono text-[11px] text-paper-muted">
              P.{asset?.pageNumber ?? activeRefItem?.pageNumber ?? citation.nativeDest?.pageNumber ?? citation.pageNumber}
            </span>
            <span className="truncate text-xs text-paper-muted">{citation.rawText}</span>
            <button
              type="button"
              onClick={closeNow}
              className="ml-auto rounded p-0.5 text-paper-muted hover:text-paper-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="p-3">
            {citation.kind === 'reference' ? (
              <>
                {references.length > 1 && (
                  <div className="mb-2 flex flex-wrap gap-1">
                    {references.map((r, i) => (
                      <button
                        key={r.key}
                        type="button"
                        onClick={() => setRefIdx(i)}
                        className={clsx(
                          'rounded px-2 py-0.5 font-mono text-[11px]',
                          i === refIdx
                            ? 'bg-paper-ink text-paper-card'
                            : 'bg-paper-bg text-paper-muted',
                        )}
                      >
                        [{r.index}]
                      </button>
                    ))}
                  </div>
                )}
                {activeRefItem ? (
                  <>
                    <p className="text-xs font-semibold leading-snug text-paper-ink">
                      {activeRefItem.title || `[${activeRefItem.index}]`}
                    </p>
                    <p className="mt-1.5 line-clamp-4 text-xs leading-relaxed text-paper-muted">
                      {activeRefItem.rawText}
                    </p>
                    <div className="mt-3 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onPinReference(activeRefItem)}
                        className="inline-flex items-center gap-1 rounded-lg bg-paper-gold px-2.5 py-1.5 text-xs font-medium text-paper-card"
                      >
                        <Pin className="h-3.5 w-3.5" />
                        {pinnedIds.includes(activeRefItem.key) ? t('pin.pinned') : '钉入钉板'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeNow();
                          onJump(activeRefItem.pageNumber, undefined, citation.rect, citation.pageNumber);
                        }}
                        className="ml-auto rounded-lg border border-paper-border px-2.5 py-1.5 text-xs text-paper-ink hover:bg-paper-bg"
                      >
                        跳到参考文献
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-paper-muted">未解析到该文献详情。</p>
                )}
              </>
            ) : (
              <>
                {asset?.imageUrl ? (
                  <div className="overflow-hidden rounded-lg border border-paper-border bg-paper-bg p-1">
                    <img
                      src={asset.imageUrl}
                      alt={asset.label}
                      onLoad={recalc}
                      className="pdf-image mx-auto max-h-[280px] w-full object-contain"
                    />
                  </div>
                ) : (
                  <p className="rounded-lg bg-paper-bg p-2.5 text-xs text-paper-muted">
                    {citation.nativeDest
                      ? `指向第 ${citation.nativeDest.pageNumber} 页`
                      : '暂未匹配到图表裁切'}
                  </p>
                )}
                {asset?.caption && (
                  <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-paper-muted">
                    {asset.caption}
                  </p>
                )}
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!asset}
                    onClick={() => asset && onPinAsset(asset)}
                    className="inline-flex items-center gap-1 rounded-lg bg-paper-gold px-2.5 py-1.5 text-xs font-medium text-paper-card disabled:opacity-40"
                  >
                    <Pin className="h-3.5 w-3.5" />
                    {asset && pinnedIds.includes(asset.key) ? t('pin.pinned') : '钉入钉板'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeNow();
                      onJump(
                        asset?.pageNumber ?? citation.nativeDest?.pageNumber ?? citation.pageNumber,
                        asset?.cropRect,
                        citation.rect,
                        citation.pageNumber,
                      );
                    }}
                    className="ml-auto rounded-lg border border-paper-border px-2.5 py-1.5 text-xs text-paper-ink hover:bg-paper-bg"
                  >
                    跳转原文
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
