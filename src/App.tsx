import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { FileText } from 'lucide-react';
import { useI18n } from './i18n';
import {
  DEFAULT_TRANSLATE_PROFILE,
  TRANSLATE_PRESETS,
  type FullTextSearchHit,
  type PaperTabSession,
  type ReaderSourceMode,
  type RecentPaperRecord,
  type RightSidebarTab,
  type RubyTermMode,
  type SettingsSectionTab,
  type TermLookupPayload,
  type Theme,
  type TranslateTargetLang,
  type TranslateViewMode,
  type WorkspaceStage,
} from './domain/desktop';
import type { NormalizedRect } from './types/paper';
import { desktopAdapter } from './platform/desktopAdapter';
import { useLayoutStore } from './state/layoutStore';
import { usePreferencesStore } from './state/preferencesStore';
import { useOverlayStore } from './state/overlayStore';
import { loadSavedSessionTabs, useTabsStore } from './state/tabsStore';
import {
  openEvalPdfFromPath,
  openPdfFromFile,
  openPdfFromPath,
  openRecentLibraryPaper,
  openRemotePaperInput,
  openSamplePaper,
} from './services/paperSession';
import { TabBar } from './features/tabs/TabBar';
import { NetworkActivity } from './features/reader/NetworkActivity';
import { LandingView } from './features/reader/LandingView';
import type { RefPinLogoState } from './features/reader/RefPinLogoMark';
import {
  PaperWorkspace,
  type EvalTargetConfig,
  type PendingJumpTarget,
} from './features/reader/PaperWorkspace';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { ToastViewport } from './ui/ToastViewport';

const TranslateSettingsDialog = lazy(() =>
  import('./features/translation/TranslateSettingsDialog').then((m) => ({
    default: m.TranslateSettingsDialog,
  })),
);
const ExplainPopover = lazy(() =>
  import('./features/explain/ExplainPopover').then((m) => ({ default: m.ExplainPopover })),
);
const InfinitePinCanvas = lazy(() =>
  import('./features/pinboard/InfinitePinCanvas').then((m) => ({ default: m.InfinitePinCanvas })),
);
const FigureLightboxDialog = lazy(() =>
  import('./features/pinboard/FigureLightboxDialog').then((m) => ({
    default: m.FigureLightboxDialog,
  })),
);
const BackupDialog = lazy(() =>
  import('./features/overlays/BackupDialog').then((m) => ({ default: m.BackupDialog })),
);
const ShortcutsDialog = lazy(() =>
  import('./features/overlays/ShortcutsDialog').then((m) => ({ default: m.ShortcutsDialog })),
);

export interface RefPinEvalReadyState {
  ready: true;
  ok: boolean;
  tabId: string;
  paperHash: string | null;
  fileName: string;
  page: number;
  numPages: number;
  mode: TranslateViewMode;
  theme: Theme;
  keepFigureColor: boolean;
  evalStress: number;
  translatedBlocks: number;
  donePages: number;
  termInspected?: string | null;
  rightSidebarTab?: RightSidebarTab;
  error: string | null;
}

export interface RefPinEvalApi {
  inspectTerm: (termOrPayload: string | TermLookupPayload) => boolean;
  setMode: (mode: TranslateViewMode) => void;
  setReaderSourceMode: (mode: ReaderSourceMode) => void;
}

declare global {
  interface Window {
    __REFPIN_EVAL_READY__?: false | RefPinEvalReadyState;
    __REFPIN_EVAL_API__?: RefPinEvalApi;
  }
}

function resolveExpectedTabStage(
  tab: PaperTabSession,
  evalTarget: EvalTargetConfig | null,
): WorkspaceStage {
  if (evalTarget && evalTarget.tabId === tab.id) {
    return evalTarget.dockExplicitlyClosed
      ? 'pure'
      : evalTarget.dockOpen || evalTarget.rightTab === 'pins'
        ? 'split'
        : 'pure';
  }
  return tab.canvasStage ?? (tab.pinnedItems.length > 0 ? 'split' : 'pure');
}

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

function basenameFromPath(rawPath: string): string {
  const parts = rawPath.split(/[/\\]/);
  return parts[parts.length - 1] || rawPath;
}

function isFileDragEvent(e: DragEvent): boolean {
  const dt = e.dataTransfer;
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) return true;
  if (dt.types && Array.from(dt.types).includes('Files')) return true;
  if (dt.items && Array.from(dt.items).some((item) => item.kind === 'file')) return true;
  return false;
}

