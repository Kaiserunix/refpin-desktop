import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, Loader2, Search, X } from 'lucide-react';
import type { PaperTabSession, Theme, TranslateViewMode } from '../../domain/desktop';
import { recropPageRegion } from '../../engine/assetExtractor';
import { getCachedPageLines, searchPageLines } from '../../engine/pageLinesCache';
import { useI18n } from '../../i18n';
import { buildStudyNotesMarkdown, exportStudyPackZip } from '../../services/noteExporter';
import { useDesktopTranslation } from '../../services/useDesktopTranslation';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import type {
  GlossaryEntry,
  Highlight,
  NormalizedRect,
  PaperAsset,
  ReaderMention,
  ReferenceEntry,
} from '../../types/paper';
import { HighlightPopover } from '../annotations/HighlightPopover';
import { SelectionToolbar } from '../annotations/SelectionToolbar';
import {
  CommandPaletteDialog,
  type CommandPaletteAction,
} from '../overlays/CommandPaletteDialog';
import { PaperIndexDrawer } from '../paper-index/PaperIndexDrawer';
import { CitationPeekCard, type PeekTrigger } from '../peek/CitationPeekCard';
import { PinDock } from '../pinboard/PinDock';
import { BilingualSidePane } from '../translation/BilingualSidePane';
import { PdfViewport, type PdfViewportHandle } from './PdfViewport';
import { TopBar } from './TopBar';

export interface EvalTargetConfig {
  tabId: string;
  page: number;
  mode: TranslateViewMode;
  evalStress: number;
}

interface PaperWorkspaceProps {
  tab: PaperTabSession;
  evalTarget?: EvalTargetConfig | null;
}

const NEXT_TRANSLATE_MODE: Record<TranslateViewMode, TranslateViewMode> = {
  off: 'overlay',
  overlay: 'reader',
  reader: 'split',
  split: 'off',
};

const NEXT_THEME: Record<Theme, Theme> = {
  light: 'sepia',
  sepia: 'dark',
  dark: 'light',
};

function isEditableElement(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  );
}

