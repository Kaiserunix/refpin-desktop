import { useEffect, useState } from 'react';
import { FolderOpen, Globe, History, KeyRound, Trash2 } from 'lucide-react';
import { desktopAdapter } from '../../platform/desktopAdapter';
import type { LibraryConfig, ProxyConfig, S3Config } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { flushPendingCanvasStateSaves } from '../../state/tabsStore';

const fieldClass =
  'mt-1 block w-full rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1.5 text-xs text-paper-ink outline-none transition-colors focus:border-[color:var(--amber-line)]';
const buttonClass =
  'inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)] hover:bg-[var(--hover-wash)] disabled:opacity-45';
const mutedButtonClass =
  'inline-flex items-center gap-1 rounded-lg border border-[color:var(--hairline)] px-2 py-1 text-[11px] text-paper-muted transition-colors hover:border-[color:var(--hairline-strong)] hover:bg-[var(--hover-wash)] hover:text-paper-ink disabled:opacity-45';

type Slot =
  | 'embedding_api_key'
  | 'openalex_api_key'
  | 's3_access_key_id'
  | 's3_secret_access_key'
  | 'proxy_username'
  | 'proxy_password';

export function Secret({ slot }: { slot: Slot }) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [message, setMessage] = useState('');
  async function save(clear: boolean) {
    try {
      if (clear) await desktopAdapter.deleteCredential(slot);
      else await desktopAdapter.setCredential(slot, value);
      setValue('');
      setMessage(t('network.saved'));
    } catch (e) {
      setMessage(String(e));
    }
  }
  return (
    <div className="space-y-1.5">
      <label className="block">
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--paper-ink-2)]">
          <KeyRound className="h-3 w-3 text-paper-gold/80" aria-hidden="true" />
          {t(`network.${slot}`)}
        </span>
        <input
          type="password"
          autoComplete="off"
          className={fieldClass}
          value={value}
          placeholder="••••••••"
          onChange={(e) => {
            setValue(e.target.value);
            setMessage('');
          }}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass} disabled={!value} onClick={() => void save(false)}>
          {t('network.save')}
        </button>
        <button type="button" className={mutedButtonClass} onClick={() => void save(true)}>
          <Trash2 className="h-3 w-3" aria-hidden="true" />
          {t('network.remove')}
        </button>
        {message && (
          <span role="status" className="text-[11px] text-paper-goldtext">
            {message}
          </span>
        )}
      </div>
    </div>
  );
}

