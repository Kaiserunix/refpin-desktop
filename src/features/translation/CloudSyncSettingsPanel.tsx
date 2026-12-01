import { useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  FolderOpen,
  FolderSync,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import clsx from 'clsx';
import type {
  CloudSyncConfig,
  CloudSyncMode,
  CredentialStatus,
  PdfCacheStats,
} from '../../domain/desktop';
import { hydrateCrossCanvas } from '../../state/crossCanvasStore';
import { flushPendingCanvasStateSaves, refreshSyncedAnnotations } from '../../state/tabsStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';

import { NetworkProxyAndSnapshotsSettings, S3Settings } from './LocalNetworkSettings';
import { IntelligenceSettings } from './IntelligenceSettings';
import { DEFAULT_CLOUD_SYNC_CONFIG } from '../../domain/desktop';
interface CloudSyncSettingsPanelProps {
  draft: CloudSyncConfig;
  onChange: (next: CloudSyncConfig) => void;
  e2ePassphrase?: string;
  onE2ePassphraseChange?: (value: string) => void;
  credentialStatus?: CredentialStatus;
  onRefreshCredentials?: () => Promise<void>;
}

const fieldClass =
  'mt-1 w-full rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1.5 text-xs text-paper-ink outline-none transition-colors focus:border-[color:var(--amber-line)]';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 0.1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

export function CloudSyncSettingsPanel({
  draft,
  onChange,
  e2ePassphrase = '',
  onE2ePassphraseChange,
  credentialStatus,
  onRefreshCredentials,
}: CloudSyncSettingsPanelProps) {
  const { t } = useI18n();
  const windowChromeStyle = usePreferencesStore((s) => s.windowChromeStyle);
  const setWindowChromeStyle = usePreferencesStore((s) => s.setWindowChromeStyle);
  const [syncNotice, setSyncNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [probing, setProbing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [cacheStats, setCacheStats] = useState<PdfCacheStats | null>(null);
  const [clearingPdfCache, setClearingPdfCache] = useState(false);
  const isDesktop = desktopAdapter.isDesktop();

  useEffect(() => {
    if (!isDesktop) return;
    let active = true;
    void desktopAdapter
      .getPdfCacheStats()
      .then((stats) => {
        if (active) setCacheStats(stats);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isDesktop]);

  const selectMode = (mode: CloudSyncMode) => {
    setSyncNotice(null);
    onChange({ ...draft, mode });
  };

  const handleBrowseFolder = async () => {
    const picked = await desktopAdapter.pickDirectory();
    if (picked) {
      onChange({ ...draft, folderPath: picked });
    }
  };

  const persistDraftSyncSecrets = async () => {
    if (!isDesktop) return;
    const saved = usePreferencesStore.getState().cloudSyncConfig;
    const destination = (c: CloudSyncConfig) => [c.mode,c.webdavUrl,c.webdavUsername,c.folderPath,c.s3,c.encryptE2e,c.syncNotes,c.syncTranslations,c.syncPdfCache];
    if (JSON.stringify(destination(saved)) !== JSON.stringify(destination(draft))) throw new Error(t('sync.saveFirst'));
    let touched = false;
    if (draft.webdavPassword.trim()) {
      await desktopAdapter.setCredential('webdav_password', draft.webdavPassword.trim());
      touched = true;
    }
    if (e2ePassphrase.trim()) {
      await desktopAdapter.setCredential('sync_e2e_passphrase', e2ePassphrase.trim());
      touched = true;
    }
    if (touched && onRefreshCredentials) {
      await onRefreshCredentials();
    }
  };

  const handleProbeSync = async () => {
    if (!isDesktop) {
      setSyncNotice({ ok: false, text: t('sync.desktopOnly') });
      return;
    }
    setProbing(true);
    setSyncNotice(null);
    try {
      await persistDraftSyncSecrets();
      await desktopAdapter.probeSync(draft);
      setSyncNotice({ ok: true, text: t('sync.probeOk') });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setSyncNotice({ ok: false, text: t('sync.probeFail', { reason }) });
    } finally {
      setProbing(false);
    }
  };

  const handleSyncNow = async () => {
    if (!isDesktop) {
      setSyncNotice({ ok: false, text: t('sync.desktopOnly') });
      return;
    }
    setSyncing(true);
    setSyncNotice(null);
    try {
      await persistDraftSyncSecrets();
      await flushPendingCanvasStateSaves();
      const report = await desktopAdapter.syncNow(draft);
      if (draft.syncNotes) await Promise.all([hydrateCrossCanvas(), refreshSyncedAnnotations()]);
      onChange({ ...draft, lastSyncedAt: report.syncedAt });
      setSyncNotice({
        ok: true,
        text: t('sync.syncOk', {
          papers: report.papersMerged,
          terms: report.termsMerged,
          translations: report.translationsMerged,
          conflicts: report.conflictsResolved,
        }),
      });
      if (draft.syncPdfCache) {
        const stats = await desktopAdapter.getPdfCacheStats().catch(() => null);
        if (stats) setCacheStats(stats);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setSyncNotice({ ok: false, text: t('sync.syncFail', { reason }) });
    } finally {
      setSyncing(false);
    }
  };

  const handleClearPdfCache = async () => {
    if (!isDesktop || clearingPdfCache) return;
    setClearingPdfCache(true);
    try {
      const freed = await desktopAdapter.clearPdfCache();
      const stats = await desktopAdapter.getPdfCacheStats().catch(() => null);
      if (stats) setCacheStats(stats);
      setSyncNotice({
        ok: true,
        text: t('sync.pdfCacheCleared', { freed: formatBytes(freed) }),
      });
    } finally {
      setClearingPdfCache(false);
    }
  };

  const handleClearStoredSecret = async (slot: 'webdav_password' | 'sync_e2e_passphrase') => {
    if (!isDesktop) return;
    try {
      await desktopAdapter.deleteCredential(slot);
      if (slot === 'webdav_password') {
        onChange({ ...draft, webdavPassword: '' });
      } else if (onE2ePassphraseChange) {
        onE2ePassphraseChange('');
      }
      if (onRefreshCredentials) {
        await onRefreshCredentials();
      }
      setSyncNotice({ ok: true, text: t('settings.keyCleared') });
    } catch {
      setSyncNotice({ ok: false, text: t('intelligence.keyringFailed') });
    }
  };

  const cards: Array<{
    mode: CloudSyncMode;
    title: string;
    desc: string;
    icon: typeof HardDrive;
  }> = [
    {
      mode: 'off',
      title: t('sync.offTitle'),
      desc: t('sync.offDesc'),
      icon: HardDrive,
    },
    {
      mode: 'folder',
      title: t('sync.folderTitle'),
      desc: t('sync.folderDesc'),
      icon: FolderSync,
    },
    {
      mode: 'webdav',
      title: t('sync.webdavTitle'),
      desc: t('sync.webdavDesc'),
      icon: Cloud,
    },
    { mode: 's3', title: t('sync.s3'), desc: t('sync.s3Desc'), icon: Cloud },
  ];

  return (
    <div className="mt-4 space-y-3.5">
      <p className="leading-relaxed text-paper-muted">{t('sync.sectionHint')}</p>

      <div role="radiogroup" aria-label={t('settings.tabSync')} className="space-y-2">
        {cards.map(({ mode, title, desc, icon: Icon }) => {
          const selected = draft.mode === mode;
          return (
            <div
              key={mode}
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
                onClick={() => selectMode(mode)}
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
                  <span className="block font-medium text-paper-ink">{title}</span>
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

              {selected && mode === 'folder' && (
                <div className="border-t border-[color:var(--hairline)] px-3 pb-3 pt-2.5">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={draft.folderPath}
                      onChange={(e) => onChange({ ...draft, folderPath: e.target.value })}
                      placeholder={t('sync.folderPlaceholder')}
                      className={clsx(fieldClass, 'mt-0 flex-1')}
                    />
                    <button
                      type="button"
                      onClick={() => void handleBrowseFolder()}
                      className="shrink-0 rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/85 px-2.5 py-1.5 text-[11px] font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)]"
                    >
                      {t('sync.chooseFolder')}
                    </button>
                  </div>
                </div>
              )}

              {selected && mode === 's3' && (
                <S3Settings
                  config={draft.s3 ?? DEFAULT_CLOUD_SYNC_CONFIG.s3!}
                  change={(s3) => onChange({ ...draft, s3 })}
                />
              )}
              {selected && mode === 'webdav' && (
                <div className="space-y-2 border-t border-[color:var(--hairline)] px-3 pb-3 pt-2.5">
                  <label className="block">
                    <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                      {t('sync.webdavUrlLabel')}
                    </span>
                    <input
                      type="url"
                      value={draft.webdavUrl}
                      onChange={(e) => onChange({ ...draft, webdavUrl: e.target.value })}
                      placeholder="https://dav.jianguoyun.com/dav/RefPin/"
                      className={fieldClass}
                    />
                  </label>
                  <div className="grid items-end gap-2 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-[11px] font-medium leading-snug text-[var(--paper-ink-2)]">
                        {t('sync.webdavUserLabel')}
                      </span>
                      <input
                        type="text"
                        autoComplete="username"
                        value={draft.webdavUsername}
                        onChange={(e) => onChange({ ...draft, webdavUsername: e.target.value })}
                        className={fieldClass}
                      />
                    </label>
                    <label className="block">
                      <span className="flex items-baseline justify-between gap-1.5 text-[11px] font-medium leading-snug text-[var(--paper-ink-2)]">
                        <span>{t('sync.webdavPassLabel')}</span>
                        {credentialStatus?.webdavPassword && (
                          <button
                            type="button"
                            onClick={() => void handleClearStoredSecret('webdav_password')}
                            className="shrink-0 text-[10px] text-paper-goldtext hover:underline"
                          >
                            {t('settings.clearKey')}
                          </button>
                        )}
                      </span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={draft.webdavPassword}
                        onChange={(e) => onChange({ ...draft, webdavPassword: e.target.value })}
                        placeholder={
                          credentialStatus?.webdavPassword
                            ? t('settings.savedKeyPlaceholder')
                            : '••••••••'
                        }
                        className={fieldClass}
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {draft.mode !== 'off' && (
        <div className="space-y-2.5 border-t border-[color:var(--hairline)] pt-3.5">
          <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-paper-ink">
            <input
              type="checkbox"
              checked={Boolean(draft.autoSync)}
              onChange={(e) => onChange({ ...draft, autoSync: e.target.checked })}
              className="h-3.5 w-3.5 accent-paper-gold"
            />
            <span>{t('sync.auto')}</span>
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-paper-muted">
              {t('sync.scopeHeading')}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={probing || syncing}
                onClick={() => void handleProbeSync()}
                className="inline-flex items-center gap-1 rounded-lg border border-[color:var(--hairline-strong)] bg-transparent px-2.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)] disabled:opacity-50"
              >
                {probing && <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />}
                {t('sync.probeButton')}
              </button>
              <button
                type="button"
                disabled={syncing || probing}
                onClick={() => void handleSyncNow()}
                className="inline-flex items-center gap-1 rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)] disabled:opacity-50"
              >
                {syncing ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                {syncing ? t('sync.syncing') : t('sync.syncNow')}
              </button>
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-paper-ink">
            <input
              type="checkbox"
              checked={draft.encryptE2e}
              onChange={(e) => onChange({ ...draft, encryptE2e: e.target.checked })}
              className="h-3.5 w-3.5 accent-paper-gold"
            />
            <Lock className="h-3 w-3 text-paper-gold" />
            <span>{t('sync.encryptE2e')}</span>
          </label>

          {draft.encryptE2e && (
            <label className="block pl-5">
              <span className="flex items-baseline justify-between gap-1.5 text-[11px] font-medium leading-snug text-paper-muted">
                <span className="inline-flex items-center gap-1">
                  <KeyRound className="h-3 w-3 shrink-0" />
                  <span>{t('sync.e2ePassphraseLabel')}</span>
                </span>
                {credentialStatus?.syncE2ePassphrase && (
                  <button
                    type="button"
                    onClick={() => void handleClearStoredSecret('sync_e2e_passphrase')}
                    className="shrink-0 text-[10px] text-paper-goldtext hover:underline"
                  >
                    {t('settings.clearKey')}
                  </button>
                )}
              </span>
              <input
                type="password"
                autoComplete="off"
                value={e2ePassphrase}
                onChange={(e) => onE2ePassphraseChange?.(e.target.value)}
                placeholder={
                  credentialStatus?.syncE2ePassphrase
                    ? t('settings.savedKeyPlaceholder')
                    : t('sync.e2ePassphrasePlaceholder')
                }
                className={fieldClass}
              />
            </label>
          )}

          <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-paper-ink">
            <input
              type="checkbox"
              checked={draft.syncNotes}
              onChange={(e) => onChange({ ...draft, syncNotes: e.target.checked })}
              className="h-3.5 w-3.5 accent-paper-gold"
            />
            <span>{t('sync.scopeNotes')}</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-paper-ink">
            <input
              type="checkbox"
              checked={draft.syncTranslations}
              onChange={(e) => onChange({ ...draft, syncTranslations: e.target.checked })}
              className="h-3.5 w-3.5 accent-paper-gold"
            />
            <span>{t('sync.scopeTranslations')}</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-paper-ink">
            <input
              type="checkbox"
              checked={draft.mode === 'folder' && draft.syncPdfCache}
              disabled={draft.mode !== 'folder'}
              onChange={(e) => onChange({ ...draft, syncPdfCache: e.target.checked })}
              className="h-3.5 w-3.5 accent-paper-gold"
            />
            <span>{t('sync.scopePdfCache')}</span>
          </label>
          {syncNotice && (
            <p
              role="status"
              className={clsx(
                'mt-1 rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed',
                syncNotice.ok
                  ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] text-paper-goldtext'
                  : 'border-[color:var(--hairline-strong)] bg-[var(--hover-wash)] text-paper-muted',
              )}
            >
              {syncNotice.text}
            </p>
          )}
        </div>
      )}

      {isDesktop && (
        <div className="space-y-2 border-t border-[color:var(--hairline)] pt-3">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-paper-ink">{t('menu.windowChrome')}</span>
            <div
              role="group"
              aria-label={t('menu.windowChrome')}
              className="inline-flex items-center gap-1 rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] p-0.5"
            >
              {(
                [
                  ['windows', t('menu.chromeWindows')],
                  ['mac', t('menu.chromeMac')],
                ] as const
              ).map(([styleOption, label]) => {
                const active = windowChromeStyle === styleOption;
                return (
                  <button
                    key={styleOption}
                    type="button"
                    data-settings-window-chrome={styleOption}
                    aria-pressed={active}
                    onClick={() => setWindowChromeStyle(styleOption)}
                    className={clsx(
                      'rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                      active
                        ? 'bg-paper-card text-paper-ink shadow-sm ring-1 ring-[color:var(--amber-line)]'
                        : 'text-paper-muted hover:text-paper-ink',
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {cacheStats && (
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="min-w-0">
                <span className="font-medium text-paper-ink">{t('sync.pdfCacheTitle')}</span>
                <span className="ml-2 text-paper-muted">
                  {t('sync.pdfCacheSummary', {
                    count: cacheStats.fileCount,
                    used: formatBytes(cacheStats.totalBytes),
                    max: formatBytes(cacheStats.maxBytes),
                  })}
                </span>
              </div>
              <button
                type="button"
                disabled={clearingPdfCache || cacheStats.fileCount === 0}
                onClick={() => void handleClearPdfCache()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1 text-[11px] font-medium text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink disabled:opacity-45"
              >
                {clearingPdfCache ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Trash2 className="h-3 w-3" />
                )}
                {t('sync.pdfCacheClear')}
              </button>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                void desktopAdapter
                  .openAppDataDir()
                  .then(() => setSyncNotice({ ok: true, text: t('diagnostics.openedDataDir') }))
                  .catch((err) =>
                    setSyncNotice({
                      ok: false,
                      text: t('diagnostics.openDataDirFailed', {
                        reason: err instanceof Error ? err.message : String(err),
                      }),
                    }),
                  );
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] px-2.5 py-1 text-[11px] font-medium text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              <FolderOpen className="h-3 w-3 text-paper-gold" />
              {t('diagnostics.openDataDir')}
            </button>
          </div>

          <NetworkProxyAndSnapshotsSettings syncing={syncing} />
          <IntelligenceSettings sections="maintenance" config={null} change={() => {}} />
        </div>
      )}
    </div>
  );
}
