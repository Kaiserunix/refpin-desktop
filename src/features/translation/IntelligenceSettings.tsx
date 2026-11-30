import { useEffect, useState } from 'react';
import { BarChart3, BookOpenCheck, Cpu, Loader2, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { desktopAdapter as desktop } from '../../platform/desktopAdapter';
import type { AcademicDomain, GlossaryPack, GlossarySyncReport } from '../../domain/desktop';
import type { SchedulerConfig, SchedulerStatus, UsageSummary, UpdateReport } from '../../domain/intelligence';
import { useI18n } from '../../i18n';
import { usePreferencesStore } from '../../state/preferencesStore';
import { Secret } from './LocalNetworkSettings';

const PACK_DOMAINS: readonly AcademicDomain[] = [
  'nlp',
  'cv',
  'physics',
  'ee_power',
  'econ_finance',
  'bio_pharma',
  'math',
];

const PACK_DOMAIN_LABELS = {
  nlp: 'terms.domain.nlp',
  cv: 'terms.domain.cv',
  physics: 'terms.domain.physics',
  ee_power: 'terms.domain.ee_power',
  econ_finance: 'terms.domain.econ_finance',
  bio_pharma: 'terms.domain.bio_pharma',
  math: 'terms.domain.math',
  general: 'terms.domain.general',
} as const satisfies Record<AcademicDomain, `terms.domain.${AcademicDomain}`>;

const fieldClass =
  'mt-1 block w-full rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1.5 text-xs text-paper-ink outline-none transition-colors focus:border-[color:var(--amber-line)]';
const buttonClass =
  'inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)] hover:bg-[var(--hover-wash)] disabled:opacity-45';

export function IntelligenceSettings({
  config,
  change,
  sections = 'all',
}: {
  config: SchedulerConfig | null;
  change: (c: SchedulerConfig) => void;
  sections?: 'all' | 'ai' | 'maintenance';
}) {
  const { t } = useI18n();
  const saved = usePreferencesStore((state) => state.schedulerConfig);
  const translateProfile = usePreferencesStore((state) => state.translateProfile);
  const setTranslateProfile = usePreferencesStore((state) => state.setTranslateProfile);
  const [usage, setUsage] = useState<UsageSummary>();
  const [status, setStatus] = useState<SchedulerStatus>();
  const [packs, setPacks] = useState<GlossaryPack[]>([]);
  const [packsLoadError, setPacksLoadError] = useState(false);
  const [packMirrorUrl, setPackMirrorUrl] = useState(
    translateProfile.glossaryPackMirrorUrl ?? '',
  );
  const [syncingPacks, setSyncingPacks] = useState(false);
  const [packStatus, setPackStatus] = useState<{ tone: 'ok' | 'info' | 'warn'; text: string } | null>(
    null,
  );
  const [update, setUpdate] = useState<UpdateReport>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const showAi = sections === 'all' || sections === 'ai';
  const showMaintenance = sections === 'all' || sections === 'maintenance';

  useEffect(() => {
    setPackMirrorUrl(translateProfile.glossaryPackMirrorUrl ?? '');
  }, [translateProfile.glossaryPackMirrorUrl]);

  useEffect(() => {
    if (!showAi) return;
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
    void desktop
      .listPacks()
      .then((list) => {
        if (live) {
          setPacks(list);
          setPacksLoadError(false);
        }
      })
      .catch(() => {
        if (live) setPacksLoadError(true);
      });
    return () => {
      live = false;
      unlisten?.();
    };
  }, [showAi]);

  const formatSyncReport = (report: GlossarySyncReport): { tone: 'ok' | 'info' | 'warn'; text: string } => {
    const total = report.totalTerms || packs.reduce((sum, p) => sum + p.termCount, 0);
    if (report.status === 'updated') {
      return {
        tone: 'ok',
        text: t('terminology.packsStatusUpdated', {
          count: report.updatedDomains.length,
          total,
        }),
      };
    }
    if (report.status === 'up_to_date') {
      return {
        tone: 'ok',
        text: t('terminology.packsStatusUpToDate', { total }),
      };
    }
    if (report.status === 'source_unavailable') {
      return {
        tone: 'info',
        text: t('terminology.packsStatusUnavailable', { total }),
      };
    }
    if (report.status === 'offline') {
      return {
        tone: 'warn',
        text: t('terminology.packsStatusOffline'),
      };
    }
    return {
      tone: 'warn',
      text: t('terminology.packsStatusInvalid'),
    };
  };

  const handleSyncAllPacks = async () => {
    setSyncingPacks(true);
    setPackStatus(null);
    const trimmedMirror = packMirrorUrl.trim();
    if (trimmedMirror !== (translateProfile.glossaryPackMirrorUrl ?? '')) {
      setTranslateProfile({ ...translateProfile, glossaryPackMirrorUrl: trimmedMirror });
    }
    try {
      const report = await desktop.syncAllPacks({
        mirrorUrl: trimmedMirror || undefined,
      });
      if (report.packs.length > 0) {
        setPacks(report.packs);
        setPacksLoadError(false);
      }
      setPackStatus(formatSyncReport(report));
    } catch {
      setPackStatus({ tone: 'warn', text: t('terminology.packsStatusOffline') });
    } finally {
      setSyncingPacks(false);
    }
  };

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
    <section
      className={
        sections === 'maintenance'
          ? 'space-y-2'
          : 'mt-4 space-y-2 border-t border-[color:var(--hairline)] pt-3.5'
      }
    >
      {showAi && (
        <>
          <p className="text-[11px] font-medium text-paper-muted">{t('settings.advancedAiHint')}</p>
          <details className="refpin-disclosure">
            <summary>
              <Cpu className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
              <span>{t('intelligence.scheduler')}</span>
              {status && (
                <span className="ml-auto rounded-full bg-[var(--hover-wash)] px-2 py-0.5 text-[10px] text-paper-muted">
                  {t(
                    status.offline
                      ? 'intelligence.offline'
                      : status.paused
                        ? 'intelligence.paused'
                        : 'intelligence.ready',
                  )}
                </span>
              )}
            </summary>
            <div className="refpin-disclosure-body space-y-2.5">
              {config && (
                <div className="grid grid-cols-2 gap-2">
                  {(['fastModel', 'strongModel'] as const).map((k) => (
                    <label key={k} className="block">
                      <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                        {t(`intelligence.${k}`)}
                      </span>
                      <input
                        className={fieldClass}
                        value={config[k]}
                        placeholder={t('intelligence.primary')}
                        onChange={(e) => change({ ...config, [k]: e.target.value })}
                      />
                    </label>
                  ))}
                  {(['rpm', 'tpm', 'inputUsdPerMillion', 'outputUsdPerMillion'] as const).map((k) => (
                    <label key={k} className="block">
                      <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                        {t(`intelligence.${k}`)}
                      </span>
                      <input
                        className={fieldClass}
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
                      <label key={k} className="block">
                        <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                          {t(`intelligence.${k}`)}
                        </span>
                        <input
                          className={fieldClass}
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
                <p className="text-[11px] text-paper-muted" role="status">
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
                className={buttonClass}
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
            </div>
          </details>

          {config && (
            <details className="refpin-disclosure">
              <summary>
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
                <span>{t('intelligence.embeddings')}</span>
              </summary>
              <div className="refpin-disclosure-body space-y-2.5">
                {saved && (
                  <p className="text-[11px] text-paper-muted">
                    {t('intelligence.activeEmbedding', {
                      provider: saved.embeddings.provider,
                      model: saved.embeddings.model,
                    })}
                  </p>
                )}
                <label className="block">
                  <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                    {t('intelligence.provider')}
                  </span>
                  <select
                    className={fieldClass}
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
                {config.embeddings.provider !== 'local' && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(['endpoint', 'model'] as const).map((k) => (
                      <label className="block" key={k}>
                        <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                          {t(`intelligence.${k}`)}
                        </span>
                        <input
                          className={fieldClass}
                          value={config.embeddings[k]}
                          onChange={(e) =>
                            change({ ...config, embeddings: { ...config.embeddings, [k]: e.target.value } })
                          }
                        />
                      </label>
                    ))}
                  </div>
                )}
                {config.embeddings.provider === 'openai' && <Secret slot="embedding_api_key" />}
                {config.embeddings.provider !== 'local' && (
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const current = await desktop.schedulerConfig();
                        if (JSON.stringify(config.embeddings) !== JSON.stringify(current.embeddings)) {
                          const applied = { ...current, embeddings: config.embeddings };
                          await desktop.setSchedulerConfig(applied);
                          usePreferencesStore.setState({ schedulerConfig: applied });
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
              </div>
            </details>
          )}

          <details className="refpin-disclosure">
            <summary>
              <BarChart3 className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
              <span>{t('intelligence.usage')}</span>
              {usage && (
                <span className="ml-auto text-[10px] tabular-nums text-paper-muted">
                  ${usage.total.estimatedCostUsd.toFixed(4)}
                </span>
              )}
            </summary>
            <div className="refpin-disclosure-body space-y-2.5">
              {usage && (
                <table className="w-full text-left text-[11px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[color:var(--hairline)] text-paper-muted">
                      {(['period', 'input', 'output', 'cost'] as const).map((k) => (
                        <th key={k} className="pb-1.5 font-medium">
                          {t(`intelligence.${k}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[color:var(--hairline)]">
                    {usageRows.map(([name, u], i) => (
                      <tr key={i}>
                        <td className="py-1.5 pr-2 font-medium text-paper-ink">{String(name)}</td>
                        <td className="py-1.5 pr-2 text-paper-muted">{u.promptTokens}</td>
                        <td className="py-1.5 pr-2 text-paper-muted">{u.completionTokens}</td>
                        <td className="py-1.5 text-paper-ink">{u.estimatedCostUsd.toFixed(6)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <button
                type="button"
                className={buttonClass}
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
            </div>
          </details>

          {/* UI 2.0 De-boxed Domain Terminology Library: Single-Click Sync + Auto-Update + Compact Pills */}
          <div
            data-glossary-pack-card="true"
            className="rounded-xl border border-[color:var(--hairline)] bg-[var(--hover-wash)]/45 p-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <BookOpenCheck className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
                <span className="text-[12px] font-medium text-paper-ink">
                  {t('terminology.packsTitle')}
                </span>
                {packs.length > 0 && (
                  <span className="rounded-full bg-[var(--hover-wash)] px-2 py-0.5 text-[10px] tabular-nums text-paper-muted">
                    {t('terminology.packsTermsCount', {
                      count: packs.reduce((sum, p) => sum + p.termCount, 0),
                    })}
                  </span>
                )}
              </div>
              <button
                type="button"
                data-glossary-sync-all="true"
                className={buttonClass}
                disabled={busy || syncingPacks}
                onClick={() => void handleSyncAllPacks()}
              >
                {syncingPacks ? (
                  <Loader2 className="h-3 w-3 animate-spin text-paper-gold" aria-hidden="true" />
                ) : (
                  <RefreshCw className="h-3 w-3 text-paper-gold" aria-hidden="true" />
                )}
                <span>
                  {syncingPacks ? t('terminology.packsChecking') : t('terminology.packsCheckAll')}
                </span>
              </button>
            </div>

            <p className="text-[11px] leading-relaxed text-paper-muted">
              {t('terminology.packsHint')}
            </p>

            {packsLoadError ? (
              <p role="alert" className="text-[11px] text-paper-goldtext">
                {t('terminology.packsLoadFailed')}
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {PACK_DOMAINS.map((domain) => {
                  const pack = packs.find((p) => p.domain === domain);
                  const domainLabel = t(PACK_DOMAIN_LABELS[domain]);
                  return (
                    <span
                      key={domain}
                      data-glossary-domain-pill={domain}
                      className="inline-flex items-center gap-1 rounded-md bg-paper-card/75 px-2 py-0.5 text-[10.5px] text-paper-ink ring-1 ring-[color:var(--hairline)]"
                    >
                      <span>{domainLabel}</span>
                      <span className="font-mono text-[10px] tabular-nums text-paper-muted">
                        {pack?.termCount ?? 0}
                      </span>
                    </span>
                  );
                })}
              </div>
            )}

            <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] text-[var(--paper-ink-2)]">
              <input
                type="checkbox"
                data-glossary-auto-update="true"
                checked={translateProfile.glossaryAutoUpdate !== false}
                onChange={(e) =>
                  setTranslateProfile({
                    ...translateProfile,
                    glossaryAutoUpdate: e.target.checked,
                  })
                }
                className="h-3.5 w-3.5 accent-paper-gold"
              />
              <span>{t('terminology.packsAutoUpdate')}</span>
            </label>

            {packStatus && (
              <p
                role="status"
                data-glossary-sync-status="true"
                className={
                  packStatus.tone === 'warn'
                    ? 'rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1.5 text-[11px] leading-relaxed text-paper-goldtext'
                    : 'rounded-lg border border-[color:var(--hairline)] bg-paper-card/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-paper-muted'
                }
              >
                {packStatus.text}
              </p>
            )}

            <details className="pt-0.5">
              <summary className="cursor-pointer select-none text-[10.5px] text-paper-muted transition-colors hover:text-paper-ink">
                {t('terminology.packsAdvancedMirror')}
              </summary>
              <label className="mt-1.5 block">
                <span className="sr-only">{t('terminology.packsMirror')}</span>
                <input
                  type="url"
                  className={fieldClass}
                  value={packMirrorUrl}
                  placeholder="https://github.com/..."
                  onChange={(e) => setPackMirrorUrl(e.target.value)}
                  onBlur={() => {
                    const trimmed = packMirrorUrl.trim();
                    if (trimmed !== (translateProfile.glossaryPackMirrorUrl ?? '')) {
                      setTranslateProfile({ ...translateProfile, glossaryPackMirrorUrl: trimmed });
                    }
                  }}
                />
              </label>
            </details>
          </div>
        </>
      )}

      {showMaintenance && (
        <details className="refpin-disclosure">
          <summary>
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
            <span>{t('intelligence.delivery')}</span>
          </summary>
          <div className="refpin-disclosure-body space-y-2.5">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => void run(async () => setUpdate(await desktop.updaterCheck()))}
              >
                {t('intelligence.check')}
              </button>
              {update?.status === 'update_available' && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)] disabled:opacity-45"
                  disabled={busy}
                  onClick={() => void run(desktop.updaterInstall)}
                >
                  {t('intelligence.install')}
                </button>
              )}
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => void run(async () => setNotice((await desktop.exportDiagnostics())?.path ?? ''))}
              >
                {t('intelligence.export')}
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() =>
                  void run(async () => setNotice((await desktop.exportDiagnostics(true))?.path ?? ''))
                }
              >
                {t('intelligence.saveAs')}
              </button>
            </div>
            {update && (
              <p
                role="status"
                className="rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-2.5 py-1.5 text-[11px] text-paper-ink"
              >
                {t(`intelligence.update.${update.status}`)} · {update.availableVersion ?? update.currentVersion}
              </p>
            )}
            {update?.releaseNotes && (
              <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-paper-muted">
                {update.releaseNotes}
              </p>
            )}
          </div>
        </details>
      )}

      {notice && (
        <p
          role="status"
          className="break-all rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1.5 text-[11px] text-paper-goldtext"
        >
          {notice}
        </p>
      )}
    </section>
  );
}
