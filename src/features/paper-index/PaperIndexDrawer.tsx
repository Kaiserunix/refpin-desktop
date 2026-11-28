import { useEffect, useMemo, useState } from 'react';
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
      <div className="flex items-center gap-1 rounded-md hover:bg-paper-bg">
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
            className="p-1 text-paper-muted hover:text-paper-ink"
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
          className="flex min-w-0 flex-1 items-center gap-2 py-1 pr-1 text-left text-xs text-paper-ink disabled:text-paper-muted"
        >
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          {item.pageNumber !== null && (
            <span className="font-mono text-[11px] text-paper-muted">{item.pageNumber}</span>
          )}
        </button>
      </div>
      {expanded && (
        <ul className="ml-2 border-l border-paper-border pl-2">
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
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const setLightboxItem = useOverlayStore((s) => s.setLightboxItem);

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

  return (
    <aside
      aria-label={t('assets.title')}
      className="flex h-full w-[296px] shrink-0 flex-col border-r border-paper-border bg-paper-card"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-paper-border px-3">
        <span className="text-xs font-semibold text-paper-ink">{t('assets.title')}</span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          title={t('assets.close')}
          aria-label={t('assets.close')}
          className="rounded p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div
        role="tablist"
        aria-label={t('assets.title')}
        className="flex shrink-0 items-center gap-0.5 border-b border-paper-border bg-paper-bg/40 px-1.5 py-1.5"
      >
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => handleSelectTab(item.key)}
            className={clsx(
              'flex min-w-0 flex-1 items-center justify-center gap-0.5 rounded-md px-1 py-1 text-[11px] font-medium transition',
              tab === item.key
                ? 'bg-paper-goldbg text-paper-goldtext shadow-sm'
                : 'text-paper-muted hover:bg-paper-bg hover:text-paper-ink',
            )}
          >
            <span className="truncate">{item.label}</span>
            {item.count > 0 && (
              <span className="font-mono text-[10px] opacity-75">{item.count}</span>
            )}
          </button>
        ))}
      </div>

      {tab !== 'outline' && (
        <div className="shrink-0 space-y-1.5 border-b border-paper-border/60 p-2.5 pb-2">
          <label className="flex items-center gap-1.5 rounded-lg border border-paper-border bg-paper-bg px-2 py-1.5 focus-within:border-paper-gold">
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
              {assetKindChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  aria-pressed={activeAssetFilter === chip.key}
                  onClick={() => setAssetFilter(chip.key)}
                  className={clsx(
                    'rounded-md px-1.5 py-0.5 text-[10px] font-medium transition',
                    activeAssetFilter === chip.key
                      ? 'bg-paper-ink text-paper-card'
                      : 'bg-paper-bg text-paper-muted hover:text-paper-ink',
                  )}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {tab === 'outline' &&
          (outline.length > 0 ? (
            <ul>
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
            <p className="py-8 text-center text-xs text-paper-muted">{t('outline.empty')}</p>
          ))}

        {tab === 'assets' && (
          <div className="space-y-1.5">
            {filteredAssets.length === 0 ? (
              <p className="py-8 text-center text-xs text-paper-muted">
                {kw ? t('panel.noMatches', { query: query.trim() }) : t('panel.noAssets')}
              </p>
            ) : (
              filteredAssets.map((asset) => {
                const pinned = pinnedIds.includes(asset.key);
                return (
                  <div
                    key={asset.key}
                    className="group flex items-center gap-2 rounded-lg border border-paper-border bg-paper-card p-1.5 transition hover:border-paper-goldborder"
                  >
                    {asset.imageUrl && (
                      <button
                        type="button"
                        onClick={() => handleOpenFullscreen(asset)}
                        title={t('lightbox.open')}
                        aria-label={t('asset.enlarge', { name: asset.label })}
                        className={clsx(
                          'relative h-11 w-14 shrink-0 overflow-hidden rounded border border-paper-border',
                          keepFigureColor ? 'bg-white' : 'bg-paper-bg',
                        )}
                      >
                        <img
                          src={asset.imageUrl}
                          alt={asset.label}
                          className={clsx(
                            'h-full w-full object-cover',
                            !keepFigureColor && 'pdf-image',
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
                      <p className="font-mono text-[11px] text-paper-muted">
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
                          className="rounded p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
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
                          'rounded p-1 transition',
                          pinned
                            ? 'bg-paper-goldbg text-paper-goldtext'
                            : 'text-paper-muted hover:bg-paper-goldbg hover:text-paper-gold',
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
                        className="rounded p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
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
          <div className="space-y-1.5">
            {filteredGlossary.length === 0 ? (
              <p className="py-8 text-center text-xs text-paper-muted">
                {t('panel.glossaryEmpty')}
              </p>
            ) : (
              filteredGlossary.map((entry) => (
                <div
                  key={entry.term}
                  className="rounded-lg border border-paper-border bg-paper-card p-2 transition hover:border-paper-goldborder"
                >
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onLocate(entry.definedPage, entry.definedRect)}
                      title={t('glossary.jump')}
                      className="rounded border border-paper-goldborder bg-paper-goldbg px-1.5 py-0.5 font-mono text-[11px] font-semibold text-paper-goldtext"
                    >
                      {entry.term}
                    </button>
                    <span className="ml-auto font-mono text-[11px] text-paper-muted">
                      {t('reader.page', { page: entry.definedPage })}
                    </span>
                    <button
                      type="button"
                      onClick={() => onPinGlossary(entry)}
                      title={t('glossary.pin')}
                      aria-label={t('glossary.pin')}
                      className="rounded p-1 text-paper-muted hover:bg-paper-goldbg hover:text-paper-gold"
                    >
                      <Pin className="h-3 w-3" />
                    </button>
                  </div>
                  <p className="mt-1 text-xs font-medium text-paper-ink">{entry.expansion}</p>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'references' && (
          <div className="space-y-1.5">
            {filteredRefs.length === 0 ? (
              <p className="py-8 text-center text-xs text-paper-muted">
                {kw ? t('panel.noMatches', { query: query.trim() }) : t('assets.noMatches')}
              </p>
            ) : (
              filteredRefs.map((ref) => (
                <div
                  key={ref.key}
                  className="flex items-start gap-2 rounded-lg border border-paper-border bg-paper-card p-2 transition hover:border-paper-goldborder"
                >
                  <span className="font-mono text-[11px] text-paper-muted">[{ref.index}]</span>
                  <button
                    type="button"
                    onClick={() => onLocate(ref.pageNumber)}
                    title={t('peek.jumpToRef')}
                    className="min-w-0 flex-1 text-left text-[11px] leading-relaxed text-paper-ink hover:text-paper-gold"
                  >
                    <p className="line-clamp-3">{ref.title || ref.rawText}</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => onPinReference(ref)}
                    title={t('reference.pin')}
                    aria-label={t('reference.pin')}
                    className="rounded p-1 text-paper-muted hover:bg-paper-goldbg hover:text-paper-gold"
                  >
                    <Pin className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'highlights' && (
          <div className="space-y-2">
            {filteredHighlights.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-4 py-8 text-center">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-dashed border-paper-border bg-paper-bg text-paper-muted">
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
                  className="rounded-lg border border-paper-border bg-paper-card p-2 transition hover:border-paper-goldborder"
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
                      className="font-mono text-[11px] font-medium text-paper-muted hover:text-paper-gold"
                    >
                      {t('reader.page', { page: item.pageNumber })}
                    </button>

                    <div className="ml-auto flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => onLocate(item.pageNumber, item.rects[0])}
                        title={t('highlight.jump')}
                        aria-label={t('highlight.jump')}
                        className="rounded p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
                      >
                        <LocateFixed className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyHighlight(item.text)}
                        title={t('copy.clean')}
                        aria-label={t('copy.clean')}
                        className="rounded p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteHighlight(item)}
                        title={t('highlight.delete')}
                        aria-label={t('highlight.delete')}
                        className="rounded p-1 text-paper-muted hover:bg-rose-500/15 hover:text-rose-500"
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
                      className="line-clamp-3 border-l-2 pl-2 text-xs leading-relaxed text-paper-ink hover:text-paper-gold"
                      style={{ borderColor: 'rgb(var(--highlight-ink) / 80%)' }}
                    >
                      {item.text}
                    </p>
                  </button>

                  {item.note && (
                    <div className="mt-1.5 rounded-md bg-paper-bg px-2 py-1.5 text-[11px] leading-relaxed text-paper-muted">
                      <span className="mr-1.5 inline-block rounded bg-paper-card px-1 py-0.5 text-[10px] font-medium text-paper-ink">
                        {t('highlight.note')}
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
