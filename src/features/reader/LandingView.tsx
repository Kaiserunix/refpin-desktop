import { useState, type FormEvent } from 'react';
import { ArrowRight, BookOpen, FileText, FolderOpen, Globe, Pin, Settings, Trash2, Upload } from 'lucide-react';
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
  onOpenRemote: (urlOrArxiv: string) => Promise<void>;
  onOpenTranslateSettings: () => void;
}

const THEMES: Array<{ id: Theme; label: string }> = [
  { id: 'light', label: '浅色' },
  { id: 'sepia', label: '暖纸' },
  { id: 'dark', label: '深色' },
];

export function LandingView({
  recent,
  onPickLocal,
  onDropFile,
  onOpenSample,
  onOpenRecent,
  onDeleteRecent,
  onOpenRemote,
  onOpenTranslateSettings,
}: LandingViewProps) {
  const { t } = useI18n();
  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);

  const [dragging, setDragging] = useState(false);
  const [remoteInput, setRemoteInput] = useState('');
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [openingRemote, setOpeningRemote] = useState(false);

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
      <div className="mx-auto flex w-full max-w-2xl items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-8 w-8 items-center justify-center rounded-lg bg-paper-ink text-sm font-bold text-paper-card">
            R
            <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-paper-bg bg-paper-gold" />
          </span>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-paper-ink">
              RefPin Desktop
            </h1>
            <p className="text-[11px] text-paper-muted">
              Windows 双语学术精读器 · 引用不翻页 · 本地 SQLite 持久化译文
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-paper-border bg-paper-card p-0.5 text-[11px]">
            {THEMES.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={theme === item.id}
                onClick={() => setTheme(item.id)}
                className={clsx(
                  'rounded-md px-2 py-1 font-medium transition',
                  theme === item.id
                    ? 'bg-paper-goldbg text-paper-goldtext'
                    : 'text-paper-muted hover:text-paper-ink',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <LanguageToggle />
          <button
            type="button"
            onClick={onOpenTranslateSettings}
            title={t('translate.settings')}
            className="flex items-center gap-1 rounded-lg border border-paper-border bg-paper-card px-2.5 py-1.5 text-xs text-paper-ink transition hover:border-paper-gold"
          >
            <Settings className="h-3.5 w-3.5 text-paper-gold" />
            <span>翻译配置</span>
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
          <span className="text-sm font-medium text-paper-ink">
            点击选择本地 PDF，或直接将论文拖入窗口
          </span>
          <span className="text-xs text-paper-muted">
            直读本地磁盘 · 无 15MB 限制 · 支持多标签页同时对照
          </span>
        </button>

        <form onSubmit={(e) => void handleRemoteSubmit(e)} className="flex gap-2">
          <label className="flex flex-1 items-center gap-2 rounded-xl border border-paper-border bg-paper-card px-3 py-2 focus-within:border-paper-gold">
            <Globe className="h-4 w-4 shrink-0 text-paper-muted" />
            <input
              value={remoteInput}
              onChange={(e) => setRemoteInput(e.target.value)}
              placeholder="粘贴 arXiv 编号（如 1706.03762）或公开 PDF 链接…"
              className="w-full bg-transparent text-xs text-paper-ink outline-none placeholder:text-paper-muted"
            />
          </label>
          <button
            type="submit"
            disabled={openingRemote || !remoteInput.trim()}
            className="rounded-xl bg-paper-ink px-4 py-2 text-xs font-medium text-paper-card transition hover:opacity-90 disabled:opacity-40"
          >
            {openingRemote ? '拉取中…' : '直开论文'}
          </button>
        </form>
        {remoteError && (
          <p role="alert" className="rounded-lg border border-paper-goldborder bg-paper-goldbg px-3 py-2 text-xs text-paper-ink">
            {remoteError}
          </p>
        )}

        <section>
          <h2 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-paper-muted">
            <BookOpen className="h-3.5 w-3.5" />
            内置样张（即时体验引用预览与双语翻译）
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
              最近阅读（SQLite 本地档案）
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
                          P.{entry.lastPage}/{entry.numPages}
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
                    aria-label={`移除 ${entry.fileName}`}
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
