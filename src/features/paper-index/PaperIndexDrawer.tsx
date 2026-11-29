import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  ChevronRight,
  Copy,
  Highlighter,
  LocateFixed,
  Maximize2,
  Pin,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { DrawerSection } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import type {
  AssetKind,
  GlossaryEntry,
  Highlight,
  NormalizedRect,
  OutlineItem,
  PaperAsset,
  ReferenceEntry,
} from '../../types/paper';
import { compareHighlightPosition } from '../../utils/highlights';

export interface PaperIndexDrawerProps {
  tabId?: string;
  floating?: boolean;
  assets: PaperAsset[];
  outline: OutlineItem[];
  glossary: GlossaryEntry[];
  references: ReferenceEntry[];
  highlights?: Highlight[];
  pinnedIds: string[];
  onLocate: (pageNumber: number, rect?: NormalizedRect) => void;
  onPinAsset: (asset: PaperAsset) => void;
  onPinReference: (ref: ReferenceEntry) => void;
  onPinGlossary: (entry: GlossaryEntry) => void;
  onDeleteHighlight?: (id: string) => void;
}

type DrawerTab = DrawerSection | 'references';
type AssetKindFilter = 'all' | Exclude<AssetKind, 'section'>;

const EMPTY_HIGHLIGHTS: Highlight[] = [];

