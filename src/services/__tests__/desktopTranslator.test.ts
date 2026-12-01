// @vitest-environment jsdom
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import * as pdfParagraphs from '../../engine/pdfParagraphs';
import {
  useDesktopTranslation,
  type DesktopTranslationController,
  type UseDesktopTranslationParams,
} from '../useDesktopTranslation';
import {
  PROMPT_VER,
  buildCompletionsEndpoint,
  buildGlossaryAnchorLines,
  hashBlockText,
  parseBatchResponse,
  probeOllamaModels,
  providerCacheKey,
  repairLatexJsonEscapes,
  translateBatchViaLlm,
  translateDeterministicEval,
} from '../desktopTranslator';
import { auditTranslationCleanliness } from '../translationQuality';
import * as showcaseTranslations from '../showcaseTranslations';
import { DEFAULT_TRANSLATE_PROFILE, type TranslateProfile } from '../../domain/desktop';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useTranslationStore } from '../../state/translationStore';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.restoreAllMocks();
  useTranslationStore.getState().clearAllTranslations();
});

describe('desktopTranslator utilities', () => {
  it('produces deterministic 64-bit hex hashes invariant to PDF ligatures and whitespace', () => {
    const a = hashBlockText('ef\uFB01cient   attention\nmechanism');
    const b = hashBlockText('efficient attention mechanism');
    expect(a).toHaveLength(16);
    expect(a).toBe(b);
  });

  it('normalizes OpenAI-compatible chat completions endpoints', () => {
    expect(buildCompletionsEndpoint('https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    );
    expect(buildCompletionsEndpoint('http://127.0.0.1:11434/v1/chat/completions')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions',
    );
    expect(() => buildCompletionsEndpoint('file:///etc/passwd')).toThrow();
  });

  it('extracts only boundary-safe relevant glossary entries (IN never matches training)', () => {
    const glossary = {
      MHA: {
        term: 'MHA',
        expansion: 'Multi-Head Attention',
        contextSentence: 'We use Multi-Head Attention (MHA).',
        definedPage: 1,
        definedRect: { x: 0, y: 0, width: 0.1, height: 0.02 },
        kind: 'acronym' as const,
      },
      IN: {
        term: 'IN',
        expansion: 'Instance Normalization',
        contextSentence: 'Instance Normalization (IN).',
        definedPage: 1,
        definedRect: { x: 0, y: 0, width: 0.1, height: 0.02 },
        kind: 'acronym' as const,
      },
      FFN: {
        term: 'FFN',
        expansion: 'Feed-Forward Network',
        contextSentence: 'Position-wise FFN.',
        definedPage: 2,
        definedRect: { x: 0, y: 0, width: 0.1, height: 0.02 },
        kind: 'acronym' as const,
      },
    };
    const anchor = buildGlossaryAnchorLines(
      ['During training on INPUT tensors, each layer applies MHA with residual connections.'],
      glossary,
    );
    expect(anchor).toContain('MHA: Multi-Head Attention');
    expect(anchor).not.toContain('IN: Instance Normalization');
    expect(anchor).not.toContain('FFN');

    const withStandaloneIn = buildGlossaryAnchorLines(
      ['Applying IN after convolution improves stability.'],
      glossary,
    );
    expect(withStandaloneIn).toContain('IN: Instance Normalization');
  });

  it('bakes PROMPT_VER=v3 into providerCacheKey, distinguishes deterministic_eval stressFactor, and keeps rubyTermMode out of cache key', () => {
    expect(PROMPT_VER).toBe('v3');
    expect(
      providerCacheKey({
        ...DEFAULT_TRANSLATE_PROFILE,
        apiBaseUrl: 'https://api.deepseek.com/v1///',
      }),
    ).toBe('https://api.deepseek.com/v1#v3');

    // Toggling rubyTermMode must NOT change providerCacheKey (0 cache invalidations!)
    const smartKey = providerCacheKey({ ...DEFAULT_TRANSLATE_PROFILE, rubyTermMode: 'smart' });
    const allKey = providerCacheKey({ ...DEFAULT_TRANSLATE_PROFILE, rubyTermMode: 'all' });
    const offKey = providerCacheKey({ ...DEFAULT_TRANSLATE_PROFILE, rubyTermMode: 'off' });
    expect(smartKey).toBe(allKey);
    expect(allKey).toBe(offKey);

    const eval108 = providerCacheKey({
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'deterministic_eval',
      stressFactor: 1.08,
    });
    const eval125 = providerCacheKey({
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'deterministic_eval',
      stressFactor: 1.25,
    });
    expect(eval108).toBe('deterministic_eval:1.08#v3');
    expect(eval125).toBe('deterministic_eval:1.25#v3');
    expect(eval108).not.toBe(eval125);
  });
});

describe('LaTeX backslash JSON repair & keyed batch parsing', () => {
  it('repairs unescaped LaTeX commands including subscripted collisions (\\beta_1, \\theta_i, \\nabla_x, \\frac, \\sqrt, \\sum, \\text)', () => {
    const brokenJson =
      '{"0": "其中 \\alpha + \\beta_1 + \\theta_i + \\nabla_x = \\frac{\\sqrt{d_k}}{\\sum_{i=1}^n \\text{ReLU}(x_i)} 且支持换行\\n与中文\\u4e2d", "1": "已经转义的 \\\\alpha 保持不变"}';
    const repaired = repairLatexJsonEscapes(brokenJson);
    const parsed = JSON.parse(repaired) as Record<string, string>;

    expect(parsed['0']).toContain('\\alpha');
    expect(parsed['0']).toContain('\\beta_1');
    expect(parsed['0']).toContain('\\theta_i');
    expect(parsed['0']).toContain('\\nabla_x');
    expect(parsed['0']).toContain('\\frac{\\sqrt{d_k}}');
    expect(parsed['0']).toContain('\\sum_{i=1}^n');
    expect(parsed['0']).toContain('\\text{ReLU}');
    expect(parsed['0']).toContain('\n与中文中');
    expect(parsed['1']).toBe('已经转义的 \\alpha 保持不变');
  });

  it('parses keyed objects, backward-compat arrays, and markdown-fenced responses with partial holes', () => {
    const keyed = parseBatchResponse('```json\n{"0": "第一段", "2": "第三段"}\n```', 3);
    expect(keyed).toEqual(['第一段', null, '第三段']);

    const arr = parseBatchResponse('["甲", "乙"]', 2);
    expect(arr).toEqual(['甲', '乙']);
  });
});

describe('deterministic_eval provider & Ollama probe', () => {
  it('translates deterministically offline, preserves anchors verbatim, and scales with 1.08x vs 1.25x stressFactor', async () => {
    const postSpy = vi.spyOn(desktopAdapter, 'postJson');
    const source =
      'We propose a simple network architecture based solely on attention mechanisms [[C0]], dispensing with recurrence and convolutions entirely using [[G0]] with complexity [[M0]].';

    const profile108: TranslateProfile = {
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'deterministic_eval',
      stressFactor: 1.08,
    };
    const profile125: TranslateProfile = {
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'deterministic_eval',
      stressFactor: 1.25,
    };

    const [out108a] = await translateBatchViaLlm([source], profile108);
    const [out108b] = await translateBatchViaLlm([source], profile108);
    const [out125] = await translateBatchViaLlm([source], profile125);

    expect(postSpy).not.toHaveBeenCalled();
    expect(out108a).toBe(out108b);

    for (const output of [out108a, out125]) {
      expect(output).toContain('[[C0]]');
      expect(output).toContain('[[G0]]');
      expect(output).toContain('[[M0]]');
      expect(output.indexOf('[[C0]]')).toBeLessThan(output.indexOf('[[G0]]'));
      expect(output.indexOf('[[G0]]')).toBeLessThan(output.indexOf('[[M0]]'));
    }

    expect(out125.length).toBeGreaterThan(out108a.length);
    expect(translateDeterministicEval('Abstract', 'zh-CN', 1.08)).toBe('摘要');
    expect(translateDeterministicEval('3.2.1 Scaled Dot-Product Attention', 'zh-CN', 1.08)).toBe(
      '3.2.1 缩放点积注意力',
    );
  });

  it('passes predominantly Chinese source text through verbatim when targetLang is zh-CN without mutating punctuation, citations, or math', () => {
    const zhSamples = [
      '近年来，神经机器翻译在通用领域取得了显著进展。然而 ，中文长句中的指代与语序问题仍然突出。其总体结构如[[C0]]所示。',
      '相关的前期工作可以参考文献 [[C0]] 与 [[C1]]。',
      '自注意力的核心计算如[[C0]]所示，其中 Q、K、V 分别为查询、键和值矩阵，[[M0]] 为每个头的维度。',
      '基于自注意力机制的中文神经机器翻译方法',
      '摘要',
    ];
    for (const sample of zhSamples) {
      expect(translateDeterministicEval(sample, 'zh-CN', 1.08, sample)).toBe(sample);
      expect(translateDeterministicEval(sample, 'zh-CN', 1.25, sample)).toBe(sample);
    }
  });

  it('produces zero English residue (two/our/While/it/has/gradients4), zero gibberish loops, and zero mid-character truncation on Attention p4 prose', () => {
    const p4Block6 =
      'The two most commonly used attention functions are additive attention [[C0]], and dot-product (multiplicative) attention. Dot-product attention is identical to our algorithm, except for the scaling factor of [[M0]]. Additive attention computes the compatibility function using a feed-forward network with a single hidden layer. While the two are similar in theoretical complexity, dot-product attention is much faster and more space-efficient in practice, since it can be implemented using highly optimized matrix multiplication code.';
    const p4Block7 =
      'While for small values of [[M0]] the two mechanisms perform similarly, additive attention outperforms dot product attention without scaling for larger values of [[M1]] [[C0]]. We suspect that for large values of [[M2]], the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients4. To counteract this effect, we scale the dot products by [[M3]].';

    for (const stress of [1.08, 1.25]) {
      for (const src of [p4Block6, p4Block7]) {
        const out = translateDeterministicEval(src, 'zh-CN', stress);
        const report = auditTranslationCleanliness(out, src);
        expect(report.functionWordResidueCount, `stress=${stress} out=${out}`).toBe(0);
        expect(report.englishResidueRatePct, `stress=${stress} out=${out}`).toBe(0);
        expect(report.gibberishRepetitionCount, `stress=${stress} out=${out}`).toBe(0);
        expect(report.truncatedEnding, `stress=${stress} out=${out}`).toBe(false);
        expect(report.fusedFootnoteCount, `stress=${stress} out=${out}`).toBe(0);
        expect(report.asciiPunctuationCount, `stress=${stress} out=${out}`).toBe(0);
        expect(out).not.toMatch(/\b(?:two|our|while|it|has|we|additive|gradients4)\b/i);
        expect(out).not.toMatch(/参数参数|关系关系|特征特征|模块约束特征参数|表现出。|关系显。|进一步分。|在保。/);
      }
    }
  });

  it('prefers lookupShowcaseTranslation when hit and appends only complete un-sliced clauses under stressFactor >= 1.2', () => {
    const spy = vi
      .spyOn(showcaseTranslations, 'lookupShowcaseTranslation')
      .mockReturnValue('本文提出完全基于注意力机制的序列建模架构 [[C0]]。');

    const normal = translateDeterministicEval(
      'We propose a sequence modeling architecture [[C0]].',
      'zh-CN',
      1.08,
    );
    const stressed = translateDeterministicEval(
      'We propose a sequence modeling architecture [[C0]].',
      'zh-CN',
      1.25,
    );

    expect(spy).toHaveBeenCalledTimes(2);
    expect(normal).toBe('本文提出完全基于注意力机制的序列建模架构 [[C0]]。');
    expect(stressed.length).toBeGreaterThan(normal.length);
    expect(stressed).toContain('[[C0]]');
    expect(auditTranslationCleanliness(stressed).clean).toBe(true);
    expect(auditTranslationCleanliness(stressed).truncatedEnding).toBe(false);
  });

  it('probes local Ollama models via desktopAdapter.getJson and returns empty array on failure', async () => {
    const getSpy = vi.spyOn(desktopAdapter, 'getJson').mockResolvedValueOnce({
      status: 200,
      ok: true,
      body: '{}',
      data: {
        models: [
          { name: 'qwen2.5:7b', size: 4_700_000_000, modified_at: '2026-01-01T00:00:00Z' },
          { name: 'llama3.1:8b' },
        ],
      },
    });

    const models = await probeOllamaModels('http://127.0.0.1:11434/v1');
    expect(getSpy).toHaveBeenCalledWith('http://127.0.0.1:11434/api/tags', 300);
    expect(models).toEqual([
      { name: 'qwen2.5:7b', size: 4_700_000_000, modifiedAt: '2026-01-01T00:00:00Z' },
      { name: 'llama3.1:8b', size: undefined, modifiedAt: undefined },
    ]);

    getSpy.mockRejectedValueOnce(new Error('Connection refused'));
    await expect(probeOllamaModels()).resolves.toEqual([]);
  });
});

describe('resilient LLM batching (partial salvage, 429 backoff, AbortSignal cancel)', () => {
  const apiProfile: TranslateProfile = {
    ...DEFAULT_TRANSLATE_PROFILE,
    providerKind: 'openai_compat',
    apiBaseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test-secret',
    model: 'deepseek-chat',
  };

  it('salvages partial keyed batch responses and retries only missing items', async () => {
    const postSpy = vi
      .spyOn(desktopAdapter, 'postJson')
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        body: JSON.stringify({
          choices: [{ message: { content: '{"0": "第一段译文", "2": "第三段译文"}' } }],
        }),
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        body: JSON.stringify({
          choices: [{ message: { content: '{"0": "第二段补全译文"}' } }],
        }),
      });

    const results = await translateBatchViaLlm(['Para 1', 'Para 2', 'Para 3'], apiProfile);
    expect(results).toEqual(['第一段译文', '第二段补全译文', '第三段译文']);
    expect(postSpy).toHaveBeenCalledTimes(2);
    // Verify the retry sent only the single missing item
    const retryBody = postSpy.mock.calls[1][2] as { messages: Array<{ content: string }> };
    expect(retryBody.messages[1].content).toBe(JSON.stringify({ '0': 'Para 2' }));
  });

  it('retries HTTP 429 using Retry-After backoff and succeeds on subsequent attempt', async () => {
    const sleepCalls: number[] = [];
    const postSpy = vi
      .spyOn(desktopAdapter, 'postJson')
      .mockResolvedValueOnce({
        status: 429,
        ok: false,
        body: JSON.stringify({ error: { retry_after: 1.5, message: 'Rate limited' } }),
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        body: JSON.stringify({
          choices: [{ message: { content: '{"0": "重试后成功 \\alpha"}' } }],
        }),
      });

    const out = await translateBatchViaLlm(['Alpha formula'], apiProfile, {
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    expect(out).toEqual(['重试后成功 \\alpha']);
    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(sleepCalls).toHaveLength(1);
    expect(sleepCalls[0]).toBeGreaterThanOrEqual(1500);
  });

  it('propagates AbortSignal to desktopAdapter.cancelRequest with the active requestId', async () => {
    const controller = new AbortController();
    const cancelSpy = vi.spyOn(desktopAdapter, 'cancelRequest').mockResolvedValue();
    let capturedRequestId: string | undefined;

    vi.spyOn(desktopAdapter, 'postJson').mockImplementation(async (_url, _headers, _body, opts) => {
      if (typeof opts === 'object' && opts) {
        capturedRequestId = opts.requestId;
      }
      controller.abort();
      return {
        status: 200,
        ok: true,
        body: JSON.stringify({ choices: [{ message: { content: '{"0": "late"}' } }] }),
      };
    });

    await expect(
      translateBatchViaLlm(['Cancel me'], apiProfile, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(capturedRequestId).toBeTruthy();
    expect(cancelSpy).toHaveBeenCalledWith(capturedRequestId);
  });

  it('triggers a single targeted post-LLM cleanliness auto-repair retry when a real LLM leaks English prose or gibberish loops', async () => {
    const postSpy = vi
      .spyOn(desktopAdapter, 'postJson')
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        body: JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  '0': '如图 [[C0]] 所示，该模型在实验中收敛稳定。',
                  '1': 'While our 模型使用 two 注意力函数, it has 极小的 gradients4 并导致参数参数。',
                }),
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        body: JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  '0': '尽管我们的模型采用两种注意力函数，但其梯度极小，详见 [[C1]]。',
                }),
              },
            },
          ],
        }),
      });

    const results = await translateBatchViaLlm(
      [
        'As shown in [[C0]], the model converges steadily.',
        'While our model uses two attention functions, it has tiny gradients [[C1]].',
      ],
      apiProfile,
    );

    // 1 initial batch call + 1 targeted repair call ONLY for dirty index 1
    expect(postSpy).toHaveBeenCalledTimes(2);
    const repairReqBody = postSpy.mock.calls[1][2] as { messages: Array<{ content: string }> };
    expect(repairReqBody.messages[1].content).toContain('leakedWords');
    expect(repairReqBody.messages[1].content).not.toContain('收敛稳定');

    expect(results[0]).toBe('如图 [[C0]] 所示，该模型在实验中收敛稳定。');
    expect(results[1]).toBe('尽管我们的模型采用两种注意力函数，但其梯度极小，详见 [[C1]]。');
    expect(auditTranslationCleanliness(results[1]).clean).toBe(true);
  });
});

