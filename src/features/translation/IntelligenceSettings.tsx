import { useEffect, useState } from 'react';
import { desktopAdapter as desktop } from '../../platform/desktopAdapter';
import type { SchedulerConfig, SchedulerStatus, UsageSummary, UpdateReport } from '../../domain/intelligence';
import { useI18n } from '../../i18n';
import { usePreferencesStore } from '../../state/preferencesStore';
import { Secret } from './LocalNetworkSettings';

const field = 'mt-1 block w-full rounded border border-[color:var(--hairline)] bg-paper-card px-2 py-1.5';
const button = 'rounded border border-[color:var(--hairline)] px-2.5 py-1.5 hover:bg-[var(--hover-wash)]';

export function IntelligenceSettings({
  config,
  change,
}: {
  config: SchedulerConfig | null;
  change: (c: SchedulerConfig) => void;
}) {
  const { t } = useI18n();
  const saved = usePreferencesStore(state => state.schedulerConfig);
  const [usage, setUsage] = useState<UsageSummary>();
  const [status, setStatus] = useState<SchedulerStatus>();
  const [update, setUpdate] = useState<UpdateReport>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | undefined;
    void desktop
      .watchScheduler((s) => {
        if (live) setStatus(s);
      })
      .then((stop) => {
        if (!live) return stop();
        unlisten = stop;
        return desktop.schedulerStatus().then((s) => {
          if (live) setStatus(s);
        });
      })
      .catch(() => {});
    void desktop
      .usageSummary()
      .then((v) => {
        if (live) setUsage(v);
      })
      .catch(() => {});
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);
  const usageRows: [string, UsageSummary['total']][] = usage
    ? [
        [t('intelligence.today'), usage.today],
        [t('intelligence.total'), usage.total],
        ...Object.entries(usage.perModel),
      ]
    : [];
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    try {
      await work();
    } catch {
      setNotice(t('intelligence.failed'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="my-4 space-y-3 border-t border-[color:var(--hairline)] pt-3">
      <details>
        <summary className="cursor-pointer font-medium">{t('intelligence.scheduler')}</summary>
        {config && (
          <div className="my-2 grid grid-cols-2 gap-2">
            {(['fastModel', 'strongModel'] as const).map((k) => (
              <label key={k}>
                {t(`intelligence.${k}`)}
                <input
                  className={field}
                  value={config[k]}
                  placeholder={t('intelligence.primary')}
                  onChange={(e) => change({ ...config, [k]: e.target.value })}
                />
              </label>
            ))}
            {(['rpm', 'tpm', 'inputUsdPerMillion', 'outputUsdPerMillion'] as const).map((k) => (
              <label key={k}>
                {t(`intelligence.${k}`)}
                <input
                  className={field}
                  type="number"
                  min={k === 'rpm' || k === 'tpm' ? 1 : 0}
                  step={k === 'rpm' || k === 'tpm' ? 1 : 'any'}
                  value={config[k]}
                  onChange={(e) => change({ ...config, [k]: Number(e.target.value) })}
                />
              </label>
            ))}
            {config.strongModel.trim() &&
              (['strongInputUsdPerMillion', 'strongOutputUsdPerMillion'] as const).map((k) => (
                <label key={k}>
                  {t(`intelligence.${k}`)}
                  <input
                    className={field}
                    type="number"
                    min={0}
                    step="any"
                    placeholder={String(
                      k === 'strongInputUsdPerMillion'
                        ? config.inputUsdPerMillion
                        : config.outputUsdPerMillion,
                    )}
                    value={config[k] ?? ''}
                    onChange={(e) =>
                      change({ ...config, [k]: e.target.value === '' ? null : Number(e.target.value) })
                    }
                  />
                </label>
              ))}
          </div>
        )}
        {status && (
          <p className="my-2" role="status">
            {t('intelligence.queue', { queued: status.queued, running: status.running })} ·{' '}
            {t(
              status.offline
                ? 'intelligence.offline'
                : status.paused
                  ? 'intelligence.paused'
                  : 'intelligence.ready',
            )}
          </p>
        )}
        <button
          type="button"
          className={button}
          disabled={busy || !status}
          onClick={() =>
            void run(async () => {
              await (status?.paused || status?.offline
                ? desktop.schedulerResume()
                : desktop.schedulerPause());
              setStatus(await desktop.schedulerStatus());
            })
          }
        >
          {t(status?.paused || status?.offline ? 'intelligence.resume' : 'intelligence.pause')}
        </button>
      </details>
      {config && (
        <details>
          <summary className="cursor-pointer font-medium">{t('intelligence.embeddings')}</summary>
          {saved && <p>{t('intelligence.activeEmbedding', {provider: saved.embeddings.provider, model: saved.embeddings.model})}</p>}
          <label className="mt-2 block">
            {t('intelligence.provider')}
            <select
              className={field}
              value={config.embeddings.provider}
              onChange={(e) =>
                change({
                  ...config,
                  embeddings: {
                    ...config.embeddings,
                    provider: e.target.value as SchedulerConfig['embeddings']['provider'],
                  },
                })
              }
            >
              <option value="local">{t('intelligence.local')}</option>
              <option value="ollama">Ollama</option>
              <option value="openai">{t('intelligence.openai')}</option>
            </select>
          </label>
          {config.embeddings.provider !== 'local' &&
            (['endpoint', 'model'] as const).map((k) => (
              <label className="mt-2 block" key={k}>
                {t(`intelligence.${k}`)}
                <input
                  className={field}
                  value={config.embeddings[k]}
                  onChange={(e) =>
                    change({ ...config, embeddings: { ...config.embeddings, [k]: e.target.value } })
                  }
                />
              </label>
            ))}
          {config.embeddings.provider === 'openai' && <Secret slot="embedding_api_key" />}
          {config.embeddings.provider !== 'local' && (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const current = await desktop.schedulerConfig();
                  if (JSON.stringify(config.embeddings) !== JSON.stringify(current.embeddings)) {
                    const applied = { ...current, embeddings: config.embeddings };
                    await desktop.setSchedulerConfig(applied);
                    usePreferencesStore.setState({schedulerConfig: applied});
                  }
                  const stats = await desktop.ragIndexPaper();
                  setNotice(
                    t('intelligence.indexed', { embeddings: stats.embeddings, chunks: stats.chunks }),
                  );
                })
              }
            >
              {t('intelligence.embedSaved')}
            </button>
          )}
        </details>
      )}
      <details>
        <summary className="cursor-pointer font-medium">{t('intelligence.usage')}</summary>
        {usage && (
          <table className="my-2 w-full text-left tabular-nums">
            <thead>
              <tr>
                {(['period', 'input', 'output', 'cost'] as const).map((k) => (
                  <th key={k}>{t(`intelligence.${k}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {usageRows.map(([name, u], i) => {
                return (
                  <tr key={i}>
                    <td>{String(name)}</td>
                    <td>{u.promptTokens}</td>
                    <td>{u.completionTokens}</td>
                    <td>{u.estimatedCostUsd.toFixed(6)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await desktop.clearUsage();
              setUsage(await desktop.usageSummary());
            })
          }
        >
          {t('intelligence.reset')}
        </button>
      </details>
      <details>
        <summary className="cursor-pointer font-medium">{t('intelligence.delivery')}</summary>
        <div className="my-2 flex flex-wrap gap-2">
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => void run(async () => setUpdate(await desktop.updaterCheck()))}
          >
            {t('intelligence.check')}
          </button>
          {update?.status === 'update_available' && (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => void run(desktop.updaterInstall)}
            >
              {t('intelligence.install')}
            </button>
          )}
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => void run(async () => setNotice((await desktop.exportDiagnostics())?.path ?? ''))}
          >
            {t('intelligence.export')}
          </button>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() =>
              void run(async () => setNotice((await desktop.exportDiagnostics(true))?.path ?? ''))
            }
          >
            {t('intelligence.saveAs')}
          </button>
        </div>
        {update && (
          <p role="status">
            {t(`intelligence.update.${update.status}`)} · {update.availableVersion ?? update.currentVersion}
          </p>
        )}
        {update?.releaseNotes && <p className="whitespace-pre-wrap">{update.releaseNotes}</p>}
      </details>
      {notice && (
        <p role="status" className="break-all">
          {notice}
        </p>
      )}
    </section>
  );
}
