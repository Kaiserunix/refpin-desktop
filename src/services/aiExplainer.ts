import type {
  ExplainTargetRequest,
  TranslateProfile,
  TranslateTargetLang,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import { t } from '../i18n/core';
import {
  buildCompletionsEndpoint,
  createAbortError,
  generateRequestId,
  hashBlockText,
  isAbortError,
  isProfileReadyForTranslation,
  resolveProviderKind,
  translateDeterministicEval,
} from './desktopTranslator';
import { buildExplainMessages } from './explanationContext';

export interface StreamExplainOptions {
  profile: TranslateProfile;
  onChunk: (delta: string, fullText: string) => void;
  signal?: AbortSignal;
  bypassCache?: boolean;
}

export interface StreamExplainResult {
  markdown: string;
  cached: boolean;
}

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434/v1';

export function buildExplainCacheKey(
  request: ExplainTargetRequest,
  targetLang: TranslateTargetLang,
): string {
  const textHash = hashBlockText(request.text || request.title);
  return JSON.stringify([
    'explain:v1',
    request.paperHash,
    request.kind,
    request.assetKey ?? request.title,
    request.pageNumber,
    textHash,
    targetLang,
  ]);
}

/**
 * Generates a structured, context-grounded offline academic explanation when running in
 * `deterministic_eval` mode or when network connectivity is unavailable.
 */
export function buildDeterministicOfflineExplanation(
  request: ExplainTargetRequest,
  targetLang: TranslateTargetLang,
  offlineNotice = false,
): string {
  const isZh = targetLang === 'zh-CN';
  const lines: string[] = [];

  if (offlineNotice) {
    lines.push(
      isZh
        ? '> 当前处于离线回退模式，以下为基于论文本地上下文生成的结构化精读摘要。'
        : '> Offline fallback summary grounded in local paper excerpts.',
    );
    lines.push('');
  }

  const kindLabel =
    request.kind === 'asset'
      ? isZh
        ? '图表精读'
        : 'Figure / Table Summary'
      : request.kind === 'equation'
        ? isZh
          ? '公式解析'
          : 'Equation Breakdown'
        : isZh
          ? '选段精读'
          : 'Passage Explanation';

  lines.push(`### ${kindLabel} · ${request.title || request.kind} (p. ${request.pageNumber})`);
  lines.push('');

  if (request.text.trim()) {
    const summaryText =
      targetLang === 'zh-CN'
        ? translateDeterministicEval(request.text, 'zh-CN', 1.0)
        : request.text.trim();
    lines.push(isZh ? '**核心要点**' : '**Key Takeaway**');
    lines.push(`- ${summaryText}`);
    lines.push('');
  }

  const contextLines = (request.contextLines ?? []).map((c) => c.trim()).filter(Boolean);
  if (contextLines.length > 0) {
    lines.push(isZh ? '**上下文关联**' : '**Contextual Evidence**');
    for (const ctx of contextLines.slice(0, 3)) {
      const snippet = ctx.length > 220 ? `${ctx.slice(0, 219).trimEnd()}…` : ctx;
      lines.push(`- ${snippet}`);
    }
    lines.push('');
  }

  const terms = (request.glossaryTerms ?? []).slice(0, 8);
  if (terms.length > 0) {
    lines.push(isZh ? '**相关术语定义**' : '**Relevant Terminology**');
    for (const entry of terms) {
      lines.push(`- **${entry.term}**: ${entry.expansion} (p. ${entry.definedPage})`);
    }
  }

  return lines.join('\n').trim();
}

function isLikelyNetworkOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  if (/http\s+[45]\d\d/.test(msg)) return false;
  return (
    msg.includes('failed to fetch') ||
    msg.includes('network') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('offline') ||
    msg.includes('timed out') ||
    msg.includes('timeout')
  );
}

/**
 * Streams an AI explanation for a figure, table, equation, or selected passage:
 * 1. Checks local SQLite cache via `desktopAdapter.getExplanation`
 * 2. Streams via `desktopAdapter.postSse` with `AbortSignal` -> `desktopAdapter.cancelRequest`
 * 3. Falls back gracefully to non-streaming `desktopAdapter.postJson` or offline deterministic summary
 * 4. Persists completed explanations via `desktopAdapter.putExplanation`
 */