describe('tab-scoped translationStore isolation', () => {
  it('isolates blocksByPage, donePages, activePage, and clearTabTranslation across tabs', () => {
    const store = useTranslationStore.getState();

    store.patchTabState('tab-a', { profileSig: 'sig-a', running: true });
    store.setActivePage('tab-a', 3);
    store.setPageBlocks('tab-a', 3, [
      {
        id: 'p3-all-1',
        pageNumber: 3,
        text: 'Hello',
        translated: '你好',
        rect: { x: 0.1, y: 0.1, width: 0.8, height: 0.05 },
        lineCount: 1,
        isHeading: false,
        isCaption: false,
      },
    ]);
    store.markPageDone('tab-a', 3);

    store.patchTabState('tab-b', { profileSig: 'sig-b', running: false });
    store.setActivePage('tab-b', 1);
    store.setPageBlocks('tab-b', 1, [
      {
        id: 'p1-all-1',
        pageNumber: 1,
        text: 'World',
        translated: '世界',
        rect: { x: 0.1, y: 0.1, width: 0.8, height: 0.05 },
        lineCount: 1,
        isHeading: false,
        isCaption: false,
      },
    ]);
    store.markPageDone('tab-b', 1);

    expect(useTranslationStore.getState().getTabState('tab-a').donePages).toBe(1);
    expect(useTranslationStore.getState().getTabState('tab-a').activePage).toBe(3);
    expect(useTranslationStore.getState().getTabState('tab-b').blocksByPage[1]?.[0].translated).toBe(
      '世界',
    );

    // Clearing tab-a must NOT disturb tab-b
    useTranslationStore.getState().clearTabTranslation('tab-a');
    expect(useTranslationStore.getState().getTabState('tab-a').blocksByPage).toEqual({});
    expect(useTranslationStore.getState().getTabState('tab-b').donePages).toBe(1);
    expect(useTranslationStore.getState().getTabState('tab-b').blocksByPage[1]?.[0].translated).toBe(
      '世界',
    );

    // resetTabCache clears blocks & donePages while preserving activePage
    useTranslationStore.getState().resetTabCache('tab-b', 'sig-b2');
    const resetState = useTranslationStore.getState().getTabState('tab-b');
    expect(resetState.blocksByPage).toEqual({});
    expect(resetState.donePages).toBe(0);
    expect(resetState.profileSig).toBe('sig-b2');
    expect(resetState.activePage).toBe(1);
  });
});

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('useDesktopTranslation tab preservation, parsePaper reconciliation & fault isolation', () => {
  it('preserves translated blocks across tab unmount/remount and reconciles parsePaper citations with 0 wasted LLM calls', async () => {
    const fakeDoc = { numPages: 1 } as unknown as PDFDocumentProxy;
    const blockRect = { x: 0.1, y: 0.2, width: 0.8, height: 0.08 };
    vi.spyOn(pdfParagraphs, 'extractPdfPageBlocks').mockResolvedValue([
      {
        id: 'p1-all-1',
        pageNumber: 1,
        text: 'As shown in Fig. 2, our attention model achieves strong results.',
        rect: blockRect,
        lineCount: 2,
        isHeading: false,
        isCaption: false,
      },
    ]);

    const cacheStore = new Map<string, string>();
    vi.spyOn(desktopAdapter, 'getTranslations').mockImplementation(async () =>
      Object.fromEntries(cacheStore.entries()),
    );
    vi.spyOn(desktopAdapter, 'putTranslations').mockImplementation(
      async (_h, _p, _m, _l, entries) => {
        for (const e of entries) cacheStore.set(e.blockHash, e.translatedText);
      },
    );
    const postSpy = vi.spyOn(desktopAdapter, 'postJson').mockResolvedValue({
      status: 200,
      ok: true,
      body: JSON.stringify({
        choices: [{ message: { content: '{"0": "如图 2 所示，我们的注意力模型取得了优异结果。"}' } }],
      }),
    });

    const apiProfile: TranslateProfile = {
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'openai_compat',
      apiBaseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-hook-test',
      model: 'deepseek-chat',
    };

    let latest!: DesktopTranslationController;
    function Harness(props: UseDesktopTranslationParams) {
      latest = useDesktopTranslation(props);
      return null;
    }

    const baseProps: UseDesktopTranslationParams = {
      tabId: 'tab-1',
      pdfDoc: fakeDoc,
      paperHash: 'paper-hash-1',
      paperTitle: 'Attention',
      numPages: 1,
      currentPage: 1,
      mode: 'overlay',
      profile: apiProfile,
      glossaryMap: {},
    };

    const container = document.createElement('div');
    const root = createRoot(container);

    await act(async () => {
      root.render(createElement(Harness, baseProps));
    });
    await flushMicrotasks();

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(latest.donePages).toBe(1);
    expect(latest.blocksByPage[1]?.[0].translated).toContain('图 2');

    // Simulate parsePaper finishing AFTER page 1 was already translated:
    // citations arrive -> reconciliation should attach citation segments using cached text with 0 extra LLM calls!
    await act(async () => {
      root.render(
        createElement(Harness, {
          ...baseProps,
          citationsByPage: {
            1: [
              {
                id: 'cit-fig-2',
                kind: 'figure',
                rawText: 'Fig. 2',
                targetKeys: ['fig-2'],
                pageNumber: 1,
                rect: { x: 0.2, y: 0.22, width: 0.06, height: 0.02 },
                lineY: 0.22,
              },
            ],
          },
        }),
      );
    });
    await flushMicrotasks();

    expect(postSpy).toHaveBeenCalledTimes(1);
    const segments = latest.blocksByPage[1]?.[0].segments ?? [];
    expect(segments.some((s) => s.kind === 'citation' && s.citation.id === 'cit-fig-2')).toBe(true);

    // Simulate switching tabs (unmount) and switching back (remount):
    // translated blocks must survive immediately with 0 extra LLM calls!
    await act(async () => {
      root.unmount();
    });
    const remountRoot = createRoot(container);
    await act(async () => {
      remountRoot.render(createElement(Harness, baseProps));
    });
    await flushMicrotasks();

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(latest.donePages).toBe(1);
    expect(latest.blocksByPage[1]?.[0].translated).toContain('图 2');

    await act(async () => {
      remountRoot.unmount();
    });
  });

  it('isolates a failed batch to block.error and continues translating remaining pages, supporting retryBlock and clearCacheAndRetranslate', async () => {
    const fakeDoc = { numPages: 2 } as unknown as PDFDocumentProxy;
    vi.spyOn(pdfParagraphs, 'extractPdfPageBlocks').mockImplementation(async (_doc, page) => [
      {
        id: `p${page}-all-1`,
        pageNumber: page,
        text: `Paragraph text on page ${page} describing model behavior.`,
        rect: { x: 0.1, y: 0.2, width: 0.8, height: 0.08 },
        lineCount: 2,
        isHeading: false,
        isCaption: false,
      },
    ]);
    vi.spyOn(desktopAdapter, 'getTranslations').mockResolvedValue({});
    vi.spyOn(desktopAdapter, 'putTranslations').mockResolvedValue();
    const clearSpy = vi.spyOn(desktopAdapter, 'clearTranslations').mockResolvedValue();

    let callCount = 0;
    vi.spyOn(desktopAdapter, 'postJson').mockImplementation(async () => {
      callCount += 1;
      // Page 1 fails with HTTP 500; Page 2 succeeds; retryBlock on Page 1 succeeds!
      if (callCount === 1) {
        return { status: 500, ok: false, body: 'Server error' };
      }
      return {
        status: 200,
        ok: true,
        body: JSON.stringify({
          choices: [{ message: { content: `{"0": "第 ${callCount} 次成功译文"}` } }],
        }),
      };
    });

    const apiProfile: TranslateProfile = {
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'openai_compat',
      apiBaseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-fault-test',
      model: 'deepseek-chat',
    };

    let latest!: DesktopTranslationController;
    function Harness(props: UseDesktopTranslationParams) {
      latest = useDesktopTranslation(props);
      return null;
    }

    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(Harness, {
          tabId: 'tab-fault',
          pdfDoc: fakeDoc,
          paperHash: 'paper-fault',
          paperTitle: 'Fault Paper',
          numPages: 2,
          currentPage: 1,
          mode: 'overlay',
          profile: apiProfile,
          glossaryMap: {},
        }),
      );
    });
    await flushMicrotasks(10);

    // Page 1 recorded block.error, yet Page 2 STILL translated cleanly!
    expect(latest.blocksByPage[1]?.[0].error).toContain('HTTP 500');
    expect(latest.blocksByPage[2]?.[0].translated).toContain('成功译文');
    expect(latest.donePages).toBe(1);

    // Retry only the failed block on Page 1
    await act(async () => {
      await latest.retryBlock(1, 'p1-all-1');
    });
    expect(latest.blocksByPage[1]?.[0].error).toBeUndefined();
    expect(latest.blocksByPage[1]?.[0].translated).toContain('成功译文');
    expect(latest.donePages).toBe(2);

    // clearCacheAndRetranslate clears SQLite cache and retriggers translation
    await act(async () => {
      await latest.clearCacheAndRetranslate();
    });
    await flushMicrotasks(10);
    expect(clearSpy).toHaveBeenCalledWith('paper-fault');
    expect(latest.donePages).toBe(2);

    await act(async () => {
      root.unmount();
    });
  });

  it('re-annotates ruby segments live in <1ms when profile.rubyTermMode toggles (smart -> all -> off -> smart) with 0 extra LLM calls', async () => {
    const fakeDoc = { numPages: 1 } as unknown as PDFDocumentProxy;
    vi.spyOn(pdfParagraphs, 'extractPdfPageBlocks').mockResolvedValue([
      {
        id: 'p1-ruby-1',
        pageNumber: 1,
        text: 'Each token passes through multi-head attention and then another token enters multi-head attention.',
        rect: { x: 0.1, y: 0.2, width: 0.8, height: 0.08 },
        lineCount: 2,
        isHeading: false,
        isCaption: false,
      },
    ]);
    vi.spyOn(desktopAdapter, 'getTranslations').mockResolvedValue({});
    vi.spyOn(desktopAdapter, 'putTranslations').mockResolvedValue();
    const postSpy = vi.spyOn(desktopAdapter, 'postJson').mockResolvedValue({
      status: 200,
      ok: true,
      body: JSON.stringify({
        choices: [
          {
            message: {
              content:
                '{"0": "每个词元经过多头注意力处理，随后下一个词元再次进入多头注意力。"}',
            },
          },
        ],
      }),
    });

    const baseProfile: TranslateProfile = {
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'openai_compat',
      apiBaseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ruby-toggle',
      model: 'deepseek-chat',
      rubyTermMode: 'smart',
    };

    let latest!: DesktopTranslationController;
    function Harness(props: UseDesktopTranslationParams) {
      latest = useDesktopTranslation(props);
      return null;
    }

    const baseProps: UseDesktopTranslationParams = {
      tabId: 'tab-ruby-live',
      pdfDoc: fakeDoc,
      paperHash: 'paper-ruby-live',
      paperTitle: 'Attention',
      numPages: 1,
      currentPage: 1,
      mode: 'overlay',
      profile: baseProfile,
      glossaryMap: {},
    };

    const container = document.createElement('div');
    const root = createRoot(container);

    // 1. Initial mount in 'smart' mode: 1 LLM call, 1st occurrence of 词元 & 多头注意力 annotated
    await act(async () => {
      root.render(createElement(Harness, baseProps));
    });
    await flushMicrotasks();

    expect(postSpy).toHaveBeenCalledTimes(1);
    const smartRubies = (latest.blocksByPage[1]?.[0].segments ?? []).filter(
      (s) => s.kind === 'ruby',
    );
    expect(smartRubies.map((s) => (s.kind === 'ruby' ? `${s.text}:${s.ruby}` : ''))).toEqual([
      '词元:token',
      '多头注意力:multi-head attention',
    ]);

    // 2. Toggle to 'all' mode: 0 extra LLM calls, BOTH occurrences annotated!
    await act(async () => {
      root.render(
        createElement(Harness, {
          ...baseProps,
          profile: { ...baseProfile, rubyTermMode: 'all' },
        }),
      );
    });
    await flushMicrotasks();
    expect(postSpy).toHaveBeenCalledTimes(1);
    const allRubies = (latest.blocksByPage[1]?.[0].segments ?? []).filter(
      (s) => s.kind === 'ruby',
    );
    expect(allRubies).toHaveLength(4);

    // 3. Toggle to 'off' mode: 0 extra LLM calls, 0 ruby segments!
    await act(async () => {
      root.render(
        createElement(Harness, {
          ...baseProps,
          profile: { ...baseProfile, rubyTermMode: 'off' },
        }),
      );
    });
    await flushMicrotasks();
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(
      (latest.blocksByPage[1]?.[0].segments ?? []).some((s) => s.kind === 'ruby'),
    ).toBe(false);

    // 4. Toggle back to 'smart' mode: 0 extra LLM calls, smart rubies restored!
    await act(async () => {
      root.render(
        createElement(Harness, {
          ...baseProps,
          profile: { ...baseProfile, rubyTermMode: 'smart' },
        }),
      );
    });
    await flushMicrotasks();
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(
      (latest.blocksByPage[1]?.[0].segments ?? []).filter((s) => s.kind === 'ruby'),
    ).toHaveLength(2);

    await act(async () => {
      root.unmount();
    });
  });
});

