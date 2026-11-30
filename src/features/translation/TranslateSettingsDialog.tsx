import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Check,
  Cloud,
  Cpu,
  KeyRound,
  Languages,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import {
  TRANSLATE_PRESETS,
  type AcademicSearchConfig,
  type CloudSyncConfig,
  type LayoutParserConfig,
  type OllamaModelInfo,
  type RubyTermMode,
  type SettingsSectionTab,
  type TranslateProfile,
  type TranslateProviderKind,
} from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { desktopAdapter, flushOrderedWrites } from '../../platform/desktopAdapter';
import { isValidEzproxyPrefix } from '../../services/academicSearchUtils';
import { testDesktopTranslation } from '../../services/desktopTranslator';
import { resolveTermDisplayStyle } from '../../services/termDefinitions';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTranslationStore } from '../../state/translationStore';
import { ModalDialog } from '../../ui/ModalDialog';
import { RefPinLogoMark } from '../reader/RefPinLogoMark';
import { AcademicSearchSettingsPanel } from './AcademicSearchSettingsPanel';
import { IntelligenceSettings } from './IntelligenceSettings';
import { LocalLibrarySettings } from './LocalNetworkSettings';
import type { SchedulerConfig } from '../../domain/intelligence';
import { CloudSyncSettingsPanel } from './CloudSyncSettingsPanel';
import { LayoutEngineSettingsPanel } from './LayoutEngineSettingsPanel';

interface Props {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsSectionTab;
}

interface OllamaTagsResponse {
  models?: Array<{
    name?: string;
    model?: string;
    size?: number;
    modified_at?: string;
  }>;
}

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434/v1';
const DEFAULT_OLLAMA_TAGS_URL = 'http://127.0.0.1:11434/api/tags';
const DEFAULT_EVAL_BASE_URL = 'http://127.0.0.1/eval';
const DEFAULT_EVAL_MODEL = 'deterministic-eval-v1';

const OPENAI_PRESETS = TRANSLATE_PRESETS.filter((p) => p.providerKind === 'openai_compat');

const fieldClass =
  'mt-1 w-full rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1.5 text-xs text-paper-ink outline-none transition-colors focus:border-[color:var(--amber-line)]';

function resolveOllamaTagsUrl(apiBaseUrl: string): string {
  try {
    const parsed = new URL(apiBaseUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return new URL('/api/tags', parsed.origin).toString();
    }
  } catch {
    // Fallback to standard local Ollama endpoint
  }
  return DEFAULT_OLLAMA_TAGS_URL;
}

