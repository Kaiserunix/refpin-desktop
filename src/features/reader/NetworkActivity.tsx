import { useEffect, useState } from 'react';
import { desktopAdapter, flushOrderedWrites, hasFailedWrites } from '../../platform/desktopAdapter';
import { usePreferencesStore } from '../../state/preferencesStore';
import { flushPendingCanvasStateSaves, refreshSyncedAnnotations } from '../../state/tabsStore';
import { hydrateCrossCanvas } from '../../state/crossCanvasStore';
import { useI18n } from '../../i18n';
import type { DownloadProgress } from '../../domain/desktop';

export function NetworkActivity() {
  const { t } = useI18n();
  const [status, setStatus] = useState<'running' | 'retry' | null>(null);
  const [unsaved, setUnsaved] = useState(hasFailedWrites);
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({});
  useEffect(() => {
    if (!desktopAdapter.isDesktop()) return;
    let active = true,
      timer: number | undefined,
      dirty = false,
      busy = false,
      dragging = false,
      lastScroll = 0,
      backoff = 30000;
    const saveStatus = () => setUnsaved(hasFailedWrites());
    window.addEventListener('refpin-save-status', saveStatus);
    const closeListener = import('@tauri-apps/api/window').then(({getCurrentWindow}) => {
      const win = getCurrentWindow();
      return win.onCloseRequested(async event => {
        event.preventDefault();
        try { await flushPendingCanvasStateSaves(); await flushOrderedWrites(); await win.destroy(); }
        catch { if (active) saveStatus(); }
      });
    }).catch(() => () => {});
    const cfg = () => usePreferencesStore.getState().cloudSyncConfig;
    const enabled = () => cfg().autoSync && cfg().mode !== 'off';
    function schedule(ms: number) {
      window.clearTimeout(timer);
      if (active && enabled()) timer = window.setTimeout(run, ms);
    }
    async function run() {
      if (!dirty || busy || !enabled()) return;
      if (dragging || Date.now() - lastScroll < 750) {
        schedule(1000);
        return;
      }
      busy = true;
      dirty = false;
      setStatus('running');
      try {
        await flushPendingCanvasStateSaves();
        const report = await desktopAdapter.syncNow(cfg());
        if (cfg().syncNotes) await Promise.all([hydrateCrossCanvas(), refreshSyncedAnnotations()]);
        usePreferencesStore.getState().setCloudSyncConfig({ lastSyncedAt: report.syncedAt });
        backoff = 30000;
        if (active) setStatus(null);
      } catch {
        dirty = true;
        backoff = Math.min(backoff * 2, 900000);
        if (active) setStatus('retry');
      } finally {
        busy = false;
        if (dirty) schedule(backoff);
      }
    }
    const write = () => {
      if (enabled()) {
        dirty = true;
        schedule(backoff);
      }
    };
    const down = () => {
        dragging = true;
      },
      up = () => {
        dragging = false;
      },
      scroll = () => {
        lastScroll = Date.now();
      };
    const stop = desktopAdapter
      .onDownloadProgress((p) => {
        if (active)
          setDownloads((old) => {
            const next = { ...old };
            if (p.phase === 'downloading' || p.phase === 'fallback') next[p.requestId] = p;
            else delete next[p.requestId];
            return next;
          });
      })
      .catch(() => () => {});
    window.addEventListener('refpin-sync-write', write);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('wheel', scroll, { capture: true, passive: true });
    return () => {
      active = false;
      window.removeEventListener('refpin-save-status', saveStatus);
      void closeListener.then(stop => stop());
      window.clearTimeout(timer);
      void stop.then((fn) => fn());
      window.removeEventListener('refpin-sync-write', write);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', up);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('wheel', scroll, true);
    };
  }, []);
  if (!unsaved && !status && !Object.keys(downloads).length) return null;
  return (
    <aside className="absolute bottom-4 right-4 z-50 rounded-lg border bg-paper-card p-3 text-xs shadow-md">
      {unsaved && <button onClick={() => void flushOrderedWrites().catch(() => {})}>{t('storage.retry')}</button>}
      {status && <p role="status">{t(status === 'running' ? 'sync.syncing' : 'sync.retry')}</p>}
      {Object.values(downloads).map((p) => (
        <div key={p.requestId} className="flex items-center gap-2">
          <span>
            {p.phase === 'fallback' ? t('network.mirror') : p.sourceLabel} ·{' '}
            {(p.downloadedBytes / 1048576).toFixed(1)} MiB
          </span>
          <progress
            aria-label={p.sourceLabel}
            value={p.totalBytes ? p.downloadedBytes : undefined}
            max={p.totalBytes ?? undefined}
          />
          <button type="button" onClick={() => void desktopAdapter.cancelDownload(p.requestId)}>
            {t('common.cancel')}
          </button>
        </div>
      ))}
    </aside>
  );
}