export function PaperWorkspace({ tab, evalTarget }: PaperWorkspaceProps) {
  const { t } = useI18n();
  const viewerRef = useRef<PdfViewportHandle>(null);
  const mainRef = useRef<HTMLElement>(null);
  const saveTimerRef = useRef<number>();
  const latestScrollTopRef = useRef(tab.scrollTop);

  const theme = usePreferencesStore((s) => s.theme);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const readingRulerEnabled = usePreferencesStore((s) => s.readingRulerEnabled);
  const translateMode = usePreferencesStore((s) => s.translateViewMode);
  const translateProfile = usePreferencesStore((s) => s.translateProfile);

  const bilingualWidth = useLayoutStore((s) => s.bilingualWidth);
  const snipMode = useLayoutStore((s) => s.snipMode);

  const paletteOpen = useOverlayStore((s) => s.paletteOpen);
  const setPaletteOpen = useOverlayStore((s) => s.setPaletteOpen);
  const showToast = useOverlayStore((s) => s.showToast);
  const setTranslateSettingsOpen = useOverlayStore((s) => s.setTranslateSettingsOpen);
  const setBackupOpen = useOverlayStore((s) => s.setBackupOpen);
  const setShortcutsOpen = useOverlayStore((s) => s.setShortcutsOpen);

  const [hoverTrigger, setHoverTrigger] = useState<PeekTrigger | null>(null);
  const [highlightTarget, setHighlightTarget] = useState<{
    id: string;
    anchorEl: HTMLElement;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const [exporting, setExporting] = useState(false);

  const paperTitle = useMemo(() => tab.fileName.replace(/\.pdf$/i, ''), [tab.fileName]);

  const activeHighlight = useMemo(() => {
    if (!highlightTarget) return null;
    const found = tab.highlights.find((h) => h.id === highlightTarget.id);
    return found ? { highlight: found, anchorEl: highlightTarget.anchorEl } : null;
  }, [highlightTarget, tab.highlights]);

  const handleMissingConfig = useCallback(
    () => setTranslateSettingsOpen(true),
    [setTranslateSettingsOpen],
  );

  const translationParams = {
    tabId: tab.id,
    pdfDoc: tab.pdfDoc,
    paperHash: tab.paperHash,
    paperTitle,
    numPages: tab.numPages,
    currentPage: tab.currentPage,
    mode: translateMode,
    profile: translateProfile,
    glossaryMap: tab.glossaryMap,
    assetsMap: tab.assetsMap,
    refRange: tab.refRange ?? undefined,
    docIsTwoCol: tab.docIsTwoCol,
    zonesByPage: tab.zonesByPage,
    citationsByPage: tab.citationsByPage,
    glossaryMentionsByPage: tab.glossaryMentionsByPage,
    onMissingConfig: handleMissingConfig,
  };
  const translation = useDesktopTranslation(translationParams);

  const cachedLines = tab.pdfDoc ? getCachedPageLines(tab.pdfDoc) : undefined;
  const searchMatches = useMemo(
    () => searchPageLines(cachedLines, searchOpen ? searchQuery : ''),
    [cachedLines, searchOpen, searchQuery],
  );

  // Exit transient snip mode when switching away from this workspace
  useEffect(() => {
    return () => {
      useLayoutStore.getState().setSnipMode(false);
    };
  }, []);

  // DEV-only headless CDP eval readiness marker (`window.__REFPIN_EVAL_READY__`)
  useEffect(() => {
    if (!import.meta.env.DEV || !evalTarget || evalTarget.tabId !== tab.id) return;

    if (tab.error) {
      window.__REFPIN_EVAL_READY__ = {
        ready: true,
        ok: false,
        tabId: tab.id,
        paperHash: tab.paperHash,
        fileName: tab.fileName,
        page: evalTarget.page,
        numPages: tab.numPages,
        mode: translateMode,
        theme,
        keepFigureColor,
        evalStress: evalTarget.evalStress,
        translatedBlocks: 0,
        donePages: translation.donePages,
        error: tab.error,
      };
      return;
    }

    if (tab.isOpening || tab.isParsing || !tab.pdfDoc) return;

    const targetPage = Math.min(tab.numPages || 1, Math.max(1, evalTarget.page));
    const pageBlocks = translation.blocksByPage[targetPage];
    const hasPageBlocks = Array.isArray(pageBlocks);
    const allBlocksSettled =
      hasPageBlocks &&
      pageBlocks.length > 0 &&
      pageBlocks.every((b) => Boolean(b.translated || b.error));
    const translationReady =
      translateMode === 'off' ||
      allBlocksSettled ||
      (!translation.running && (translation.donePages >= 1 || Boolean(translation.error)));

    if (!translationReady) return;

    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    let pollTimer = 0;
    const deadline = Date.now() + 2500;

    const publish = () => {
      if (cancelled) return;
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (cancelled) return;
          window.__REFPIN_EVAL_READY__ = {
            ready: true,
            ok: !translation.error,
            tabId: tab.id,
            paperHash: tab.paperHash,
            fileName: tab.fileName,
            page: targetPage,
            numPages: tab.numPages,
            mode: translateMode,
            theme,
            keepFigureColor,
            evalStress: evalTarget.evalStress,
            translatedBlocks: pageBlocks?.filter((b) => Boolean(b.translated)).length ?? 0,
            donePages: translation.donePages,
            error: translation.error,
          };
        });
      });
    };

    const waitForCanvas = () => {
      if (cancelled) return;
      const canvas = mainRef.current?.querySelector<HTMLCanvasElement>(
        `[data-page="${targetPage}"] canvas`,
      );
      if ((canvas && canvas.width > 0 && canvas.height > 0) || Date.now() >= deadline) {
        publish();
        return;
      }
      pollTimer = window.setTimeout(waitForCanvas, 50);
    };

    waitForCanvas();

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.clearTimeout(pollTimer);
    };
  }, [
    evalTarget,
    tab.id,
    tab.error,
    tab.isOpening,
    tab.isParsing,
    tab.pdfDoc,
    tab.paperHash,
    tab.fileName,
    tab.numPages,
    tab.zonesByPage,
    translateMode,
    theme,
    keepFigureColor,
    translation.blocksByPage,
    translation.running,
    translation.donePages,
    translation.error,
  ]);

  // Debounced SQLite reading-progress persistence (zero impact on scroll FPS)
  const schedulePersistProgress = useCallback(() => {
    if (evalTarget) return;
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      const current = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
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
  }, [tab.id, evalTarget]);

  useEffect(() => () => window.clearTimeout(saveTimerRef.current), []);

  // Reader-scoped shortcuts:
  // Ctrl+K palette, Ctrl+F search, T translate mode, R ruler, S snip, G keepFigureColor,
  // [ index drawer, ] pin dock, Alt+Left/Right jump history, Esc close overlays/snip
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'k') {
          e.preventDefault();
          const overlay = useOverlayStore.getState();
          overlay.setPaletteOpen(!overlay.paletteOpen);
          return;
        }
        if (lower === 'f') {
          e.preventDefault();
          setSearchOpen((v) => !v);
          return;
        }
      }

      if (e.key === 'Escape') {
        setSearchOpen(false);
        setHoverTrigger(null);
        setHighlightTarget(null);
        if (useLayoutStore.getState().snipMode) {
          useLayoutStore.getState().setSnipMode(false);
        }
        return;
      }

      if (isEditableElement(e.target)) return;

      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        const pos = useTabsStore
          .getState()
          .navigateHistory(tab.id, e.key === 'ArrowLeft' ? 'back' : 'forward');
        if (pos) viewerRef.current?.scrollToPosition(pos.pageNumber, pos.scrollTop, true, pos.highlightRect);
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const overlay = useOverlayStore.getState();
      if (
        overlay.translateSettingsOpen ||
        overlay.paletteOpen ||
        overlay.shortcutsOpen ||
        overlay.backupOpen ||
        Boolean(overlay.lightboxItem)
      ) {
        return;
      }

      const lower = e.key.toLowerCase();
      if (e.key === '[') {
        e.preventDefault();
        useLayoutStore.getState().toggleDrawer();
      } else if (e.key === ']') {
        e.preventDefault();
        useLayoutStore.getState().toggleDockCollapsed();
      } else if (lower === 't') {
        e.preventDefault();
        const prefs = usePreferencesStore.getState();
        prefs.setTranslateViewMode(NEXT_TRANSLATE_MODE[prefs.translateViewMode]);
      } else if (lower === 'r') {
        e.preventDefault();
        const prefs = usePreferencesStore.getState();
        prefs.setReadingRulerEnabled(!prefs.readingRulerEnabled);
      } else if (lower === 's') {
        e.preventDefault();
        useLayoutStore.getState().toggleSnipMode();
      } else if (lower === 'g') {
        e.preventDefault();
        const prefs = usePreferencesStore.getState();
        prefs.setKeepFigureColor(!prefs.keepFigureColor);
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
      showToast(
        added
          ? { key: 'dock.pinnedName', params: { name: asset.label } }
          : { key: 'dock.alreadyPinned' },
      );
    },
    [tab.id, showToast],
  );

  const handlePinReference = useCallback(
    (ref: ReferenceEntry) => {
      const added = useTabsStore.getState().pinReference(tab.id, ref);
      useLayoutStore.getState().setDockCollapsed(false);
      showToast(
        added
          ? { key: 'dock.pinnedRef', params: { index: ref.index } }
          : { key: 'dock.alreadyPinnedRef', params: { index: ref.index } },
      );
    },
    [tab.id, showToast],
  );

  const handlePinGlossary = useCallback(
    (entry: GlossaryEntry) => {
      const added = useTabsStore.getState().pinGlossary(tab.id, entry);
      useLayoutStore.getState().setDockCollapsed(false);
      showToast(
        added
          ? { key: 'dock.pinnedTerm', params: { term: entry.term } }
          : { key: 'dock.alreadyPinnedTerm', params: { term: entry.term } },
      );
    },
    [tab.id, showToast],
  );

  const handleSnip = useCallback(
    async (pageNumber: number, rect: NormalizedRect) => {
      useLayoutStore.getState().setSnipMode(false);
      if (!tab.pdfDoc) return;
      try {
        const imageUrl = await recropPageRegion(tab.pdfDoc, pageNumber, rect);
        useTabsStore.getState().pinSnip(tab.id, { pageNumber, cropRect: rect, imageUrl });
        useLayoutStore.getState().setDockCollapsed(false);
        showToast({ key: 'snip.pinned' });
      } catch {
        showToast({ key: 'snip.failed' });
      }
    },
    [tab.id, tab.pdfDoc, showToast],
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
        showToast({ key: 'crop.extendFailed' });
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
        showToast({ key: 'crop.resetFailed' });
      }
    },
    [tab.id, tab.pdfDoc, tab.pinnedItems, showToast],
  );

  const handleDeleteHighlight = useCallback(
    (id: string) => {
      const removed = useTabsStore
        .getState()
        .tabs.find((item) => item.id === tab.id)
        ?.highlights.find((h) => h.id === id);
      useTabsStore.getState().deleteHighlight(tab.id, id);
      setHighlightTarget((prev) => (prev?.id === id ? null : prev));
      if (removed) {
        showToast(
          { key: 'highlight.deleted' },
          {
            label: { key: 'common.undo' },
            run: () => {
              useTabsStore.getState().restoreHighlight(tab.id, removed);
              useOverlayStore.getState().clearToast();
            },
          },
        );
      }
    },
    [tab.id, showToast],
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
      showToast({ key: 'notes.copied' });
    } catch {
      showToast({ key: 'notes.copyFailed' });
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
      showToast({ key: 'reader.exportZipDone' });
    } catch {
      showToast({ key: 'reader.exportZipFailed' });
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
  const handleHighlightClick = useCallback((highlight: Highlight, anchorEl: HTMLElement) => {
    setHighlightTarget({ id: highlight.id, anchorEl });
  }, []);

  const paletteActions = useMemo<CommandPaletteAction[]>(
    () => [
      {
        id: 'toggle-translate',
        label: t('palette.toggleTranslate'),
        shortcut: 'T',
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setTranslateViewMode(NEXT_TRANSLATE_MODE[prefs.translateViewMode]);
        },
      },
      {
        id: 'toggle-theme',
        label: t('palette.toggleTheme'),
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setTheme(NEXT_THEME[prefs.theme]);
        },
      },
      {
        id: 'toggle-figure-color',
        label: t('palette.toggleFigureColor'),
        shortcut: 'G',
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setKeepFigureColor(!prefs.keepFigureColor);
        },
      },
      {
        id: 'toggle-ruler',
        label: t('palette.toggleRuler'),
        shortcut: 'R',
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setReadingRulerEnabled(!prefs.readingRulerEnabled);
        },
      },
      {
        id: 'toggle-snip',
        label: t('palette.toggleSnip'),
        shortcut: 'S',
        run: () => useLayoutStore.getState().toggleSnipMode(),
      },
      {
        id: 'open-translate-settings',
        label: t('palette.openTranslateSettings'),
        run: () => setTranslateSettingsOpen(true),
      },
      {
        id: 'open-backup',
        label: t('palette.openBackup'),
        run: () => setBackupOpen(true),
      },
      {
        id: 'open-shortcuts',
        label: t('palette.openShortcuts'),
        shortcut: '?',
        run: () => setShortcutsOpen(true),
      },
      {
        id: 'export-markdown',
        label: t('palette.exportMarkdown'),
        run: () => void handleExportMarkdown(),
      },
      {
        id: 'export-zip',
        label: t('palette.exportZip'),
        run: () => void handleExportZip(),
      },
    ],
    [
      t,
      setTranslateSettingsOpen,
      setBackupOpen,
      setShortcutsOpen,
      handleExportMarkdown,
      handleExportZip,
    ],
  );

  if (tab.isOpening) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-paper-bg">
        <Loader2 className="h-6 w-6 animate-spin text-paper-gold" />
        <p className="text-xs text-paper-ink">
          {t('reader.openingFile', { name: tab.fileName })}
        </p>
      </div>
    );
  }

  if (tab.error || !tab.pdfDoc) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-paper-bg px-6 text-center">
        <p className="text-sm font-semibold text-paper-ink">
          {t('reader.openErrorTitle', { name: tab.fileName })}
        </p>
        <p className="max-w-md text-xs text-paper-muted">
          {tab.error || t('reader.docHandleMissing')}
        </p>
      </div>
    );
  }

  const indexDrawerProps = {
    tabId: tab.id,
    assets: assetsList,
    outline: tab.outline,
    glossary: glossaryList,
    references: referencesList,
    highlights: tab.highlights,
    pinnedIds,
    onLocate: (page: number, rect?: NormalizedRect) => handleJump(page, rect),
    onPinAsset: handlePinAsset,
    onPinReference: handlePinReference,
    onPinGlossary: handlePinGlossary,
    onDeleteHighlight: handleDeleteHighlight,
  };

  const viewportProps = {
    pdfDoc: tab.pdfDoc,
    scale: tab.scale,
    initialPage: tab.currentPage,
    initialScrollTop: tab.scrollTop,
    citationsByPage: tab.citationsByPage,
    glossaryMentionsByPage: tab.glossaryMentionsByPage,
    highlights: tab.highlights,
    searchMatches,
    activeMatch: searchMatches[matchIndex],
    showTranslationOverlay: translateMode === 'overlay',
    translatedBlocksByPage: translation.blocksByPage,
    zonesByPage: tab.zonesByPage,
    keepFigureColor,
    snipMode,
    readingRulerEnabled,
    onSnip: (pageNumber: number, rect: NormalizedRect) => void handleSnip(pageNumber, rect),
    onCancelSnip: () => useLayoutStore.getState().setSnipMode(false),
    onHighlightClick: handleHighlightClick,
    onRetryBlock: translation.retryBlock,
    onPageChange: (page: number) => {
      useTabsStore.getState().setTabViewport(tab.id, { currentPage: page });
      schedulePersistProgress();
    },
    onScaleChange: (s: number) => {
      useTabsStore.getState().setTabViewport(tab.id, { scale: s });
      schedulePersistProgress();
    },
    onScrollTopChange: (top: number) => {
      latestScrollTopRef.current = top;
      schedulePersistProgress();
    },
    onMentionHover: handleMentionHover,
    onMentionLeave: handleMentionLeave,
    onMentionClick: handleMentionClick,
  };

  const bilingualPaneProps = {
    tabId: tab.id,
    currentPage: tab.currentPage,
    numPages: tab.numPages,
    width: bilingualWidth,
    translation,
    paperHash: tab.paperHash ?? undefined,
    onJumpToRect: (p: number, r: NormalizedRect) => handleJump(p, r),
    onOpenSettings: () => setTranslateSettingsOpen(true),
    onMentionHover: handleMentionHover,
    onMentionLeave: handleMentionLeave,
    onMentionClick: handleMentionClick,
  };

  const pinDockProps = {
    tabId: tab.id,
    currentPage: tab.currentPage,
    citations: tab.citationsByPage[tab.currentPage] ?? [],
    assetsMap: tab.assetsMap,
    items: tab.pinnedItems,
    paperHash: tab.paperHash ?? undefined,
    paperTitle,
    onPinAsset: handlePinAsset,
    onUnpin: (id: string) => useTabsStore.getState().unpinItem(tab.id, id),
    onToggleCollapse: (id: string) => useTabsStore.getState().togglePinCollapse(tab.id, id),
    onRename: (id: string, nextTitle: string) =>
      useTabsStore.getState().renamePinnedItem(tab.id, id, nextTitle),
    onMove: (id: string, delta: -1 | 1) => useTabsStore.getState().movePinnedItem(tab.id, id, delta),
    onJump: (p: number, r?: NormalizedRect) => handleJump(p, r),
    onExpandCrop: (id: string, dir: 'up' | 'down') => void handleExpandCrop(id, dir),
    onResetCrop: (id: string) => void handleResetCrop(id),
    onClear: () => {
      const prev = useTabsStore.getState().clearPinnedItems(tab.id);
      if (!prev.length) return;
      showToast(
        { key: 'dock.cleared', params: { count: prev.length } },
        {
          label: { key: 'common.undo' },
          run: () => {
            useTabsStore.getState().restorePinnedItems(tab.id, prev);
            useOverlayStore.getState().clearToast();
          },
        },
      );
    },
  };

  const peekCardProps = {
    tabId: tab.id,
    trigger: hoverTrigger,
    assetsMap: tab.assetsMap,
    referencesMap: tab.referencesMap,
    glossaryMap: tab.glossaryMap,
    pinnedIds,
    paperHash: tab.paperHash ?? undefined,
    paperTitle,
    onPinAsset: handlePinAsset,
    onPinReference: handlePinReference,
    onPinGlossary: handlePinGlossary,
    onJump: handleJump,
    onDismiss: () => setHoverTrigger(null),
  };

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
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenTranslateSettings={() => setTranslateSettingsOpen(true)}
        onOpenBackup={() => setBackupOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onExportMarkdown={() => void handleExportMarkdown()}
        onExportZip={() => void handleExportZip()}
        exporting={exporting}
      />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <PaperIndexDrawer {...indexDrawerProps} />

        <main ref={mainRef} className="relative min-h-0 min-w-0 flex-1">
          {searchOpen && (
            <div className="absolute right-4 top-3 z-30 flex items-center gap-1 rounded-xl border border-paper-border bg-paper-card px-2.5 py-1.5 text-xs shadow-float">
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
                    setMatchIndex(
                      (i) => (i + (e.shiftKey ? -1 : 1) + searchMatches.length) % searchMatches.length,
                    );
                  }
                }}
                placeholder={t('reader.searchPlaceholder')}
                className="w-44 bg-transparent text-paper-ink outline-none"
              />
              <span className="font-mono text-[11px] text-paper-muted">
                {searchMatches.length ? `${matchIndex + 1}/${searchMatches.length}` : '0'}
              </span>
              {searchMatches.length > 0 && (
                <>
                  <button
                    type="button"
                    aria-label={t('search.previous')}
                    onClick={() =>
                      setMatchIndex((i) => (i - 1 + searchMatches.length) % searchMatches.length)
                    }
                    className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('search.next')}
                    onClick={() => setMatchIndex((i) => (i + 1) % searchMatches.length)}
                    className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                aria-label={t('common.close')}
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
                <ArrowLeft className="h-3.5 w-3.5 text-paper-gold" /> {t('reader.backToLine')}
              </button>
              <button
                type="button"
                disabled={tab.historyCursor >= tab.jumpHistory.length}
                onClick={() => {
                  const pos = useTabsStore.getState().navigateHistory(tab.id, 'forward');
                  if (pos) viewerRef.current?.scrollToPosition(pos.pageNumber, pos.scrollTop, true, pos.highlightRect);
                }}
                className="rounded-full p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink disabled:opacity-30"
                aria-label={t('history.forward')}
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => useTabsStore.getState().dismissHistory(tab.id)}
                className="rounded-full p-1 text-paper-muted hover:text-paper-ink"
                aria-label={t('reader.closeReturnBar')}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <PdfViewport ref={viewerRef} {...viewportProps} />

          <SelectionToolbar
            tabId={tab.id}
            paperHash={tab.paperHash}
            paperTitle={paperTitle}
            containerRef={mainRef}
            glossaryMap={tab.glossaryMap}
            onHighlight={(pages, color, note) => {
              useTabsStore.getState().addHighlights(tab.id, pages, color, note);
            }}
            onExplain={(request) => {
              useOverlayStore.getState().setExplainRequest(request);
            }}
          />

          <HighlightPopover
            highlight={activeHighlight?.highlight ?? null}
            anchorEl={activeHighlight?.anchorEl ?? null}
            onSave={(id, color, note) => {
              useTabsStore.getState().updateHighlight(tab.id, id, { color, note });
              setHighlightTarget(null);
            }}
            onDelete={handleDeleteHighlight}
            onClose={() => setHighlightTarget(null)}
          />
        </main>

        {translateMode === 'split' && <BilingualSidePane {...bilingualPaneProps} />}

        <PinDock {...pinDockProps} />
      </div>

      <CitationPeekCard {...peekCardProps} />

      <CommandPaletteDialog
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        assets={assetsList}
        outline={tab.outline}
        glossary={glossaryList}
        references={referencesList}
        highlights={tab.highlights}
        numPages={tab.numPages}
        actions={paletteActions}
        onJumpPage={(page, rect) => handleJump(page, rect)}
        onPinAsset={handlePinAsset}
        onPinReference={handlePinReference}
        onPinGlossary={handlePinGlossary}
      />
    </div>
  );
}
