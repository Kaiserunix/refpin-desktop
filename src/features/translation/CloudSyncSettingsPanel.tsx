import { useState } from 'react';
import { Check, Cloud, FolderSync, HardDrive, Lock, RefreshCw } from 'lucide-react';
import clsx from 'clsx';
import type { CloudSyncConfig, CloudSyncMode } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';

interface CloudSyncSettingsPanelProps {
  draft: CloudSyncConfig;
  onChange: (next: CloudSyncConfig) => void;
}

const fieldClass =
  'mt-1 w-full rounded-lg border border-paper-border bg-paper-bg px-2.5 py-1.5 text-xs text-paper-ink outline-none transition-colors focus:border-paper-gold';

export function CloudSyncSettingsPanel({ draft, onChange }: CloudSyncSettingsPanelProps) {
  const { t } = useI18n();
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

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
  ];

  return (
    <div className="mt-3.5 space-y-3">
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
                  ? 'border-paper-goldborder bg-paper-goldbg/55'
                  : 'border-paper-border/80 bg-paper-bg/55 hover:border-paper-gold/45',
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
                    'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors',
                    selected
                      ? 'border-paper-goldborder bg-paper-goldbg text-paper-gold'
                      : 'border-paper-border bg-paper-card text-paper-muted',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-paper-ink">{title}</span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-paper-muted">
                    {desc}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={clsx(
                    'mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                    selected
                      ? 'border-paper-gold bg-paper-gold text-white'
                      : 'border-paper-border bg-paper-card',
                  )}
                >
                  {selected && <Check className="h-2.5 w-2.5" />}
                </span>
              </button>

              {selected && mode === 'folder' && (
                <div className="border-t border-paper-goldborder/40 px-3 pb-3 pt-2.5">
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
                      className="shrink-0 rounded-lg border border-paper-border bg-paper-card px-2.5 py-1.5 text-[11px] font-medium text-paper-ink transition-colors hover:border-paper-gold"
                    >
                      {t('sync.chooseFolder')}
                    </button>
                  </div>
                </div>
              )}

              {selected && mode === 'webdav' && (
                <div className="space-y-2 border-t border-paper-goldborder/40 px-3 pb-3 pt-2.5">
                  <label className="block">
                    <span className="text-[11px] font-medium text-paper-muted">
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
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-[11px] font-medium text-paper-muted">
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
                      <span className="text-[11px] font-medium text-paper-muted">
                        {t('sync.webdavPassLabel')}
                      </span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={draft.webdavPassword}
                        onChange={(e) => onChange({ ...draft, webdavPassword: e.target.value })}
                        placeholder="••••••••"
                        className={fieldClass}
                      />
                    </label>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] text-paper-ink">
                    <input
                      type="checkbox"
                      checked={draft.encryptE2e}
                      onChange={(e) => onChange({ ...draft, encryptE2e: e.target.checked })}
                      className="h-3.5 w-3.5 accent-amber-600"
                    />
                    <Lock className="h-3 w-3 text-paper-gold" />
                    <span>{t('sync.encryptE2e')}</span>
                  </label>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {draft.mode !== 'off' && (
        <div className="space-y-2 rounded-xl border border-paper-border/80 bg-paper-bg/50 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-paper-muted">
              {t('sync.scopeHeading')}
            </span>
            <button
              type="button"
              onClick={() => setSyncNotice(t('sync.pendingBackend'))}
              className="inline-flex items-center gap-1 rounded-lg border border-paper-goldborder bg-paper-card px-2.5 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:border-paper-gold"
            >
              <RefreshCw className="h-3 w-3" />
              {t('sync.syncNow')}
            </button>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-paper-ink">
            <input
              type="checkbox"
              checked={draft.syncNotes}
              onChange={(e) => onChange({ ...draft, syncNotes: e.target.checked })}
              className="h-3.5 w-3.5 accent-amber-600"
            />
            <span>{t('sync.scopeNotes')}</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-paper-ink">
            <input
              type="checkbox"
              checked={draft.syncTranslations}
              onChange={(e) => onChange({ ...draft, syncTranslations: e.target.checked })}
              className="h-3.5 w-3.5 accent-amber-600"
            />
            <span>{t('sync.scopeTranslations')}</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-paper-ink">
            <input
              type="checkbox"
              checked={draft.syncPdfCache}
              onChange={(e) => onChange({ ...draft, syncPdfCache: e.target.checked })}
              className="h-3.5 w-3.5 accent-amber-600"
            />
            <span>{t('sync.scopePdfCache')}</span>
          </label>
          {syncNotice && (
            <p
              role="status"
              className="mt-1 rounded-lg border border-paper-border/70 bg-paper-card px-2.5 py-1.5 text-[11px] leading-relaxed text-paper-muted"
            >
              {syncNotice}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
