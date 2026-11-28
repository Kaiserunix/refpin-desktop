import { useState, type FormEvent } from 'react';
import {
  Archive,
  ArrowRight,
  BookOpen,
  FileText,
  FolderOpen,
  Globe,
  Keyboard,
  Pin,
  Settings,
  Trash2,
  Upload,
} from 'lucide-react';
import clsx from 'clsx';
import { useI18n } from '../../i18n';
import { LanguageToggle } from '../../i18n/LanguageToggle';
import { SAMPLES } from '../../config/samples';
import type { RecentPaperRecord, Theme } from '../../domain/desktop';
import { usePreferencesStore } from '../../state/preferencesStore';

interface LandingViewProps {
  recent: RecentPaperRecord[];
  onPickLocal: () => void;
  onDropFile: (file: File) => void;
  onOpenSample: (sampleId: string) => void;
  onOpenRecent: (record: RecentPaperRecord) => void;
  onDeleteRecent: (paperHash: string) => void;
  onOpenRemote: (urlOrArxiv: string) => Promise<unknown>;
  onOpenTranslateSettings: () => void;
  onOpenBackup: () => void;
  onOpenShortcuts?: () => void;
}

const THEME_IDS: Theme[] = ['light', 'sepia', 'dark'];

export function LandingView({
  recent,
  onPickLocal,
  onDropFile,
  onOpenSample,
  onOpenRecent,
  onDeleteRecent,
  onOpenRemote,
  onOpenTranslateSettings,
  onOpenBackup,
  onOpenShortcuts,
}: LandingViewProps) {
  const { t } = useI18n();
  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);

  const [dragging, setDragging] = useState(false);
  const [remoteInput, setRemoteInput] = useState('');
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [openingRemote, setOpeningRemote] = useState(false);

  const themeLabels: Record<Theme, string> = {
    light: t('theme.light'),
    sepia: t('theme.sepia'),
    dark: t('theme.dark'),
  };

  const handleRemoteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!remoteInput.trim() || openingRemote) return;
    setRemoteError(null);
    setOpeningRemote(true);
    try {
      await onOpenRemote(remoteInput);
      setRemoteInput('');
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningRemote(false);
    }
  };

  return (
    <div className="relative flex h-full flex-col overflow-y-auto bg-paper-bg px-6 py-10">
      <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-8 w-8 items-center justify-center rounded-lg bg-paper-ink text-sm font-bold text-paper-card">
            R
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-paper-bg bg-paper-gold" />
          </span>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-paper-ink">
              RefPin Desktop
            </h1>
            <p className="text-[11px] text-paper-muted">{t('landing.tagline')}</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div
            role="group"
            aria-label={t('theme.choose')}
            className="flex rounded-lg border border-paper-border bg-paper-card p-0.5 text-[11px]"
          >
            {THEME_IDS.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={theme === id}
                onClick={() => setTheme(id)}
                className={clsx(
                  'rounded-md px-2 py-1 font-medium transition',
                  theme === id
                    ? 'bg-paper-goldbg text-paper-goldtext'
                    : 'text-paper-muted hover:text-paper-ink',
                )}
              >
                {themeLabels[id]}
              </button>
            ))}
          </div>
          <LanguageToggle />
          <button
            type="button"
            onClick={onOpenBackup}
            title={t('backup.title')}
            className="flex items-center gap-1 rounded-lg border border-paper-border bg-paper-card px-2 py-1.5 text-xs text-paper-ink transition hover:border-paper-gold"
          >
            <Archive className="h-3.5 w-3.5 text-paper-gold" />
            <span>{t('backup.openButton')}</span>
          </button>
          {onOpenShortcuts && (
            <button
              type="button"
              onClick={onOpenShortcuts}
              title={`${t('shortcuts.title')} (?)`}
              aria-label={t('shortcuts.title')}
              className="flex items-center rounded-lg border border-paper-border bg-paper-card p-1.5 text-paper-muted transition hover:border-paper-gold hover:text-paper-ink"
            >
              <Keyboard className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenTranslateSettings}
            title={t('translate.settings')}
            className="flex items-center gap-1 rounded-lg border border-paper-border bg-paper-card px-2.5 py-1.5 text-xs text-paper-ink transition hover:border-paper-gold"
          >
            <Settings className="h-3.5 w-3.5 text-paper-gold" />
            <span>{t('translate.settings')}</span>
          </button>
        </div>
      </div>

      <div className="mx-auto mt-8 w-full max-w-2xl space-y-6">
        <button
          type="button"
          onClick={onPickLocal}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) onDropFile(file);
          }}
          className={clsx(
            'group flex w-full flex-col items-center gap-3 rounded-2xl border border-dashed bg-paper-card px-8 py-12 shadow-paper transition-all',
            dragging
              ? '-translate-y-0.5 border-paper-gold bg-paper-goldbg'
              : 'border-paper-border hover:-translate-y-0.5 hover:border-paper-gold',
          )}
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-paper-bg text-paper-muted transition group-hover:bg-paper-goldbg group-hover:text-paper-gold">
            {dragging ? <Upload className="h-5 w-5" /> : <FolderOpen className="h-5 w-5" />}
          </span>
          <span className="text-sm font-medium text-paper-ink">{t('landing.dropTitle')}</span>
          <span className="text-xs text-paper-muted">{t('landing.dropSubtitle')}</span>
        </button>

        <form onSubmit={(e) => void handleRemoteSubmit(e)} className="flex gap-2">
          <label className="flex flex-1 items-center gap-2 rounded-xl border border-paper-border bg-paper-card px-3 py-2 focus-within:border-paper-gold">
            <Globe className="h-4 w-4 shrink-0 text-paper-muted" />
            <input
              value={remoteInput}
              onChange={(e) => setRemoteInput(e.target.value)}
              placeholder={t('landing.remotePlaceholder')}
              aria-label={t('remote.label')}
              className="w-full bg-transparent text-xs text-paper-ink outline-none placeholder:text-paper-muted"
            />
          </label>
          <button
            type="submit"
            disabled={openingRemote || !remoteInput.trim()}
            className="rounded-xl bg-paper-ink px-4 py-2 text-xs font-medium text-paper-card transition hover:opacity-90 disabled:opacity-40"
          >
            {openingRemote ? t('landing.remoteFetching') : t('landing.remoteSubmit')}
          </button>
        </form>
        {remoteError && (
          <p
            role="alert"
            className="rounded-lg border border-paper-goldborder bg-paper-goldbg px-3 py-2 text-xs text-paper-ink"
          >
            {remoteError}
          </p>
        )}

        <section>
          <h2 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-paper-muted">
            <BookOpen className="h-3.5 w-3.5" />
            {t('landing.samplesHeading')}
          </h2>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {SAMPLES.map((sample) => (
              <button
                key={sample.id}
                type="button"
                onClick={() => onOpenSample(sample.id)}
                className="group flex items-center gap-2.5 rounded-xl border border-paper-border bg-paper-card px-3.5 py-3 text-left shadow-paper transition hover:-translate-y-0.5 hover:border-paper-gold"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-goldbg text-paper-gold">
                  <FileText className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium text-paper-ink">
                    {sample.title}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-paper-muted">
                    {sample.subtitle}
                  </span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-paper-muted transition group-hover:translate-x-0.5 group-hover:text-paper-gold" />
              </button>
            ))}
          </div>
        </section>

        {recent.length > 0 && (
          <section>
            <h2 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-paper-muted">
              {t('landing.recentHeading')}
            </h2>
            <ul className="divide-y divide-paper-border rounded-xl border border-paper-border bg-paper-card">
              {recent.map((entry) => (
                <li key={entry.paperHash} className="flex items-center gap-2 px-3">
                  <button
                    type="button"
                    onClick={() => onOpenRecent(entry)}
                    className="group flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left"
                  >
                    <FileText className="h-4 w-4 shrink-0 text-paper-muted group-hover:text-paper-gold" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-paper-ink">
                        {entry.fileName}
                      </span>
                      <span className="mt-0.5 flex items-center gap-2 text-[11px] text-paper-muted">
                        <span className="font-mono">
                          {t('reader.pageOf', { page: entry.lastPage, total: entry.numPages })}
                        </span>
                        {entry.pinCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-paper-bg px-1.5">
                            <Pin className="h-2.5 w-2.5" />
                            {entry.pinCount}
                          </span>
                        )}
                        {entry.filePath && (
                          <span className="truncate opacity-70" title={entry.filePath}>
                            {entry.filePath}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={t('archive.removeName', { name: entry.fileName })}
                    title={t('archive.remove')}
                    onClick={() => onDeleteRecent(entry.paperHash)}
                    className="rounded p-1.5 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
