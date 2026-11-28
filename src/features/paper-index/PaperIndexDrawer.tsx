import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { ChevronRight, LocateFixed, Pin, Search, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useLayoutStore } from '../../state/layoutStore';
import type {
  GlossaryEntry,
  NormalizedRect,
  OutlineItem,
  PaperAsset,
  ReferenceEntry,
} from '../../types/paper';

interface PaperIndexDrawerProps {
  assets: PaperAsset[];
  outline: OutlineItem[];
  glossary: GlossaryEntry[];
  references: ReferenceEntry[];
  pinnedIds: string[];
  onLocate: (pageNumber: number, rect?: NormalizedRect) => void;
  onPinAsset: (asset: PaperAsset) => void;
  onPinReference: (ref: ReferenceEntry) => void;
  onPinGlossary: (entry: GlossaryEntry) => void;
}

function OutlineNode({
  item,
  onJump,
}: {
  item: OutlineItem;
  onJump: (pageNumber: number, destY?: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <li>
      <div className="flex items-center gap-1 rounded-md hover:bg-paper-bg">
        {item.children.length > 0 ? (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="p-1 text-paper-muted"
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
  assets,
  outline,
  glossary,
  references,
  pinnedIds,
  onLocate,
  onPinAsset,
  onPinReference,
  onPinGlossary,
}: PaperIndexDrawerProps) {
  const { t } = useI18n();
  const open = useLayoutStore((s) => s.drawerOpen);
  const setOpen = useLayoutStore((s) => s.setDrawerOpen);
  const [tab, setTab] = useState<'assets' | 'outline' | 'glossary' | 'references'>('assets');
  const [query, setQuery] = useState('');

  const visualAssets = useMemo(() => assets.filter((a) => a.kind !== 'section'), [assets]);
  const kw = query.trim().toLowerCase();

  const filteredAssets = useMemo(
    () =>
      !kw
        ? visualAssets
        : visualAssets.filter(
            (a) =>
              a.label.toLowerCase().includes(kw) || a.caption.toLowerCase().includes(kw),
          ),
    [visualAssets, kw],
  );

  const filteredGlossary = useMemo(
    () =>
      !kw
        ? glossary
        : glossary.filter(
            (g) =>
              g.term.toLowerCase().includes(kw) || g.expansion.toLowerCase().includes(kw),
          ),
    [glossary, kw],
  );

  const filteredRefs = useMemo(
    () =>
      !kw
        ? references
        : references.filter((r) => r.rawText.toLowerCase().includes(kw)),
    [references, kw],
  );

  if (!open) return null;

  return (
    <aside className="flex h-full w-[280px] shrink-0 flex-col border-r border-paper-border bg-paper-card">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-paper-border px-2">
        {(
          [
            ['assets', '图表', visualAssets.length],
            ['outline', '目录', outline.length],
            ['glossary', '术语', glossary.length],
            ['references', '文献', references.length],
          ] as const
        ).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
            className={clsx(
              'rounded-md px-2 py-1 text-[11px] font-medium transition',
              tab === key
                ? 'bg-paper-goldbg text-paper-goldtext'
                : 'text-paper-muted hover:bg-paper-bg hover:text-paper-ink',
            )}
          >
            {label} {count > 0 && <span className="font-mono opacity-80">{count}</span>}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label={t('common.close')}
          className="ml-auto rounded p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {tab !== 'outline' && (
        <div className="shrink-0 p-2.5 pb-1.5">
          <label className="flex items-center gap-1.5 rounded-lg border border-paper-border bg-paper-bg px-2 py-1.5 focus-within:border-paper-gold">
            <Search className="h-3.5 w-3.5 text-paper-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选…"
              className="w-full bg-transparent text-xs text-paper-ink outline-none placeholder:text-paper-muted"
            />
          </label>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {tab === 'outline' && (
          outline.length > 0 ? (
            <ul>
              {outline.map((item) => (
                <OutlineNode
                  key={item.id}
                  item={item}
                  onJump={(page, destY) =>
                    onLocate(
                      page,
                      destY !== undefined ? { x: 0.05, y: destY, width: 0.9, height: 0.02 } : undefined,
                    )
                  }
                />
              ))}
            </ul>
          ) : (
            <p className="py-8 text-center text-xs text-paper-muted">该 PDF 未包含原生目录。</p>
          )
        )}

        {tab === 'assets' && (
          <div className="space-y-1.5">
            {filteredAssets.map((asset) => (
              <div
                key={asset.key}
                className="flex items-center gap-2 rounded-lg border border-paper-border bg-paper-card p-1.5 hover:border-paper-goldborder"
              >
                {asset.imageUrl && (
                  <button
                    type="button"
                    onClick={() => onLocate(asset.pageNumber, asset.cropRect)}
                    className="h-10 w-14 shrink-0 overflow-hidden rounded border border-paper-border bg-paper-bg"
                  >
                    <img
                      src={asset.imageUrl}
                      alt={asset.label}
                      className="pdf-image h-full w-full object-cover"
                    />
                  </button>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-paper-ink">{asset.label}</p>
                  <p className="font-mono text-[11px] text-paper-muted">
                    {t(`kind.${asset.kind}`)} · P.{asset.pageNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onPinAsset(asset)}
                  className={clsx(
                    'rounded p-1 transition',
                    pinnedIds.includes(asset.key)
                      ? 'bg-paper-goldbg text-paper-goldtext'
                      : 'text-paper-muted hover:bg-paper-goldbg hover:text-paper-gold',
                  )}
                  title="钉入钉板"
                >
                  <Pin className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onLocate(asset.pageNumber, asset.cropRect)}
                  className="rounded p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
                  title="定位"
                >
                  <LocateFixed className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {tab === 'glossary' && (
          <div className="space-y-1.5">
            {filteredGlossary.map((entry) => (
              <div
                key={entry.term}
                className="rounded-lg border border-paper-border bg-paper-card p-2 hover:border-paper-goldborder"
              >
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onLocate(entry.definedPage, entry.definedRect)}
                    className="rounded border border-paper-goldborder bg-paper-goldbg px-1.5 py-0.5 font-mono text-[11px] font-semibold text-paper-goldtext"
                  >
                    {entry.term}
                  </button>
                  <span className="ml-auto font-mono text-[11px] text-paper-muted">
                    P.{entry.definedPage}
                  </span>
                  <button
                    type="button"
                    onClick={() => onPinGlossary(entry)}
                    className="rounded p-1 text-paper-muted hover:text-paper-gold"
                  >
                    <Pin className="h-3 w-3" />
                  </button>
                </div>
                <p className="mt-1 text-xs font-medium text-paper-ink">{entry.expansion}</p>
              </div>
            ))}
          </div>
        )}

        {tab === 'references' && (
          <div className="space-y-1.5">
            {filteredRefs.map((ref) => (
              <div
                key={ref.key}
                className="flex items-start gap-2 rounded-lg border border-paper-border bg-paper-card p-2 hover:border-paper-goldborder"
              >
                <span className="font-mono text-[11px] text-paper-muted">[{ref.index}]</span>
                <button
                  type="button"
                  onClick={() => onLocate(ref.pageNumber)}
                  className="min-w-0 flex-1 text-left text-[11px] leading-relaxed text-paper-ink hover:text-paper-gold"
                >
                  <p className="line-clamp-3">{ref.title || ref.rawText}</p>
                </button>
                <button
                  type="button"
                  onClick={() => onPinReference(ref)}
                  className="rounded p-1 text-paper-muted hover:text-paper-gold"
                >
                  <Pin className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