function extractDroppedPdfFiles(e: DragEvent): File[] {
  const files = Array.from(e.dataTransfer?.files ?? []);
  const pdfs = files.filter(
    (file) => /\.pdf$/i.test(file.name) || file.type === 'application/pdf',
  );
  return pdfs.length > 0 ? pdfs : [];
}

interface ParsedEvalQuery {
  evalPdf: string;
  mode: TranslateViewMode;
  theme?: Theme;
  keepFigureColor?: boolean;
  page: number;
  scale?: number;
  evalStress: number;
  targetLang: TranslateTargetLang;
  rubyTermMode: RubyTermMode;
  readerSource: ReaderSourceMode;
  clickTerm?: string;
  rightTab?: RightSidebarTab;
  dockOpen: boolean;
  dockExplicitlyClosed: boolean;
}

function parseDevEvalQuery(): ParsedEvalQuery | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const evalPdf = params.get('evalPdf')?.trim();
  if (!evalPdf) return null;

  const rawMode = params.get('mode');
  const mode: TranslateViewMode =
    rawMode === 'off' || rawMode === 'overlay' || rawMode === 'reader' || rawMode === 'split'
      ? rawMode
      : 'overlay';

  const rawTheme = params.get('theme');
  const theme: Theme | undefined =
    rawTheme === 'light' || rawTheme === 'sepia' || rawTheme === 'dark' ? rawTheme : undefined;

  const rawKeepColor = params.get('keepFigureColor');
  const keepFigureColor =
    rawKeepColor === 'false' || rawKeepColor === '0'
      ? false
      : rawKeepColor === 'true' || rawKeepColor === '1'
        ? true
        : undefined;

  const parsedPage = Number(params.get('page'));
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.trunc(parsedPage) : 1;

  const rawScale = params.get('scale');
  const parsedScale = rawScale ? Number(rawScale) : NaN;
  const scale = Number.isFinite(parsedScale) && parsedScale >= 0.5 && parsedScale <= 3 ? parsedScale : undefined;

  const rawStress = params.get('evalStress') ?? params.get('stressFactor') ?? params.get('stress');
  const parsedStress = rawStress ? Number(rawStress) : NaN;
  const evalStress =
    Number.isFinite(parsedStress) && parsedStress >= 0.5 && parsedStress <= 2.5
      ? parsedStress
      : (DEFAULT_TRANSLATE_PROFILE.stressFactor ?? 1.08);

  const rawLang = params.get('targetLang');
  const targetLang: TranslateTargetLang = rawLang === 'en' ? 'en' : 'zh-CN';

  const rawRuby = params.get('ruby') ?? params.get('rubyTermMode');
  const rubyTermMode: RubyTermMode =
    rawRuby === 'smart' || rawRuby === 'underline' || rawRuby === 'all' || rawRuby === 'off'
      ? rawRuby
      : 'smart';

  const rawReaderSource = params.get('readerSource') ?? params.get('readerSourceMode');
  const readerSource: ReaderSourceMode =
    rawReaderSource === 'bilingual' ? 'bilingual' : 'translated';

  const clickTerm = params.get('clickTerm')?.trim() || undefined;

  const rawRightTab = params.get('rightTab');
  const rightTab: RightSidebarTab | undefined =
    rawRightTab === 'terms' || rawRightTab === 'pins' ? rawRightTab : undefined;

  const rawDock = params.get('dock');
  const dockOpen = rawDock === 'open';
  const dockExplicitlyClosed = rawDock === 'closed' || rawDock === 'false' || rawDock === '0';

  return {
    evalPdf,
    mode,
    theme,
    keepFigureColor,
    page,
    scale,
    evalStress,
    targetLang,
    rubyTermMode,
    readerSource,
    clickTerm,
    rightTab,
    dockOpen,
    dockExplicitlyClosed,
  };
}

