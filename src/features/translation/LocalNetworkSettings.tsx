import { useEffect, useState } from 'react';
import { desktopAdapter } from '../../platform/desktopAdapter';
import type { LibraryConfig, ProxyConfig, S3Config } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { flushPendingCanvasStateSaves } from '../../state/tabsStore';

const input = 'block w-full rounded border bg-paper-card p-1.5';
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
    <div className="my-1">
      <label>
        {t(`network.${slot}`)}
        <input
          type="password"
          autoComplete="off"
          className={input}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setMessage('');
          }}
        />
      </label>
      <div className="flex gap-3">
        <button type="button" disabled={!value} onClick={() => void save(false)}>
          {t('network.save')}
        </button>
        <button type="button" onClick={() => void save(true)}>
          {t('network.remove')}
        </button>
        <span role="status">{message}</span>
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
    <div className="space-y-2 p-3">
      {(['endpoint', 'bucket', 'region', 'prefix'] as const).map((k) => (
        <label className="block" key={k}>
          {t(`sync.${k}`)}
          <input
            className={input}
            value={config[k]}
            onChange={(e) => change({ ...config, [k]: e.target.value })}
          />
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={config.pathStyle}
          onChange={(e) => change({ ...config, pathStyle: e.target.checked })}
        />{' '}
        {t('sync.pathStyle')}
      </label>
      <Secret slot="s3_access_key_id" />
      <Secret slot="s3_secret_access_key" />
    </div>
  );
}
export function LocalNetworkSettings({ syncing }: { syncing: boolean }) {
  const { t } = useI18n();
  const [lib, setLib] = useState<LibraryConfig | null>(null),
    [detected, setDetected] = useState<string | null>(null);
  const [proxy, setProxy] = useState<ProxyConfig | null>(null),
    [names, setNames] = useState<string[]>([]);
  const [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void Promise.all([
      desktopAdapter.getLibraryConfig(),
      desktopAdapter.detectZotero(),
      desktopAdapter.getProxy(),
    ])
      .then(([l, d, p]) => {
        if (active) {
          setLib(l);
          setDetected(d);
          setProxy(p);
        }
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
    <div className="space-y-3 text-xs">
      {lib && (
        <details>
          <summary>{t('library.external')}</summary>
          <fieldset disabled={busy} className="space-y-2 p-2">
            <Secret slot="openalex_api_key" />
            <label>
              {t('library.zotero')}
              <input
                className={input}
                value={lib.zoteroDirectory ?? ''}
                placeholder={detected ?? t('library.auto')}
                onChange={(e) => setLib({ ...lib, zoteroDirectory: e.target.value || null })}
              />
            </label>
            <label>
              {t('library.watch')}
              <textarea
                className={input}
                rows={3}
                value={lib.watchedFolders.join('\n')}
                onChange={(e) => setLib({ ...lib, watchedFolders: e.target.value.split('\n') })}
              />
            </label>
            <button
              type="button"
              onClick={() =>
                void action(async () => {
                  await desktopAdapter.setLibraryConfig({
                    ...lib,
                    watchedFolders: lib.watchedFolders.map((s) => s.trim()).filter(Boolean),
                  });
                  window.dispatchEvent(new Event('refpin-library-changed'));
                  return t('network.saved');
                })
              }
            >
              {t('network.save')}
            </button>
          </fieldset>
        </details>
      )}
      {proxy && (
        <details>
          <summary>{t('network.proxy')}</summary>
          <fieldset disabled={busy} className="space-y-2 p-2">
            <select
              aria-label={t('network.proxy')}
              className={input}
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
                <label>
                  {t('network.url')}
                  <input
                    className={input}
                    value={proxy.url}
                    onChange={(e) => setProxy({ ...proxy, url: e.target.value })}
                  />
                </label>
                <Secret slot="proxy_username" />
                <Secret slot="proxy_password" />
              </>
            )}
            <div className="flex gap-3">
              <button
                type="button"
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
        </details>
      )}
      <details>
        <summary>{t('sync.snapshots')}</summary>
        {names.length === 0 ? (
          <p>{t('sync.emptySnapshots')}</p>
        ) : (
          names.map((name) => (
            <div key={name} className="flex justify-between p-1">
              <time>{new Date(Number(name.slice(5, -3)) / 1e6).toLocaleString()}</time>
              <button
                type="button"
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
      </details>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
