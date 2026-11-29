import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpRight,
  ArrowUpToLine,
  BookOpen,
  BookOpenText,
  Check,
  ChevronDown,
  Copy,
  Eraser,
  ExternalLink,
  Maximize2,
  PanelRightClose,
  Pin,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { ExplainTargetRequest, RightSidebarTab } from '../../domain/desktop';
import { currentPageAssets } from '../../engine/backlinks';
import { getCachedPageLines } from '../../engine/pageLinesCache';
import { useI18n } from '../../i18n';
import { pinTitle } from '../../i18n/pinTitle';
import { buildExplanationContext } from '../../services/explanationContext';
import { buildFallbackBibtex, getCachedScholarMetadata } from '../../services/scholarLookup';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import type {
  GlossaryEntry,
  GlossaryMention,
  InlineCitation,
  NormalizedRect,
  PaperAsset,
  PinnedItem,
} from '../../types/paper';
import { TermInspectorPane } from '../terms/TermInspectorPane';

export interface PinDockProps {
  currentPage: number;
  citations: InlineCitation[];
  assetsMap: Record<string, PaperAsset>;
  items: PinnedItem[];
  onPinAsset: (asset: PaperAsset) => void;
  onUnpin: (id: string) => void;
  onToggleCollapse: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onJump: (pageNumber: number, rect?: NormalizedRect) => void;
  onExpandCrop: (id: string, direction: 'up' | 'down') => void;
  onResetCrop: (id: string) => void;
  onClear: () => void;
  onRename?: (id: string, title: string) => void;
  onOpenSettings?: () => void;
  glossaryMap?: Record<string, GlossaryEntry>;
  backlinksMap?: Record<
    string,
    Array<{ pageNumber: number; rect: NormalizedRect; rawText?: string; citationId?: string }>
  >;
  glossaryMentionsByPage?: Record<number, GlossaryMention[]>;
  onPinGlossary?: (entry: GlossaryEntry) => void;
  tabId?: string;
  paperHash?: string | null;
  paperTitle?: string;
}

function canExplainPin(item: PinnedItem): boolean {
  return item.kind !== 'reference' && item.kind !== 'glossary';
}