export default function App() {
  const { locale, t } = useI18n();
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const closeTab = useTabsStore((s) => s.closeTab);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;

  const translateSettingsOpen = useOverlayStore((s) => s.translateSettingsOpen);
  const setTranslateSettingsOpen = useOverlayStore((s) => s.setTranslateSettingsOpen);
  const backupOpen = useOverlayStore((s) => s.backupOpen);
  const setBackupOpen = useOverlayStore((s) => s.setBackupOpen);
  const shortcutsOpen = useOverlayStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useOverlayStore((s) => s.setShortcutsOpen);
  const lightboxItem = useOverlayStore((s) => s.lightboxItem);
  const setLightboxItem = useOverlayStore((s) => s.setLightboxItem);
  const explainRequest = useOverlayStore((s) => s.explainRequest);
  const setExplainRequest = useOverlayStore((s) => s.setExplainRequest);
  const showToast = useOverlayStore((s) => s.showToast);

  const [recent, setRecent] = useState<RecentPaperRecord[]>([]);
  const [evalTarget, setEvalTarget] = useState<EvalTargetConfig | null>(null);
  const [landingDemoState, setLandingDemoState] = useState<RefPinLogoState | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsSectionTab>('translation');
  const [workspaceDrag, setWorkspaceDrag] = useState<{ label?: string } | null>(null);
  const [pendingJump, setPendingJump] = useState<PendingJumpTarget | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const workspaceDragDepthRef = useRef(0);
  const jumpSeqRef = useRef(0);
  const prevSyncedTabRef = useRef<{ tabId: string | null; isOpening: boolean }>({
    tabId: null,
    isOpening: true,
  });

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = activeTab ? `${activeTab.fileName} — ${t('brand.name')}` : t('brand.name');
  }, [locale, t, activeTab]);

  const refreshRecent = useCallback(async () => {
    try {
      setRecent(await desktopAdapter.listRecentPapers(30));
    } catch {
      // Ignore initial db errors
    }
  }, []);

  // Hydrate preferences, handle DEV ?evalPdf harness, CLI launch files, or restore previous session tabs + activeIndex
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void (async () => {
      await usePreferencesStore.getState().hydrate();
      await refreshRecent();
      if (!active) return;

      const evalQuery = parseDevEvalQuery();
      if (!evalQuery && import.meta.env.DEV && typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const demoTheme = params.get('landingTheme') ?? params.get('theme');
        if (demoTheme === 'light' || demoTheme === 'sepia' || demoTheme === 'dark') {
          usePreferencesStore.getState().setTheme(demoTheme);
        }
        const demo = params.get('landingDemo');
        if (demo === 'empty' || demo === 'hovering' || demo === 'entering') {
          setLandingDemoState(demo);
        }
        const openSettings = params.get('openSettings');
        if (openSettings === 'translation' || openSettings === 'layout' || openSettings === 'sync') {
          setSettingsInitialTab(openSettings);
          useOverlayStore.getState().setTranslateSettingsOpen(true);
        }
      }
      if (evalQuery) {
        window.__REFPIN_EVAL_READY__ = false;
        const prefs = usePreferencesStore.getState();
        if (evalQuery.theme) prefs.setTheme(evalQuery.theme);
        if (evalQuery.keepFigureColor !== undefined) {
          prefs.setKeepFigureColor(evalQuery.keepFigureColor);
        }
        const evalPreset =
          TRANSLATE_PRESETS.find((preset) => preset.providerKind === 'deterministic_eval') ?? {
            providerKind: 'deterministic_eval' as const,
            apiBaseUrl: 'http://127.0.0.1/eval',
            model: 'deterministic-eval-v1',
          };
        prefs.setTranslateProfile({
          ...prefs.translateProfile,
          providerKind: 'deterministic_eval',
          apiBaseUrl: evalPreset.apiBaseUrl,
          apiKey: '',
          model: evalPreset.model,
          targetLang: evalQuery.targetLang,
          stressFactor: evalQuery.evalStress,
          rubyTermMode: evalQuery.rubyTermMode,
        });
        prefs.setTranslateViewMode(evalQuery.mode);

        const layout = useLayoutStore.getState();
        layout.setReaderSourceMode(evalQuery.readerSource);
        const evalStage: WorkspaceStage = evalQuery.dockExplicitlyClosed
          ? 'pure'
          : evalQuery.dockOpen || evalQuery.rightTab === 'pins'
            ? 'split'
            : 'pure';
        layout.setWorkspaceStage(evalStage);
        if (evalQuery.rightTab === 'terms') {
          layout.setRightSidebarTab('terms');
          layout.setTermSheetOpen(true);
        } else {
          if (evalQuery.rightTab) {
            layout.setRightSidebarTab(evalQuery.rightTab);
          }
          layout.setTermSheetOpen(false);
        }

        const evalPromise = openEvalPdfFromPath(evalQuery.evalPdf, {
          page: evalQuery.page,
          scale: evalQuery.scale,
        });
        const createdTabId = useTabsStore.getState().activeTabId;
        if (createdTabId && active) {
          useTabsStore.getState().setTabCanvasStage(createdTabId, evalStage, evalStage !== 'pure');
          setEvalTarget({
            tabId: createdTabId,
            page: evalQuery.page,
            mode: evalQuery.mode,
            evalStress: evalQuery.evalStress,
            clickTerm: evalQuery.clickTerm,
            rightTab: evalQuery.rightTab,
            dockOpen: evalQuery.dockOpen,
            dockExplicitlyClosed: evalQuery.dockExplicitlyClosed,
          });
        }
        const resolvedTabId = await evalPromise;
        if (resolvedTabId && active) {
          useTabsStore.getState().setTabCanvasStage(resolvedTabId, evalStage, evalStage !== 'pure');
          if (resolvedTabId !== createdTabId) {
            setEvalTarget({
              tabId: resolvedTabId,
              page: evalQuery.page,
              mode: evalQuery.mode,
              evalStress: evalQuery.evalStress,
              clickTerm: evalQuery.clickTerm,
              rightTab: evalQuery.rightTab,
              dockOpen: evalQuery.dockOpen,
              dockExplicitlyClosed: evalQuery.dockExplicitlyClosed,
            });
          }
        }
        return;
      }

      const launchFiles = await desktopAdapter.getLaunchFiles();
      if (!active) return;

      if (launchFiles.length > 0) {
        for (const path of launchFiles) void openPdfFromPath(path);
      } else {
        const session = await loadSavedSessionTabs();
        if (!active) return;
        if (session.tabs.length > 0) {
          const isDesktop = desktopAdapter.isDesktop();
          const restoredIds: Array<string | null> = [];

          for (const desc of session.tabs) {
            if (desc.filePath && isDesktop) {
              void openPdfFromPath(desc.filePath, { activate: false, persist: false });
              const found = useTabsStore.getState().findTabBySource(desc.filePath, null);
              restoredIds.push(found?.id ?? null);
            } else if (desc.sampleId) {
              void openSamplePaper(desc.sampleId, { activate: false, persist: false });
              const found = useTabsStore.getState().findTabBySource(null, desc.sampleId);
              restoredIds.push(found?.id ?? null);
            } else {
              restoredIds.push(null);
            }
          }

          const firstValidId = restoredIds.find((id): id is string => id !== null) ?? null;
          if (session.activeIndex === -1) {
            useTabsStore.getState().activateTab(null);
          } else {
            const targetId = restoredIds[session.activeIndex] ?? firstValidId;
            if (targetId) {
              useTabsStore.getState().activateTab(targetId);
            }
          }
        }
      }

      unlisten = await desktopAdapter.subscribeOpenFiles((paths) => {
        for (const path of paths) void openPdfFromPath(path);
      });
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, [refreshRecent]);

  // Global Tauri v2 window drag-drop for active workspaces (yields to LandingView Logo D fly-in when activeTabId === null)
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void (async () => {
      unlisten = await desktopAdapter.subscribeWindowDragDrop((event) => {
        if (!active) return;
        if (useTabsStore.getState().activeTabId === null) {
          setWorkspaceDrag(null);
          return;
        }
        if (event.type === 'enter' || event.type === 'over') {
          const pdfPaths = (event.paths ?? []).filter((p) => /\.pdf$/i.test(p));
          const label = pdfPaths[0] ? basenameFromPath(pdfPaths[0]) : undefined;
          setWorkspaceDrag((prev) =>
            prev && prev.label === label ? prev : { label },
          );
          return;
        }
        if (event.type === 'drop') {
          setWorkspaceDrag(null);
          const pdfPaths = (event.paths ?? []).filter((p) => /\.pdf$/i.test(p));
          for (const path of pdfPaths) {
            void openPdfFromPath(path);
          }
          return;
        }
        setWorkspaceDrag(null);
      });
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  // Clear workspace drag indicator whenever leaving workspace back to LandingView or on cancelled drag
  useEffect(() => {
    if (!activeTab) {
      workspaceDragDepthRef.current = 0;
      setWorkspaceDrag(null);
      return;
    }
    const resetDrag = () => {
      workspaceDragDepthRef.current = 0;
      setWorkspaceDrag(null);
    };
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('blur', resetDrag);
    return () => {
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('blur', resetDrag);
    };
  }, [activeTab]);

  // Per-tab cold-start stage sync whenever activeTabId changes or a newly opened tab finishes loading saved pins.
  // Runs in useLayoutEffect so layoutStore matches the newly active tab before paint and never triggers
  // a false pure -> split auto-fit transition on tab switch.
  useLayoutEffect(() => {
    if (!activeTab) {
      prevSyncedTabRef.current = { tabId: null, isOpening: false };
      return;
    }

    const prev = prevSyncedTabRef.current;
    const tabChanged = prev.tabId !== activeTab.id;
    const finishedOpening = prev.tabId === activeTab.id && prev.isOpening && !activeTab.isOpening;
    prevSyncedTabRef.current = { tabId: activeTab.id, isOpening: activeTab.isOpening };

    if (!tabChanged && !finishedOpening) return;

    const layout = useLayoutStore.getState();

    if (evalTarget && evalTarget.tabId === activeTab.id) {
      const evalStage = resolveExpectedTabStage(activeTab, evalTarget);
      if (layout.workspaceStage !== evalStage) {
        layout.setWorkspaceStage(evalStage);
      }
      if (evalTarget.rightTab === 'terms') {
        layout.setRightSidebarTab('terms');
        layout.setTermSheetOpen(true);
      }
      return;
    }

    const targetStage = resolveExpectedTabStage(activeTab, null);
    if (layout.workspaceStage !== targetStage) {
      layout.setWorkspaceStage(targetStage);
    }
    if (targetStage !== 'full' && layout.canvasScope === 'cross') {
      layout.setCanvasScope('paper');
      layout.setReturnToCompare(false);
    }
    if (
      (targetStage === 'split' || targetStage === 'full') &&
      usePreferencesStore.getState().translateViewMode === 'split'
    ) {
      usePreferencesStore.getState().setTranslateViewMode('overlay');
    }
  }, [activeTab, evalTarget]);

  // Refresh recent list whenever returning to the Home view
  useEffect(() => {
    if (!activeTab) void refreshRecent();
  }, [activeTab, refreshRecent]);

  const handleOpenLocalPicker = useCallback(async () => {
    const picked = await desktopAdapter.pickPdfFiles();
    if (picked === null) {
      fileInputRef.current?.click();
      return;
    }
    for (const path of picked) {
      void openPdfFromPath(path);
    }
  }, []);

  const handleChangeStage = useCallback(
    (stage: WorkspaceStage) => {
      const prefs = usePreferencesStore.getState();
      if ((stage === 'split' || stage === 'full') && prefs.translateViewMode === 'split') {
        prefs.setTranslateViewMode('overlay');
      }
      const layout = useLayoutStore.getState();
      if (stage === 'full' && layout.snipMode) {
        layout.setSnipMode(false);
      }
      if (stage !== 'full' && layout.canvasScope === 'cross') {
        layout.setCanvasScope('paper');
        layout.setReturnToCompare(false);
      }
      layout.setWorkspaceStage(stage);
      if (activeTabId) {
        useTabsStore
          .getState()
          .setTabCanvasStage(activeTabId, stage, stage !== 'pure' ? true : undefined);
      }
    },
    [activeTabId],
  );

  const handleOpenCommandPalette = useCallback(() => {
    const overlay = useOverlayStore.getState();
    if (activeTabId) {
      overlay.setPaletteOpen(!overlay.paletteOpen);
    } else {
      window.dispatchEvent(new CustomEvent('refpin:focus-landing-search'));
    }
  }, [activeTabId]);

  // Global HTML5 drag-drop over active workspace (yields to LandingView Logo D fly-in on Home)
  const handleAppDragEnter = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!activeTab) return;
      if (!isFileDragEvent(event)) return;
      event.preventDefault();
      workspaceDragDepthRef.current += 1;
      const firstFile = event.dataTransfer.files?.[0];
      const label = firstFile?.name && /\.pdf$/i.test(firstFile.name) ? firstFile.name : undefined;
      setWorkspaceDrag((prev) => prev ?? { label });
    },
    [activeTab],
  );

  const handleAppDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!activeTab) return;
      if (!isFileDragEvent(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setWorkspaceDrag((prev) => prev ?? {});
    },
    [activeTab],
  );

  const handleAppDragLeave = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!activeTab) return;
      if (!isFileDragEvent(event)) return;
      event.preventDefault();
      const related = event.relatedTarget as Node | null;
      if (!related || !event.currentTarget.contains(related)) {
        workspaceDragDepthRef.current = 0;
        setWorkspaceDrag(null);
        return;
      }
      workspaceDragDepthRef.current = Math.max(0, workspaceDragDepthRef.current - 1);
      if (workspaceDragDepthRef.current === 0) {
        setWorkspaceDrag(null);
      }
    },
    [activeTab],
  );

  const handleAppDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!activeTab) return;
      if (!isFileDragEvent(event)) return;
      event.preventDefault();
      workspaceDragDepthRef.current = 0;
      setWorkspaceDrag(null);
      // In Tauri desktop runtime, native subscribeWindowDragDrop handles real disk paths
      if (desktopAdapter.isDesktop()) return;
      const pdfFiles = extractDroppedPdfFiles(event);
      for (const file of pdfFiles) {
        void openPdfFromFile(file);
      }
    },
    [activeTab],
  );

  // Global desktop window shortcuts: Ctrl+O open PDF, Ctrl+W close active tab, Ctrl+K command palette, Ctrl+, settings, ? shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        const overlay = useOverlayStore.getState();
        const modalOpen =
          overlay.paletteOpen ||
          overlay.shortcutsOpen ||
          overlay.backupOpen ||
          overlay.translateSettingsOpen ||
          Boolean(overlay.lightboxItem) ||
          Boolean(overlay.explainRequest) ||
          Boolean(typeof document !== 'undefined' && document.querySelector('dialog[open]'));
        if (!event.shiftKey && key === 'o') {
          if (modalOpen) return;
          event.preventDefault();
          void handleOpenLocalPicker();
          return;
        }
        if (!event.shiftKey && key === 'w' && activeTabId) {
          if (modalOpen || isEditableElement(event.target)) return;
          event.preventDefault();
          closeTab(activeTabId);
          return;
        }
        if (!event.shiftKey && key === 'k') {
          event.preventDefault();
          handleOpenCommandPalette();
          return;
        }
        if (!event.shiftKey && event.key === ',') {
          event.preventDefault();
          if (overlay.paletteOpen) overlay.setPaletteOpen(false);
          if (overlay.shortcutsOpen) overlay.setShortcutsOpen(false);
          if (overlay.backupOpen) overlay.setBackupOpen(false);
          if (overlay.lightboxItem) overlay.setLightboxItem(null);
          if (overlay.explainRequest) overlay.setExplainRequest(null);
          setSettingsInitialTab('translation');
          overlay.setTranslateSettingsOpen(true);
          return;
        }
        if (event.key === 'Tab') {
          if (modalOpen) return;
          const { tabs: currentTabs, activeTabId: curId, activateTab } = useTabsStore.getState();
          if (currentTabs.length > 1) {
            event.preventDefault();
            const curIdx = currentTabs.findIndex((item) => item.id === curId);
            const delta = event.shiftKey ? -1 : 1;
            const nextIdx =
              curIdx < 0
                ? 0
                : (curIdx + delta + currentTabs.length) % currentTabs.length;
            activateTab(currentTabs[nextIdx].id);
          }
          return;
        }
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableElement(event.target)) return;

      if (event.key === '?') {
        event.preventDefault();
        const overlay = useOverlayStore.getState();
        overlay.setShortcutsOpen(!overlay.shortcutsOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, closeTab, handleOpenLocalPicker, handleOpenCommandPalette]);

  const handleOpenRecent = useCallback(
    (entry: RecentPaperRecord) => {
      if (entry.sampleId) {
        void openSamplePaper(entry.sampleId);
      } else if (entry.filePath && desktopAdapter.isDesktop()) {
        void openPdfFromPath(entry.filePath);
      } else {
        showToast({ key: 'landing.reselectNotice' });
        fileInputRef.current?.click();
      }
    },
    [showToast],
  );

  const showCompareBoard = useLayoutStore(s => s.canvasScope === 'cross' && s.workspaceStage === 'full');
  const handleOpenLibraryHit = useCallback(
    async (hit: FullTextSearchHit) => {
      if (hit.sourceKind.startsWith("cross_canvas_")) {
        handleChangeStage("full");
        useLayoutStore.getState().setCanvasScope("cross");
        return;
      }
      const targetPage =
        typeof hit.pageNumber === 'number' && hit.pageNumber >= 1 ? hit.pageNumber : undefined;
      const tabId = await openRecentLibraryPaper(hit.paperHash, {
        initialPage: targetPage,
        activate: true,
      });
      if (!tabId) {
        showToast({ key: 'landing.reselectNotice' });
        fileInputRef.current?.click();
        return;
      }
      if (hit.sourceKind === 'canvas_group' || hit.sourceKind === 'canvas_edge') {
        useTabsStore.getState().setTabCanvasStage(tabId, 'full', true);
        useLayoutStore.getState().setCanvasScope('paper');
        useLayoutStore.getState().setWorkspaceStage('full');
      }
      if (targetPage) {
        if (useLayoutStore.getState().workspaceStage === 'full') {
          useTabsStore.getState().setTabCanvasStage(tabId, 'split', true);
          useLayoutStore.getState().setCanvasScope('paper');
          useLayoutStore.getState().setWorkspaceStage('split');
        }
        setPendingJump({
          tabId,
          pageNumber: targetPage,
          assetId: hit.assetId ?? undefined,
          seq: ++jumpSeqRef.current,
        });
      }
    },
    [showToast, handleChangeStage],
  );

  const handleJumpCrossPaper = useCallback(
    async (paperHash: string, pageNumber: number, rect?: NormalizedRect) => {
      const prefs = usePreferencesStore.getState();
      if (prefs.translateViewMode === 'split') {
        prefs.setTranslateViewMode('overlay');
      }

      const tabsStore = useTabsStore.getState();
      const layout = useLayoutStore.getState();
      const openTab = tabsStore.tabs.find((item) => item.paperHash === paperHash);

      if (openTab) {
        tabsStore.setTabCanvasStage(openTab.id, 'split', true);
        layout.setReturnToCompare(true);
        layout.setCanvasScope('paper');
        layout.setWorkspaceStage('split');
        tabsStore.activateTab(openTab.id);
        tabsStore.setTabViewport(openTab.id, { currentPage: pageNumber });
        setPendingJump({
          tabId: openTab.id,
          pageNumber,
          rect,
          seq: ++jumpSeqRef.current,
        });
        return;
      }

      const reopenedTabId = await openRecentLibraryPaper(paperHash, {
        initialPage: pageNumber,
        activate: true,
      });
      if (!reopenedTabId) {
        showToast({ key: 'landing.reselectNotice' });
        fileInputRef.current?.click();
        return;
      }

      useTabsStore.getState().setTabCanvasStage(reopenedTabId, 'split', true);
      const latestLayout = useLayoutStore.getState();
      latestLayout.setReturnToCompare(true);
      latestLayout.setCanvasScope('paper');
      latestLayout.setWorkspaceStage('split');
      setPendingJump({
        tabId: reopenedTabId,
        pageNumber,
        rect,
        seq: ++jumpSeqRef.current,
      });
    },
    [showToast],
  );

  const handleDeleteRecent = useCallback(
    async (paperHash: string) => {
      await desktopAdapter.deletePaper(paperHash);
      await refreshRecent();
    },
    [refreshRecent],
  );

  return (
    <div
      onDragEnter={handleAppDragEnter}
      onDragOver={handleAppDragOver}
      onDragLeave={handleAppDragLeave}
      onDrop={handleAppDrop}
      className="relative flex h-full flex-col bg-paper-bg text-paper-ink"
    >
      <NetworkActivity/>
      <TabBar
        onOpenLocalPicker={() => void handleOpenLocalPicker()}
        onChangeStage={handleChangeStage}
        onOpenCommandPalette={handleOpenCommandPalette}
        onOpenBackup={() => setBackupOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenSettings={() => {
          setSettingsInitialTab('translation');
          setTranslateSettingsOpen(true);
        }}
      />

      <div className="relative min-h-0 flex-1">
        {activeTab ? (
          <ErrorBoundary
            key={`eb-${activeTab.id}`}
            scope="tab"
            tabName={activeTab.fileName}
            onCloseTab={() => {
              closeTab(activeTab.id);
            }}
          >
            <PaperWorkspace
              key={activeTab.id}
              tab={activeTab}
              initialStage={resolveExpectedTabStage(activeTab, evalTarget)}
              evalTarget={evalTarget?.tabId === activeTab.id ? evalTarget : null}
              pendingJump={pendingJump?.tabId === activeTab.id ? pendingJump : null}
              onConsumePendingJump={() => setPendingJump(null)}
              onOpenLayoutSettings={() => {
                setSettingsInitialTab('layout');
                setTranslateSettingsOpen(true);
              }}
              onOpenLibraryHit={(hit) => void handleOpenLibraryHit(hit)}
              onJumpCrossPaper={(hash, page, rect) => void handleJumpCrossPaper(hash, page, rect)}
            />
          </ErrorBoundary>
        ) : showCompareBoard ? (
          <Suspense fallback={null}>
            <button className="absolute right-4 top-2 z-20" onClick={() => handleChangeStage("pure")}>{t("common.close")}</button>
            <InfinitePinCanvas currentPage={1} citations={[]} assetsMap={{}} items={[]} onPinAsset={() => {}}
              onUnpin={() => {}} onToggleCollapse={() => {}} onJump={() => {}} onExpandCrop={() => {}} onResetCrop={() => {}}
              onJumpCrossPaper={handleJumpCrossPaper} />
          </Suspense>
        ) : (
          <LandingView
            recent={recent}
            onPickLocal={() => void handleOpenLocalPicker()}
            onDropFile={(file) => void openPdfFromFile(file)}
            onDropPaths={(paths) => {
              for (const path of paths) void openPdfFromPath(path);
            }}
            onOpenSample={(id) => void openSamplePaper(id)}
            onOpenRecent={handleOpenRecent}
            onOpenLibraryHit={(hit) => void handleOpenLibraryHit(hit)}
            onDeleteRecent={(hash) => void handleDeleteRecent(hash)}
            onOpenRemote={openRemotePaperInput}
            onOpenSearchSettings={() => {
              setSettingsInitialTab('search');
              setTranslateSettingsOpen(true);
            }}
            onOpenTranslateSettings={() => {
              setSettingsInitialTab('translation');
              setTranslateSettingsOpen(true);
            }}
            onOpenBackup={() => setBackupOpen(true)}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            demoState={landingDemoState}
          />
        )}
      </div>

      {/* Subtle quiet optical drop rim + ghost indicator when dragging PDF over an active workspace */}
      {activeTab && workspaceDrag !== null && (
        <div
          data-workspace-drop-overlay="true"
          aria-hidden="true"
          style={{
            boxShadow:
              'inset 0 0 0 1.5px rgb(var(--paper-gold-rgb) / 56%), inset 0 0 48px rgb(var(--paper-gold-rgb) / 14%)',
          }}
          className="pointer-events-none fixed inset-0 z-50 flex items-start justify-center pt-16"
        >
          <div className="inline-flex items-center gap-2 rounded-xl border border-[color:var(--amber-line)] bg-[var(--surface-elevated)] px-4 py-2 text-xs font-medium text-paper-ink shadow-[var(--card-shadow-hover)] backdrop-blur-[16px]">
            <FileText className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
            <span className="max-w-[280px] truncate">
              {workspaceDrag.label ?? t('tabs.openPdf')}
            </span>
          </div>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          for (const file of files) void openPdfFromFile(file);
          e.target.value = '';
        }}
      />

      <Suspense fallback={null}>
        {translateSettingsOpen && (
          <TranslateSettingsDialog
            open={translateSettingsOpen}
            initialTab={settingsInitialTab}
            onClose={() => setTranslateSettingsOpen(false)}
          />
        )}
        {backupOpen && (
          <BackupDialog
            open={backupOpen}
            onClose={() => setBackupOpen(false)}
            onImported={() => {
              void refreshRecent();
              void usePreferencesStore.getState().hydrate();
            }}
          />
        )}
        {shortcutsOpen && (
          <ShortcutsDialog
            open={shortcutsOpen}
            onClose={() => setShortcutsOpen(false)}
          />
        )}
        {lightboxItem && (
          <FigureLightboxDialog
            item={lightboxItem}
            onClose={() => setLightboxItem(null)}
          />
        )}
        {explainRequest && (
          <ExplainPopover
            request={explainRequest}
            onClose={() => setExplainRequest(null)}
            onOpenSettings={() => {
              setExplainRequest(null);
              setTranslateSettingsOpen(true);
            }}
          />
        )}
      </Suspense>
      <ToastViewport />
    </div>
  );
}
