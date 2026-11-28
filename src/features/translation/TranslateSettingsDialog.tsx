import { useId, useState, type FormEvent } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import clsx from 'clsx';
import { TRANSLATE_PRESETS, type TranslateProfile } from '../../domain/desktop';
import { usePreferencesStore } from '../../state/preferencesStore';
import { testDesktopTranslation } from '../../services/desktopTranslator';
import { ModalDialog } from '../../ui/ModalDialog';
import { useI18n } from '../../i18n';

interface Props {
  open: boolean;
  onClose: () => void;
}

const fieldClass =
  'mt-1 w-full rounded-lg border border-paper-border bg-paper-bg px-2.5 py-1.5 text-xs text-paper-ink outline-none focus:border-paper-gold';

export function TranslateSettingsDialog({ open, onClose }: Props) {
  const { t } = useI18n();
  const titleId = useId();
  const profile = usePreferencesStore((s) => s.translateProfile);
  const setTranslateProfile = usePreferencesStore((s) => s.setTranslateProfile);

  const [draft, setDraft] = useState<TranslateProfile>(profile);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const handleSave = (event: FormEvent) => {
    event.preventDefault();
    setTranslateProfile(draft);
    onClose();
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const sample = await testDesktopTranslation(draft);
      setTestResult({ ok: true, text: sample });
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      titleId={titleId}
      className="w-[min(30rem,94vw)]"
    >
      <form onSubmit={handleSave} className="p-5 text-xs text-paper-ink">
        <div className="flex items-center justify-between gap-2">
          <h1 id={titleId} className="text-sm font-semibold">
            {t('translate.settings')} · BYOK / Ollama
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-md p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-1.5 leading-relaxed text-paper-muted">
          译文会按段落哈希永久缓存在本地 SQLite，重开论文秒出且不重复扣费。支持自动注入本篇术语表以统一专业名词。
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-paper-muted">快速预设：</span>
          {TRANSLATE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() =>
                setDraft((prev) => ({
                  ...prev,
                  apiBaseUrl: preset.apiBaseUrl,
                  model: preset.model,
                }))
              }
              className="rounded-md border border-paper-border bg-paper-bg px-2 py-1 text-[11px] text-paper-ink transition hover:border-paper-gold"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="mt-3 space-y-2.5">
          <label className="block text-paper-muted">
            API Base URL（OpenAI 兼容接口）
            <input
              type="url"
              required
              value={draft.apiBaseUrl}
              onChange={(e) => setDraft({ ...draft, apiBaseUrl: e.target.value })}
              placeholder="https://api.deepseek.com/v1"
              className={fieldClass}
            />
          </label>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="block text-paper-muted">
              模型名称
              <input
                required
                value={draft.model}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                placeholder="deepseek-chat"
                className={fieldClass}
              />
            </label>
            <label className="block text-paper-muted">
              API Key（本地 Ollama 可留空）
              <input
                type="password"
                autoComplete="off"
                value={draft.apiKey}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                placeholder="sk-..."
                className={fieldClass}
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <span className="text-paper-muted">目标语言</span>
              <div className="mt-1 grid grid-cols-2 gap-1 rounded-lg bg-paper-bg p-0.5">
                {(
                  [
                    ['zh-CN', '简体中文'],
                    ['en', 'English'],
                  ] as const
                ).map(([lang, label]) => (
                  <button
                    key={lang}
                    type="button"
                    aria-pressed={draft.targetLang === lang}
                    onClick={() => setDraft({ ...draft, targetLang: lang })}
                    className={clsx(
                      'rounded-md py-1 font-medium transition',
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

            <label className="block text-paper-muted">
              并发批次数（{draft.concurrency}）
              <input
                type="range"
                min={1}
                max={5}
                value={draft.concurrency}
                onChange={(e) => setDraft({ ...draft, concurrency: Number(e.target.value) })}
                className="mt-2.5 w-full accent-paper-gold"
              />
            </label>
          </div>

          <label className="flex items-center gap-2 pt-1 text-paper-ink">
            <input
              type="checkbox"
              checked={draft.useGlossaryPrompt}
              onChange={(e) => setDraft({ ...draft, useGlossaryPrompt: e.target.checked })}
              className="accent-paper-gold"
            />
            <span>自动注入论文术语表（统一缩写与专有名词翻译）</span>
          </label>
        </div>

        {testResult && (
          <div
            role="status"
            className={clsx(
              'mt-3 rounded-lg border p-2.5 text-[11px] leading-relaxed',
              testResult.ok
                ? 'border-paper-goldborder bg-paper-goldbg text-paper-ink'
                : 'border-red-300 bg-red-50/70 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200',
            )}
          >
            {testResult.ok ? `✓ 连接成功：${testResult.text}` : `✕ 连接失败：${testResult.text}`}
          </div>
        )}

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-paper-border pt-3">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-paper-border px-3 py-1.5 text-paper-ink transition hover:bg-paper-bg disabled:opacity-50"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            测试连接
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-paper-border px-3 py-1.5 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="rounded-lg bg-paper-ink px-3.5 py-1.5 font-medium text-paper-card transition hover:opacity-90"
            >
              {t('settings.save')}
            </button>
          </div>
        </div>
      </form>
    </ModalDialog>
  );
}
