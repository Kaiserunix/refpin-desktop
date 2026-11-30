import { useEffect, useRef, useState, useId } from 'react';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { usePreferencesStore } from '../../state/preferencesStore';
import {
  buildCompletionsEndpoint,
  generateRequestId,
  isProfileReadyForTranslation,
  resolveProviderKind,
} from '../../services/desktopTranslator';
import type { Citation, LibraryAnswer } from '../../domain/intelligence';

export function AskLibraryPanel({
  paperHash,
  onJump,
  onClose,
}: {
  paperHash?: string;
  onJump: (c: Citation) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(false);
  const [synthesize, setSynthesize] = useState(false);
  const [result, setResult] = useState<LibraryAnswer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const request = useRef('');
  const profile = usePreferencesStore((s) => s.translateProfile);
  const hasKey = usePreferencesStore((s) => s.credentialStatus.llmApiKey);
  const provider = resolveProviderKind(profile);
  const ready = provider !== 'deterministic_eval' && isProfileReadyForTranslation(profile, hasKey);
  useEffect(
    () => () => {
      if (request.current) void desktopAdapter.cancelRequest(request.current).catch(() => {});
      request.current = '';
    },
    [],
  );
  async function ask() {
    const requestId = generateRequestId('rag');
    request.current = requestId;
    setBusy(true);
    setError(false);
    setResult(undefined);
    try {
      const model =
        ready && synthesize
          ? {
              endpoint: buildCompletionsEndpoint(profile.apiBaseUrl.trim() || 'http://127.0.0.1:11434/v1'),
              model: profile.model,
              provider,
            }
          : undefined;
      const answer = await desktopAdapter.ragAsk(
        query.trim(),
        requestId,
        model,
        selected && paperHash ? [paperHash] : undefined,
      );
      if (request.current === requestId) setResult(answer);
    } catch {
      if (request.current === requestId) setError(true);
    } finally {
      if (request.current === requestId) {
        request.current = '';
        setBusy(false);
      }
    }
  }
  return (
    <section className="space-y-3 overflow-auto p-4 text-sm">
      <header className="flex justify-between">
        <h2 className="font-semibold">{t('intelligence.ask')}</h2>
        <button type="button" onClick={onClose}>
          {t('common.close')}
        </button>
      </header>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && query.trim()) void ask();
        }}
        className="space-y-2"
      >
        <label htmlFor={id}>{t('intelligence.question')}</label>
        <input
          id={id}
          autoFocus
          required
          maxLength={1024}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="block w-full rounded border bg-paper-card p-2"
        />
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {paperHash && (
            <label>
              <input type="checkbox" checked={selected} onChange={(e) => setSelected(e.target.checked)} />{' '}
              {t('intelligence.thisPaper')}
            </label>
          )}
          {ready && (
            <label>
              <input type="checkbox" checked={synthesize} onChange={(e) => setSynthesize(e.target.checked)} />{' '}
              {t('intelligence.synthesize')}
            </label>
          )}
          <button
            type="submit"
            disabled={busy || !query.trim()}
            className="ml-auto rounded bg-amber-700 px-3 py-1.5 text-white disabled:opacity-50"
          >
            {t(busy ? 'intelligence.searching' : 'intelligence.search')}
          </button>
        </div>
      </form>
      {error && <p role="alert">{t('intelligence.failed')}</p>}
      {result?.synthesisFailed && <p role="status">{t('intelligence.synthesisFailed')}</p>}
      {result?.answer && (
        <p className="whitespace-pre-wrap">
          {result.answer.split(/(\[\d+\])/).map((part, i) => {
            const num = /^\[(\d+)\]$/.exec(part);
            const citation = num && result.citations[Number(num[1]) - 1];
            return citation ? (
              <button
                key={i}
                type="button"
                className="text-paper-goldtext underline"
                onClick={() => onJump(citation)}
              >
                {part}
              </button>
            ) : (
              part
            );
          })}
        </p>
      )}
      {result &&
        (result.citations.length ? (
          <ol className="space-y-2">
            {result.citations.map((c, i) => (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => onJump(c)}
                  className="w-full rounded border border-[color:var(--hairline)] p-2 text-left hover:bg-[var(--hover-wash)]"
                >
                  <strong>
                    [{i + 1}] {c.paperTitle}
                  </strong>{' '}
                  · {t('intelligence.page', { page: c.pageNumber })} {c.assetLabel}
                  <span className="mt-1 block text-xs text-paper-muted">{c.excerpt}</span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p role="status">{t('intelligence.empty')}</p>
        ))}
    </section>
  );
}