function OutlineNode({
  item,
  onJump,
}: {
  item: OutlineItem;
  onJump: (pageNumber: number, destY?: number) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  return (
    <li>
      <div className="flex items-center gap-1 rounded-lg transition-colors hover:bg-[var(--hover-wash)]">
        {item.children.length > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            aria-label={
              expanded
                ? t('outline.collapse', { title: item.title })
                : t('outline.expand', { title: item.title })
            }
            className="p-1 text-paper-muted transition-colors hover:text-paper-ink"
          >
            <ChevronRight className={clsx('h-3 w-3 transition-transform', expanded && 'rotate-90')} />
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <button
          type="button"
          disabled={item.pageNumber === null}
          onClick={() => item.pageNumber !== null && onJump(item.pageNumber, item.destY)}
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2 text-left text-xs text-[var(--paper-ink-2)] transition-colors hover:text-paper-ink disabled:text-paper-muted"
        >
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          {item.pageNumber !== null && (
            <span className="font-mono text-[11px] text-paper-muted">p.{item.pageNumber}</span>
          )}
        </button>
      </div>
      {expanded && (
        <ul className="ml-2.5 border-l border-[color:var(--hairline)] pl-2">
          {item.children.map((child) => (
            <OutlineNode key={child.id} item={child} onJump={onJump} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function PaperIndexDrawer({
  tabId,
  floating = false,
  assets,
  outline,
  glossary,
  references,
  highlights,
  pinnedIds,
  onLocate,
  onPinAsset,
  onPinReference,
  onPinGlossary,
  onDeleteHighlight,
}: PaperIndexDrawerProps) {
  const { t } = useI18n();
  const open = useLayoutStore((s) => s.drawerOpen);
  const setOpen = useLayoutStore((s) => s.setDrawerOpen);
  const drawerSection = useLayoutStore((s) => s.drawerSection);
  const setDrawerSection = useLayoutStore((s) => s.setDrawerSection);
  const theme = usePreferencesStore((s) => s.theme);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const setLightboxItem = useOverlayStore((s) => s.setLightboxItem);
  const tabListRef = useRef<HTMLDivElement>(null);
  const tabBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [tabsOverflow, setTabsOverflow] = useState(false);

  const resolvedTabId = useTabsStore((s) => tabId ?? s.activeTabId);
  const storeHighlights = useTabsStore((s) => {
    const targetId = tabId ?? s.activeTabId;
    return s.tabs.find((item) => item.id === targetId)?.highlights ?? EMPTY_HIGHLIGHTS;
  });

  const [tab, setTab] = useState<DrawerTab>(drawerSection);
  const [query, setQuery] = useState('');
  const [assetFilter, setAssetFilter] = useState<AssetKindFilter>('all');

  // Keep local tab synced when external shortcuts switch drawerSection (e.g., Glossary / Highlights)
  useEffect(() => {
    setTab(drawerSection);
  }, [drawerSection]);

  // Keep active tab scrolled into view when EN tab strip overflows horizontally
  useEffect(() => {
    if (!open) return;
    const activeEl = tabListRef.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [open, tab]);

  // Track horizontal tab overflow (only mask right edge when overflowing) and map vertical wheel -> scrollLeft
  useEffect(() => {
    if (!open) return;
    const el = tabListRef.current;
    if (!el) return;

    const updateOverflow = () => {
      setTabsOverflow(el.scrollWidth > el.clientWidth + 1);
    };
    updateOverflow();

    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
        el.scrollLeft += event.deltaY;
        event.preventDefault();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateOverflow);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('wheel', onWheel);
      ro?.disconnect();
    };
  }, [open, assets.length, outline.length, glossary.length, references.length, highlights?.length, storeHighlights.length]);

  const resolvedHighlights = highlights ?? storeHighlights;
  const sortedHighlights = useMemo(
    () => [...resolvedHighlights].sort(compareHighlightPosition),
    [resolvedHighlights],
  );

  const visualAssets = useMemo(() => assets.filter((a) => a.kind !== 'section'), [assets]);
  const kw = query.trim().toLowerCase();

  const availableKinds = useMemo(() => {
    const present = new Set<Exclude<AssetKind, 'section'>>();
    for (const asset of visualAssets) {
      if (asset.kind !== 'section') present.add(asset.kind);
    }
    return present;
  }, [visualAssets]);

  const activeAssetFilter: AssetKindFilter =
    assetFilter === 'all' || availableKinds.has(assetFilter) ? assetFilter : 'all';

  const filteredAssets = useMemo(
    () =>
      visualAssets.filter((asset) => {
        if (activeAssetFilter !== 'all' && asset.kind !== activeAssetFilter) return false;
        if (!kw) return true;
        return (
          asset.label.toLowerCase().includes(kw) ||
          asset.caption.toLowerCase().includes(kw) ||
          t(`kind.${asset.kind}`).toLowerCase().includes(kw) ||
          String(asset.pageNumber).includes(kw)
        );
      }),
    [visualAssets, activeAssetFilter, kw, t],
  );

  const filteredGlossary = useMemo(
    () =>
      !kw
        ? glossary
        : glossary.filter(
            (entry) =>
              entry.term.toLowerCase().includes(kw) ||
              entry.expansion.toLowerCase().includes(kw) ||
              entry.contextSentence.toLowerCase().includes(kw),
          ),
    [glossary, kw],
  );

  const filteredRefs = useMemo(
    () =>
      !kw
        ? references
        : references.filter(
            (ref) =>
              ref.rawText.toLowerCase().includes(kw) ||
              (ref.title?.toLowerCase().includes(kw) ?? false) ||
              (ref.authors?.toLowerCase().includes(kw) ?? false) ||
              String(ref.index).includes(kw),
          ),
    [references, kw],
  );

  const filteredHighlights = useMemo(
    () =>
      !kw
        ? sortedHighlights
        : sortedHighlights.filter(
            (item) =>
              item.text.toLowerCase().includes(kw) ||
              (item.note?.toLowerCase().includes(kw) ?? false) ||
              String(item.pageNumber).includes(kw),
          ),
    [sortedHighlights, kw],
  );

  if (!open) return null;

  const handleSelectTab = (next: DrawerTab) => {
    setTab(next);
    if (next !== 'references') {
      setDrawerSection(next);
    }
  };

  const handleOpenFullscreen = (asset: PaperAsset) => {
    if (!asset.imageUrl) return;
    setLightboxItem({
      imageUrl: asset.imageUrl,
      title: asset.label,
      subtitle: asset.caption || undefined,
      pageNumber: asset.pageNumber,
      kind: asset.kind,
    });
  };

  const handleCopyHighlight = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      useOverlayStore.getState().showToast(t('common.copied'));
    } catch {
      useOverlayStore.getState().showToast(t('copy.failed'));
    }
  };

  const handleDeleteHighlight = (item: Highlight) => {
    if (onDeleteHighlight) {
      const prevToastId = useOverlayStore.getState().toast?.id;
      onDeleteHighlight(item.id);
      if (useOverlayStore.getState().toast?.id === prevToastId) {
        useOverlayStore.getState().showToast(t('highlight.deleted'));
      }
      return;
    }
    if (!resolvedTabId) return;
    useTabsStore.getState().removeHighlight(resolvedTabId, item.id);
    useOverlayStore.getState().showToast(t('highlight.deleted'), {
      label: t('common.undo'),
      run: () => {
        useTabsStore.getState().restoreHighlight(resolvedTabId, item);
        useOverlayStore.getState().clearToast();
      },
    });
  };

  const tabs: ReadonlyArray<{ key: DrawerTab; label: string; count: number }> = [
    { key: 'assets', label: t('drawer.tabAssets'), count: visualAssets.length },
    { key: 'outline', label: t('drawer.tabOutline'), count: outline.length },
    { key: 'glossary', label: t('drawer.tabGlossary'), count: glossary.length },
    { key: 'references', label: t('drawer.tabReferences'), count: references.length },
    { key: 'highlights', label: t('drawer.tabHighlights'), count: sortedHighlights.length },
  ];

  const allAssetKindChips: ReadonlyArray<{ key: AssetKindFilter; label: string }> = [
    { key: 'all', label: t('filter.all') },
    { key: 'figure', label: t('filter.figures') },
    { key: 'table', label: t('filter.tables') },
    { key: 'equation', label: t('filter.equations') },
    { key: 'algorithm', label: t('filter.algorithms') },
    { key: 'theorem', label: t('filter.theorems') },
  ];
  const assetKindChips = allAssetKindChips.filter(
    (chip) => chip.key === 'all' || availableKinds.has(chip.key),
  );

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx = -1;
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = tabs.length - 1;
    }
    if (nextIdx < 0) return;
    event.preventDefault();
    const nextTab = tabs[nextIdx];
    handleSelectTab(nextTab.key);
    const nextBtn = tabBtnRefs.current[nextIdx];
    nextBtn?.focus();
    if (nextBtn && typeof nextBtn.scrollIntoView === 'function') {
      nextBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };

  return (
    <aside
      aria-label={t('assets.title')}
      data-index-drawer-floating={floating ? 'true' : 'false'}
      className={clsx(
        'flex h-full flex-col border-r border-[color:var(--hairline-strong)] bg-[var(--surface-elevated)] backdrop-blur-[20px]',
        floating
          ? 'absolute inset-y-0 left-0 z-30 w-[320px] max-w-full shadow-[var(--card-shadow-hover)] max-[1199px]:w-[304px]'
          : 'w-[320px] max-w-full shrink-0 max-[1199px]:w-[304px]',
      )}
    >
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[color:var(--hairline)] px-4">
        <span className="text-xs font-semibold tracking-tight text-paper-ink">
          {t('assets.title')}
        </span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          title={t('assets.close')}
          aria-label={t('assets.close')}
          className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Quiet borderless tab strip with 1.5px amber underline on active tab */}
      <div
        ref={tabListRef}
        role="tablist"
        aria-label={t('assets.title')}
        style={tabsOverflow ? undefined : { maskImage: 'none', WebkitMaskImage: 'none' }}
        className="quiet-tab-mask flex shrink-0 items-center gap-0 border-b border-[color:var(--hairline)] px-1.5"
      >
        {tabs.map((item, idx) => {
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              ref={(node) => {
                tabBtnRefs.current[idx] = node;
              }}
              type="button"
              role="tab"
              tabIndex={active ? 0 : -1}
              aria-selected={active}
              onClick={() => handleSelectTab(item.key)}
              onKeyDown={(event) => handleTabKeyDown(event, idx)}
              className={clsx(
                'relative flex shrink-0 items-center justify-center gap-0.5 whitespace-nowrap px-1.5 py-2 text-[11.5px] transition-colors max-[1199px]:text-[11px]',
                active
                  ? 'font-medium text-paper-ink'
                  : 'text-paper-muted hover:text-paper-ink',
              )}
            >
              <span>{item.label}</span>
              {item.count > 0 && (
                <span className="font-mono text-[9.5px] tabular-nums text-paper-muted">
                  {item.count}
                </span>
              )}
              {active && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-1 bottom-0 h-[1.5px] rounded-full bg-paper-gold"
                />
              )}
            </button>
          );
        })}
      </div>

      {tab !== 'outline' && (
        <div className="shrink-0 space-y-2 border-b border-[color:var(--hairline)] px-3 py-2.5">
          <label className="flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-2.5 py-1.5 transition-colors focus-within:border-[color:var(--amber-line)] focus-within:bg-paper-card/70">
            <Search className="h-3.5 w-3.5 shrink-0 text-paper-muted" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('drawer.filterPlaceholder')}
              aria-label={t('assets.search')}
              className="min-w-0 flex-1 bg-transparent text-xs text-paper-ink outline-none placeholder:text-paper-muted"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label={t('common.clear')}
                className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </label>

          {tab === 'assets' && assetKindChips.length > 2 && (
            <div className="flex flex-wrap gap-1">
              {assetKindChips.map((chip) => {
                const active = activeAssetFilter === chip.key;
                return (
                  <button
                    key={chip.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setAssetFilter(chip.key)}
                    className={clsx(
                      'rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors',
                      active
                        ? 'bg-[var(--amber-soft)] text-paper-goldtext'
                        : 'text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                    )}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2.5">
        {tab === 'outline' &&
          (outline.length > 0 ? (
            <ul className="space-y-0.5">
              {outline.map((item) => (
                <OutlineNode
                  key={item.id}
                  item={item}
                  onJump={(page, destY) =>
                    onLocate(
                      page,
                      destY !== undefined
                        ? { x: 0.05, y: destY, width: 0.9, height: 0.02 }
                        : undefined,
                    )
                  }
                />
              ))}
            </ul>
          ) : (
            <p className="py-10 text-center text-xs text-paper-muted">{t('outline.empty')}</p>
          ))}

        {tab === 'assets' && (
          <div className="divide-y divide-[color:var(--hairline)]">
            {filteredAssets.length === 0 ? (
              <p className="py-10 text-center text-xs text-paper-muted">
                {kw ? t('panel.noMatches', { query: query.trim() }) : t('panel.noAssets')}
              </p>
            ) : (
              filteredAssets.map((asset) => {
                const pinned = pinnedIds.includes(asset.key);
                const useFigureMatte = keepFigureColor && asset.kind === 'figure';
                return (
                  <div
                    key={asset.key}
                    className="group flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-[var(--hover-wash)]"
                  >
                    {asset.imageUrl && (
                      <button
                        type="button"
                        data-figure-matte={useFigureMatte ? 'true' : 'false'}
                        onClick={() => handleOpenFullscreen(asset)}
                        title={t('lightbox.open')}
                        aria-label={t('asset.enlarge', { name: asset.label })}
                        className={clsx(
                          'relative h-11 w-14 shrink-0 overflow-hidden rounded-md border border-[color:var(--hairline)]',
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
                          style={useFigureMatte ? { filter: 'var(--fig-filter)' } : undefined}
                          className={clsx(
                            'h-full w-full object-cover',
                            !useFigureMatte && 'pdf-image',
                          )}
                        />
                        <span
                          aria-hidden="true"
                          className="absolute bottom-0.5 right-0.5 rounded bg-black/55 p-0.5 text-white opacity-0 transition group-hover:opacity-100"
                        >
                          <Maximize2 className="h-2.5 w-2.5" />
                        </span>
                      </button>
                    )}

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-paper-ink">{asset.label}</p>
                      <p className="mt-0.5 font-mono text-[10.5px] text-paper-muted">
                        {t(`kind.${asset.kind}`)} · {t('reader.page', { page: asset.pageNumber })}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {asset.imageUrl && (
                        <button
                          type="button"
                          onClick={() => handleOpenFullscreen(asset)}
                          title={t('lightbox.open')}
                          aria-label={t('asset.enlarge', { name: asset.label })}
                          className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                        >
                          <Maximize2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onPinAsset(asset)}
                        title={pinned ? t('pin.pinned') : t('assets.pin')}
                        aria-label={t('asset.pinName', { name: asset.label })}
                        className={clsx(
                          'rounded-md p-1 transition-colors',
                          pinned
                            ? 'bg-[var(--amber-soft)] text-paper-goldtext'
                            : 'text-paper-muted hover:bg-[var(--amber-soft)] hover:text-paper-goldtext',
                        )}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onLocate(asset.pageNumber, asset.cropRect)}
                        title={t('assets.source')}
                        aria-label={t('asset.jumpTo', {
                          name: asset.label,
                          page: asset.pageNumber,
                        })}
                        className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                      >
                        <LocateFixed className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'glossary' && (
          <div className="divide-y divide-[color:var(--hairline)]">
            {filteredGlossary.length === 0 ? (
              <p className="py-10 text-center text-xs text-paper-muted">
                {t('panel.glossaryEmpty')}
              </p>
            ) : (
              filteredGlossary.map((entry) => (
                <div
                  key={entry.term}
                  className="rounded-lg px-2 py-2.5 transition-colors hover:bg-[var(--hover-wash)]"
                >
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onLocate(entry.definedPage, entry.definedRect)}
                      title={t('glossary.jump')}
                      className="rounded-md bg-[var(--amber-soft)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                    >
                      {entry.term}
                    </button>
                    <span className="ml-auto font-mono text-[10.5px] text-paper-muted">
                      {t('reader.page', { page: entry.definedPage })}
                    </span>
                    <button
                      type="button"
                      onClick={() => onPinGlossary(entry)}
                      title={t('glossary.pin')}
                      aria-label={t('glossary.pin')}
                      className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--amber-soft)] hover:text-paper-goldtext"
                    >
                      <Pin className="h-3 w-3" />
                    </button>
                  </div>
                  <p className="mt-1 text-xs leading-snug text-[var(--paper-ink-2)]">
                    {entry.expansion}
                  </p>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'references' && (
          <div className="divide-y divide-[color:var(--hairline)]">
            {filteredRefs.length === 0 ? (
              <p className="py-10 text-center text-xs text-paper-muted">
                {kw ? t('panel.noMatches', { query: query.trim() }) : t('assets.noMatches')}
              </p>
            ) : (
              filteredRefs.map((ref) => (
                <div
                  key={ref.key}
                  className="flex items-start gap-2 rounded-lg px-2 py-2.5 transition-colors hover:bg-[var(--hover-wash)]"
                >
                  <span className="shrink-0 font-mono text-[11px] text-paper-muted">
                    [{ref.index}]
                  </span>
                  <button
                    type="button"
                    onClick={() => onLocate(ref.pageNumber)}
                    title={t('peek.jumpToRef')}
                    className="min-w-0 flex-1 text-left text-[11.5px] leading-relaxed text-[var(--paper-ink-2)] transition-colors hover:text-paper-ink"
                  >
                    <p className="line-clamp-3">{ref.title || ref.rawText}</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => onPinReference(ref)}
                    title={t('reference.pin')}
                    aria-label={t('reference.pin')}
                    className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--amber-soft)] hover:text-paper-goldtext"
                  >
                    <Pin className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'highlights' && (
          <div className="divide-y divide-[color:var(--hairline)]">
            {filteredHighlights.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--hover-wash)] text-paper-muted">
                  <Highlighter className="h-4 w-4" />
                </span>
                <p className="mt-2.5 text-xs leading-relaxed text-paper-muted">
                  {kw ? t('panel.noMatches', { query: query.trim() }) : t('highlight.empty')}
                </p>
              </div>
            ) : (
              filteredHighlights.map((item) => (
                <article
                  key={item.id}
                  className="rounded-lg px-2 py-2.5 transition-colors hover:bg-[var(--hover-wash)]"
                >
                  <div className="mb-1.5 flex items-center gap-1.5">
                    <span
                      data-ink={item.color}
                      aria-label={t(`highlight.${item.color}`)}
                      title={t(`highlight.${item.color}`)}
                      className="highlight-swatch h-2.5 w-2.5 shrink-0 rounded-full"
                    />
                    <button
                      type="button"
                      onClick={() => onLocate(item.pageNumber, item.rects[0])}
                      title={t('highlight.jump')}
                      className="font-mono text-[10.5px] font-medium text-paper-muted transition-colors hover:text-paper-goldtext"
                    >
                      {t('reader.page', { page: item.pageNumber })}
                    </button>

                    <div className="ml-auto flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => onLocate(item.pageNumber, item.rects[0])}
                        title={t('highlight.jump')}
                        aria-label={t('highlight.jump')}
                        className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                      >
                        <LocateFixed className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyHighlight(item.text)}
                        title={t('copy.clean')}
                        aria-label={t('copy.clean')}
                        className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteHighlight(item)}
                        title={t('highlight.delete')}
                        aria-label={t('highlight.delete')}
                        className="rounded-md p-1 text-paper-muted transition-colors hover:bg-rose-500/15 hover:text-rose-500"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onLocate(item.pageNumber, item.rects[0])}
                    className="block w-full text-left"
                  >
                    <p
                      data-ink={item.color}
                      className="line-clamp-3 border-l-2 pl-2.5 text-xs leading-relaxed text-[var(--paper-ink-2)] transition-colors hover:text-paper-ink"
                      style={{ borderColor: 'rgb(var(--highlight-ink) / 80%)' }}
                    >
                      {item.text}
                    </p>
                  </button>

                  {item.note && (
                    <div className="mt-1.5 rounded-md bg-[var(--hover-wash)] px-2.5 py-1.5 text-[11px] leading-relaxed text-paper-muted">
                      <span className="mr-1.5 font-medium text-[var(--paper-ink-2)]">
                        {t('highlight.note')}:
                      </span>
                      <span className="whitespace-pre-wrap">{item.note}</span>
                    </div>
                  )}
                </article>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
