import { useEffect, useRef, useState } from 'react';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useI18n } from '../../i18n';
import type { LayoutModelStatus, LayoutModelProgress, LayoutParserConfig } from '../../domain/desktop';

export function LayoutModelSettings({ draft, onChange }: {
  draft: LayoutParserConfig;
  onChange: (config: LayoutParserConfig) => void;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<LayoutModelStatus>();
  const [progress, setProgress] = useState<LayoutModelProgress | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const progressRevision = useRef(0);
  const statusRequest = useRef(0);
  const latest = useRef({ draft, onChange });
  latest.current = { draft, onChange };
  const refresh = async () => {
    const revision = progressRevision.current;
    const request = ++statusRequest.current;
    const next = await desktopAdapter.getLayoutModelStatus();
    if (!mounted.current || request !== statusRequest.current) return;
    setStatus(next);
    if (progressRevision.current === revision) setProgress(next.progress);
    const ready = next.status === 'installed' && next.runtimeReady;
    const current = latest.current;
    const modelSha256 = next.sha256 ?? undefined;
    if (ready !== current.draft.onnxModelReady || modelSha256 !== current.draft.modelSha256) {
      current.onChange({ ...current.draft, onnxModelReady: ready, modelSha256 });
    }
  };
  useEffect(() => {
    if (!desktopAdapter.isDesktop()) return;
    mounted.current = true;
    let active = true;
    const unsubscribe = desktopAdapter.onLayoutModelProgress(event => {
      if (!active) return;
      progressRevision.current++;
      setProgress(event);
      if (['ready', 'error', 'cancelled'].includes(event.phase)) void refresh().catch(e => setError(String(e)));
    });
    void unsubscribe.then(() => { if (active) return refresh(); }).catch(e => setError(String(e)));
    return () => {
      active = false;
      mounted.current = false;
      void unsubscribe.then(stop => stop()).catch(() => { });
    };
  }, []);
  const action = async (perform: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await perform(); }
    catch (err) { if (String(err) !== 'Download cancelled') setError(String(err)); }
    finally {
      try { await refresh(); } catch (err) { setError(String(err)); }
      setBusy(false);
    }
  };
  const phase = progress?.phase;
  const loading = phase === 'downloading' || phase === 'verifying';
  const pill = loading ? phase : status?.status;
  const hasFile = status?.sha256 != null;
  const buttonClass = 'rounded-lg border border-[color:var(--hairline-strong)] px-2.5 py-1 text-xs disabled:opacity-50';
  return <section className="space-y-2 border-t border-[color:var(--hairline)] p-3 text-xs">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-medium">{t('layout.modelTitle')}</h3>
      {pill && <span role="status" className="rounded-full bg-paper-card px-2 py-0.5">{t(`layout.${pill}`)}</span>}
    </div>
    {!desktopAdapter.isDesktop() && <p>{t('sync.desktopOnly')}</p>}
    {status && <>
      <p>{status.legacyFile ? t('layout.manualModel') : status.model.name}</p>
      {!status.onnxRuntimeCompiled ? <p>{t('layout.onnxFeatureDisabled')}</p> :
        !status.runtimeReady ? <p>{t('layout.modelFallback')}</p> :
          status.status === 'installed' && <p>{t('layout.onnxCompiledReady')}</p>}
      <p className="break-all text-paper-muted">{status.localPath}</p>
      {loading && progress ? <>
        <progress aria-label={t('layout.downloading')} className="w-full" value={progress.downloadedBytes} max={progress.totalBytes} />
        <button type="button" className={buttonClass} onClick={() => void desktopAdapter.cancelLayoutModel().catch(e => setError(String(e)))}>{t('layout.modelCancel')}</button>
      </> : hasFile ? (
        <button type="button" disabled={busy} className={buttonClass} onClick={() => void action(desktopAdapter.deleteLayoutModel)}>
          {t('layout.modelDelete')}
        </button>
      ) : <>
        <label className="block text-paper-muted">{t('layout.modelMirror')}
          <input type="url" className="mt-1 block w-full rounded border bg-paper-card p-1" value={draft.modelMirrorUrl ?? ''} onChange={e => onChange({ ...draft, modelMirrorUrl: e.target.value })} />
        </label>
        <button type="button" disabled={busy} className={buttonClass} onClick={() => void action(() => desktopAdapter.downloadLayoutModel(draft.modelMirrorUrl))}>{t('layout.modelDownload', { size: (status.model.sizeBytes / 1048576).toFixed(1) })}</button>
      </>}
    </>}
    {phase === 'cancelled' && <p role="status">{t('layout.modelCancelled')}</p>}
    {desktopAdapter.isDesktop() && !loading && <button type="button" className={buttonClass} disabled={busy}
      onClick={() => void refresh().then(() => setError('')).catch(e => setError(String(e)))}>{t('layout.onnxCheckStatus')}</button>}
    {(error || phase === 'error') && <p role="alert">{error || progress?.message}</p>}
  </section>;
}
