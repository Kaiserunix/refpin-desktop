import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useI18n } from '../../i18n';
import type { LayoutModelStatus, LayoutModelProgress, LayoutParserConfig } from '../../domain/desktop';

const fieldClass =
  'mt-1 block w-full rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1.5 text-xs text-paper-ink outline-none transition-colors focus:border-[color:var(--amber-line)]';
const primaryButtonClass =
  'inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)] disabled:opacity-45';
const secondaryButtonClass =
  'inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/75 px-2.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)] hover:bg-[var(--hover-wash)] disabled:opacity-45';

export function LayoutModelSettings({
  draft,
  onChange,
}: {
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
    const unsubscribe = desktopAdapter.onLayoutModelProgress((event) => {
      if (!active) return;
      progressRevision.current++;
      setProgress(event);
      if (['ready', 'error', 'cancelled'].includes(event.phase))
        void refresh().catch((e) => setError(String(e)));
    });
    void unsubscribe
      .then(() => {
        if (active) return refresh();
      })
      .catch((e) => setError(String(e)));
    return () => {
      active = false;
      mounted.current = false;
      void unsubscribe.then((stop) => stop()).catch(() => {});
    };
  }, []);

  const action = async (perform: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await perform();
    } catch (err) {
      if (String(err) !== 'Download cancelled') setError(String(err));
    } finally {
      try {
        await refresh();
      } catch (err) {
        setError(String(err));
      }
      setBusy(false);
    }
  };

  const phase = progress?.phase;
  const loading = phase === 'downloading' || phase === 'verifying';
  const pill = loading ? phase : status?.status;
  const hasFile = status?.sha256 != null;

  return (
    <section className="space-y-2.5 border-t border-[color:var(--hairline)] px-3 pb-3 pt-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-paper-ink">{t('layout.modelTitle')}</span>
        {pill && (
          <span
            role="status"
            className={clsx(
              'rounded-full px-2 py-0.5 text-[10px] font-medium',
              pill === 'installed'
                ? 'bg-[var(--amber-soft)] text-paper-goldtext'
                : 'bg-paper-card/85 text-paper-muted',
            )}
          >
            {t(`layout.${pill}`)}
          </span>
        )}
      </div>

      {!desktopAdapter.isDesktop() && (
        <p className="text-[11px] text-paper-muted">{t('sync.desktopOnly')}</p>
      )}

      {status && (
        <>
          <div className="space-y-1 text-[11px] leading-relaxed">
            <p className="font-medium text-paper-ink">
              {status.legacyFile ? t('layout.manualModel') : status.model.name}
            </p>
            {!status.onnxRuntimeCompiled ? (
              <p className="text-paper-muted">{t('layout.onnxFeatureDisabled')}</p>
            ) : !status.runtimeReady ? (
              <p className="text-paper-muted">{t('layout.modelFallback')}</p>
            ) : (
              status.status === 'installed' && (
                <p className="text-paper-goldtext">{t('layout.onnxCompiledReady')}</p>
              )
            )}
            <p className="break-all font-mono text-[10px] text-paper-muted">{status.localPath}</p>
          </div>

          {loading && progress ? (
            <div className="space-y-2">
              <progress
                aria-label={t('layout.downloading')}
                className="refpin-progress"
                value={progress.downloadedBytes}
                max={progress.totalBytes}
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() =>
                    void desktopAdapter.cancelLayoutModel().catch((e) => setError(String(e)))
                  }
                >
                  {t('layout.modelCancel')}
                </button>
                <span className="text-[10px] tabular-nums text-paper-muted">
                  {(progress.downloadedBytes / 1048576).toFixed(1)} /{' '}
                  {(progress.totalBytes / 1048576).toFixed(1)} MB
                </span>
              </div>
            </div>
          ) : hasFile ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                className={secondaryButtonClass}
                onClick={() => void action(desktopAdapter.deleteLayoutModel)}
              >
                {t('layout.modelDelete')}
              </button>
              {desktopAdapter.isDesktop() && (
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => void refresh().then(() => setError('')).catch((e) => setError(String(e)))}
                >
                  {t('layout.onnxCheckStatus')}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block text-[11px] text-paper-muted">
                <span>{t('layout.modelMirror')}</span>
                <input
                  type="url"
                  className={fieldClass}
                  value={draft.modelMirrorUrl ?? ''}
                  onChange={(e) => onChange({ ...draft, modelMirrorUrl: e.target.value })}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  className={primaryButtonClass}
                  onClick={() =>
                    void action(() => desktopAdapter.downloadLayoutModel(draft.modelMirrorUrl))
                  }
                >
                  {t('layout.modelDownload', { size: (status.model.sizeBytes / 1048576).toFixed(1) })}
                </button>
                {desktopAdapter.isDesktop() && (
                  <button
                    type="button"
                    className={secondaryButtonClass}
                    disabled={busy}
                    onClick={() =>
                      void refresh().then(() => setError('')).catch((e) => setError(String(e)))
                    }
                  >
                    {t('layout.onnxCheckStatus')}
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {phase === 'cancelled' && (
        <p role="status" className="text-[11px] text-paper-muted">
          {t('layout.modelCancelled')}
        </p>
      )}
      {desktopAdapter.isDesktop() && !status && !loading && (
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={busy}
          onClick={() => void refresh().then(() => setError('')).catch((e) => setError(String(e)))}
        >
          {t('layout.onnxCheckStatus')}
        </button>
      )}
      {(error || phase === 'error') && (
        <p
          role="alert"
          className="rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-paper-ink"
        >
          {error || progress?.message}
        </p>
      )}
    </section>
  );
}