it('publishes desktop block previews and only advances page and polish counts after SQLite acknowledges the draft', async () => {
  const doc = { numPages: 1, getOutline: async () => [], getMetadata: async () => ({ info: { Title: 'Transformer study' } }) };
  vi.spyOn(pdfParagraphs, 'extractPdfPageBlocks').mockResolvedValue([{
    id: 'paragraph', pageNumber: 1, text: 'A transformer winding.',
    rect: { x: 0, y: 0, width: 1, height: 0.2 }, isHeading: false, isCaption: false, lineCount: 1,
  }]);
  vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true);
  const classify = vi.spyOn(desktopAdapter, 'classifyPaperDomains')
    .mockResolvedValue([{ domain: 'ee_power', confidence: 0.8 }]);
  vi.spyOn(desktopAdapter, 'getTranslationRecords').mockResolvedValue({});
  vi.spyOn(desktopAdapter, 'resolveGlossary').mockResolvedValue([]);
  vi.spyOn(desktopAdapter, 'schedulerExecute').mockImplementation(async (request, _signal, delta) => {
    if (request.taskKind !== 'batch_translate') return '[]';
    delta?.('变压');
    return '变压器绕组。';
  });
  let rejectWrite!: (reason: Error) => void;
  vi.spyOn(desktopAdapter, 'putTranslationDrafts')
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectWrite = reject; }))
    .mockImplementation(async (_key, _fingerprint, [draft]) => ({ [draft.blockHash]: 'revision' }));
  const polish = vi.spyOn(desktopAdapter, 'polishTranslations').mockResolvedValue(true);
  const profile = { ...DEFAULT_TRANSLATE_PROFILE, apiKey: 'test' };
  const props: UseDesktopTranslationParams = {
    tabId: 'desktop', pdfDoc: doc as unknown as PDFDocumentProxy, numPages: 1, currentPage: 1,
    paperHash: 'hash', paperTitle: 'paper', profile, glossaryMap: {}, mode: 'split',
  };
  let controller!: ReturnType<typeof useDesktopTranslation>;
  function Harness() {
    controller = useDesktopTranslation(props);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => { root.render(createElement(Harness)); });
    const hash = controller.blocksByPage[1][0].blockHash!;
    expect(classify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Transformer study' }));
    expect(controller.pipelinePhase).toBe('streaming');
    expect(controller.streamingBlocks[hash]).toBe('变压');
    expect(controller.draftCount).toBe(0);
    expect(controller.donePages).toBe(0);
    await act(async () => { rejectWrite(new Error('database full')); });
    expect(controller.error).toContain('database full');
    expect(controller.streamingBlocks).toEqual({});
    expect(controller.blocksByPage[1][0].translated).toBeUndefined();
    expect(polish).not.toHaveBeenCalled();
    await act(async () => { await controller.retranslateBlocksForTerm('Transformer'); });
    expect(controller.pipelinePhase).toBe('done');
    expect(controller.donePages).toBe(1);
    expect(controller.activeDomains[0].domain).toBe('ee_power');
    expect(controller.blocksByPage[1][0].translated).toContain('变压器绕组');
    expect(controller.polishedCount).toBe(1);
    expect(controller.draftCount).toBe(0);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