export function PinDock({
  currentPage,
  citations,
  assetsMap,
  items,
  onPinAsset,
  onUnpin,
  onToggleCollapse,
  onMove,
  onJump,
  onExpandCrop,
  onResetCrop,
  onClear,
  onRename,
  onOpenSettings,
  glossaryMap,
  backlinksMap,
  glossaryMentionsByPage,
  onPinGlossary,
  tabId,
  paperHash,
  paperTitle,
}: PinDockProps) {
  const { t } = useI18n();
  const dockWidth = useLayoutStore((s) => s.dockWidth);
  const dockCollapsed = useLayoutStore((s) => s.dockCollapsed);
  const setDockCollapsed = useLayoutStore((s) => s.setDockCollapsed);
  const rightSidebarTab = useLayoutStore((s) => s.rightSidebarTab);
  const setRightSidebarTab = useLayoutStore((s) => s.setRightSidebarTab);
  const openTermSidebar = useLayoutStore((s) => s.openTermSidebar);
  const autoSync = usePreferencesStore((s) => s.autoSyncEnabled);
  const setAutoSync = usePreferencesStore((s) => s.setAutoSyncEnabled);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const hasActiveTerm = useTabsStore((s) => {
    const resolvedId = tabId ?? s.activeTabId;
    if (!resolvedId) return false;
    return Boolean(s.tabs.find((tab) => tab.id === resolvedId)?.activeTermLookup);
  });

  const asideRef = useRef<HTMLElement>(null);
  const clickJumpTimerRef = useRef<number>();
  const copyTimerRef = useRef<number>();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [copiedRefId, setCopiedRefId] = useState<string | null>(null);

  useEffect(
    () => () => {
      window.clearTimeout(clickJumpTimerRef.current);
      window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const synced = useMemo(
    () => (autoSync ? currentPageAssets(currentPage, citations, assetsMap, items) : []),
    [autoSync, currentPage, citations, assetsMap, items],
  );

  if (dockCollapsed) {
    return (
      <aside
        aria-label={t('dock.title')}
        data-right-dock-collapsed="true"
        className="flex h-full w-9 shrink-0 flex-col items-center gap-1.5 border-l border-paper-border bg-paper-card/90 py-2"
      >
        <button
          type="button"
          data-dock-rail-tab="terms"
          onClick={openTermSidebar}
          aria-label={t('dock.tabTerms')}
          title={t('dock.tabTerms')}
          className={clsx(
            'relative flex h-7 w-7 items-center justify-center rounded-lg border transition',
            rightSidebarTab === 'terms' || hasActiveTerm
              ? 'border-paper-goldborder bg-paper-goldbg text-paper-goldtext'
              : 'border-transparent text-paper-muted hover:border-paper-border hover:bg-paper-bg hover:text-paper-ink',
          )}
        >
          <BookOpenText className="h-3.5 w-3.5" />
          {hasActiveTerm && (
            <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-paper-gold" />
          )}
        </button>

        <button
          type="button"
          data-dock-rail-tab="pins"
          onClick={() => {
            setRightSidebarTab('pins');
            setDockCollapsed(false);
          }}
          aria-label={t('dock.tabPins')}
          title={t('dock.drawerExpand', { count: items.length })}
          className={clsx(
            'relative flex flex-col items-center justify-center rounded-lg border px-1 py-1.5 transition',
            rightSidebarTab === 'pins' && items.length > 0
              ? 'border-paper-goldborder bg-paper-goldbg text-paper-goldtext'
              : 'border-transparent text-paper-muted hover:border-paper-border hover:bg-paper-bg hover:text-paper-ink',
          )}
        >
          <Pin className="h-3.5 w-3.5" />
          {items.length > 0 && (
            <span className="mt-0.5 font-mono text-[9.5px] font-semibold leading-none">
              {items.length}
            </span>
          )}
        </button>
      </aside>
    );
  }

  /** Zero-rerender pointer resize: mutates DOM width during drag and commits once on pointerup. */
  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startW = asideRef.current?.offsetWidth ?? dockWidth;
    let latestW = startW;

    const onMove = (e: PointerEvent) => {
      latestW = Math.min(620, Math.max(240, Math.round(startW + (startX - e.clientX))));
      if (asideRef.current) asideRef.current.style.width = `${latestW}px`;
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
      useLayoutStore.getState().commitDockWidth(latestW);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const openLightbox = (imageUrl: string, title: string, pageNumber: number, subtitle?: string) => {
    useOverlayStore.getState().setLightboxItem({
      imageUrl,
      title,
      subtitle,
      pageNumber,
    });
  };

  const startRename = (item: PinnedItem) => {
    window.clearTimeout(clickJumpTimerRef.current);
    setEditingId(item.id);
    setDraftTitle(pinTitle(item));
  };

  const commitRename = (item: PinnedItem, value: string) => {
    const trimmed = value.trim();
    setEditingId(null);
    if (!trimmed || trimmed === pinTitle(item)) return;
    if (onRename) {
      onRename(item.id, trimmed);
      return;
    }
    const tabsState = useTabsStore.getState();
    const targetTabId = tabId ?? tabsState.activeTabId;
    if (targetTabId) {
      tabsState.renamePinnedItem(targetTabId, item.id, trimmed);
    }
  };

  const handleTitleClick = (item: PinnedItem) => {
    window.clearTimeout(clickJumpTimerRef.current);
    clickJumpTimerRef.current = window.setTimeout(() => {
      onJump(item.pageNumber, item.cropRect);
    }, 180);
  };

  const handleExplainPin = (item: PinnedItem) => {
    const tabsState = useTabsStore.getState();
    const activeTab =
      (tabId ? tabsState.tabs.find((tab) => tab.id === tabId) : undefined) ??
      tabsState.tabs.find((tab) => tab.id === tabsState.activeTabId);

    const displayTitle = pinTitle(item);
    const asset = assetsMap[item.id] ?? activeTab?.assetsMap[item.id];
    const captionText = asset?.caption || item.subtitle || item.textPreview || displayTitle;

    let contextLines: string[] | undefined;
    const cachedLines = activeTab?.pdfDoc ? getCachedPageLines(activeTab.pdfDoc) : undefined;
    if (cachedLines && activeTab) {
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
        activeTab.backlinksMap,
        activeTab.glossaryMap,
      );
      if (ctx.text) {
        contextLines = [ctx.text];
      }
    }

    const searchHaystack = `${displayTitle} ${captionText}`;
    const glossaryTerms = activeTab
      ? Object.values(activeTab.glossaryMap)
          .filter((entry) => entry.term && searchHaystack.includes(entry.term))
          .slice(0, 12)
      : undefined;

    const request: ExplainTargetRequest = {
      kind: item.kind === 'equation' ? 'equation' : 'asset',
      title: displayTitle,
      text: captionText,
      pageNumber: item.pageNumber,
      anchorRect: item.cropRect,
      assetKey: item.id,
      paperHash: paperHash ?? activeTab?.paperHash ?? 'local',
      paperTitle: paperTitle ?? activeTab?.fileName.replace(/\.pdf$/i, '') ?? '',
      contextLines,
      glossaryTerms: glossaryTerms?.length ? glossaryTerms : undefined,
    };
    useOverlayStore.getState().setExplainRequest(request);
  };

  const handleCopyBibtex = async (item: PinnedItem) => {
    if (!item.reference) return;
    const meta = getCachedScholarMetadata(item.reference);
    const bibtex = meta?.bibtex || buildFallbackBibtex(item.reference);
    try {
      await navigator.clipboard.writeText(bibtex);
      setCopiedRefId(item.id);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedRefId((current) => (current === item.id ? null : current));
      }, 1800);
      useOverlayStore.getState().showToast({ key: 'reference.bibtexCopied' });
    } catch {
      useOverlayStore.getState().showToast({ key: 'copy.failed' });
    }
  };

  return (
    <aside
      ref={asideRef}
      style={{ width: dockWidth }}
      className="relative flex h-full min-h-0 shrink-0 flex-col border-l border-paper-border bg-paper-bg"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('dock.resizeWidth')}
        title={t('dock.dragHorizontal')}
        onPointerDown={handleResizePointerDown}
        className="group absolute -left-1.5 top-0 z-20 flex h-full w-3 cursor-col-resize items-center justify-center"
      >
        <span className="h-10 w-1 rounded-full bg-paper-muted/50 opacity-0 transition group-hover:bg-paper-gold group-hover:opacity-100" />
      </div>

      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-paper-border px-2.5">
        <div
          role="tablist"
          aria-label={t('dock.title')}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const next: RightSidebarTab = rightSidebarTab === 'terms' ? 'pins' : 'terms';
              setRightSidebarTab(next);
            }
          }}
          className="flex min-w-0 items-center gap-0.5 rounded-lg border border-paper-border bg-paper-card p-0.5"
        >
          <button
            type="button"
            role="tab"
            id="right-dock-tab-terms"
            aria-selected={rightSidebarTab === 'terms'}
            aria-controls="right-dock-panel-terms"
            onClick={() => setRightSidebarTab('terms')}
            className={clsx(
              'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition',
              rightSidebarTab === 'terms'
                ? 'bg-paper-goldbg text-paper-goldtext shadow-sm ring-1 ring-paper-goldborder'
                : 'text-paper-muted hover:text-paper-ink',
            )}
          >
            <BookOpenText className="h-3 w-3 shrink-0" />
            <span className="truncate">{t('dock.tabTerms')}</span>
          </button>

          <button
            type="button"
            role="tab"
            id="right-dock-tab-pins"
            aria-selected={rightSidebarTab === 'pins'}
            aria-controls="right-dock-panel-pins"
            onClick={() => setRightSidebarTab('pins')}
            className={clsx(
              'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition',
              rightSidebarTab === 'pins'
                ? 'bg-paper-goldbg text-paper-goldtext shadow-sm ring-1 ring-paper-goldborder'
                : 'text-paper-muted hover:text-paper-ink',
            )}
          >
            <Pin className="h-3 w-3 shrink-0" />
            <span className="truncate">{t('dock.tabPins')}</span>
            <span className="font-mono text-[10.5px] opacity-80">({items.length})</span>
          </button>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {rightSidebarTab === 'pins' && items.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              title={t('dock.clearAll')}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-paper-muted hover:bg-paper-card hover:text-paper-gold"
            >
              <Eraser className="h-3 w-3" />
              {t('common.clear')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setDockCollapsed(true)}
            title={t('dock.collapse')}
            aria-label={t('dock.collapse')}
            className="rounded-md p-1 text-paper-muted transition hover:bg-paper-card hover:text-paper-ink"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {rightSidebarTab === 'terms' ? (
        <div
          role="tabpanel"
          id="right-dock-panel-terms"
          aria-labelledby="right-dock-tab-terms"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <TermInspectorPane
            tabId={tabId}
            glossaryMap={glossaryMap}
            glossaryMentionsByPage={glossaryMentionsByPage}
            backlinksMap={backlinksMap}
            paperHash={paperHash}
            paperTitle={paperTitle}
            onJump={onJump}
            onPinGlossary={onPinGlossary}
            onOpenSettings={onOpenSettings}
          />
        </div>
      ) : (
        <div
          role="tabpanel"
          id="right-dock-panel-pins"
          aria-labelledby="right-dock-tab-pins"
          className="flex min-h-0 flex-1 flex-col"
        >
          <section className="shrink-0 border-b border-paper-border bg-paper-bg/70">
        <div className="flex h-8 items-center gap-2 px-3">
          <span className="text-[11px] font-medium text-paper-ink">{t('dock.autoSyncTitle')}</span>
          <span className="rounded border border-paper-border bg-paper-card px-1 font-mono text-[11px]">
            {synced.length}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={autoSync}
            aria-label={t('dock.autoSync')}
            onClick={() => setAutoSync(!autoSync)}
            className={clsx(
              'ml-auto flex h-4 w-7 items-center rounded-full px-0.5 transition',
              autoSync ? 'bg-paper-gold' : 'bg-paper-muted',
            )}
          >
            <span
              className={clsx(
                'h-3 w-3 rounded-full bg-paper-card transition-transform',
                autoSync && 'translate-x-3',
              )}
            />
          </button>
        </div>
        {autoSync && synced.length > 0 && (
          <div className="max-h-40 space-y-1.5 overflow-y-auto px-2.5 pb-2">
            {synced.map((asset) => (
              <div
                key={asset.key}
                className="flex items-center gap-2 rounded-md border border-paper-border bg-paper-card p-1.5"
              >
                {asset.imageUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      openLightbox(asset.imageUrl!, asset.label, asset.pageNumber, asset.caption)
                    }
                    title={t('asset.enlarge', { name: asset.label })}
                    className="shrink-0 overflow-hidden rounded border border-paper-border focus-visible:outline-none"
                  >
                    <img
                      src={asset.imageUrl}
                      alt={asset.label}
                      className={clsx(
                        'h-9 w-12 cursor-zoom-in object-contain',
                        keepFigureColor ? 'bg-white' : 'pdf-image bg-paper-bg',
                      )}
                    />
                  </button>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-paper-ink">{asset.label}</p>
                  <button
                    type="button"
                    onClick={() => onJump(asset.pageNumber, asset.cropRect)}
                    aria-label={t('asset.jumpTo', {
                      name: asset.label,
                      page: asset.pageNumber,
                    })}
                    className="inline-flex items-center gap-0.5 font-mono text-[11px] text-paper-muted hover:text-paper-gold"
                  >
                    {t('reader.page', { page: asset.pageNumber })}
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => onPinAsset(asset)}
                  aria-label={t('asset.pinName', { name: asset.label })}
                  className="rounded bg-paper-gold px-2 py-1 text-[11px] font-medium text-paper-card"
                >
                  {t('common.pin')}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-dashed border-paper-border bg-paper-card text-paper-muted">
              <Pin className="h-4 w-4" />
            </span>
            <p className="mt-2.5 text-xs font-medium text-paper-ink">{t('dock.empty')}</p>
            <p className="mt-1 text-xs leading-relaxed text-paper-muted">{t('dock.emptyHelp')}</p>
          </div>
        ) : (
          items.map((item, idx) => {
            const displayTitle = pinTitle(item);
            const isEditing = editingId === item.id;
            const refMeta = item.reference ? getCachedScholarMetadata(item.reference) : undefined;
            const explainable = canExplainPin(item);

            return (
              <article
                key={item.id}
                className="group overflow-hidden rounded-xl border border-paper-border bg-paper-card shadow-paper transition hover:border-paper-goldborder"
              >
                <div className="flex items-center gap-1.5 px-2.5 py-2">
                  <span className="shrink-0 rounded bg-paper-goldbg px-1.5 py-0.5 text-[10px] font-semibold uppercase text-paper-goldtext">
                    {t(`kind.${item.kind}`)}
                  </span>

                  {isEditing ? (
                    <input
                      autoFocus
                      value={draftTitle}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onBlur={() => commitRename(item, draftTitle)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename(item, draftTitle);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingId(null);
                        }
                      }}
                      aria-label={t('pin.renameHint')}
                      className="min-w-0 flex-1 rounded border border-paper-gold bg-paper-bg px-1.5 py-0.5 text-xs font-medium text-paper-ink outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleTitleClick(item)}
                      onDoubleClick={(e) => {
                        e.preventDefault();
                        startRename(item);
                      }}
                      title={t('pin.titleHint')}
                      className="min-w-0 flex-1 truncate text-left text-xs font-medium text-paper-ink hover:text-paper-gold"
                    >
                      {displayTitle}
                    </button>
                  )}

                  {item.pageNumber > 0 && (
                    <span className="shrink-0 font-mono text-[11px] text-paper-muted">
                      {t('reader.page', { page: item.pageNumber })}
                    </span>
                  )}

                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => onMove(item.id, -1)}
                    className="rounded p-0.5 text-paper-muted opacity-0 hover:text-paper-ink disabled:opacity-25 group-hover:opacity-100 focus-visible:opacity-100"
                    aria-label={t('pin.moveUp')}
                    title={t('pin.moveUp')}
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === items.length - 1}
                    onClick={() => onMove(item.id, 1)}
                    className="rounded p-0.5 text-paper-muted opacity-0 hover:text-paper-ink disabled:opacity-25 group-hover:opacity-100 focus-visible:opacity-100"
                    aria-label={t('pin.moveDown')}
                    title={t('pin.moveDown')}
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleCollapse(item.id)}
                    className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
                    aria-label={item.collapsed ? t('common.expand') : t('common.collapse')}
                    title={t('pin.toggle')}
                  >
                    <ChevronDown
                      className={clsx(
                        'h-3.5 w-3.5 transition-transform',
                        item.collapsed && '-rotate-90',
                      )}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => onUnpin(item.id)}
                    className="rounded p-0.5 text-paper-muted hover:text-paper-gold"
                    aria-label={t('pin.unpin')}
                    title={t('pin.unpin')}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {!item.collapsed && (
                  <div className="px-2.5 pb-2.5">
                    {item.imageUrl ? (
                      <div className="group/img relative overflow-hidden rounded-lg border border-paper-border bg-paper-bg">
                        <img
                          src={item.imageUrl}
                          alt={displayTitle}
                          onClick={() =>
                            openLightbox(
                              item.imageUrl!,
                              displayTitle,
                              item.pageNumber,
                              item.subtitle,
                            )
                          }
                          title={t('peek.enlarge')}
                          className={clsx(
                            'max-h-[320px] w-full cursor-zoom-in object-contain',
                            keepFigureColor ? 'bg-white' : 'pdf-image',
                          )}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            openLightbox(
                              item.imageUrl!,
                              displayTitle,
                              item.pageNumber,
                              item.subtitle,
                            )
                          }
                          aria-label={t('asset.enlarge', { name: displayTitle })}
                          title={t('lightbox.openHint')}
                          className="absolute right-1.5 top-1.5 rounded-md bg-paper-card/95 p-1 text-paper-ink opacity-0 shadow-sm transition hover:text-paper-gold group-hover/img:opacity-100 focus-visible:opacity-100"
                        >
                          <Maximize2 className="h-3 w-3" />
                        </button>
                        {item.cropRect && (
                          <div className="absolute inset-x-1.5 bottom-1.5 flex justify-center gap-1 opacity-0 transition group-hover/img:opacity-100 focus-within:opacity-100">
                            <button
                              type="button"
                              onClick={() => onExpandCrop(item.id, 'up')}
                              title={t('crop.upHint')}
                              className="inline-flex items-center gap-0.5 rounded bg-paper-card/95 px-1.5 py-0.5 text-[11px] text-paper-ink shadow-sm hover:text-paper-gold"
                            >
                              <ArrowUpToLine className="h-2.5 w-2.5" /> {t('crop.up')}
                            </button>
                            <button
                              type="button"
                              onClick={() => onExpandCrop(item.id, 'down')}
                              title={t('crop.downHint')}
                              className="inline-flex items-center gap-0.5 rounded bg-paper-card/95 px-1.5 py-0.5 text-[11px] text-paper-ink shadow-sm hover:text-paper-gold"
                            >
                              <ArrowDownToLine className="h-2.5 w-2.5" /> {t('crop.down')}
                            </button>
                            {item.originalCropRect && (
                              <button
                                type="button"
                                onClick={() => onResetCrop(item.id)}
                                title={t('crop.resetHint')}
                                className="inline-flex items-center gap-0.5 rounded bg-paper-goldbg/95 px-1.5 py-0.5 text-[11px] text-paper-goldtext shadow-sm"
                              >
                                <RotateCcw className="h-2.5 w-2.5" /> {t('crop.reset')}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ) : item.previewStatus === 'restoring' ? (
                      <div className="rounded-lg bg-paper-bg p-2.5 text-[11px] text-paper-muted">
                        {t('pin.restoring')}
                      </div>
                    ) : item.previewStatus === 'unavailable' ? (
                      <div className="rounded-lg bg-paper-bg p-2.5 text-[11px] text-paper-muted">
                        {t('pin.unavailable')}
                      </div>
                    ) : item.reference ? (
                      <div className="rounded-lg bg-paper-bg p-2 text-xs text-paper-muted">
                        <p className="font-medium text-paper-ink">
                          {refMeta?.title ||
                            item.reference.title ||
                            t('reference.number', { index: item.reference.index })}
                        </p>
                        {(refMeta?.venue || refMeta?.year || refMeta?.citedByCount !== undefined) && (
                          <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
                            {refMeta?.venue && (
                              <span className="rounded bg-paper-card px-1.5 py-0.5 text-paper-ink">
                                {refMeta.venue}
                              </span>
                            )}
                            {refMeta?.year && (
                              <span className="rounded bg-paper-card px-1.5 py-0.5 font-mono text-paper-muted">
                                {refMeta.year}
                              </span>
                            )}
                            {refMeta?.citedByCount !== undefined && (
                              <span className="rounded bg-paper-goldbg px-1.5 py-0.5 text-paper-goldtext">
                                {t('scholar.cited', { count: refMeta.citedByCount })}
                              </span>
                            )}
                          </div>
                        )}
                        <p className="mt-1 line-clamp-3 text-[11px]">{item.reference.rawText}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopyBibtex(item)}
                            className="inline-flex items-center gap-1 rounded-md border border-paper-border bg-paper-card px-2 py-0.5 text-[11px] font-medium text-paper-ink hover:border-paper-goldborder hover:text-paper-gold"
                          >
                            {copiedRefId === item.id ? (
                              <Check className="h-3 w-3 text-paper-gold" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            {copiedRefId === item.id ? t('common.copied') : t('reference.copyBibtex')}
                          </button>
                          {refMeta?.openAccessPdfUrl && (
                            <a
                              href={refMeta.openAccessPdfUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-paper-border bg-paper-card px-2 py-0.5 text-[11px] text-paper-ink hover:border-paper-goldborder hover:text-paper-gold"
                            >
                              <ExternalLink className="h-3 w-3" />
                              {t('scholar.pdf')}
                            </a>
                          )}
                        </div>
                      </div>
                    ) : item.textPreview ? (
                      <div className="rounded-lg bg-paper-bg p-2 text-xs text-paper-muted">
                        <p className="font-medium text-paper-ink">{item.subtitle}</p>
                        <p className="mt-1 line-clamp-3 text-[11px]">{item.textPreview}</p>
                      </div>
                    ) : null}

                    {item.imageUrl && item.subtitle && (
                      <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-paper-muted">
                        {item.subtitle}
                      </p>
                    )}

                    {explainable && (
                      <div className="mt-2 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleExplainPin(item)}
                          title={t('explain.assetAction')}
                          className="inline-flex items-center gap-1 rounded-md border border-paper-border bg-paper-bg px-2 py-0.5 text-[11px] font-medium text-paper-ink transition hover:border-paper-goldborder hover:bg-paper-goldbg hover:text-paper-goldtext"
                        >
                          <Sparkles className="h-3 w-3 text-paper-gold" />
                          {t('explain.action')}
                        </button>
                        {item.imageUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              openLightbox(
                                item.imageUrl!,
                                displayTitle,
                                item.pageNumber,
                                item.subtitle,
                              )
                            }
                            title={t('lightbox.openHint')}
                            className="inline-flex items-center gap-1 rounded-md border border-paper-border bg-paper-bg px-2 py-0.5 text-[11px] text-paper-muted transition hover:border-paper-goldborder hover:text-paper-ink"
                          >
                            <Maximize2 className="h-3 w-3" />
                            {t('lightbox.open')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onJump(item.pageNumber, item.cropRect)}
                          title={t('pin.jumpHint')}
                          className="ml-auto inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-paper-muted hover:text-paper-gold"
                        >
                          <BookOpen className="h-3 w-3" />
                          {t('pin.locate')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
        </div>
      )}
    </aside>
  );
}
