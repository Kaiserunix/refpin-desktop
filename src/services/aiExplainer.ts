import type {
  ExplainTargetRequest,
  TranslateProfile,
  TranslateTargetLang,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import { usePreferencesStore } from '../state/preferencesStore';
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
import { getDomainLabel, lookupTermDefinition } from './termDefinitions';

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
  const hashSource =
    request.kind === 'term'
      ? [
          request.termZh ?? '',
          request.termEn ?? '',
          request.sourceBlockText ?? '',
          request.translatedBlockText ?? '',
          request.text ?? '',
        ]
          .filter(Boolean)
          .join('|') || request.title
      : request.text || request.title;
  const textHash = hashBlockText(hashSource);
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

function focusParagraphExcerpt(
  paragraph: string,
  needles: string[],
  maxLen = 150,
): string {
  const clean = paragraph.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;

  const lower = clean.toLowerCase();
  let matchIdx = -1;
  for (const raw of needles) {
    const needle = raw.trim();
    if (!needle) continue;
    const idx = lower.indexOf(needle.toLowerCase());
    if (idx >= 0) {
      matchIdx = idx;
      break;
    }
  }

  if (matchIdx < 0) {
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const start = Math.max(0, Math.min(clean.length - maxLen, matchIdx - Math.floor(maxLen * 0.35)));
  const sliced = clean.slice(start, start + maxLen).trim();
  return `${start > 0 ? '…' : ''}${sliced}${start + maxLen < clean.length ? '…' : ''}`;
}

function buildDeterministicTermExplanation(
  request: ExplainTargetRequest,
  targetLang: TranslateTargetLang,
  offlineNotice: boolean,
): string {
  const isZh = targetLang === 'zh-CN';
  const lines: string[] = [];

  if (offlineNotice) {
    lines.push(
      isZh
        ? '> 当前处于离线回退模式，以下为基于当前段落与本地学术词典生成的语境解读。'
        : '> Offline fallback summary grounded in the clicked paragraph and local dictionary.',
    );
    lines.push('');
  }

  const rawTermZh = request.termZh?.trim() ?? '';
  const rawTermEn = request.termEn?.trim() ?? '';
  const matchedGlossary = (request.glossaryTerms ?? []).find((entry) => {
    const tLow = entry.term.trim().toLowerCase();
    const eLow = entry.expansion.trim().toLowerCase();
    return (
      (rawTermEn && (tLow === rawTermEn.toLowerCase() || eLow === rawTermEn.toLowerCase())) ||
      (rawTermZh && (tLow === rawTermZh.toLowerCase() || eLow === rawTermZh.toLowerCase()))
    );
  });

  const def = lookupTermDefinition({
    termId: request.assetKey,
    zh: rawTermZh || undefined,
    en: rawTermEn || undefined,
    symbol: rawTermEn || request.title || undefined,
    glossaryEntry: matchedGlossary,
  });

  const displayZh = rawTermZh || def?.zh || request.title.trim();
  const displayEn = rawTermEn || def?.en || '';
  const headingTerm =
    displayZh && displayEn && displayZh.toLowerCase() !== displayEn.toLowerCase()
      ? `${displayZh} (${displayEn})`
      : displayZh || displayEn || request.title.trim();

  const sourceBlock = request.sourceBlockText?.trim() ?? '';
  const translatedBlock = request.translatedBlockText?.trim() ?? '';
  const needles = [displayZh, displayEn, matchedGlossary?.term ?? ''].filter(Boolean);
  const zhSnippet = translatedBlock
    ? focusParagraphExcerpt(translatedBlock, needles, 150)
    : '';
  const enSnippet = sourceBlock
    ? focusParagraphExcerpt(sourceBlock, needles, 160)
    : !translatedBlock && request.text.trim()
      ? focusParagraphExcerpt(request.text, needles, 160)
      : '';

  const relatedGlossary = (request.glossaryTerms ?? [])
    .filter((entry) => entry !== matchedGlossary)
    .slice(0, 4);

  if (isZh) {
    lines.push(`### 术语语境解读 · ${headingTerm} (p. ${request.pageNumber})`);
    lines.push('');

    lines.push('**1. 本段中的精确作用**');
    if (def && !def.id.startsWith('glossary:')) {
      const domainName = getDomainLabel(def.domain, 'zh');
      lines.push(
        `- **${displayZh}**（${domainName}）：${def.summaryZh}`,
      );
    } else if (matchedGlossary) {
      lines.push(
        `- 论文第 ${matchedGlossary.definedPage} 页将 **${matchedGlossary.term}** 明确界定为 **${matchedGlossary.expansion}**，用于指代当前推导中的核心概念。`,
      );
    } else {
      lines.push(
        `- 在第 ${request.pageNumber} 页当前语境中，**${headingTerm}** 是作者阐述核心机制与实验设定时的关键术语。`,
      );
    }

    if (zhSnippet) {
      lines.push(`- 当前段落译文线索：「${zhSnippet}」——该术语在句中承接前后条件与核心论断。`);
    } else if (enSnippet) {
      lines.push(`- 当前段落原文线索：“${enSnippet}”——该术语在该句中界定了模型计算或分析对象。`);
    }
    lines.push('');

    lines.push('**2. 与周围公式 / 方法的关联**');
    if (def?.formulaHint) {
      lines.push(`- 对应代表性数学表达：$${def.formulaHint}$`);
    }
    if (matchedGlossary?.contextSentence) {
      const defSentence = focusParagraphExcerpt(matchedGlossary.contextSentence, needles, 160);
      lines.push(`- 论文原定义上下文（p. ${matchedGlossary.definedPage}）：${defSentence}`);
    }
    if (relatedGlossary.length > 0) {
      const joined = relatedGlossary
        .map((g) => `**${g.term}**（${g.expansion}）`)
        .join('、');
      lines.push(`- 同段关联概念：${joined}`);
    }
    if (!def?.formulaHint && !matchedGlossary?.contextSentence && relatedGlossary.length === 0) {
      const paperSuffix = request.paperTitle?.trim()
        ? `在《${request.paperTitle.trim()}》第 ${request.pageNumber} 页的方法叙述中，`
        : `在第 ${request.pageNumber} 页的方法叙述中，`;
      lines.push(
        `- ${paperSuffix}**${displayZh}**与上下文参数及实验指标紧密配合，建议结合相邻公式与图表对照阅读。`,
      );
    }
    lines.push('');

    lines.push('**3. 一句话核心直觉**');
    if (def?.intuitionZh) {
      lines.push(`- ${def.intuitionZh}`);
    } else if (matchedGlossary) {
      lines.push(
        `- 可将 **${matchedGlossary.term}** 直观理解为「${matchedGlossary.expansion}」，在全文后续出现时均保持同一语义指向。`,
      );
    } else {
      lines.push(
        `- 抓住 **${displayZh}** 在本段输入与输出之间的桥梁作用，即可快速串起整节推导脉络。`,
      );
    }
  } else {
    lines.push(`### Contextual Term Breakdown · ${headingTerm} (p. ${request.pageNumber})`);
    lines.push('');
    lines.push('**1. Exact Role in This Paragraph**');
    if (matchedGlossary) {
      lines.push(
        `- Defined on p. ${matchedGlossary.definedPage} as **${matchedGlossary.expansion}** (${matchedGlossary.term}).`,
      );
    } else {
      lines.push(
        `- In this passage on p. ${request.pageNumber}, **${headingTerm}** anchors the mechanism being discussed.`,
      );
    }
    if (enSnippet) {
      lines.push(`- Local sentence context: "${enSnippet}"`);
    }
    lines.push('');

    lines.push('**2. Connection to Surrounding Formulas & Method**');
    if (def?.formulaHint) {
      lines.push(`- Representative form: $${def.formulaHint}$`);
    }
    if (relatedGlossary.length > 0) {
      const joined = relatedGlossary.map((g) => `**${g.term}** (${g.expansion})`).join(', ');
      lines.push(`- Related paper terms in this passage: ${joined}`);
    } else {
      lines.push(
        `- Links directly to the surrounding method formulation and evaluation metrics on p. ${request.pageNumber}.`,
      );
    }
    lines.push('');

    lines.push('**3. Intuitive Takeaway**');
    lines.push(
      matchedGlossary
        ? `- Read **${matchedGlossary.term}** consistently as ${matchedGlossary.expansion} throughout the paper.`
        : `- Track what **${displayEn || displayZh}** transforms or constrains in this paragraph to follow the surrounding derivation.`,
    );
  }

  return lines.join('\n').trim();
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
  if (request.kind === 'term') {
    return buildDeterministicTermExplanation(request, targetLang, offlineNotice);
  }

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

  const strong = usePreferencesStore.getState().schedulerConfig?.strongModel.trim();
  const cacheKey = buildExplainCacheKey(request, profile.targetLang) + (strong && profile.providerKind !== 'deterministic_eval' ? '|' + strong : '');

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

  if (desktopAdapter.isDesktop()) {
    let streamed = '';
    const markdown = (await desktopAdapter.schedulerExecute({
      taskKind: 'deep_explain', endpoint, model: profile.model, provider: kind,
      messages: baseBody.messages, paperHash: request.paperHash,
    }, signal, delta => {
      streamed = delta ? streamed + delta : '';
      onChunk(delta, streamed);
    }, profile.apiKey.trim() || undefined)).trim();
    if (streamed.trim() !== markdown) onChunk(markdown, markdown);
    await desktopAdapter.putExplanation(cacheKey, request.paperHash, markdown).catch(() => {});
    return { markdown, cached: false };
  }
  let fullText = '';
  let sseError: unknown = null;

  // 4. Primary path: SSE streaming with AbortSignal -> cancelRequest
  const sseRequestId = generateRequestId('exp');
  const onSseAbort = () => {
    void desktopAdapter.cancelRequest(sseRequestId).catch(() => {});
  };
  signal?.addEventListener('abort', onSseAbort, { once: true });

  const useStoredKey = kind === 'openai_compat' && !headers.Authorization;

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
        ...(useStoredKey ? { authSlot: 'llm_api_key' as const } : {}),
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
          ...(useStoredKey ? { authSlot: 'llm_api_key' as const } : {}),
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
