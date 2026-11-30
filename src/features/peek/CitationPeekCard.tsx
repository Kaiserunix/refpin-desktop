import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Copy,
  CornerDownRight,
  ExternalLink,
  Globe,
  Loader2,
  Maximize2,
  Pin,
  Sparkles,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import type { ExplainTargetRequest } from '../../domain/desktop';
import { findAssetForCitation, glossaryPinId } from '../../engine/backlinks';
import { getCachedPageLines } from '../../engine/pageLinesCache';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { buildGoogleScholarUrl } from '../../services/academicSearchUtils';
import { buildExplanationContext } from '../../services/explanationContext';
import { openRemotePaperInput } from '../../services/paperSession';
import {
  buildFallbackBibtex,
  lookupScholarMetadata,
  type ScholarMetadata,
} from '../../services/scholarLookup';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import type {
  GlossaryEntry,
  InlineCitation,
  NormalizedRect,
  PaperAsset,
  ReaderMention,
  ReferenceEntry,
} from '../../types/paper';

import { CitationGraph } from './CitationGraph';
export interface PeekTrigger {
  mention: ReaderMention;
  anchorEl: HTMLElement;
  locked?: boolean;
}

export interface CitationPeekCardProps {
  trigger: PeekTrigger | null;
  assetsMap: Record<string, PaperAsset>;
  referencesMap: Record<string, ReferenceEntry>;
  glossaryMap: Record<string, GlossaryEntry>;
  pinnedIds: string[];
  onPinAsset: (asset: PaperAsset) => void;
  onPinReference: (ref: ReferenceEntry) => void;
  onPinGlossary: (entry: GlossaryEntry) => void;
  onJump: (
    pageNumber: number,
    rect?: NormalizedRect,
    sourceRect?: NormalizedRect,
    sourcePage?: number,
  ) => void;
  onDismiss: () => void;
  tabId?: string;
  paperHash?: string | null;
  paperTitle?: string;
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
  tabId,
  paperHash,
  paperTitle,
}: CitationPeekCardProps) {
  const { t } = useI18n();
  const theme = usePreferencesStore((s) => s.theme);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const scholarLookupEnabled = usePreferencesStore((s) => s.scholarLookupEnabled);
  const setScholarLookupEnabled = usePreferencesStore((s) => s.setScholarLookupEnabled);

  const [active, setActive] = useState<PeekTrigger | null>(null);
  const [refIdx, setRefIdx] = useState(0);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const [scholarMeta, setScholarMeta] = useState<ScholarMetadata | null>(null);
  const [scholarStatus, setScholarStatus] = useState<'idle' | 'loading' | 'loaded' | 'unavailable'>(
    'idle',
  );
  const [abstractOpen, setAbstractOpen] = useState(false);
  const [copiedBibtex, setCopiedBibtex] = useState(false);

  const cardRef = useRef<HTMLDivElement>(null);
  const hoveringCard = useRef(false);
  const enterTimer = useRef<number>();
  const leaveTimer = useRef<number>();
  const copyTimer = useRef<number>();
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
      window.clearTimeout(copyTimer.current);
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

  // Live Scholar metadata enrichment when scholarLookupEnabled is true (or cached)
  useEffect(() => {
    setAbstractOpen(false);
    setCopiedBibtex(false);
    if (!activeRefItem) {
      setScholarMeta(null);
      setScholarStatus('idle');
      return;
    }

    const controller = new AbortController();
    setScholarMeta(null);
    setScholarStatus('loading');

    void lookupScholarMetadata(activeRefItem, controller.signal, scholarLookupEnabled).then(
      (result) => {
        if (controller.signal.aborted) return;
        if (result) {
          setScholarMeta(result);
          setScholarStatus('loaded');
        } else {
          setScholarMeta(null);
          setScholarStatus(scholarLookupEnabled ? 'unavailable' : 'idle');
        }
      },
    );

    return () => {
      controller.abort();
    };
  }, [activeRefItem, scholarLookupEnabled]);

  const recalc = useCallback(() => {
    if (!active || !cardRef.current) return;
    const rect = active.anchorEl.getBoundingClientRect();
    const h = cardRef.current.offsetHeight || 260;
    const w = cardRef.current.offsetWidth || 396;
    const below = rect.bottom + 10 + h < window.innerHeight - 12;
    const top = below ? rect.bottom + 10 : Math.max(12, rect.top - h - 10);
    const left = Math.min(Math.max(12, rect.left - 16), Math.max(12, window.innerWidth - w - 12));
    setPos({ left, top });
  }, [active]);

  useEffect(() => {
    recalc();
    if (!cardRef.current || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(recalc);
    obs.observe(cardRef.current);
    return () => obs.disconnect();
  }, [recalc, asset, activeRefItem, definition, scholarMeta, scholarStatus, abstractOpen]);

  if (!active || !mention || (!citation && !definition)) return null;

  const closeNow = () => {
    hoveringCard.current = false;
    setActive(null);
    onDismiss();
  };

  const handleEnlargeAsset = (targetAsset: PaperAsset) => {
    if (!targetAsset.imageUrl) return;
    useOverlayStore.getState().setLightboxItem({
      imageUrl: targetAsset.imageUrl,
      title: targetAsset.label,
      subtitle: targetAsset.caption,
      pageNumber: targetAsset.pageNumber,
      kind: targetAsset.kind,
    });
    closeNow();
  };

  const handleExplainAsset = (targetAsset: PaperAsset) => {
    const tabsState = useTabsStore.getState();
    const activeTab =
      (tabId ? tabsState.tabs.find((tab) => tab.id === tabId) : undefined) ??
      tabsState.tabs.find((tab) => tab.id === tabsState.activeTabId);

    const captionText = targetAsset.caption || targetAsset.label;
    let contextLines: string[] | undefined;
    const cachedLines = activeTab?.pdfDoc ? getCachedPageLines(activeTab.pdfDoc) : undefined;
    if (cachedLines && activeTab) {
      const ctx = buildExplanationContext(
        {
          asset: {
            key: targetAsset.key,
            label: targetAsset.label,
            caption: captionText,
            pageNumber: targetAsset.pageNumber,
          },
          rect: targetAsset.cropRect,
        },
        cachedLines,
        activeTab.backlinksMap,
        activeTab.glossaryMap,
      );
      if (ctx.text) {
        contextLines = [ctx.text];
      }
    }

    const haystack = `${targetAsset.label} ${captionText}`;
    const matchedGlossary = Object.values(glossaryMap)
      .filter((entry) => entry.term && haystack.includes(entry.term))
      .slice(0, 12);

    const request: ExplainTargetRequest = {
      kind: targetAsset.kind === 'equation' ? 'equation' : 'asset',
      title: targetAsset.label,
      text: captionText,
      pageNumber: targetAsset.pageNumber,
      anchorRect: targetAsset.cropRect,
      assetKey: targetAsset.key,
      paperHash: paperHash ?? activeTab?.paperHash ?? 'local',
      paperTitle: paperTitle ?? activeTab?.fileName.replace(/\.pdf$/i, '') ?? '',
      contextLines,
      glossaryTerms: matchedGlossary.length ? matchedGlossary : undefined,
    };
    useOverlayStore.getState().setExplainRequest(request);
    closeNow();
  };

  const handleCopyBibtex = async (ref: ReferenceEntry) => {
    const bibtex = scholarMeta?.bibtex || buildFallbackBibtex(ref);
    try {
      await navigator.clipboard.writeText(bibtex);
      setCopiedBibtex(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedBibtex(false), 1800);
      useOverlayStore.getState().showToast({ key: 'reference.bibtexCopied' });
    } catch {
      useOverlayStore.getState().showToast({ key: 'copy.failed' });
    }
  };

  const displayPage =
    asset?.pageNumber ?? activeRefItem?.pageNumber ?? citation?.nativeDest?.pageNumber ?? citation?.pageNumber ?? 0;
  const useFigureMatte = Boolean(keepFigureColor && asset?.kind === 'figure');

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
      style={{ left: pos.left, top: pos.top, width: 396 }}
      className="animate-fade-in-up fixed z-50 max-h-[calc(100vh-24px)] max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-[color:var(--hairline-strong)] bg-[var(--surface-elevated)] shadow-[var(--card-shadow-hover)] backdrop-blur-[18px]"
    >
      {definition && (
        <div className="p-3.5">
          <div className="mb-2 flex items-center gap-2">
            <span className="rounded-md bg-[var(--amber-soft)] px-1.5 py-0.5 font-mono text-xs font-semibold text-paper-goldtext">
              {definition.term}
            </span>
            <span className="ml-auto font-mono text-[11px] text-paper-muted">
              {t('reader.page', { page: definition.definedPage })}
            </span>
            <button
              type="button"
              onClick={closeNow}
              aria-label={t('common.close')}
              className="rounded-md p-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="text-xs font-semibold text-paper-ink">{definition.expansion}</p>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--paper-ink-2)]">
            {definition.contextSentence}
          </p>
          <div className="mt-3 flex items-center gap-2 border-t border-[color:var(--hairline)] pt-2.5">
            <button
              type="button"
              onClick={() => {
                const wasPure = useLayoutStore.getState().workspaceStage === 'pure';
                onPinGlossary(definition);
                if (wasPure) closeNow();
              }}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1.5 text-xs font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
            >
              {pinnedIds.includes(glossaryPinId(definition.term)) ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Pin className="h-3.5 w-3.5" />
              )}
              {pinnedIds.includes(glossaryPinId(definition.term)) ? t('pin.pinned') : t('peek.pin')}
            </button>
            <button
              type="button"
              onClick={() => {
                closeNow();
                onJump(
                  definition.definedPage,
                  definition.definedRect,
                  mention.rect,
                  mention.pageNumber,
                );
              }}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-2.5 py-1.5 text-xs text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
            >
              <CornerDownRight className="h-3.5 w-3.5" />
              {t('glossary.jump')}
            </button>
          </div>
        </div>
      )}

      {citation && (
        <>
          <div className="flex items-center gap-2 border-b border-[color:var(--hairline)] px-3.5 py-2.5">
            <span className="rounded-md bg-[var(--amber-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-paper-goldtext">
              {t(`kind.${citation.kind}`)}
            </span>
            {displayPage > 0 && (
              <span className="shrink-0 font-mono text-[11px] text-paper-muted">
                {t('reader.page', { page: displayPage })}
              </span>
            )}
            <span className="truncate text-xs text-paper-muted">{citation.rawText}</span>
            <button
              type="button"
              onClick={closeNow}
              aria-label={t('common.close')}
              className="ml-auto rounded-md p-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="p-3.5">
            {citation.kind === 'reference' ? (
              <>
                {references.length > 1 && (
                  <div className="mb-2.5 flex flex-wrap gap-1">
                    {references.map((r, i) => (
                      <button
                        key={r.key}
                        type="button"
                        onClick={() => setRefIdx(i)}
                        className={clsx(
                          'rounded-md px-2 py-0.5 font-mono text-[11px] transition-colors',
                          i === refIdx
                            ? 'bg-[var(--amber-soft)] font-medium text-paper-goldtext'
                            : 'text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-ink',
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
                      {scholarMeta?.title || activeRefItem.title || `[${activeRefItem.index}]`}
                    </p>

                    {(scholarMeta?.authors || activeRefItem.authors) && (
                      <p className="mt-1 line-clamp-1 text-[11px] text-paper-muted">
                        {scholarMeta?.authors || activeRefItem.authors}
                      </p>
                    )}

                    {scholarMeta && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                        {scholarMeta.venue && (
                          <span className="rounded-md bg-[var(--hover-wash)] px-1.5 py-0.5 font-medium text-paper-ink">
                            {scholarMeta.venue}
                          </span>
                        )}
                        {scholarMeta.year && (
                          <span className="rounded-md bg-[var(--hover-wash)] px-1.5 py-0.5 font-mono text-paper-muted">
                            {scholarMeta.year}
                          </span>
                        )}
                        {scholarMeta.citedByCount !== undefined && (
                          <span className="rounded-md bg-[var(--amber-soft)] px-1.5 py-0.5 font-medium text-paper-goldtext">
                            {t('scholar.cited', { count: scholarMeta.citedByCount })}
                          </span>
                        )}
                        {scholarMeta.openAccessPdfUrl && (
                          <button
                            type="button"
                            title={t('scholar.openInRefpin')}
                            onClick={() => {
                              const pdfUrl = scholarMeta.openAccessPdfUrl!;
                              const paperName =
                                scholarMeta.title || activeRefItem.title || undefined;
                              closeNow();
                              void openRemotePaperInput(pdfUrl, paperName, {
                                doi: scholarMeta.doi,
                              }).catch(() => {
                                void desktopAdapter.openExternalUrl(pdfUrl).catch(() => {});
                              });
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-[var(--amber-soft)] px-1.5 py-0.5 font-medium text-paper-goldtext hover:underline"
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            {t('scholar.pdf')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const query =
                              scholarMeta.title || activeRefItem.title || activeRefItem.rawText;
                            void desktopAdapter.openExternalUrl(buildGoogleScholarUrl(query)).catch(() => {});
                          }}
                          className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                        >
                          <span>{t('scholar.googleScholar')}</span>
                          <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}

                    {scholarMeta?.abstractText && (
                      <div className="mt-2 rounded-lg bg-[var(--hover-wash)] p-2">
                        <button
                          type="button"
                          onClick={() => setAbstractOpen((v) => !v)}
                          aria-expanded={abstractOpen}
                          className="flex w-full items-center gap-1 text-left text-[11px] font-medium text-paper-ink transition-colors hover:text-paper-goldtext"
                        >
                          <span>{t('scholar.abstract')}</span>
                          <ChevronDown
                            className={clsx(
                              'ml-auto h-3.5 w-3.5 text-paper-muted transition-transform',
                              abstractOpen && 'rotate-180',
                            )}
                          />
                        </button>
                        {abstractOpen && (
                          <p className="mt-1.5 max-h-36 overflow-y-auto text-[11px] leading-relaxed text-[var(--paper-ink-2)]">
                            {scholarMeta.abstractText}
                          </p>
                        )}
                      </div>
                    )}

                    {scholarStatus === 'loading' && (
                      <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-paper-muted">
                        <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
                        {t('scholar.loading')}
                      </p>
                    )}

                    {scholarStatus === 'unavailable' && (
                      <p className="mt-2 text-[11px] text-paper-muted">
                        {t('scholar.unavailable')}
                      </p>
                    )}

                    {!scholarLookupEnabled && !scholarMeta && (
                      <div className="mt-2 flex items-center gap-2 rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-2.5 py-1.5">
                        <Globe className="h-3.5 w-3.5 shrink-0 text-paper-muted" aria-hidden="true" />
                        <span className="min-w-0 flex-1 text-[11px] text-paper-muted">
                          {t('scholar.toggle')}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const query = activeRefItem.title || activeRefItem.rawText;
                            void desktopAdapter.openExternalUrl(buildGoogleScholarUrl(query)).catch(() => {});
                          }}
                          className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-paper-muted transition-colors hover:bg-paper-card hover:text-paper-ink"
                        >
                          <span>{t('scholar.googleScholar')}</span>
                          <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setScholarLookupEnabled(true)}
                          className="shrink-0 rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2 py-0.5 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                        >
                          {t('scholar.enrich')}
                        </button>
                      </div>
                    )}
                    {scholarLookupEnabled && !scholarMeta && scholarStatus !== 'loading' && (
                      <div className="mt-1.5 flex items-center">
                        <button
                          type="button"
                          onClick={() => {
                            const query = activeRefItem.title || activeRefItem.rawText;
                            void desktopAdapter.openExternalUrl(buildGoogleScholarUrl(query)).catch(() => {});
                          }}
                          className="inline-flex items-center gap-0.5 text-[11px] text-paper-muted transition-colors hover:text-paper-ink"
                        >
                          <span>{t('scholar.googleScholar')}</span>
                          <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}

                    {desktopAdapter.isDesktop() && (
                      <CitationGraph
                        key={activeRefItem.key}
                        reference={activeRefItem}
                        tabId={tabId}
                        paperHash={paperHash}
                        paperTitle={paperTitle}
                      />
                    )}
                    <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-[var(--paper-ink-2)]">
                      {activeRefItem.rawText}
                    </p>

                    <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[color:var(--hairline)] pt-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          const wasPure = useLayoutStore.getState().workspaceStage === 'pure';
                          onPinReference(activeRefItem);
                          if (wasPure) closeNow();
                        }}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1.5 text-xs font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                      >
                        {pinnedIds.includes(activeRefItem.key) ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Pin className="h-3.5 w-3.5" />
                        )}
                        {pinnedIds.includes(activeRefItem.key) ? t('pin.pinned') : t('peek.pin')}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopyBibtex(activeRefItem)}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1.5 text-xs text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                      >
                        {copiedBibtex ? (
                          <Check className="h-3.5 w-3.5 text-paper-gold" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedBibtex ? t('common.copied') : t('reference.copyBibtex')}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          closeNow();
                          onJump(
                            activeRefItem.pageNumber,
                            undefined,
                            citation.rect,
                            citation.pageNumber,
                          );
                        }}
                        className="ml-auto shrink-0 whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1.5 text-xs text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                      >
                        {t('peek.jumpToRef')}
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-paper-muted">{t('peek.noRefDetail')}</p>
                )}
              </>
            ) : (
              <>
                {asset?.imageUrl ? (
                  <div
                    data-figure-matte={useFigureMatte ? 'true' : 'false'}
                    className={clsx(
                      'group/peekimg relative overflow-hidden rounded-lg border border-[color:var(--hairline)] p-1',
                      useFigureMatte
                        ? theme === 'dark'
                          ? 'bg-[#e8e3da]'
                          : 'bg-[#fbfaf7]'
                        : 'bg-paper-bg',
                    )}
                  >
                    <img
                      src={asset.imageUrl}
                      alt={asset.label}
                      onLoad={recalc}
                      onClick={() => handleEnlargeAsset(asset)}
                      title={t('peek.enlarge')}
                      style={useFigureMatte ? { filter: 'var(--fig-filter)' } : undefined}
                      className={clsx(
                        'mx-auto max-h-[280px] w-full cursor-zoom-in rounded object-contain',
                        !useFigureMatte && 'pdf-image',
                      )}
                    />
                  </div>
                ) : (
                  <p className="rounded-lg bg-[var(--hover-wash)] p-2.5 text-xs text-paper-muted">
                    {citation.nativeDest
                      ? t('peek.pointsToPage', { page: citation.nativeDest.pageNumber })
                      : t('peek.noCropMatch')}
                  </p>
                )}

                {asset?.caption && (
                  <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-[var(--paper-ink-2)]">
                    {asset.caption}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[color:var(--hairline)] pt-2.5">
                  <button
                    type="button"
                    disabled={!asset}
                    onClick={() => {
                      if (!asset) return;
                      const wasPure = useLayoutStore.getState().workspaceStage === 'pure';
                      onPinAsset(asset);
                      if (wasPure) closeNow();
                    }}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1.5 text-xs font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)] disabled:opacity-40"
                  >
                    {asset && pinnedIds.includes(asset.key) ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Pin className="h-3.5 w-3.5" />
                    )}
                    {asset && pinnedIds.includes(asset.key) ? t('pin.pinned') : t('peek.pin')}
                  </button>

                  {asset?.imageUrl && (
                    <button
                      type="button"
                      onClick={() => handleEnlargeAsset(asset)}
                      title={t('lightbox.openHint')}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1.5 text-xs text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                      {t('lightbox.open')}
                    </button>
                  )}

                  {asset && (
                    <button
                      type="button"
                      onClick={() => handleExplainAsset(asset)}
                      title={t('explain.assetAction')}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1.5 text-xs text-paper-ink transition-colors hover:border-[color:var(--amber-line)] hover:bg-[var(--amber-soft)] hover:text-paper-goldtext"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-paper-gold" />
                      {t('explain.action')}
                    </button>
                  )}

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
                    className="ml-auto shrink-0 whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1.5 text-xs text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                  >
                    {t('peek.jumpToSource')}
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
