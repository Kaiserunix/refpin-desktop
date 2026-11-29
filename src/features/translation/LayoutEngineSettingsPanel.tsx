import { useCallback, useEffect, useState } from 'react';
import { Check, Cloud, Cpu, Loader2, RefreshCw, Sparkles, Zap } from 'lucide-react';
import clsx from 'clsx';
import type {
  ExternalParserPreset,
  LayoutEngineKind,
  LayoutParserConfig,
  LayoutParserStatus,
} from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';

interface LayoutEngineSettingsPanelProps {
  draft: LayoutParserConfig;
  onChange: (next: LayoutParserConfig) => void;
  hasStoredToken?: boolean;
  onClearStoredToken?: () => Promise<void>;
}

const PRESET_ENDPOINTS: Record<ExternalParserPreset, string> = {
  mineru: 'http://127.0.0.1:8000',
  babeldoc: 'http://127.0.0.1:8080',
  docling: 'http://127.0.0.1:5001',
  custom: '',
};

const PRESET_LABELS: Array<{ id: ExternalParserPreset; label: string }> = [
  { id: 'mineru', label: 'MinerU' },
  { id: 'babeldoc', label: 'BabelDOC' },
  { id: 'docling', label: 'Docling' },
  { id: 'custom', label: 'Custom' },
];

const fieldClass =
  'mt-1 w-full rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1.5 text-xs text-paper-ink outline-none transition-colors focus:border-[color:var(--amber-line)]';