function parseOllamaModels(data: OllamaTagsResponse | null): OllamaModelInfo[] {
  if (!data || !Array.isArray(data.models)) return [];
  const seen = new Set<string>();
  const models: OllamaModelInfo[] = [];
  for (const item of data.models) {
    const name = (item.name || item.model || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    models.push({
      name,
      size: typeof item.size === 'number' ? item.size : undefined,
      modifiedAt: typeof item.modified_at === 'string' ? item.modified_at : undefined,
    });
  }
  return models;
}

function formatByteSize(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.round(mb)} MB`;
}

function isValidHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return !parsed.username && !parsed.password && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

export function TranslateSettingsDialog({ open, onClose, initialTab = 'translation' }: Props) {
  const { locale, t } = useI18n();
  const titleId = useId();
  const tabTranslationId = useId();
  const tabLayoutId = useId();
  const tabSearchId = useId();
  const tabSyncId = useId();
  const baseUrlInputRef = useRef<HTMLInputElement>(null);
  const modelInputRef = useRef<HTMLInputElement>(null);

  const profile = usePreferencesStore((s) => s.translateProfile);
  const setTranslateProfile = usePreferencesStore((s) => s.setTranslateProfile);
  const layoutParserConfig = usePreferencesStore((s) => s.layoutParserConfig);
  const setLayoutParserConfig = usePreferencesStore((s) => s.setLayoutParserConfig);
  const academicSearchConfig = usePreferencesStore((s) => s.academicSearchConfig);
  const setAcademicSearchConfig = usePreferencesStore((s) => s.setAcademicSearchConfig);
  const cloudSyncConfig = usePreferencesStore((s) => s.cloudSyncConfig);
  const setCloudSyncConfig = usePreferencesStore((s) => s.setCloudSyncConfig);
  const credentialStatus = usePreferencesStore((s) => s.credentialStatus);
  const refreshCredentialStatus = usePreferencesStore((s) => s.refreshCredentialStatus);
  const showToast = useOverlayStore((s) => s.showToast);

  const schedulerConfig = usePreferencesStore(s => s.schedulerConfig);
  const [schedulerDraft, setSchedulerDraft] = useState<SchedulerConfig | null>(null);
  const [sectionTab, setSectionTab] = useState<SettingsSectionTab>(initialTab);
  const [draft, setDraft] = useState<TranslateProfile>(profile);
  const [layoutDraft, setLayoutDraft] = useState<LayoutParserConfig>(layoutParserConfig);
  const [searchDraft, setSearchDraft] = useState<AcademicSearchConfig>(academicSearchConfig);
  const [searchEzproxyError, setSearchEzproxyError] = useState<string | null>(null);
  const [syncDraft, setSyncDraft] = useState<CloudSyncConfig>(cloudSyncConfig);
  const [e2ePassphrase, setE2ePassphrase] = useState('');
  const draftBaseUrlRef = useRef(profile.apiBaseUrl);
  draftBaseUrlRef.current = draft.apiBaseUrl;

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);

  const [ollamaProbing, setOllamaProbing] = useState(false);
  const [ollamaModels, setOllamaModels] = useState<OllamaModelInfo[]>([]);
  const [ollamaProbed, setOllamaProbed] = useState(false);

  // Remember OpenAI-compatible credentials in memory while switching provider tabs in the dialog
  const openAiBackupRef = useRef<{ apiBaseUrl: string; model: string; apiKey: string }>({
    apiBaseUrl:
      profile.providerKind === 'openai_compat'
        ? profile.apiBaseUrl
        : OPENAI_PRESETS[0].apiBaseUrl,
    model:
      profile.providerKind === 'openai_compat' ? profile.model : OPENAI_PRESETS[0].model,
    apiKey: profile.providerKind === 'openai_compat' ? profile.apiKey : '',
  });

  // Sync draft state whenever dialog opens so external 1-click changes are reflected accurately
  useEffect(() => {
    if (!open) return;
    setSectionTab(initialTab);
    setSchedulerDraft(null);
    setDraft(profile);
    setLayoutDraft(layoutParserConfig);
    setSearchDraft(academicSearchConfig);
    setSearchEzproxyError(null);
    setSyncDraft(cloudSyncConfig);
    setE2ePassphrase('');
    setTestResult(null);
    setValidationError(null);
    setCacheNotice(null);
    void refreshCredentialStatus();
    if (profile.providerKind === 'openai_compat') {
      openAiBackupRef.current = {
        apiBaseUrl: profile.apiBaseUrl,
        model: profile.model,
        apiKey: profile.apiKey,
      };
    }
  }, [
    open,
    initialTab,
    profile,
    layoutParserConfig,
    academicSearchConfig,
    cloudSyncConfig,
    refreshCredentialStatus,
  ]);

  const probeOllama = useCallback(async (baseUrl?: string) => {
    setOllamaProbing(true);
    try {
      const tagsUrl = resolveOllamaTagsUrl(baseUrl ?? DEFAULT_OLLAMA_BASE_URL);
      const reply = await desktopAdapter.getJson<OllamaTagsResponse>(tagsUrl, 2000);
      const list = reply.ok ? parseOllamaModels(reply.data) : [];
      setOllamaModels(list);
      if (list.length > 0) {
        setDraft((prev) => {
          if (prev.providerKind !== 'ollama') return prev;
          const hasCurrent = list.some((m) => m.name === prev.model.trim());
          if (hasCurrent || (prev.model.trim() && prev.model !== DEFAULT_EVAL_MODEL)) {
            return prev;
          }
          return { ...prev, model: list[0].name };
        });
      }
    } catch {
      setOllamaModels([]);
    } finally {
      setOllamaProbing(false);
      setOllamaProbed(true);
    }
  }, []);

  // Auto-probe local Ollama on dialog open (and when switching into the Ollama tab)
  useEffect(() => {
    if (!open) return;
    const urlToProbe =
      draft.providerKind === 'ollama' ? draftBaseUrlRef.current : DEFAULT_OLLAMA_BASE_URL;
    void probeOllama(urlToProbe);
  }, [open, draft.providerKind, probeOllama]);

  const switchProviderKind = (nextKind: TranslateProviderKind) => {
    setTestResult(null);
    setValidationError(null);
    setDraft((prev) => {
      if (prev.providerKind === nextKind) return prev;
      if (prev.providerKind === 'openai_compat') {
        openAiBackupRef.current = {
          apiBaseUrl: prev.apiBaseUrl,
          model: prev.model,
          apiKey: prev.apiKey,
        };
      }
      if (nextKind === 'ollama') {
        const isCurrentOllama = /^https?:\/\/(?:127\.0\.0\.1|localhost):11434\b/i.test(
          prev.apiBaseUrl,
        );
        return {
          ...prev,
          providerKind: 'ollama',
          apiBaseUrl: isCurrentOllama ? prev.apiBaseUrl : DEFAULT_OLLAMA_BASE_URL,
          model:
            ollamaModels[0]?.name ||
            (prev.model &&
            prev.model !== 'deepseek-chat' &&
            prev.model !== 'gpt-4o-mini' &&
            prev.model !== DEFAULT_EVAL_MODEL
              ? prev.model
              : 'qwen2.5:7b'),
          apiKey: '',
        };
      }
      if (nextKind === 'deterministic_eval') {
        return {
          ...prev,
          providerKind: 'deterministic_eval',
          apiBaseUrl: DEFAULT_EVAL_BASE_URL,
          model: DEFAULT_EVAL_MODEL,
          stressFactor: prev.stressFactor ?? 1.08,
        };
      }
      const restored = openAiBackupRef.current;
      return {
        ...prev,
        providerKind: 'openai_compat',
        apiBaseUrl: restored.apiBaseUrl || OPENAI_PRESETS[0].apiBaseUrl,
        model: restored.model || OPENAI_PRESETS[0].model,
        apiKey: restored.apiKey,
      };
    });
  };

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    const translationEdited =
      draft.providerKind !== profile.providerKind ||
      draft.apiBaseUrl !== profile.apiBaseUrl ||
      draft.model !== profile.model;
    const translationValid =
      draft.providerKind === 'deterministic_eval' ||
      (isValidHttpUrl(draft.apiBaseUrl) && Boolean(draft.model.trim()));

    if (
      draft.providerKind !== 'deterministic_eval' &&
      !translationValid &&
      (sectionTab === 'translation' || translationEdited)
    ) {
      setValidationError(t('translate.invalidConfig'));
      if (sectionTab !== 'translation') {
        setSectionTab('translation');
      }
      window.requestAnimationFrame(() => {
        if (!isValidHttpUrl(draft.apiBaseUrl)) {
          baseUrlInputRef.current?.focus();
        } else {
          modelInputRef.current?.focus();
        }
      });
      return;
    }

    if (searchDraft.ezproxyPrefix.trim() && !isValidEzproxyPrefix(searchDraft.ezproxyPrefix)) {
      setSearchEzproxyError(t('searchSettings.ezproxyInvalid'));
      if (sectionTab !== 'search') {
        setSectionTab('search');
      }
      return;
    }

    const invalidLayout = layoutDraft.engine === 'external_api' && !isValidHttpUrl(layoutDraft.externalEndpoint);
    const invalidSync = (syncDraft.mode === 'folder' && !syncDraft.folderPath.trim()) ||
      (syncDraft.mode === 'webdav' && !isValidHttpUrl(syncDraft.webdavUrl)) ||
      (syncDraft.mode === 's3' && (!syncDraft.s3?.bucket.trim() || !isValidHttpUrl(syncDraft.s3.endpoint)));
    if (invalidLayout || invalidSync) {
      setSectionTab(invalidLayout ? 'layout' : 'sync');
      setValidationError(t('intelligence.invalid'));
      return;
    }
    setValidationError(null);
    setSearchEzproxyError(null);
    const rubyTermMode: RubyTermMode = draft.rubyTermMode ?? 'smart';
    const isDesktop = desktopAdapter.isDesktop();
    const llmSecret = draft.providerKind === 'ollama' ? '' : draft.apiKey.trim();
    const parserSecret = layoutDraft.externalApiKey.trim();
    const s2Secret = searchDraft.semanticScholarApiKey.trim();
    const webdavSecret = syncDraft.webdavPassword.trim();
    const e2eSecret = e2ePassphrase.trim();

    if (isDesktop) {
      if (schedulerDraft) {
        try {
          await desktopAdapter.validateSchedulerConfig(schedulerDraft);
        } catch { setValidationError(t('intelligence.invalid')); return; }
      }
      const secrets = [
        ['llm_api_key', llmSecret], ['external_parser_token', parserSecret],
        ['semantic_scholar_api_key', s2Secret], ['webdav_password', webdavSecret],
        ['sync_e2e_passphrase', e2eSecret],
      ] as const;
      const writes = secrets.filter(([, secret]) => secret.length > 0);
      if (writes.length) {
        const results = await Promise.allSettled(writes.map(([slot, secret]) => desktopAdapter.setCredential(slot, secret)));
        await refreshCredentialStatus();
        const failed = writes.filter((_, i) => results[i].status === 'rejected');
        if (failed.length) {
          setValidationError([t('intelligence.keyringFailed'), ...failed.map(([slot]) => slot)].join(' · '));
          setSectionTab('translation');
          return;
        }
      }
      if (schedulerDraft) {
        try {
          await desktopAdapter.setSchedulerConfig(schedulerDraft);
          usePreferencesStore.setState({schedulerConfig: schedulerDraft});
        } catch { setValidationError(t('intelligence.failed')); return; }
      }
    }

    if (translationValid) {
      const sanitized: TranslateProfile =
        draft.providerKind === 'deterministic_eval'
          ? {
              ...draft,
              apiBaseUrl: DEFAULT_EVAL_BASE_URL,
              model: DEFAULT_EVAL_MODEL,
              stressFactor: draft.stressFactor ?? 1.08,
              rubyTermMode,
            }
          : {
              ...draft,
              apiBaseUrl: draft.apiBaseUrl.trim(),
              model: draft.model.trim(),
              apiKey: isDesktop ? '' : llmSecret,
              rubyTermMode,
            };
      setTranslateProfile(sanitized);
    }
    setLayoutParserConfig(
      isDesktop ? { ...layoutDraft, externalApiKey: '' } : layoutDraft,
    );
    setAcademicSearchConfig(
      isDesktop ? { ...searchDraft, semanticScholarApiKey: '' } : searchDraft,
    );
    setCloudSyncConfig(
      isDesktop ? { ...syncDraft, webdavPassword: '' } : syncDraft,
    );
    try { if (isDesktop) await flushOrderedWrites(); } catch { setValidationError(t('storage.retry')); return; }
    setE2ePassphrase('');
    showToast(t('settings.saved'));
    onClose();
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      if (draft.providerKind !== 'deterministic_eval') {
        if (!draft.apiBaseUrl.trim() || !draft.model.trim()) {
          setTestResult({ ok: false, text: t('translate.invalidConfig') });
          return;
        }
      }
      const sample = await testDesktopTranslation(draft);
      setTestResult({ ok: true, text: sample });
    } catch (err) {
      if (draft.providerKind === 'deterministic_eval') {
        setTestResult({
          ok: true,
          text: t('translate.providerEval'),
        });
      } else {
        const rawMsg = err instanceof Error ? err.message : String(err);
        // Never leak API key in any error message
        const safeMsg = draft.apiKey.trim()
          ? rawMsg.split(draft.apiKey.trim()).join('[REDACTED]')
          : rawMsg;
        setTestResult({ ok: false, text: safeMsg });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleClearCache = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    setCacheNotice(null);
    try {
      await desktopAdapter.clearTranslations();
      useTranslationStore.getState().clearAllTranslations();
      const notice = t('translate.cacheCleared');
      setCacheNotice(notice);
      showToast(notice);
    } finally {
      setClearingCache(false);
    }
  };

  const activePresetId =
    draft.providerKind === 'openai_compat'
      ? (OPENAI_PRESETS.find(
          (p) =>
            p.apiBaseUrl.replace(/\/+$/, '') === draft.apiBaseUrl.trim().replace(/\/+$/, ''),
        )?.id ?? 'custom')
      : null;

  const presetLabel = (id: string, fallback: string) => {
    if (id === 'deepseek') return t('translate.presetDeepseek');
    if (id === 'siliconflow') return t('translate.presetSiliconflow');
    if (id === 'openai') return t('translate.presetOpenai');
    return fallback;
  };

  const currentRubyMode: RubyTermMode = draft.rubyTermMode ?? 'smart';
  const shortSpecimenStyle = resolveTermDisplayStyle({
    baseZh: '词元',
    enRuby: 'token',
    mode: currentRubyMode,
  });
  const longSpecimenStyle = resolveTermDisplayStyle({
    baseZh: '缩放点积注意力',
    enRuby: 'scaled dot-product attention',
    mode: currentRubyMode,
  });

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      titleId={titleId}
      className="w-[min(46rem,94vw)] overflow-hidden"
    >
      <form noValidate onSubmit={handleSave} className="flex h-[min(41rem,85vh)] max-h-[85vh] flex-col text-xs text-paper-ink">
        {/* Pinned Top Bar: Optical Emblem + Title + Close */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[color:var(--hairline)] px-5 py-3">
          <div className="flex items-center gap-2">
            <RefPinLogoMark variant="micro" className="h-5 w-5" />
            <h1 id={titleId} className="text-sm font-semibold tracking-tight text-paper-ink">
              {t('settings.dialogTitle')}
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-lg p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two-Pane Settings Studio: Left Sidebar Nav + Right Scrollable Content */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <div
            role="tablist"
            aria-orientation="vertical"
            aria-label={t('settings.sectionNav')}
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-[color:var(--hairline)] bg-[var(--hover-wash)]/55 px-3 py-2 sm:w-[164px] sm:flex-col sm:overflow-x-visible sm:border-b-0 sm:border-r sm:px-2.5 sm:py-3"
          >
            {(
              [
                {
                  id: 'translation' as const,
                  htmlId: tabTranslationId,
                  label: t('settings.tabTranslation'),
                  icon: Languages,
                },
                {
                  id: 'layout' as const,
                  htmlId: tabLayoutId,
                  label: t('settings.tabLayout'),
                  icon: Layers,
                },
                {
                  id: 'search' as const,
                  htmlId: tabSearchId,
                  label: t('settings.tabSearch'),
                  icon: Search,
                },
                {
                  id: 'sync' as const,
                  htmlId: tabSyncId,
                  label: t('settings.tabSync'),
                  icon: Cloud,
                },
              ] as const
            ).map(({ id, htmlId, label, icon: Icon }, idx, list) => {
              const active = sectionTab === id;
              const onSectionTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
                let nextIdx: number | null = null;
                if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                  nextIdx = (idx + 1) % list.length;
                } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                  nextIdx = (idx - 1 + list.length) % list.length;
                } else if (event.key === 'Home') {
                  nextIdx = 0;
                } else if (event.key === 'End') {
                  nextIdx = list.length - 1;
                }
                if (nextIdx === null) return;
                event.preventDefault();
                setSectionTab(list[nextIdx].id);
                const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                  '[role="tab"]',
                );
                buttons?.[nextIdx]?.focus();
              };
              return (
                <button
                  key={id}
                  id={htmlId}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setSectionTab(id)}
                  onKeyDown={onSectionTabKeyDown}
                  className={clsx(
                    'refpin-tab-btn relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                    active
                      ? 'bg-paper-card font-medium text-paper-ink shadow-sm'
                      : 'text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                  )}
                >
                  <Icon
                    aria-hidden="true"
                    className={clsx(
                      'h-3.5 w-3.5 shrink-0',
                      active ? 'text-paper-gold' : 'text-paper-muted',
                    )}
                  />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Scrollable Right Settings Body */}
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3.5">

        <div
          role="tabpanel"
          aria-labelledby={tabLayoutId}
          hidden={sectionTab !== 'layout'}
        >
          {sectionTab === 'layout' && (
            <LayoutEngineSettingsPanel
              draft={layoutDraft}
              onChange={setLayoutDraft}
              hasStoredToken={credentialStatus.externalParserToken}
              onClearStoredToken={async () => {
                try {
                  await desktopAdapter.deleteCredential('external_parser_token');
                  setLayoutDraft((prev) => ({ ...prev, externalApiKey: '' }));
                  await refreshCredentialStatus();
                  setValidationError(null);
                  showToast(t('settings.keyCleared'));
                } catch {
                  setValidationError(t('intelligence.keyringFailed'));
                }
              }}
            />
          )}
        </div>

        <div
          role="tabpanel"
          aria-labelledby={tabSearchId}
          hidden={sectionTab !== 'search'}
        >
          {sectionTab === 'search' && (
            <>
              <AcademicSearchSettingsPanel
                draft={searchDraft}
                onChange={setSearchDraft}
                hasStoredS2Key={Boolean(credentialStatus.semanticScholarApiKey)}
                ezproxyError={searchEzproxyError}
                onClearEzproxyError={() => setSearchEzproxyError(null)}
                onClearStoredS2Key={async () => {
                  try {
                    await desktopAdapter.deleteCredential('semantic_scholar_api_key');
                    setSearchDraft((prev) => ({ ...prev, semanticScholarApiKey: '' }));
                    await refreshCredentialStatus();
                    setValidationError(null);
                    showToast(t('settings.keyCleared'));
                  } catch {
                    setValidationError(t('intelligence.keyringFailed'));
                  }
                }}
              />
              {open && desktopAdapter.isDesktop() && <LocalLibrarySettings />}
            </>
          )}
        </div>

        <div
          role="tabpanel"
          aria-labelledby={tabSyncId}
          hidden={sectionTab !== 'sync'}
        >
          {sectionTab === 'sync' && (
            <CloudSyncSettingsPanel
              draft={syncDraft}
              onChange={setSyncDraft}
              e2ePassphrase={e2ePassphrase}
              onE2ePassphraseChange={setE2ePassphrase}
              credentialStatus={credentialStatus}
              onRefreshCredentials={async () => {
                await refreshCredentialStatus();
              }}
            />
          )}
        </div>

        <div
          role="tabpanel"
          aria-labelledby={tabTranslationId}
          hidden={sectionTab !== 'translation'}
        >
        <p className="mt-2.5 leading-relaxed text-paper-muted">{t('translate.sqliteHint')}</p>

        {/* Provider Mode Tabs */}
        <div className="mt-3">
          <span className="text-[11px] font-medium text-paper-muted">
            {t('translate.providerMode')}
          </span>
          <div
            role="tablist"
            aria-label={t('translate.providerMode')}
            className="mt-1.5 grid grid-cols-3 gap-1 rounded-xl border border-[color:var(--hairline)] bg-[var(--hover-wash)] p-1"
          >
            {(
              [
                {
                  kind: 'openai_compat' as const,
                  label: t('translate.providerOpenAi'),
                  icon: Cpu,
                },
                {
                  kind: 'ollama' as const,
                  label: t('translate.providerOllama'),
                  icon: Server,
                },
                {
                  kind: 'deterministic_eval' as const,
                  label: t('translate.providerEval'),
                  icon: Sparkles,
                },
              ] as const
            ).map(({ kind, label, icon: Icon }, idx, list) => {
              const selected = draft.providerKind === kind;
              const onProviderTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
                let nextIdx: number | null = null;
                if (event.key === 'ArrowRight') nextIdx = (idx + 1) % list.length;
                else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + list.length) % list.length;
                else if (event.key === 'Home') nextIdx = 0;
                else if (event.key === 'End') nextIdx = list.length - 1;
                if (nextIdx === null) return;
                event.preventDefault();
                switchProviderKind(list[nextIdx].kind);
                const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                  '[role="tab"]',
                );
                buttons?.[nextIdx]?.focus();
              };
              return (
                <button
                  key={kind}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => switchProviderKind(kind)}
                  onKeyDown={onProviderTabKeyDown}
                  className={clsx(
                    'inline-flex min-h-[32px] items-center justify-center gap-1.5 whitespace-normal rounded-lg px-2 py-1 text-center text-[11px] font-medium leading-tight transition-colors',
                    selected
                      ? 'bg-paper-card text-paper-ink shadow-sm ring-1 ring-[color:var(--hairline-strong)]'
                      : 'text-paper-muted hover:text-paper-ink',
                  )}
                >
                  <Icon
                    className={clsx(
                      'h-3.5 w-3.5 shrink-0',
                      selected ? 'text-paper-gold' : 'text-paper-muted',
                    )}
                  />
                  <span>{label}</span>
                  {kind === 'ollama' && ollamaModels.length > 0 && (
                    <span className="shrink-0 rounded-md bg-[var(--amber-soft)] px-1.5 font-mono text-[10px] text-paper-goldtext">
                      {ollamaModels.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Mode 1: OpenAI-Compatible API */}
        {draft.providerKind === 'openai_compat' && (
          <div className="mt-3 space-y-2.5">
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-paper-muted">{t('translate.presets')}</span>
                {OPENAI_PRESETS.map((preset) => {
                  const isActive = activePresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => {
                        setValidationError(null);
                        setDraft((prev) => ({
                          ...prev,
                          providerKind: 'openai_compat',
                          apiBaseUrl: preset.apiBaseUrl,
                          model: preset.model,
                        }));
                      }}
                      className={clsx(
                        'rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                        isActive
                          ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] text-paper-goldtext'
                          : 'border-[color:var(--hairline)] bg-transparent text-paper-muted hover:border-[color:var(--hairline-strong)] hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                      )}
                    >
                      {presetLabel(preset.id, preset.label)}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-pressed={activePresetId === 'custom'}
                  onClick={() => {
                    if (activePresetId !== 'custom') {
                      setDraft((prev) => ({
                        ...prev,
                        providerKind: 'openai_compat',
                        apiBaseUrl: '',
                      }));
                    }
                    window.requestAnimationFrame(() => baseUrlInputRef.current?.focus());
                  }}
                  className={clsx(
                    'rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                    activePresetId === 'custom'
                      ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] text-paper-goldtext'
                      : 'border-[color:var(--hairline)] bg-transparent text-paper-muted hover:border-[color:var(--hairline-strong)] hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                  )}
                >
                  {t('translate.custom')}
                </button>
              </div>
              <p className="mt-1.5 border-l-2 border-paper-gold py-0.5 pl-2.5 text-[11px] leading-relaxed text-paper-muted">
                {t('translate.siliconflowFreeHint')}
              </p>
            </div>

            <label className="block text-paper-muted">
              {t('translate.baseUrl')}
              <input
                ref={baseUrlInputRef}
                type="url"
                required
                aria-invalid={Boolean(validationError && !isValidHttpUrl(draft.apiBaseUrl))}
                value={draft.apiBaseUrl}
                onChange={(e) => {
                  setValidationError(null);
                  setDraft({ ...draft, apiBaseUrl: e.target.value });
                }}
                placeholder="https://api.deepseek.com/v1"
                className={fieldClass}
              />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block text-paper-muted">
                {t('translate.modelName')}
                <input
                  ref={modelInputRef}
                  required
                  aria-invalid={Boolean(validationError && !draft.model.trim())}
                  value={draft.model}
                  onChange={(e) => {
                    setValidationError(null);
                    setDraft({ ...draft, model: e.target.value });
                  }}
                  placeholder={t('translate.modelHint')}
                  className={fieldClass}
                />
              </label>

              <label className="block text-paper-muted">
                <span className="flex items-center justify-between gap-1">
                  <span className="inline-flex items-center gap-1 truncate">
                    <KeyRound className="h-3 w-3 shrink-0" />
                    {t('translate.apiKey')}
                  </span>
                  {(draft.apiKey || credentialStatus.llmApiKey) && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (desktopAdapter.isDesktop() && credentialStatus.llmApiKey) {
                          try {
                            await desktopAdapter.deleteCredential('llm_api_key');
                            await refreshCredentialStatus();
                          } catch {
                            setValidationError(t('intelligence.keyringFailed'));
                            return;
                          }
                        }
                        setDraft((prev) => ({ ...prev, apiKey: '' }));
                        setValidationError(null);
                        showToast(t('settings.keyCleared'));
                      }}
                      className="shrink-0 text-[10.5px] text-paper-goldtext hover:underline"
                    >
                      {t('settings.clearKey')}
                    </button>
                  )}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={draft.apiKey}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                  placeholder={
                    credentialStatus.llmApiKey
                      ? t('settings.savedKeyPlaceholder')
                      : 'sk-...'
                  }
                  className={fieldClass}
                />
              </label>
            </div>
          </div>
        )}

        {/* Mode 2: Local Ollama */}
        {draft.providerKind === 'ollama' && (
          <div className="mt-3 space-y-2.5">
            <div className="rounded-xl border border-[color:var(--hairline)] bg-[var(--hover-wash)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-paper-ink">
                  {ollamaProbing
                    ? t('translate.ollamaDetecting')
                    : ollamaModels.length > 0
                      ? t('translate.ollamaDetected', { count: ollamaModels.length })
                      : ollamaProbed
                        ? t('translate.ollamaNotFound')
                        : t('translate.ollamaDetect')}
                </span>
                <button
                  type="button"
                  disabled={ollamaProbing}
                  onClick={() => void probeOllama(draft.apiBaseUrl)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/85 px-2.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)] disabled:opacity-50"
                >
                  {ollamaProbing ? (
                    <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
                  ) : (
                    <RefreshCw className="h-3 w-3 text-paper-gold" />
                  )}
                  {t('translate.ollamaDetect')}
                </button>
              </div>

              {ollamaModels.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {ollamaModels.map((modelInfo) => {
                    const selected = draft.model.trim() === modelInfo.name;
                    const sizeLabel = formatByteSize(modelInfo.size);
                    return (
                      <button
                        key={modelInfo.name}
                        type="button"
                        aria-pressed={selected}
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            providerKind: 'ollama',
                            model: modelInfo.name,
                          }))
                        }
                        className={clsx(
                          'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                          selected
                            ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] text-paper-goldtext'
                            : 'border-[color:var(--hairline)] bg-paper-card/75 text-paper-ink hover:border-[color:var(--hairline-strong)]',
                        )}
                      >
                        <span className="font-mono">{modelInfo.name}</span>
                        {sizeLabel && (
                          <span className="text-[10px] opacity-75">{sizeLabel}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block text-paper-muted">
                {t('translate.endpoint')}
                <input
                  ref={baseUrlInputRef}
                  type="url"
                  required
                  aria-invalid={Boolean(validationError && !isValidHttpUrl(draft.apiBaseUrl))}
                  value={draft.apiBaseUrl}
                  onChange={(e) => {
                    setValidationError(null);
                    setDraft({ ...draft, apiBaseUrl: e.target.value });
                  }}
                  placeholder={DEFAULT_OLLAMA_BASE_URL}
                  className={fieldClass}
                />
              </label>

              <label className="block text-paper-muted">
                {t('translate.modelName')}
                <input
                  ref={modelInputRef}
                  required
                  aria-invalid={Boolean(validationError && !draft.model.trim())}
                  value={draft.model}
                  onChange={(e) => {
                    setValidationError(null);
                    setDraft({ ...draft, model: e.target.value });
                  }}
                  placeholder="qwen2.5:7b"
                  className={fieldClass}
                />
              </label>
            </div>
          </div>
        )}

        {/* Mode 3: Built-in Offline Layout Preview (deterministic_eval) */}
        {draft.providerKind === 'deterministic_eval' && (
          <div className="mt-3 rounded-xl border border-[color:var(--amber-line)] bg-[var(--amber-soft)] p-3">
            <p className="leading-relaxed text-paper-ink">{t('translate.evalPreviewHint')}</p>
          </div>
        )}

        {/* Shared Controls: Target Language, Concurrency, Glossary Prompt Anchor */}
        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-[color:var(--hairline)] pt-3">
          <div>
            <span className="text-[11px] font-medium text-paper-muted">{t('translate.target')}</span>
            <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] p-0.5">
              {(
                [
                  ['zh-CN', t('language.chinese')],
                  ['en', t('language.english')],
                ] as const
              ).map(([lang, label]) => (
                <button
                  key={lang}
                  type="button"
                  aria-pressed={draft.targetLang === lang}
                  onClick={() => setDraft({ ...draft, targetLang: lang })}
                  className={clsx(
                    'rounded-md py-1 font-medium transition-colors',
                    draft.targetLang === lang
                      ? 'bg-paper-card text-paper-ink shadow-sm'
                      : 'text-paper-muted hover:text-paper-ink',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <label className="block text-[11px] font-medium text-paper-muted">
            {t('translate.concurrency', { count: draft.concurrency })}
            <input
              type="range"
              min={1}
              max={5}
              step={1}
              value={draft.concurrency}
              onChange={(e) => setDraft({ ...draft, concurrency: Number(e.target.value) })}
              className="mt-2.5 w-full accent-paper-gold"
            />
          </label>
        </div>

        <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-paper-ink">
          <input
            type="checkbox"
            checked={draft.useGlossaryPrompt}
            onChange={(e) => setDraft({ ...draft, useGlossaryPrompt: e.target.checked })}
            className="accent-paper-gold"
          />
          <span>{t('translate.useGlossaryPrompt')}</span>
        </label>

        {/* Term Annotations (smart / underline / all / off) */}
        {/* Section-Parallel Streaming & Post-Section Polish Mode */}
        <div className="mt-3 space-y-2 border-t border-[color:var(--hairline)] pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-paper-muted">
              {t('translate.polishModeLabel')}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-paper-muted">
            {t('translate.polishModeHint')}
          </p>
          <div
            role="group"
            aria-label={t('translate.polishModeLabel')}
            className="grid grid-cols-3 gap-1 rounded-xl border border-[color:var(--hairline)] bg-[var(--hover-wash)] p-1"
          >
            {(
              [
                ['off', t('translate.polishOff')],
                ['fast', t('translate.polishFast')],
                ['strong', t('translate.polishStrong')],
              ] as const
            ).map(([modeValue, label]) => {
              const selected = (draft.polishMode ?? 'fast') === modeValue;
              return (
                <button
                  key={modeValue}
                  type="button"
                  data-polish-mode-option={modeValue}
                  aria-pressed={selected}
                  onClick={() => setDraft((prev) => ({ ...prev, polishMode: modeValue }))}
                  className={clsx(
                    'rounded-lg px-2 py-1.5 text-center text-[11px] font-medium transition-colors',
                    selected
                      ? 'bg-paper-card text-paper-ink shadow-sm ring-1 ring-[color:var(--amber-line)]'
                      : 'text-paper-muted hover:bg-paper-card/50 hover:text-paper-ink',
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11.5px] text-paper-ink">
            <input
              type="checkbox"
              checked={draft.streamingTranslationEnabled ?? true}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, streamingTranslationEnabled: e.target.checked }))
              }
              className="h-3.5 w-3.5 accent-paper-gold"
            />
            <span>{t('translate.streamingToggle')}</span>
          </label>
        </div>

        <div className="mt-3 border-t border-[color:var(--hairline)] pt-3">
          <span className="text-[11px] font-medium text-paper-muted">
            {t('translate.rubyModeLabel')}
          </span>
          <p className="mt-0.5 text-[11px] leading-relaxed text-paper-muted">
            {t('translate.rubyModeHint')}
          </p>
          <div
            role="group"
            aria-label={t('translate.rubyModeLabel')}
            className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl border border-[color:var(--hairline)] bg-[var(--hover-wash)] p-1"
          >
            {(
              [
                ['smart', t('translate.rubyModeSmart11')],
                ['underline', t('translate.rubyModeUnderline')],
                ['all', t('translate.rubyModeAll')],
                ['off', t('translate.rubyModeOff')],
              ] as const
            ).map(([modeValue, label]) => {
              const selected = currentRubyMode === modeValue;
              return (
                <button
                  key={modeValue}
                  type="button"
                  data-ruby-mode-option={modeValue}
                  aria-pressed={selected}
                  onClick={() => setDraft((prev) => ({ ...prev, rubyTermMode: modeValue }))}
                  className={clsx(
                    'rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium transition-colors',
                    selected
                      ? 'bg-paper-card text-paper-ink shadow-sm ring-1 ring-[color:var(--amber-line)]'
                      : 'text-paper-muted hover:bg-paper-card/50 hover:text-paper-ink',
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Live Visual Preview Specimen */}
          <div
            data-ruby-specimen={currentRubyMode}
            className="mt-2 rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-3 py-2"
          >
            <div className="text-[10px] text-paper-muted">
              <span>{locale === 'zh-CN' ? '排版实时预览' : 'Live Typography Preview'}</span>
            </div>
            <p className="mt-1 font-serif text-[13px] leading-[1.85] text-paper-ink">
              每个{' '}
              {shortSpecimenStyle === 'ruby' ? (
                <ruby className="overlay-ruby-term" title="词元 · token">
                  词元
                  <rp>(</rp>
                  <rt className="overlay-ruby-rt">token</rt>
                  <rp>)</rp>
                </ruby>
              ) : shortSpecimenStyle === 'underline' ? (
                <span
                  className="overlay-term-underline border-b border-dotted border-paper-gold/80 pb-[1px]"
                  title="词元 · token"
                >
                  词元
                </span>
              ) : (
                <span>词元</span>
              )}{' '}
              均通过{' '}
              {longSpecimenStyle === 'ruby' ? (
                <ruby
                  className="overlay-ruby-term"
                  title="缩放点积注意力 · scaled dot-product attention"
                >
                  缩放点积注意力
                  <rp>(</rp>
                  <rt className="overlay-ruby-rt">scaled dot-product attention</rt>
                  <rp>)</rp>
                </ruby>
              ) : longSpecimenStyle === 'underline' ? (
                <span
                  className="overlay-term-underline border-b border-dotted border-paper-gold/80 pb-[1px]"
                  title="缩放点积注意力 · scaled dot-product attention"
                >
                  缩放点积注意力
                </span>
              ) : (
                <span>缩放点积注意力</span>
              )}{' '}
              聚合上下文信息。
            </p>
          </div>
        </div>

        {/* Translation Utilities: Connection Test & Cache Maintenance */}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[color:var(--hairline)] pt-3">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-2.5 py-1.5 text-paper-ink transition-colors hover:bg-[var(--hover-wash)] disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-paper-gold" />
            ) : (
              <Check className="h-3.5 w-3.5 text-paper-gold" />
            )}
            {testing ? t('translate.testingConnection') : t('translate.testConnection')}
          </button>

          <button
            type="button"
            disabled={clearingCache}
            onClick={() => void handleClearCache()}
            title={t('translate.clearCacheAll')}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-2.5 py-1.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink disabled:opacity-50"
          >
            {clearingCache ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            {t('translate.clearCache')}
          </button>
        </div>

        {/* Connection Test Result */}
        {testResult && (
          <div
            role="status"
            className={clsx(
              'mt-3 rounded-lg border p-2.5 text-[11px] leading-relaxed',
              testResult.ok
                ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] text-paper-ink'
                : 'border-red-500/35 bg-red-500/10 text-paper-ink',
            )}
          >
            {testResult.ok
              ? t('translate.testOk', { sample: testResult.text })
              : t('translate.testFail', { reason: testResult.text })}
          </div>
        )}

        {open && sectionTab === 'translation' && desktopAdapter.isDesktop() && (
          <IntelligenceSettings
            sections="ai"
            config={schedulerDraft ?? schedulerConfig}
            change={setSchedulerDraft}
          />
        )}
        {cacheNotice && (
          <div
            role="status"
            className="mt-2.5 rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-2.5 py-1.5 text-[11px] text-paper-muted"
          >
            {cacheNotice}
          </div>
        )}
        </div>
        </div>
        </div>

        {/* Shared Validation Alert (always visible regardless of active section tab) */}
        {validationError && (
          <div
            role="alert"
            data-settings-validation-error="true"
            className="mx-5 mb-2 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-[11px] leading-relaxed text-paper-ink"
          >
            {validationError}
          </div>
        )}

        {/* Pinned Right-Aligned Footer Actions */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[color:var(--hairline)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="whitespace-nowrap rounded-lg border border-[color:var(--hairline-strong)] px-3 py-1.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="whitespace-nowrap rounded-lg border border-transparent bg-amber-700 px-3.5 py-1.5 font-medium text-[#fffaf2] transition-colors hover:bg-amber-800"
          >
            {t('settings.save')}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
