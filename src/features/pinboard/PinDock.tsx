import clsx from 'clsx';
import { BookOpenText, PanelRightClose, Pin } from 'lucide-react';
import type { RightSidebarTab } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { useLayoutStore } from '../../state/layoutStore';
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
import { InfinitePinCanvas } from './InfinitePinCanvas';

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
  onJumpCrossPaper?: (paperHash: string, pageNumber: number, rect?: NormalizedRect) => void;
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
  className?: string;
}

export function PinDock({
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
  onOpenSettings,
  glossaryMap,
  backlinksMap,
  glossaryMentionsByPage,
  onPinGlossary,
  tabId,
  paperHash,
  paperTitle,
  className,
}: PinDockProps) {
  const { t } = useI18n();
  const dockWidth = useLayoutStore((s) => s.dockWidth);
  const dockCollapsed = useLayoutStore((s) => s.dockCollapsed);
  const workspaceStage = useLayoutStore((s) => s.workspaceStage);
  const setDockCollapsed = useLayoutStore((s) => s.setDockCollapsed);
  const rightSidebarTab = useLayoutStore((s) => s.rightSidebarTab);
  const setRightSidebarTab = useLayoutStore((s) => s.setRightSidebarTab);
  const openTermSidebar = useLayoutStore((s) => s.openTermSidebar);
  const hasActiveTerm = useTabsStore((s) => {
    const resolvedId = tabId ?? s.activeTabId;
    if (!resolvedId) return false;
    return Boolean(s.tabs.find((tab) => tab.id === resolvedId)?.activeTermLookup);
  });

  // Compact rail when collapsed in pure stage (keeps legacy collapsed rail & tests compatible)
  if (dockCollapsed && workspaceStage === 'pure') {
    return (
      <aside
        aria-label={t('dock.title')}
        data-right-dock-collapsed="true"
        className="flex h-full w-9 shrink-0 flex-col items-center gap-1.5 border-l border-[color:var(--hairline)] bg-paper-card/90 py-2"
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

  // Minimal legacy standalone compatibility branch when Term Inspector is hosted via PinDock in tests
  if (workspaceStage === 'pure' && rightSidebarTab === 'terms') {
    return (
      <aside
        style={{ width: dockWidth }}
        className="relative flex h-full min-h-0 shrink-0 flex-col border-l border-[color:var(--hairline)] bg-paper-bg"
      >
        <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-[color:var(--hairline)] px-2.5">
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
            className="flex min-w-0 items-center gap-0.5 rounded-lg border border-[color:var(--hairline)] bg-paper-card p-0.5"
          >
            <button
              type="button"
              role="tab"
              id="right-dock-tab-terms"
              aria-selected={true}
              aria-controls="right-dock-panel-terms"
              onClick={() => setRightSidebarTab('terms')}
              className="inline-flex items-center gap-1 rounded-md bg-paper-goldbg px-2 py-0.5 text-[11px] font-medium text-paper-goldtext shadow-sm ring-1 ring-paper-goldborder transition"
            >
              <BookOpenText className="h-3 w-3 shrink-0" />
              <span className="truncate">{t('dock.tabTerms')}</span>
            </button>

            <button
              type="button"
              role="tab"
              id="right-dock-tab-pins"
              aria-selected={false}
              aria-controls="right-dock-panel-pins"
              onClick={() => setRightSidebarTab('pins')}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-paper-muted transition hover:text-paper-ink"
            >
              <Pin className="h-3 w-3 shrink-0" />
              <span className="truncate">{t('dock.tabPins')}</span>
              <span className="font-mono text-[10.5px] opacity-80">({items.length})</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setDockCollapsed(true)}
            title={t('dock.collapse')}
            aria-label={t('dock.collapse')}
            className="ml-auto rounded-md p-1 text-paper-muted transition hover:bg-paper-card hover:text-paper-ink"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
          </button>
        </div>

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
      </aside>
    );
  }

  // Primary v3 Infinite Pin Canvas (direct zero-chrome host)
  return (
    <InfinitePinCanvas
      tabId={tabId}
      paperHash={paperHash}
      paperTitle={paperTitle}
      currentPage={currentPage}
      citations={citations}
      assetsMap={assetsMap}
      items={items}
      onPinAsset={onPinAsset}
      onUnpin={onUnpin}
      onToggleCollapse={onToggleCollapse}
      onJump={onJump}
      onJumpCrossPaper={onJumpCrossPaper}
      onExpandCrop={onExpandCrop}
      onResetCrop={onResetCrop}
      onRename={onRename}
      className={clsx(
        'min-w-[310px] flex-1',
        className,
        workspaceStage === 'split' && 'max-[1199px]:!min-w-[300px]',
      )}
    />
  );
}
