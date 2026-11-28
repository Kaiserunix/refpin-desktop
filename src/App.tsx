import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from './i18n';
import type { RecentPaperRecord } from './domain/desktop';
import { desktopAdapter } from './platform/desktopAdapter';
import { usePreferencesStore } from './state/preferencesStore';
import { useOverlayStore } from './state/overlayStore';
import { loadSavedSessionTabs, useTabsStore } from './state/tabsStore';
import {
  abortTabJob,
  openPdfFromFile,
  openPdfFromPath,
  openRemotePaperInput,
  openSamplePaper,
} from './services/paperSession';
import { TabBar } from './features/tabs/TabBar';
import { LandingView } from './features/reader/LandingView';
import { PaperWorkspace } from './features/reader/PaperWorkspace';
import { TranslateSettingsDialog } from './features/translation/TranslateSettingsDialog';
import { ToastViewport } from './ui/ToastViewport';

export default function App() {
  const { locale } = useI18n();
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const closeTab = useTabsStore((s) => s.closeTab);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;

  const translateSettingsOpen = useOverlayStore((s) => s.translateSettingsOpen);
  const setTranslateSettingsOpen = useOverlayStore((s) => s.setTranslateSettingsOpen);
  const showToast = useOverlayStore((s) => s.showToast);

  const [recent, setRecent] = useState<RecentPaperRecord[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = activeTab ? `${activeTab.fileName} — RefPin` : 'RefPin · 浮页';
  }, [locale, activeTab]);

  const refreshRecent = useCallback(async () => {
    try {
      setRecent(await desktopAdapter.listRecentPapers(30));
    } catch {
      // Ignore initial db errors
    }
  }, []);

  // Hydrate preferences, open CLI launch files, or restore previous session tabs
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void (async () => {
      await usePreferencesStore.getState().hydrate();
      await refreshRecent();

      const launchFiles = await desktopAdapter.getLaunchFiles();
      if (!active) return;

      if (launchFiles.length > 0) {
        for (const path of launchFiles) void openPdfFromPath(path);
      } else {
        const session = await loadSavedSessionTabs();
        if (!active) return;
        for (const desc of session.tabs) {
          if (desc.filePath && desktopAdapter.isDesktop()) {
            void openPdfFromPath(desc.filePath);
          } else if (desc.sampleId) {
            void openSamplePaper(desc.sampleId);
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

  // Global desktop window shortcuts: Ctrl+O open PDF, Ctrl+W close current tab
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === 'o') {
        event.preventDefault();
        void handleOpenLocalPicker();
      } else if (key === 'w' && activeTabId) {
        event.preventDefault();
        abortTabJob(activeTabId);
        closeTab(activeTabId);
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
        showToast('请在本地重新选择该 PDF 文件以恢复进度。');
        fileInputRef.current?.click();
      }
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
    <div className="flex h-full flex-col bg-paper-bg text-paper-ink">
      <TabBar onOpenLocalPicker={() => void handleOpenLocalPicker()} />

      <div className="relative min-h-0 flex-1">
        {activeTab ? (
          <PaperWorkspace key={activeTab.id} tab={activeTab} />
        ) : (
          <LandingView
            recent={recent}
            onPickLocal={() => void handleOpenLocalPicker()}
            onDropFile={(file) => void openPdfFromFile(file)}
            onOpenSample={(id) => void openSamplePaper(id)}
            onOpenRecent={handleOpenRecent}
            onDeleteRecent={(hash) => void handleDeleteRecent(hash)}
            onOpenRemote={openRemotePaperInput}
            onOpenTranslateSettings={() => setTranslateSettingsOpen(true)}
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
        onClose={() => setTranslateSettingsOpen(false)}
      />
      <ToastViewport />
    </div>
  );
}