export async function streamExplainTarget(
  request: ExplainTargetRequest,
  opts: StreamExplainOptions,
): Promise<StreamExplainResult> {
  const { profile, onChunk, signal, bypassCache = false } = opts;

  if (signal?.aborted) {
    throw createAbortError();
  }

  const cacheKey = buildExplainCacheKey(request, profile.targetLang);

  // 1. Local SQLite cache hit
  if (!bypassCache) {
    try {
      const cached = await desktopAdapter.getExplanation(cacheKey);
      if (signal?.aborted) throw createAbortError();
      if (cached && cached.trim()) {
        onChunk(cached, cached);
        return { markdown: cached, cached: true };
      }
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw createAbortError();
      // Ignore cache read errors and continue
    }
  }

  const kind = resolveProviderKind(profile);

  // 2. Built-in offline deterministic_eval summary
  if (kind === 'deterministic_eval') {
    const markdown = buildDeterministicOfflineExplanation(request, profile.targetLang, false);
    if (signal?.aborted) throw createAbortError();
    onChunk(markdown, markdown);
    await desktopAdapter
      .putExplanation(cacheKey, request.paperHash, markdown)
      .catch(() => {});
    return { markdown, cached: false };
  }

  // 3. Validate LLM configuration
  if (!isProfileReadyForTranslation(profile)) {
    throw new Error(t('explain.noConfig'));
  }

  const baseUrl =
    profile.apiBaseUrl.trim() || (kind === 'ollama' ? DEFAULT_OLLAMA_BASE_URL : '');
  const endpoint = buildCompletionsEndpoint(baseUrl);
  const headers: Record<string, string> = {};
  if (profile.apiKey.trim()) {
    headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
  }

  const { system, user } = buildExplainMessages(request, profile.targetLang);
  const baseBody = {
    model: profile.model.trim(),
    temperature: 0.2,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };

  let fullText = '';
  let sseError: unknown = null;

  // 4. Primary path: SSE streaming with AbortSignal -> cancelRequest
  const sseRequestId = generateRequestId('exp');
  const onSseAbort = () => {
    void desktopAdapter.cancelRequest(sseRequestId).catch(() => {});
  };
  signal?.addEventListener('abort', onSseAbort, { once: true });

  try {
    await desktopAdapter.postSse(
      endpoint,
      headers,
      { ...baseBody, stream: true },
      (delta) => {
        if (!delta || signal?.aborted) return;
        fullText += delta;
        onChunk(delta, fullText);
      },
      {
        timeoutMs: 60_000,
        requestId: sseRequestId,
        signal,
      },
    );
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      throw createAbortError();
    }
    sseError = err;
  } finally {
    signal?.removeEventListener('abort', onSseAbort);
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  // 5. Fallback to non-streaming postJson if SSE failed before producing text
  if (!fullText.trim()) {
    const jsonRequestId = generateRequestId('exp');
    const onJsonAbort = () => {
      void desktopAdapter.cancelRequest(jsonRequestId).catch(() => {});
    };
    signal?.addEventListener('abort', onJsonAbort, { once: true });

    try {
      const reply = await desktopAdapter.postJson(
        endpoint,
        headers,
        { ...baseBody, stream: false },
        {
          timeoutMs: 45_000,
          requestId: jsonRequestId,
          signal,
        },
      );

      if (signal?.aborted) throw createAbortError();

      if (!reply.ok) {
        throw new Error(`Explanation API returned HTTP ${reply.status}`);
      }

      const data = JSON.parse(reply.body) as {
        choices?: Array<{ message?: { content?: string } }>;
        message?: { content?: string };
        response?: string;
      };
      const content =
        data?.choices?.[0]?.message?.content ?? data?.message?.content ?? data?.response;
      if (typeof content === 'string' && content.trim()) {
        fullText = content.trim();
        onChunk(fullText, fullText);
      } else {
        throw new Error('Empty explanation response.');
      }
    } catch (jsonErr) {
      if (signal?.aborted || isAbortError(jsonErr)) {
        throw createAbortError();
      }
      // If completely offline / network unreachable, degrade gracefully to deterministic offline summary
      // (without persisting to SQLite cache so reconnecting later retrieves a full LLM answer).
      if (isLikelyNetworkOfflineError(jsonErr) || isLikelyNetworkOfflineError(sseError)) {
        const offlineMarkdown = buildDeterministicOfflineExplanation(
          request,
          profile.targetLang,
          true,
        );
        onChunk(offlineMarkdown, offlineMarkdown);
        return { markdown: offlineMarkdown, cached: false };
      }
      throw jsonErr instanceof Error ? jsonErr : new Error(String(jsonErr));
    } finally {
      signal?.removeEventListener('abort', onJsonAbort);
    }
  }

  // 6. Persist successful explanation to SQLite cache
  const trimmed = fullText.trim();
  if (trimmed) {
    await desktopAdapter
      .putExplanation(cacheKey, request.paperHash, trimmed)
      .catch(() => {});
  }

  return { markdown: trimmed, cached: false };
}
