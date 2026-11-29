import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  Database,
  Loader2,
  RefreshCw,
  Settings,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import type { ExplainTargetRequest, TranslateProfile } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { buildExplainCacheKey, streamExplainTarget } from '../../services/aiExplainer';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { ModalDialog } from '../../ui/ModalDialog';

export interface ExplainPopoverProps {
  request?: ExplainTargetRequest | null;
  onClose?: () => void;
  onOpenSettings?: () => void;
  onJumpPage?: (pageNumber: number) => void;
}

type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'blockquote'; lines: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'hr' }
  | { kind: 'paragraph'; text: string };

function isLocalEndpoint(url: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(url.trim());
}

function isExplainConfigured(profile: TranslateProfile): boolean {
  if (profile.providerKind === 'deterministic_eval') return true;
  if (!profile.apiBaseUrl.trim() || !profile.model.trim()) return false;
  if (profile.providerKind === 'ollama') return true;
  return isLocalEndpoint(profile.apiBaseUrl) || Boolean(profile.apiKey.trim());
}

/**
 * Pure React inline markdown tokenizer (code spans, bold, italic, inline math).
 * Renders React elements directly without raw HTML injection.
 */
function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(`[^`\n]+`|\*\*[^\s*\n](?:[^*\n]*[^\s*\n])?\*\*|__[^\s_\n](?:[^_\n]*[^\s_\n])?__|\$[^\s$\n](?:[^$\n]*[^\s$\n])?\$|\*[^\s*\n](?:[^*\n]*[^\s*\n])?\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-1 py-0.5 font-mono text-[0.9em] text-paper-ink"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(
        <strong key={key++} className="font-semibold text-paper-ink">
          {renderInlineMarkdown(token.slice(2, -2))}
        </strong>,
      );
    } else if (token.startsWith('$') && token.endsWith('$')) {
      nodes.push(
        <span
          key={key++}
          className="rounded bg-[var(--amber-soft)] px-1 font-mono text-[0.92em] text-paper-goldtext"
        >
          {token.slice(1, -1)}
        </span>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Pure React block-level markdown parser resilient to partial streaming chunks.
 */
function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (handles unclosed fences cleanly during live streaming)
    const fenceMatch = trimmed.match(/^```([\w.+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    // Markdown pipe table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/.test(lines[i + 1].trim())
    ) {
      const splitCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());
      const headers = splitCells(trimmed);
      i += 2; // skip header + separator line
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(splitCells(lines[i]));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // Paragraph (collect until next blank line or block starter)
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const nextTrimmed = lines[i].trim();
      if (
        !nextTrimmed ||
        /^```/.test(nextTrimmed) ||
        /^#{1,4}\s+/.test(nextTrimmed) ||
        nextTrimmed.startsWith('>') ||
        /^[-*•]\s+/.test(nextTrimmed) ||
        /^\d+[.)]\s+/.test(nextTrimmed) ||
        /^(?:---+|\*\*\*+|___+)$/.test(nextTrimmed)
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function SafeMarkdownView({ content }: { content: string }) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);

  return (
    <div className="space-y-2.5 text-[13px] leading-[1.7] text-paper-ink">
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'heading':
            return (
              <h3
                key={idx}
                className={clsx(
                  'font-semibold tracking-tight text-paper-ink',
                  block.level <= 2 ? 'pt-1 text-[13.5px]' : 'pt-0.5 text-[12.5px]',
                )}
              >
                {renderInlineMarkdown(block.text)}
              </h3>
            );
          case 'code':
            return (
              <pre
                key={idx}
                className="overflow-x-auto rounded-lg border border-[color:var(--hairline)] bg-[var(--hover-wash)] p-2.5 font-mono text-[11.5px] leading-relaxed text-paper-ink"
              >
                {block.lang && (
                  <div className="mb-1 text-[10px] uppercase tracking-wider text-paper-muted">
                    {block.lang}
                  </div>
                )}
                <code>{block.code}</code>
              </pre>
            );
          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-paper-gold py-1 pl-3 pr-2 text-xs italic text-[var(--paper-ink-2)]"
              >
                {block.lines.map((line, lIdx) => (
                  <p key={lIdx}>{renderInlineMarkdown(line)}</p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={idx} className="list-disc space-y-1 pl-5">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderInlineMarkdown(item)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={idx} className="list-decimal space-y-1 pl-5">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderInlineMarkdown(item)}</li>
                ))}
              </ol>
            );
          case 'table':
            return (
              <div
                key={idx}
                className="overflow-x-auto rounded-lg border border-[color:var(--hairline)]"
              >
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-[var(--hover-wash)]">
                    <tr>
                      {block.headers.map((header, hIdx) => (
                        <th
                          key={hIdx}
                          className="border-b border-[color:var(--hairline)] px-2.5 py-1.5 font-semibold text-paper-ink"
                        >
                          {renderInlineMarkdown(header)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr
                        key={rIdx}
                        className="border-b border-[color:var(--hairline)] last:border-b-0"
                      >
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-2.5 py-1.5 text-[var(--paper-ink-2)]">
                            {renderInlineMarkdown(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'hr':
            return <hr key={idx} className="border-[color:var(--hairline)]" />;
          case 'paragraph': {
            const subLines = block.text.split('\n');
            return (
              <p key={idx} className="font-serif">
                {subLines.map((seg, sIdx) => (
                  <Fragment key={sIdx}>
                    {sIdx > 0 && <br />}
                    {renderInlineMarkdown(seg)}
                  </Fragment>
                ))}
              </p>
            );
          }
        }
      })}
    </div>
  );
}

function collectSourcePages(request: ExplainTargetRequest): number[] {
  const pages = new Set<number>();
  if (Number.isFinite(request.pageNumber) && request.pageNumber > 0) {
    pages.add(request.pageNumber);
  }
  if (request.glossaryTerms) {
    for (const term of request.glossaryTerms) {
      if (Number.isFinite(term.definedPage) && term.definedPage > 0) {
        pages.add(term.definedPage);
      }
    }
  }
  if (request.contextLines) {
    for (const line of request.contextLines) {
      const matches = line.matchAll(/(?:\bp\.\s*|第\s*)(\d+)(?:\s*页)?/gi);
      for (const m of matches) {
        const p = Number(m[1]);
        if (Number.isFinite(p) && p > 0) pages.add(p);
      }
    }
  }
  return [...pages].sort((a, b) => a - b);
}

/**
 * Streaming AI Explain modal dialog subscribed to overlayStore.explainRequest (or controlled props).
 * Renders structured Markdown via pure React components without raw HTML injection.
 */
export function ExplainPopover({
  request,
  onClose,
  onOpenSettings,
  onJumpPage,
}: ExplainPopoverProps) {
  const { locale, t } = useI18n();
  const titleId = useId();

  const storeRequest = useOverlayStore((s) => s.explainRequest);
  const setExplainRequest = useOverlayStore((s) => s.setExplainRequest);
  const setTranslateSettingsOpen = useOverlayStore((s) => s.setTranslateSettingsOpen);
  const showToast = useOverlayStore((s) => s.showToast);

  const profile = usePreferencesStore((s) => s.translateProfile);

  const activeRequest = request !== undefined ? request : storeRequest;
  const configured = isExplainConfigured(profile);

  const abortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);
  const scrollBodyRef = useRef<HTMLDivElement>(null);

  const [markdown, setMarkdown] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [cached, setCached] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const requestIdentity = useMemo(() => {
    if (!activeRequest) return null;
    return `${buildExplainCacheKey(activeRequest, profile.targetLang)}::${activeRequest.text.slice(0, 120)}`;
  }, [activeRequest, profile.targetLang]);

  const profileSig = useMemo(
    () =>
      JSON.stringify([
        profile.providerKind,
        profile.apiBaseUrl,
        profile.model,
        profile.targetLang,
        Boolean(profile.apiKey.trim()),
      ]),
    [
      profile.providerKind,
      profile.apiBaseUrl,
      profile.model,
      profile.targetLang,
      profile.apiKey,
    ],
  );

  const sourcePages = useMemo(
    () => (activeRequest ? collectSourcePages(activeRequest) : []),
    [activeRequest],
  );

  const runExplain = useCallback(
    async (target: ExplainTargetRequest, bypassCache: boolean) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const runSeq = ++runSeqRef.current;

      setMarkdown('');
      setCached(false);
      setStopped(false);
      setError(null);
      setStreaming(true);

      try {
        const result = await streamExplainTarget(target, {
          profile,
          bypassCache,
          signal: controller.signal,
          onChunk: (_delta, fullText) => {
            if (controller.signal.aborted || runSeq !== runSeqRef.current) return;
            setMarkdown(fullText);
          },
        });
        if (controller.signal.aborted || runSeq !== runSeqRef.current) return;
        if (result.markdown) {
          setMarkdown(result.markdown);
        }
        setCached(result.cached);
        setStreaming(false);
      } catch (err) {
        if (runSeq !== runSeqRef.current) return;
        const isAbort =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError');
        if (isAbort) {
          setStopped(true);
          setStreaming(false);
          return;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        const safeMessage = profile.apiKey.trim()
          ? rawMessage.split(profile.apiKey.trim()).join('[REDACTED]')
          : rawMessage;
        setError(safeMessage);
        setStreaming(false);
      }
    },
    [profile],
  );

  // Keep streaming output scrolled into view unless user scrolled up to read earlier lines
  useEffect(() => {
    if (!streaming || !markdown) return;
    const el = scrollBodyRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [markdown, streaming]);

  // Trigger streaming explanation when request opens or active AI profile becomes configured
  useEffect(() => {
    if (!activeRequest) {
      abortRef.current?.abort();
      abortRef.current = null;
      setMarkdown('');
      setStreaming(false);
      setCached(false);
      setStopped(false);
      setError(null);
      return;
    }

    if (!configured) {
      abortRef.current?.abort();
      abortRef.current = null;
      setMarkdown('');
      setStreaming(false);
      setCached(false);
      setStopped(false);
      setError(null);
      return;
    }

    void runExplain(activeRequest, false);

    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [activeRequest, requestIdentity, configured, profileSig, runExplain]);

  const handleClose = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (onClose) onClose();
    else setExplainRequest(null);
  }, [onClose, setExplainRequest]);

  const handleOpenSettings = useCallback(() => {
    if (onOpenSettings) onOpenSettings();
    else setTranslateSettingsOpen(true);
  }, [onOpenSettings, setTranslateSettingsOpen]);

  const handleStop = () => {
    if (!streaming) return;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setStopped(true);
  };

  const handleCopy = async () => {
    if (!markdown.trim()) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      showToast(t('explain.copied'));
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      showToast(t('copy.failed'));
    }
  };

  if (!activeRequest) return null;

  const kindLabel =
    activeRequest.kind === 'equation'
      ? t('kind.equation')
      : activeRequest.kind === 'asset'
        ? t('kind.figure')
        : locale === 'en'
          ? 'Selection'
          : '选段';
  const showRequestText = Boolean(
    activeRequest.text && activeRequest.text.trim() !== activeRequest.title.trim(),
  );

  return (
    <ModalDialog
      open={Boolean(activeRequest)}
      onClose={handleClose}
      titleId={titleId}
      className="flex max-h-[85vh] w-[min(38rem,94vw)] flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[color:var(--hairline)] px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-paper-gold" />
          <h2 id={titleId} className="truncate text-sm font-semibold tracking-tight text-paper-ink">
            {t('explain.title')}
          </h2>
          <span className="shrink-0 rounded-md bg-[var(--amber-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-paper-goldtext">
            {kindLabel}
          </span>
          {cached && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--hover-wash)] px-1.5 py-0.5 text-[10.5px] text-paper-muted">
              <Database className="h-2.5 w-2.5 text-paper-gold" />
              {t('explain.cached')}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleClose}
          aria-label={t('common.close')}
          className="rounded-lg p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Target Context + Source Page Badges */}
      <div className="shrink-0 border-b border-[color:var(--hairline)] bg-[var(--hover-wash)] px-5 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-paper-ink">
              {activeRequest.title}
            </p>
            {showRequestText && (
              <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-paper-muted">
                {activeRequest.text}
              </p>
            )}
          </div>
          {configured && (
            <span className="shrink-0 rounded-md border border-[color:var(--hairline)] bg-paper-card/70 px-1.5 py-0.5 font-mono text-[10px] text-paper-muted">
              {profile.model}
            </span>
          )}
        </div>

        {sourcePages.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[10.5px] text-paper-muted">
              <BookOpen className="h-3 w-3" />
              {t('explain.sources')}
            </span>
            {sourcePages.map((page) =>
              onJumpPage ? (
                <button
                  key={page}
                  type="button"
                  onClick={() => onJumpPage(page)}
                  className="rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                >
                  {t('reader.page', { page })}
                </button>
              ) : (
                <span
                  key={page}
                  className="rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-paper-goldtext"
                >
                  {t('reader.page', { page })}
                </span>
              ),
            )}
          </div>
        )}
      </div>

      {/* Streaming / Rendered Markdown Body */}
      <div
        ref={scrollBodyRef}
        className="min-h-[12rem] flex-1 overflow-y-auto px-5 py-4"
      >
        {!configured ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-5 py-8 text-center">
            <Sparkles className="h-6 w-6 text-paper-gold" />
            <p className="mt-2.5 max-w-sm text-xs leading-relaxed text-[var(--paper-ink-2)]">
              {t('explain.noConfig')}
            </p>
            <button
              type="button"
              onClick={handleOpenSettings}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3.5 py-2 text-xs font-medium text-[#fffaf2] transition-colors hover:bg-amber-800"
            >
              <Settings className="h-3.5 w-3.5" />
              {t('translate.settings')}
            </button>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-paper-ink"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
              <p className="leading-relaxed">{t('explain.failed', { reason: error })}</p>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void runExplain(activeRequest, true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-3 py-1.5 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
              >
                <RefreshCw className="h-3 w-3" />
                {t('explain.regenerate')}
              </button>
              <button
                type="button"
                onClick={handleOpenSettings}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] px-3 py-1.5 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
              >
                <Settings className="h-3 w-3" />
                {t('translate.settings')}
              </button>
            </div>
          </div>
        ) : (
          <>
            {streaming && !markdown && (
              <div className="flex items-center gap-2 py-8 text-xs text-paper-muted">
                <Loader2 className="h-4 w-4 animate-spin text-paper-gold" />
                <span>{t('explain.running')}</span>
              </div>
            )}

            {markdown && <SafeMarkdownView content={markdown} />}

            {streaming && markdown && (
              <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-paper-muted">
                <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
                <span>{t('explain.running')}</span>
              </div>
            )}

            {stopped && (
              <div className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-2.5 py-1 text-[11px] text-paper-muted">
                <span>{t('explain.stopped')}</span>
              </div>
            )}

            {!streaming && !markdown && !stopped && (
              <div className="flex flex-col items-center justify-center py-8 text-center text-xs text-paper-muted">
                <p>{t('explain.configure')}</p>
                <button
                  type="button"
                  onClick={handleOpenSettings}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] px-3 py-1.5 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                >
                  <Settings className="h-3.5 w-3.5" />
                  {t('translate.settings')}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer Actions */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[color:var(--hairline)] px-5 py-2.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={handleOpenSettings}
            title={t('translate.settings')}
            aria-label={t('translate.settings')}
            className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
          <span className="truncate text-[11px] text-paper-muted">
            {t('explain.disclaimer')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {streaming ? (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-3 py-1.5 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
            >
              <Square className="h-3 w-3 fill-current" />
              {t('explain.stop')}
            </button>
          ) : (
            configured && (
              <>
                <button
                  type="button"
                  disabled={!markdown.trim()}
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] px-2.5 py-1.5 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)] disabled:opacity-40"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-paper-gold" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copied ? t('common.copied') : t('explain.copy')}
                </button>

                <button
                  type="button"
                  onClick={() => void runExplain(activeRequest, true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] px-2.5 py-1.5 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('explain.regenerate')}
                </button>
              </>
            )
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