export function LayoutEngineSettingsPanel({
  draft,
  onChange,
  hasStoredToken = false,
  onClearStoredToken,
}: LayoutEngineSettingsPanelProps) {
  const { locale, t } = useI18n();
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [checkingOnnx, setCheckingOnnx] = useState(false);
  const [onnxStatus, setOnnxStatus] = useState<LayoutParserStatus | null>(null);
  const [onnxNotice, setOnnxNotice] = useState<string | null>(null);
  const isDesktop = desktopAdapter.isDesktop();

  const refreshOnnxStatus = useCallback(async (showMessage: boolean) => {
    if (!isDesktop) {
      if (showMessage) setOnnxNotice(t('sync.desktopOnly'));
      return;
    }
    setCheckingOnnx(true);
    try {
      const status = await desktopAdapter.getLayoutParserStatus();
      setOnnxStatus(status);
      if (status.onnxModelReady !== draft.onnxModelReady) {
        onChange({ ...draft, onnxModelReady: status.onnxModelReady });
      }
      if (showMessage) {
        if (!status.onnxCompiled) {
          setOnnxNotice(t('layout.onnxFeatureDisabled'));
        } else if (status.onnxModelReady) {
          setOnnxNotice(t('layout.onnxCompiledReady'));
        } else {
          setOnnxNotice(t('layout.onnxModelMissing', { path: status.modelPath }));
        }
      }
    } catch (err) {
      if (showMessage) {
        setOnnxNotice(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setCheckingOnnx(false);
    }
  }, [draft, isDesktop, onChange, t]);

  useEffect(() => {
    if (!isDesktop) return;
    let active = true;
    void desktopAdapter
      .getLayoutParserStatus()
      .then((status) => {
        if (active) setOnnxStatus(status);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isDesktop]);

  const selectEngine = (engine: LayoutEngineKind) => {
    setProbeResult(null);
    setOnnxNotice(null);
    onChange({ ...draft, engine });
  };

  const handlePresetSelect = (preset: ExternalParserPreset) => {
    setProbeResult(null);
    const defaultEndpoint = PRESET_ENDPOINTS[preset];
    onChange({
      ...draft,
      externalPreset: preset,
      externalEndpoint: defaultEndpoint || draft.externalEndpoint,
    });
  };

  const handleProbeEndpoint = async () => {
    const endpoint = draft.externalEndpoint.trim();
    const validEndpoint = (() => {
      if (!endpoint) return false;
      try {
        const parsed = new URL(endpoint);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    })();
    if (!validEndpoint) {
      setProbeResult({
        ok: false,
        msg:
          locale === 'zh-CN'
            ? '请输入有效的 HTTP(S) 服务端点地址。'
            : 'Enter a valid HTTP(S) endpoint URL.',
      });
      return;
    }
    setProbing(true);
    setProbeResult(null);
    try {
      const token = draft.externalApiKey.trim();
      const reply = await desktopAdapter.getJson(endpoint, {
        timeoutMs: 4000,
        ...(token
          ? { headers: { Authorization: `Bearer ${token}` } }
          : hasStoredToken
            ? { authSlot: 'external_parser_token' }
            : {}),
      });
      if (reply.status > 0 && reply.status < 500) {
        setProbeResult({ ok: true, msg: t('layout.testOk', { status: reply.status }) });
      } else {
        setProbeResult({
          ok: false,
          msg: t('layout.testFail', { reason: `HTTP ${reply.status || 'ERR'}` }),
        });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setProbeResult({ ok: false, msg: t('layout.testFail', { reason }) });
    } finally {
      setProbing(false);
    }
  };

  const cards: Array<{
    kind: LayoutEngineKind;
    title: string;
    badge: string;
    desc: string;
    icon: typeof Zap;
  }> = [
    {
      kind: 'builtin',
      title: t('layout.builtinTitle'),
      badge: t('layout.builtinBadge'),
      desc: t('layout.builtinDesc'),
      icon: Zap,
    },
    {
      kind: 'local_onnx',
      title: t('layout.onnxTitle'),
      badge: t('layout.onnxBadge'),
      desc: t('layout.onnxDesc'),
      icon: Cpu,
    },
    {
      kind: 'external_api',
      title: t('layout.externalTitle'),
      badge: t('layout.externalBadge'),
      desc: t('layout.externalDesc'),
      icon: Cloud,
    },
  ];

  return (
    <div className="mt-4 space-y-3.5">
      <p className="leading-relaxed text-paper-muted">{t('layout.sectionHint')}</p>

      <div role="radiogroup" aria-label={t('settings.tabLayout')} className="space-y-2">
        {cards.map(({ kind, title, badge, desc, icon: Icon }) => {
          const selected = draft.engine === kind;
          return (
            <div
              key={kind}
              className={clsx(
                'rounded-xl border transition-colors',
                selected
                  ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)]'
                  : 'border-[color:var(--hairline)] bg-paper-card/40 hover:border-[color:var(--hairline-strong)] hover:bg-[var(--hover-wash)]',
              )}
            >
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => selectEngine(kind)}
                className="flex w-full items-start gap-3 p-3 text-left"
              >
                <span
                  className={clsx(
                    'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors',
                    selected
                      ? 'bg-paper-card/85 text-paper-gold'
                      : 'bg-[var(--hover-wash)] text-paper-muted',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="font-medium text-paper-ink">{title}</span>
                    <span
                      className={clsx(
                        'rounded-md px-2 py-0.5 text-[10px] font-medium',
                        selected
                          ? 'bg-paper-card/85 text-paper-goldtext'
                          : 'bg-[var(--hover-wash)] text-[var(--paper-ink-2)]',
                      )}
                    >
                      {badge}
                    </span>
                  </span>
                  <span
                    className={clsx(
                      'mt-0.5 block text-[11px] leading-relaxed',
                      selected ? 'text-[var(--paper-ink-2)]' : 'text-paper-muted',
                    )}
                  >
                    {desc}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={clsx(
                    'mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                    selected
                      ? 'border-amber-700 bg-amber-700 text-[#fffaf2]'
                      : 'border-[color:var(--hairline-strong)] bg-transparent',
                  )}
                >
                  {selected && <Check className="h-2.5 w-2.5" />}
                </span>
              </button>

              {/* Progressive disclosure: Local ONNX details */}
              {selected && kind === 'local_onnx' && (
                <div className="border-t border-[color:var(--hairline)] px-3 pb-3 pt-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--paper-ink-2)]">
                      <Sparkles className="h-3 w-3 text-paper-gold" />
                      {onnxStatus?.onnxCompiled && onnxStatus.onnxModelReady
                        ? t('layout.onnxCompiledReady')
                        : draft.onnxModelReady
                          ? t('layout.onnxReady')
                          : 'DocLayout-YOLO · ONNX Runtime'}
                    </span>
                    <button
                      type="button"
                      disabled={checkingOnnx}
                      onClick={() => void refreshOnnxStatus(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/85 px-2.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)] disabled:opacity-50"
                    >
                      {checkingOnnx ? (
                        <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
                      ) : (
                        <RefreshCw className="h-3 w-3 text-paper-gold" />
                      )}
                      {t('layout.onnxCheckStatus')}
                    </button>
                  </div>
                  {onnxNotice && (
                    <p
                      role="status"
                      className="mt-2 break-all rounded-lg border border-[color:var(--hairline)] bg-paper-card/75 px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--paper-ink-2)]"
                    >
                      {onnxNotice}
                    </p>
                  )}
                </div>
              )}

              {/* Progressive disclosure: External MinerU / BabelDOC / Docling details */}
              {selected && kind === 'external_api' && (
                <div className="space-y-2.5 border-t border-[color:var(--hairline)] px-3 pb-3 pt-2.5">
                  <div>
                    <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                      {t('layout.presetLabel')}
                    </span>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {PRESET_LABELS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handlePresetSelect(preset.id)}
                          className={clsx(
                            'rounded-md border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                            draft.externalPreset === preset.id
                              ? 'border-[color:var(--amber-line)] bg-paper-card text-paper-goldtext'
                              : 'border-[color:var(--hairline)] bg-paper-card/55 text-[var(--paper-ink-2)] hover:border-[color:var(--hairline-strong)] hover:text-paper-ink',
                          )}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
                    <label className="block">
                      <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                        {t('layout.endpointLabel')}
                      </span>
                      <input
                        type="url"
                        value={draft.externalEndpoint}
                        onChange={(e) =>
                          onChange({ ...draft, externalEndpoint: e.target.value })
                        }
                        placeholder="http://127.0.0.1:8000"
                        className={fieldClass}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={probing}
                      onClick={() => void handleProbeEndpoint()}
                      className="inline-flex h-[30px] items-center justify-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/85 px-2.5 text-[11px] font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)] disabled:opacity-50"
                    >
                      {probing && <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />}
                      {t('layout.testEndpoint')}
                    </button>
                  </div>

                  <label className="block">
                    <span className="flex items-center justify-between gap-1 text-[11px] font-medium text-[var(--paper-ink-2)]">
                      <span className="truncate">{t('layout.apiKeyLabel')}</span>
                      {hasStoredToken && onClearStoredToken && (
                        <button
                          type="button"
                          onClick={() => void onClearStoredToken()}
                          className="shrink-0 text-[10px] text-paper-goldtext hover:underline"
                        >
                          {t('settings.clearKey')}
                        </button>
                      )}
                    </span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={draft.externalApiKey}
                      onChange={(e) => onChange({ ...draft, externalApiKey: e.target.value })}
                      placeholder={
                        hasStoredToken ? t('settings.savedKeyPlaceholder') : '••••••••'
                      }
                      className={fieldClass}
                    />
                  </label>

                  {probeResult && (
                    <p
                      role="status"
                      className={clsx(
                        'rounded-lg border px-2.5 py-1.5 text-[11px]',
                        probeResult.ok
                          ? 'border-[color:var(--amber-line)] bg-paper-card/85 text-paper-goldtext'
                          : 'border-[color:var(--hairline-strong)] bg-paper-card/75 text-paper-muted',
                      )}
                    >
                      {probeResult.msg}
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <label className="flex cursor-pointer items-center gap-2 border-t border-[color:var(--hairline)] pt-3 text-[11.5px] text-paper-ink">
        <input
          type="checkbox"
          checked={draft.autoSuggestComplexPages}
          onChange={(e) => onChange({ ...draft, autoSuggestComplexPages: e.target.checked })}
          className="h-3.5 w-3.5 accent-paper-gold"
        />
        <span>{t('layout.autoSuggest')}</span>
      </label>
    </div>
  );
}