export function S3Settings({
  config,
  change,
}: {
  config: S3Config;
  change: (s: S3Config) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2.5 border-t border-[color:var(--hairline)] px-3 pb-3 pt-2.5">
      <div className="grid gap-2 sm:grid-cols-2">
        {(['endpoint', 'bucket', 'region', 'prefix'] as const).map((k) => (
          <label className={k === 'endpoint' ? 'block sm:col-span-2' : 'block'} key={k}>
            <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
              {t(`sync.${k}`)}
            </span>
            <input
              className={fieldClass}
              value={config[k]}
              onChange={(e) => change({ ...config, [k]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-paper-ink">
        <input
          type="checkbox"
          checked={config.pathStyle}
          onChange={(e) => change({ ...config, pathStyle: e.target.checked })}
          className="h-3.5 w-3.5 accent-paper-gold"
        />
        <span>{t('sync.pathStyle')}</span>
      </label>
      <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
        <Secret slot="s3_access_key_id" />
        <Secret slot="s3_secret_access_key" />
      </div>
    </div>
  );
}

export function LocalLibrarySettings() {
  const { t } = useI18n();
  const [lib, setLib] = useState<LibraryConfig | null>(null);
  const [detected, setDetected] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!desktopAdapter.isDesktop()) return;
    let active = true;
    void Promise.all([desktopAdapter.getLibraryConfig(), desktopAdapter.detectZotero()])
      .then(([l, d]) => {
        if (active) {
          setLib(l);
          setDetected(d);
        }
      })
      .catch((e) => {
        if (active) setMessage(String(e));
      });
    return () => {
      active = false;
    };
  }, []);

  if (!desktopAdapter.isDesktop() || !lib) return null;

  async function saveLibrary() {
    if (!lib) return;
    setBusy(true);
    try {
      await desktopAdapter.setLibraryConfig({
        ...lib,
        watchedFolders: lib.watchedFolders.map((s) => s.trim()).filter(Boolean),
      });
      window.dispatchEvent(new Event('refpin-library-changed'));
      setMessage(t('network.saved'));
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2.5 border-t border-[color:var(--hairline)] pt-3">
      <details className="refpin-disclosure">
        <summary>
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
          <span>{t('library.external')}</span>
        </summary>
        <div className="refpin-disclosure-body">
          <fieldset disabled={busy} className="space-y-3">
            <Secret slot="openalex_api_key" />
            <label className="block">
              <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                {t('library.zotero')}
              </span>
              <input
                className={fieldClass}
                value={lib.zoteroDirectory ?? ''}
                placeholder={detected ?? t('library.auto')}
                onChange={(e) => setLib({ ...lib, zoteroDirectory: e.target.value || null })}
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                {t('library.watch')}
              </span>
              <textarea
                className={fieldClass}
                rows={3}
                value={lib.watchedFolders.join('\n')}
                onChange={(e) => setLib({ ...lib, watchedFolders: e.target.value.split('\n') })}
              />
            </label>
            <div className="flex items-center gap-2">
              <button type="button" className={buttonClass} onClick={() => void saveLibrary()}>
                {t('network.save')}
              </button>
              {message && (
                <span role="status" className="text-[11px] text-paper-goldtext">
                  {message}
                </span>
              )}
            </div>
          </fieldset>
        </div>
      </details>
    </div>
  );
}

export function NetworkProxyAndSnapshotsSettings({ syncing }: { syncing: boolean }) {
  const { t } = useI18n();
  const [proxy, setProxy] = useState<ProxyConfig | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void desktopAdapter
      .getProxy()
      .then((p) => {
        if (active) setProxy(p);
      })
      .catch((e) => {
        if (active) setMessage(String(e));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void desktopAdapter
      .listSnapshots()
      .then((n) => {
        if (active) setNames(n);
      })
      .catch((e) => {
        if (active) setMessage(String(e));
      });
    return () => {
      active = false;
    };
  }, [syncing]);

  async function action(fn: () => Promise<string>) {
    setBusy(true);
    try {
      setMessage(await fn());
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 text-xs">
      {proxy && (
        <details className="refpin-disclosure">
          <summary>
            <Globe className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
            <span>{t('network.proxy')}</span>
          </summary>
          <div className="refpin-disclosure-body">
            <fieldset disabled={busy} className="space-y-2.5">
              <select
                aria-label={t('network.proxy')}
                className={fieldClass}
                value={proxy.mode}
                onChange={(e) => setProxy({ ...proxy, mode: e.target.value as ProxyConfig['mode'] })}
              >
                {(['system', 'none', 'manual'] as const).map((m) => (
                  <option key={m} value={m}>
                    {t(`network.${m}`)}
                  </option>
                ))}
              </select>
              {proxy.mode === 'manual' && (
                <>
                  <label className="block">
                    <span className="text-[11px] font-medium text-[var(--paper-ink-2)]">
                      {t('network.url')}
                    </span>
                    <input
                      className={fieldClass}
                      value={proxy.url}
                      placeholder="http://127.0.0.1:7890"
                      onChange={(e) => setProxy({ ...proxy, url: e.target.value })}
                    />
                  </label>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Secret slot="proxy_username" />
                    <Secret slot="proxy_password" />
                  </div>
                </>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() =>
                    void action(async () => {
                      await desktopAdapter.setProxy(proxy);
                      return t('network.saved');
                    })
                  }
                >
                  {t('network.save')}
                </button>
                <button
                  type="button"
                  className={mutedButtonClass}
                  onClick={() =>
                    void action(async () => {
                      const result = await desktopAdapter.testProxy(proxy);
                      return result.reachable
                        ? t('network.ok', { ms: result.latencyMs })
                        : t('network.fail');
                    })
                  }
                >
                  {t('network.test')}
                </button>
              </div>
            </fieldset>
          </div>
        </details>
      )}
      <details className="refpin-disclosure">
        <summary>
          <History className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
          <span>{t('sync.snapshots')}</span>
          {names.length > 0 && (
            <span className="ml-auto rounded-full bg-[var(--hover-wash)] px-2 py-0.5 text-[10px] text-paper-muted">
              {names.length}
            </span>
          )}
        </summary>
        <div className="refpin-disclosure-body space-y-1.5">
          {names.length === 0 ? (
            <p className="text-[11px] text-paper-muted">{t('sync.emptySnapshots')}</p>
          ) : (
            names.map((name) => (
              <div
                key={name}
                className="flex items-center justify-between gap-2 rounded-lg border border-[color:var(--hairline)] bg-paper-card/55 px-2.5 py-1.5"
              >
                <time className="text-[11px] tabular-nums text-paper-ink">
                  {new Date(Number(name.slice(5, -3)) / 1e6).toLocaleString()}
                </time>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy || syncing}
                  onClick={() => {
                    if (window.confirm(t('sync.confirmRestore')))
                      void action(async () => {
                        await flushPendingCanvasStateSaves();
                        await desktopAdapter.restoreSnapshot(name);
                        window.location.reload();
                        return '';
                      });
                  }}
                >
                  {t('sync.restore')}
                </button>
              </div>
            ))
          )}
        </div>
      </details>
      {message && (
        <p
          role="status"
          className="rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-2.5 py-1.5 text-[11px] text-paper-ink"
        >
          {message}
        </p>
      )}
    </div>
  );
}

export function LocalNetworkSettings({ syncing }: { syncing: boolean }) {
  return (
    <div className="space-y-2">
      <LocalLibrarySettings />
      <NetworkProxyAndSnapshotsSettings syncing={syncing} />
    </div>
  );
}
