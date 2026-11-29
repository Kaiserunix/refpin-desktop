import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from './i18n';
import {
  DEFAULT_TRANSLATE_PROFILE,
  TRANSLATE_PRESETS,
  type FullTextSearchHit,
  type ReaderSourceMode,
  type RecentPaperRecord,
  type RightSidebarTab,
  type RubyTermMode,
  type TermLookupPayload,
  type Theme,
  type TranslateTargetLang,
  type TranslateViewMode,
} from './domain/desktop';
import { desktopAdapter } from './platform/desktopAdapter';
import { useLayoutStore } from './state/layoutStore';
import { usePreferencesStore } from './state/preferencesStore';
import { useOverlayStore } from './state/overlayStore';
import { loadSavedSessionTabs, useTabsStore } from './state/tabsStore';
import {
  abortTabJob,
  openEvalPdfFromPath,
  openPdfFromFile,
  openPdfFromPath,
  openRemotePaperInput,
  openSamplePaper,
} from './services/paperSession';
import { TabBar } from './features/tabs/TabBar';
import { LandingView } from './features/reader/LandingView';
import type { RefPinLogoState } from './features/reader/RefPinLogoMark';
import { PaperWorkspace, type EvalTargetConfig } from './features/reader/PaperWorkspace';
import { TranslateSettingsDialog } from './features/translation/TranslateSettingsDialog';
import { ExplainPopover } from './features/explain/ExplainPopover';
import { FigureLightboxDialog } from './features/pinboard/FigureLightboxDialog';
import { BackupDialog } from './features/overlays/BackupDialog';
import { ShortcutsDialog } from './features/overlays/ShortcutsDialog';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { ToastViewport } from './ui/ToastViewport';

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
  const [settingsInitialTab, setSettingsInitialTab] = useState<'translation' | 'layout' | 'sync'>(
    'translation',
  );
  const fileInputRef = useRef<HTMLInputElement>(null);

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
        if (evalQuery.rightTab) {
          layout.setRightSidebarTab(evalQuery.rightTab);
        }
        const shouldOpenDock =
          !evalQuery.dockExplicitlyClosed && (evalQuery.dockOpen || Boolean(evalQuery.rightTab));
        layout.setDockCollapsed(!shouldOpenDock);

        const evalPromise = openEvalPdfFromPath(evalQuery.evalPdf, {
          page: evalQuery.page,
          scale: evalQuery.scale,
        });
        const createdTabId = useTabsStore.getState().activeTabId;
        if (createdTabId && active) {
          setEvalTarget({
            tabId: createdTabId,
            page: evalQuery.page,
            mode: evalQuery.mode,
            evalStress: evalQuery.evalStress,
            clickTerm: evalQuery.clickTerm,
            rightTab: evalQuery.rightTab,
          });
        }
        const resolvedTabId = await evalPromise;
        if (resolvedTabId && resolvedTabId !== createdTabId && active) {
          setEvalTarget({
            tabId: resolvedTabId,
            page: evalQuery.page,
            mode: evalQuery.mode,
            evalStress: evalQuery.evalStress,
            clickTerm: evalQuery.clickTerm,
            rightTab: evalQuery.rightTab,
          });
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

  // Global desktop window shortcuts: Ctrl+O open PDF, Ctrl+W close active tab, Ctrl+K command palette, ? shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        if (!event.shiftKey && key === 'o') {
          event.preventDefault();
          void handleOpenLocalPicker();
          return;
        }
        if (!event.shiftKey && key === 'w' && activeTabId) {
          event.preventDefault();
          abortTabJob(activeTabId);
          closeTab(activeTabId);
          return;
        }
        if (!event.shiftKey && key === 'k') {
          event.preventDefault();
          const overlay = useOverlayStore.getState();
          if (activeTabId) {
            overlay.setPaletteOpen(!overlay.paletteOpen);
          } else {
            window.dispatchEvent(new CustomEvent('refpin:focus-landing-search'));
          }
          return;
        }
        if (event.key === 'Tab') {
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
  }, [activeTabId, closeTab, handleOpenLocalPicker]);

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

  const handleOpenLibraryHit = useCallback(
    async (hit: FullTextSearchHit) => {
      const targetPage =
        typeof hit.pageNumber === 'number' && hit.pageNumber >= 1 ? hit.pageNumber : undefined;
      const store = useTabsStore.getState();
      const openTab = store.tabs.find((item) => item.paperHash === hit.paperHash);
      if (openTab) {
        store.activateTab(openTab.id);
        if (targetPage) {
          store.setTabViewport(openTab.id, { currentPage: targetPage });
        }
        return;
      }

      let record = recent.find((item) => item.paperHash === hit.paperHash);
      if (!record) {
        const latest = await desktopAdapter.listRecentPapers(100).catch(() => []);
        record = latest.find((item) => item.paperHash === hit.paperHash);
      }

      if (record?.sampleId) {
        await openSamplePaper(record.sampleId, { initialPage: targetPage });
      } else if (record?.filePath && desktopAdapter.isDesktop()) {
        await openPdfFromPath(record.filePath, { initialPage: targetPage });
      } else {
        showToast({ key: 'landing.reselectNotice' });
        fileInputRef.current?.click();
      }
    },
    [recent, showToast],
  );

  const handleDeleteRecent = useCallback(
    async (paperHash: string) => {
      await desktopAdapter.deletePaper(paperHash);
      await refreshRecent();
    },
    [refreshRecent],
  );

  return (
    <div className="flex h-full flex-col bg-paper-bg text-paper-ink">
      <TabBar onOpenLocalPicker={() => void handleOpenLocalPicker()} />

      <div className="relative min-h-0 flex-1">
        {activeTab ? (
          <ErrorBoundary
            key={`eb-${activeTab.id}`}
            scope="tab"
            tabName={activeTab.fileName}
            onCloseTab={() => {
              abortTabJob(activeTab.id);
              closeTab(activeTab.id);
            }}
          >
            <PaperWorkspace
              key={activeTab.id}
              tab={activeTab}
              evalTarget={evalTarget?.tabId === activeTab.id ? evalTarget : null}
              onOpenLayoutSettings={() => {
                setSettingsInitialTab('layout');
                setTranslateSettingsOpen(true);
              }}
              onOpenLibraryHit={(hit) => void handleOpenLibraryHit(hit)}
            />
          </ErrorBoundary>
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

      <TranslateSettingsDialog
        open={translateSettingsOpen}
        initialTab={settingsInitialTab}
        onClose={() => setTranslateSettingsOpen(false)}
      />
      <BackupDialog
        open={backupOpen}
        onClose={() => setBackupOpen(false)}
        onImported={() => {
          void refreshRecent();
          void usePreferencesStore.getState().hydrate();
        }}
      />
      <ShortcutsDialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />
      <FigureLightboxDialog
        item={lightboxItem}
        onClose={() => setLightboxItem(null)}
      />
      <ExplainPopover
        request={explainRequest}
        onClose={() => setExplainRequest(null)}
        onOpenSettings={() => {
          setExplainRequest(null);
          setTranslateSettingsOpen(true);
        }}
      />
      <ToastViewport />
    </div>
  );
}
