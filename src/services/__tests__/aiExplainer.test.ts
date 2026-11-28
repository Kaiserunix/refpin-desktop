import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildExplainCacheKey,
  streamExplainTarget,
} from '../aiExplainer';
import {
  buildExplainMessages,
  mentionsTerm,
} from '../explanationContext';
import {
  DEFAULT_TRANSLATE_PROFILE,
  type ExplainTargetRequest,
  type TranslateProfile,
} from '../../domain/desktop';
import { desktopAdapter } from '../../platform/desktopAdapter';

afterEach(() => {
  vi.restoreAllMocks();
});

const SAMPLE_REQUEST: ExplainTargetRequest = {
  kind: 'asset',
  title: 'Figure 2: Multi-Head Attention',
  assetKey: 'fig-2',
  text: 'Scaled Dot-Product Attention runs in parallel across h = 8 heads using MHA.',
  pageNumber: 4,
  paperHash: 'hash-attention-1706',
  paperTitle: 'Attention Is All You Need',
  contextLines: ['As shown in Fig. 2, parallel heads attend to different subspaces.'],
  glossaryTerms: [
    {
      term: 'MHA',
      expansion: 'Multi-Head Attention',
      contextSentence: 'We define Multi-Head Attention (MHA).',
      definedPage: 3,
      definedRect: { x: 0.1, y: 0.2, width: 0.1, height: 0.02 },
      kind: 'acronym',
    },
    {
      term: 'IN',
      expansion: 'Instance Normalization',
      contextSentence: 'Instance Normalization (IN).',
      definedPage: 2,
      definedRect: { x: 0.1, y: 0.2, width: 0.1, height: 0.02 },
      kind: 'acronym',
    },
  ],
};

const API_PROFILE: TranslateProfile = {
  ...DEFAULT_TRANSLATE_PROFILE,
  providerKind: 'openai_compat',
  apiBaseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-explain-secret',
  model: 'deepseek-chat',
  targetLang: 'zh-CN',
};

describe('explanationContext helpers', () => {
  it('matches boundary-safe terms across English and CJK-adjacent prose', () => {
    expect(mentionsTerm('During training on INPUT data', 'IN')).toBe(false);
    expect(mentionsTerm('We apply IN before activation', 'IN')).toBe(true);
    expect(mentionsTerm('模型使用MHA模块进行聚合', 'MHA')).toBe(true);
    expect(mentionsTerm('采用残差连接结构', '残差连接')).toBe(true);
  });

  it('builds structured explanation prompts tailored to asset, equation, and selection kinds', () => {
    const assetPrompt = buildExplainMessages(SAMPLE_REQUEST, 'zh-CN');
    expect(assetPrompt.system).toContain('图表');
    expect(assetPrompt.user).toContain('Figure 2: Multi-Head Attention');
    expect(assetPrompt.user).toContain('MHA: Multi-Head Attention');

    const eqPrompt = buildExplainMessages(
      { ...SAMPLE_REQUEST, kind: 'equation', title: 'Eq. (1)', text: 'Attention(Q,K,V)=softmax(QK^T/√d_k)V' },
      'en',
    );
    expect(eqPrompt.system).toContain('Break down this equation');
    expect(eqPrompt.user).toContain('Attention(Q,K,V)');
  });
});

