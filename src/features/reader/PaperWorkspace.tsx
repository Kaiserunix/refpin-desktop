import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Loader2, Search, X } from 'lucide-react';
import type { PaperTabSession } from '../../domain/desktop';
import { recropPageRegion } from '../../engine/assetExtractor';
import { getCachedPageLines, searchPageLines } from '../../engine/pageLinesCache';
import { buildStudyNotesMarkdown, exportStudyPackZip } from '../../services/noteExporter';
import { useDesktopTranslation } from '../../services/useDesktopTranslation';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import type { GlossaryEntry, NormalizedRect, PaperAsset, ReaderMention, ReferenceEntry } from '../../types/paper';
import { PaperIndexDrawer } from '../paper-index/PaperIndexDrawer';
import { CitationPeekCard, type PeekTrigger } from '../peek/CitationPeekCard';
import { PinDock } from '../pinboard/PinDock';
import { BilingualSidePane } from '../translation/BilingualSidePane';
import { PdfViewport, type PdfViewportHandle } from './PdfViewport';
import { TopBar } from './TopBar';

interface PaperWorkspaceProps {
  tab: PaperTabSession;
}

export function PaperWorkspace({ tab }: PaperWorkspaceProps) {
  const viewerRef = useRef<PdfViewportHandle>(null);
  const saveTimerRef = useRef<number>();
  const latestScrollTopRef = useRef(tab.scrollTop);

  const translateMode = usePreferencesStore((s) => s.translateViewMode);
  const translateProfile = usePreferencesStore((s) => s.translateProfile);
  const bilingualWidth = useLayoutStore((s) => s.bilingualWidth);
  const showToast = useOverlayStore((s) => s.showToast);
  const setTranslateSettingsOpen = useOverlayStore((s) => s.setTranslateSettingsOpen);

  const [hoverTrigger, setHoverTrigger] = useState<PeekTrigger | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const [exporting, setExporting] = useState(false);

  const translation = useDesktopTranslation({
    pdfDoc: tab.pdfDoc,
    paperHash: tab.paperHash,
    paperTitle: tab.fileName.replace(/\.pdf$/i, ''),
    numPages: tab.numPages,
    currentPage: tab.currentPage,
    mode: translateMode,
    profile: translateProfile,
    glossaryMap: tab.glossaryMap,
    onMissingConfig: () => setTranslateSettingsOpen(true),
  });

  const cachedLines = tab.pdfDoc ? getCachedPageLines(tab.pdfDoc) : undefined;
  const searchMatches = useMemo(
    () => searchPageLines(cachedLines, searchOpen ? searchQuery : ''),
    [cachedLines, searchOpen, searchQuery],
  );

  // Debounced SQLite reading-progress persistence (zero impact on scroll FPS)
  const schedulePersistProgress = useCallback(() => {
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      const current = useTabsStore.getState().tabs.find((t) => t.id === tab.id);
      if (!current?.paperHash || !current.pdfDoc) return;
      void desktopAdapter.upsertPaper({
        paperHash: current.paperHash,
        filePath: current.filePath,
        fileName: current.fileName,
        sampleId: current.sampleId,
        numPages: current.numPages,
        lastPage: current.currentPage,
        lastScrollTop: latestScrollTopRef.current,
        scale: current.scale,
        lastOpenedAt: Date.now(),
        pinCount: current.pinnedItems.length,
      });
    }, 800);
  }, [tab.id]);

  useEffect(() => () => window.clearTimeout(saveTimerRef.current), []);

  // Reader-scoped shortcuts: Ctrl+F search, [ index, ] pin dock, Alt+Left/Right history, Esc close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setHoverTrigger(null);
        return;
      }
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        const pos = useTabsStore
          .getState()
          .navigateHistory(tab.id, e.key === 'ArrowLeft' ? 'back' : 'forward');
        if (pos) viewerRef.current?.scrollToPosition(pos.pageNumber, pos.scrollTop, true, pos.highlightRect);
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        useLayoutStore.getState().setDrawerOpen(!useLayoutStore.getState().drawerOpen);
      } else if (e.key === ']') {
        e.preventDefault();
        useLayoutStore.getState().toggleDockCollapsed();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab.id]);

  const assetsList = useMemo(
    () =>
      Object.values(tab.assetsMap).sort(
        (a, b) => a.pageNumber - b.pageNumber || a.cropRect.y - b.cropRect.y,
      ),
    [tab.assetsMap],
  );
  const referencesList = useMemo(
    () => Object.values(tab.referencesMap).sort((a, b) => a.index - b.index),
    [tab.referencesMap],
  );
  const glossaryList = useMemo(
    () =>
      Object.values(tab.glossaryMap).sort(
        (a, b) => a.definedPage - b.definedPage || a.definedRect.y - b.definedRect.y,
      ),
    [tab.glossaryMap],
  );
  const pinnedIds = useMemo(() => tab.pinnedItems.map((i) => i.id), [tab.pinnedItems]);

  const handleJump = useCallback(
    (pageNumber: number, rect?: NormalizedRect, sourceRect?: NormalizedRect, sourcePage?: number) => {
      const viewer = viewerRef.current;
      if (!viewer) return;
      const origin = {
        pageNumber: sourcePage ?? tab.currentPage,
        scrollTop: viewer.getScrollTop(),
        highlightRect: sourceRect,
      };
      const target = viewer.scrollToPosition(pageNumber, rect, true);
      if (target) {
        useTabsStore.getState().recordJump(tab.id, origin, {
          ...target,
          pageNumber,
          highlightRect: rect,
        });
      }
      setHoverTrigger(null);
    },
    [tab.id, tab.currentPage],
  );

  const handlePinAsset = useCallback(
    (asset: PaperAsset) => {
      const added = useTabsStore.getState().pinAsset(tab.id, asset);
      useLayoutStore.getState().setDockCollapsed(false);
      showToast(added ? `已钉住 ${asset.label}` : `${asset.label} 已在钉板中`);
    },
    [tab.id, showToast],
  );

  const handlePinReference = useCallback(
    (ref: ReferenceEntry) => {
      const added = useTabsStore.getState().pinReference(tab.id, ref);
      useLayoutStore.getState().setDockCollapsed(false);
      showToast(added ? `已钉住文献 [${ref.index}]` : `文献 [${ref.index}] 已在钉板中`);
    },
    [tab.id, showToast],
  );

  const handlePinGlossary = useCallback(
    (entry: GlossaryEntry) => {
      const added = useTabsStore.getState().pinGlossary(tab.id, entry);
      useLayoutStore.getState().setDockCollapsed(false);
      showToast(added ? `已钉住术语 ${entry.term}` : `术语 ${entry.term} 已在钉板中`);
    },
    [tab.id, showToast],
  );

  const handleExpandCrop = useCallback(
    async (id: string, direction: 'up' | 'down') => {
      const item = tab.pinnedItems.find((p) => p.id === id);
      if (!item?.cropRect || !tab.pdfDoc) return;
      const delta = 0.06;
      const { x, y, width, height } = item.cropRect;
      const nextY = direction === 'up' ? Math.max(0, y - delta) : y;
      const addedUp = y - nextY;
      const nextHeight =
        direction === 'up' ? Math.min(1 - nextY, height + addedUp) : Math.min(1 - y, height + delta);
      const nextRect: NormalizedRect = { x, y: nextY, width, height: nextHeight };
      try {
        const imageUrl = await recropPageRegion(tab.pdfDoc, item.pageNumber, nextRect);
        useTabsStore.getState().updatePinnedCrop(tab.id, id, nextRect, imageUrl);
      } catch {
        showToast('裁切扩展失败');
      }
    },
    [tab.id, tab.pdfDoc, tab.pinnedItems, showToast],
  );

  const handleResetCrop = useCallback(
    async (id: string) => {
      const item = tab.pinnedItems.find((p) => p.id === id);
      if (!item?.originalCropRect) return;
      if (item.originalImageUrl) {
        useTabsStore.getState().resetPinnedCrop(tab.id, id);
        return;
      }
      if (!tab.pdfDoc) return;
      try {
        const img = await recropPageRegion(tab.pdfDoc, item.pageNumber, item.originalCropRect);
        useTabsStore.getState().resetPinnedCrop(tab.id, id, img);
      } catch {
        showToast('还原裁切失败');
      }
    },
    [tab.id, tab.pdfDoc, tab.pinnedItems, showToast],
  );

  const handleExportMarkdown = useCallback(async () => {
    try {
      const md = buildStudyNotesMarkdown({
        fileName: tab.fileName,
        numPages: tab.numPages,
        currentPage: tab.currentPage,
        pinnedItems: tab.pinnedItems,
        highlights: tab.highlights,
        backlinksMap: tab.backlinksMap,
        glossaryMap: tab.glossaryMap,
      });
      await navigator.clipboard.writeText(md);
      showToast('已复制 Markdown 精读笔记（可直接发给 AI 做 PPT/总结）');
    } catch {
      showToast('复制失败');
    }
  }, [tab, showToast]);

  const handleExportZip = useCallback(async () => {
    if (!tab.pdfDoc || exporting) return;
    setExporting(true);
    try {
      await exportStudyPackZip(
        {
          fileName: tab.fileName,
          numPages: tab.numPages,
          currentPage: tab.currentPage,
          pinnedItems: tab.pinnedItems,
          highlights: tab.highlights,
          backlinksMap: tab.backlinksMap,
          glossaryMap: tab.glossaryMap,
        },
        tab.pdfDoc,
      );
      showToast('已导出 AI 图文学习包 (.zip)');
    } catch {
      showToast('导出 ZIP 失败');
    } finally {
      setExporting(false);
    }
  }, [tab, exporting, showToast]);

  const handleMentionHover = useCallback((mention: ReaderMention, anchorEl: HTMLElement) => {
    setHoverTrigger((prev) => (prev?.locked ? prev : { mention, anchorEl }));
  }, []);
  const handleMentionLeave = useCallback(() => {
    setHoverTrigger((prev) => (prev?.locked ? prev : null));
  }, []);
  const handleMentionClick = useCallback((mention: ReaderMention, anchorEl: HTMLElement) => {
    setHoverTrigger({ mention, anchorEl, locked: true });
  }, []);

  if (tab.isOpening) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-paper-bg">
        <Loader2 className="h-6 w-6 animate-spin text-paper-gold" />
        <p className="text-xs text-paper-ink">正在打开 {tab.fileName}…</p>
      </div>
    );
  }

  if (tab.error || !tab.pdfDoc) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-paper-bg px-6 text-center">
        <p className="text-sm font-semibold text-paper-ink">无法打开 {tab.fileName}</p>
        <p className="max-w-md text-xs text-paper-muted">{tab.error || '文档句柄不可用'}</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <TopBar
        fileName={tab.fileName}
        numPages={tab.numPages}
        currentPage={tab.currentPage}
        scale={tab.scale}
        isParsing={tab.isParsing}
        parseProgress={tab.parseProgress}
        assetCount={assetsList.length + glossaryList.length + referencesList.length}
        pinCount={tab.pinnedItems.length}
        translating={translation.running}
        translatedPages={translation.donePages}
        onJumpPage={(p) => handleJump(p)}
        onZoom={(s) => {
          useTabsStore.getState().setTabViewport(tab.id, { scale: s });
          schedulePersistProgress();
        }}
        onFitWidth={() => {
          const fit = viewerRef.current?.getFitWidthScale();
          if (fit) {
            useTabsStore.getState().setTabViewport(tab.id, { scale: fit });
            schedulePersistProgress();
          }
        }}
        onToggleSearch={() => setSearchOpen((v) => !v)}
        onOpenTranslateSettings={() => setTranslateSettingsOpen(true)}
        onExportMarkdown={() => void handleExportMarkdown()}
        onExportZip={() => void handleExportZip()}
        exporting={exporting}
      />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <PaperIndexDrawer
          assets={assetsList}
          outline={tab.outline}
          glossary={glossaryList}
          references={referencesList}
          pinnedIds={pinnedIds}
          onLocate={(page, rect) => handleJump(page, rect)}
          onPinAsset={handlePinAsset}
          onPinReference={handlePinReference}
          onPinGlossary={handlePinGlossary}
        />

        <main className="relative min-h-0 min-w-0 flex-1">
          {searchOpen && (
            <div className="absolute right-4 top-3 z-30 flex items-center gap-1.5 rounded-xl border border-paper-border bg-paper-card px-2.5 py-1.5 text-xs shadow-float">
              <Search className="h-3.5 w-3.5 text-paper-muted" />
              <input
                autoFocus
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setMatchIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchMatches.length) {
                    setMatchIndex((i) => (i + (e.shiftKey ? -1 : 1) + searchMatches.length) % searchMatches.length);
                  }
                }}
                placeholder="搜索全文…"
                className="w-44 bg-transparent text-paper-ink outline-none"
              />
              <span className="font-mono text-[11px] text-paper-muted">
                {searchMatches.length ? `${matchIndex + 1}/${searchMatches.length}` : '0'}
              </span>
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {tab.historyVisible && tab.jumpHistory.length > 0 && (
            <div className="absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-paper-border bg-paper-card/95 px-2 py-1 text-xs shadow-float backdrop-blur">
              <button
                type="button"
                disabled={tab.historyCursor <= 0}
                onClick={() => {
                  const pos = useTabsStore.getState().navigateHistory(tab.id, 'back');
                  if (pos) viewerRef.current?.scrollToPosition(pos.pageNumber, pos.scrollTop, true, pos.highlightRect);
                }}
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-paper-ink hover:bg-paper-bg disabled:opacity-30"
              >
                <ArrowLeft className="h-3.5 w-3.5 text-paper-gold" /> 返回原行
              </button>
              <button
                type="button"
                disabled={tab.historyCursor >= tab.jumpHistory.length}
                onClick={() => {
                  const pos = useTabsStore.getState().navigateHistory(tab.id, 'forward');
                  if (pos) viewerRef.current?.scrollToPosition(pos.pageNumber, pos.scrollTop, true, pos.highlightRect);
                }}
                className="rounded-full p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink disabled:opacity-30"
                aria-label="前进"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => useTabsStore.getState().dismissHistory(tab.id)}
                className="rounded-full p-1 text-paper-muted hover:text-paper-ink"
                aria-label="关闭返回条"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <PdfViewport
            ref={viewerRef}
            pdfDoc={tab.pdfDoc}
            scale={tab.scale}
            initialPage={tab.currentPage}
            initialScrollTop={tab.scrollTop}
            citationsByPage={tab.citationsByPage}
            glossaryMentionsByPage={tab.glossaryMentionsByPage}
            highlights={tab.highlights}
            searchMatches={searchMatches}
            activeMatch={searchMatches[matchIndex]}
            showTranslationOverlay={translateMode === 'overlay'}
            translatedBlocksByPage={translation.blocksByPage}
            onPageChange={(page) => {
              useTabsStore.getState().setTabViewport(tab.id, { currentPage: page });
              schedulePersistProgress();
            }}
            onScaleChange={(s) => {
              useTabsStore.getState().setTabViewport(tab.id, { scale: s });
              schedulePersistProgress();
            }}
            onScrollTopChange={(top) => {
              latestScrollTopRef.current = top;
              schedulePersistProgress();
            }}
            onMentionHover={handleMentionHover}
            onMentionLeave={handleMentionLeave}
            onMentionClick={handleMentionClick}
          />
        </main>

        {translateMode === 'split' && (
          <BilingualSidePane
            currentPage={tab.currentPage}
            numPages={tab.numPages}
            width={bilingualWidth}
            translation={translation}
            onJumpToRect={(p, r) => handleJump(p, r)}
            onOpenSettings={() => setTranslateSettingsOpen(true)}
          />
        )}

        <PinDock
          currentPage={tab.currentPage}
          citations={tab.citationsByPage[tab.currentPage] ?? []}
          assetsMap={tab.assetsMap}
          items={tab.pinnedItems}
          onPinAsset={handlePinAsset}
          onUnpin={(id) => useTabsStore.getState().unpinItem(tab.id, id)}
          onToggleCollapse={(id) => useTabsStore.getState().togglePinCollapse(tab.id, id)}
          onMove={(id, delta) => useTabsStore.getState().movePinnedItem(tab.id, id, delta)}
          onJump={(p, r) => handleJump(p, r)}
          onExpandCrop={(id, dir) => void handleExpandCrop(id, dir)}
          onResetCrop={(id) => void handleResetCrop(id)}
          onClear={() => {
            const prev = useTabsStore.getState().clearPinnedItems(tab.id);
            if (!prev.length) return;
            showToast(`已清空 ${prev.length} 项钉选`, {
              label: '撤销',
              run: () => {
                useTabsStore.getState().restorePinnedItems(tab.id, prev);
                useOverlayStore.getState().clearToast();
              },
            });
          }}
        />
      </div>

      <CitationPeekCard
        trigger={hoverTrigger}
        assetsMap={tab.assetsMap}
        referencesMap={tab.referencesMap}
        glossaryMap={tab.glossaryMap}
        pinnedIds={pinnedIds}
        onPinAsset={handlePinAsset}
        onPinReference={handlePinReference}
        onPinGlossary={handlePinGlossary}
        onJump={handleJump}
        onDismiss={() => setHoverTrigger(null)}
      />
    </div>
  );
}