describe('aiExplainer streaming, caching, fallbacks and abort cancellation', () => {
  it('returns cached explanation immediately without hitting the network unless bypassCache is true', async () => {
    const getExpSpy = vi
      .spyOn(desktopAdapter, 'getExplanation')
      .mockResolvedValue('### 缓存解释\n- 已命中本地 SQLite');
    const sseSpy = vi.spyOn(desktopAdapter, 'postSse');

    const chunks: string[] = [];
    const result = await streamExplainTarget(SAMPLE_REQUEST, {
      profile: API_PROFILE,
      onChunk: (delta) => chunks.push(delta),
    });

    expect(result).toEqual({
      markdown: '### 缓存解释\n- 已命中本地 SQLite',
      cached: true,
    });
    expect(chunks).toEqual(['### 缓存解释\n- 已命中本地 SQLite']);
    expect(getExpSpy).toHaveBeenCalledWith(buildExplainCacheKey(SAMPLE_REQUEST, 'zh-CN'));
    expect(sseSpy).not.toHaveBeenCalled();
  });

  it('streams chunks via desktopAdapter.postSse and persists the full markdown via putExplanation', async () => {
    vi.spyOn(desktopAdapter, 'getExplanation').mockResolvedValue(null);
    const putExpSpy = vi.spyOn(desktopAdapter, 'putExplanation').mockResolvedValue();
    const sseSpy = vi
      .spyOn(desktopAdapter, 'postSse')
      .mockImplementation(async (_url, _headers, _body, onChunk) => {
        onChunk('### 图 2 精读\n');
        onChunk('- 并行多头注意力机制');
      });

    const snapshots: string[] = [];
    const result = await streamExplainTarget(SAMPLE_REQUEST, {
      profile: API_PROFILE,
      onChunk: (_delta, full) => snapshots.push(full),
    });

    expect(sseSpy).toHaveBeenCalledTimes(1);
    expect(snapshots).toEqual([
      '### 图 2 精读\n',
      '### 图 2 精读\n- 并行多头注意力机制',
    ]);
    expect(result).toEqual({
      markdown: '### 图 2 精读\n- 并行多头注意力机制',
      cached: false,
    });
    expect(putExpSpy).toHaveBeenCalledWith(
      buildExplainCacheKey(SAMPLE_REQUEST, 'zh-CN'),
      SAMPLE_REQUEST.paperHash,
      '### 图 2 精读\n- 并行多头注意力机制',
    );
  });

  it('falls back gracefully from failed postSse to non-streaming postJson and caches the result', async () => {
    vi.spyOn(desktopAdapter, 'getExplanation').mockResolvedValue(null);
    vi.spyOn(desktopAdapter, 'postSse').mockRejectedValue(new Error('SSE unsupported'));
    const postJsonSpy = vi.spyOn(desktopAdapter, 'postJson').mockResolvedValue({
      status: 200,
      ok: true,
      body: JSON.stringify({
        choices: [{ message: { content: '### 非流式回退解释\n- 核心结构解析' } }],
      }),
    });
    const putExpSpy = vi.spyOn(desktopAdapter, 'putExplanation').mockResolvedValue();

    const chunks: string[] = [];
    const result = await streamExplainTarget(SAMPLE_REQUEST, {
      profile: API_PROFILE,
      onChunk: (delta) => chunks.push(delta),
    });

    expect(postJsonSpy).toHaveBeenCalledTimes(1);
    expect(result.cached).toBe(false);
    expect(result.markdown).toBe('### 非流式回退解释\n- 核心结构解析');
    expect(chunks).toEqual(['### 非流式回退解释\n- 核心结构解析']);
    expect(putExpSpy).toHaveBeenCalledTimes(1);
  });

  it('serves deterministic_eval offline summary without network calls and degrades cleanly when offline', async () => {
    vi.spyOn(desktopAdapter, 'getExplanation').mockResolvedValue(null);
    const putExpSpy = vi.spyOn(desktopAdapter, 'putExplanation').mockResolvedValue();
    const sseSpy = vi.spyOn(desktopAdapter, 'postSse');

    const evalProfile: TranslateProfile = {
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'deterministic_eval',
      targetLang: 'zh-CN',
    };

    const evalResult = await streamExplainTarget(SAMPLE_REQUEST, {
      profile: evalProfile,
      onChunk: () => {},
    });

    expect(sseSpy).not.toHaveBeenCalled();
    expect(evalResult.cached).toBe(false);
    expect(evalResult.markdown).toContain('Figure 2: Multi-Head Attention');
    expect(evalResult.markdown).toContain('MHA');
    expect(putExpSpy).toHaveBeenCalledTimes(1);

    // Offline network failure fallback on API profile should return summary WITHOUT caching it
    putExpSpy.mockClear();
    vi.spyOn(desktopAdapter, 'postSse').mockRejectedValue(new TypeError('Failed to fetch'));
    vi.spyOn(desktopAdapter, 'postJson').mockRejectedValue(new TypeError('Failed to fetch'));

    const offlineResult = await streamExplainTarget(SAMPLE_REQUEST, {
      profile: API_PROFILE,
      onChunk: () => {},
    });
    expect(offlineResult.markdown).toContain('离线回退模式');
    expect(putExpSpy).not.toHaveBeenCalled();
  });

  it('propagates AbortSignal to desktopAdapter.cancelRequest and aborts cleanly', async () => {
    vi.spyOn(desktopAdapter, 'getExplanation').mockResolvedValue(null);
    const cancelSpy = vi.spyOn(desktopAdapter, 'cancelRequest').mockResolvedValue();
    const controller = new AbortController();
    let capturedRequestId: string | undefined;

    vi.spyOn(desktopAdapter, 'postSse').mockImplementation(
      async (_url, _headers, _body, _onChunk, opts) => {
        capturedRequestId = opts?.requestId;
        controller.abort();
      },
    );

    await expect(
      streamExplainTarget(SAMPLE_REQUEST, {
        profile: API_PROFILE,
        onChunk: () => {},
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(capturedRequestId).toBeTruthy();
    expect(cancelSpy).toHaveBeenCalledWith(capturedRequestId);
  });
});
