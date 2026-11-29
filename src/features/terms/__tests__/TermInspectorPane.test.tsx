// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  DEFAULT_TRANSLATE_PROFILE,
  type TermLookupPayload,
} from '../../../domain/desktop';
import { glossaryPinId } from '../../../engine/backlinks';
import { cachePageLines } from '../../../engine/pageLinesCache';
import { setLocale } from '../../../i18n';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import {
  buildDeterministicOfflineExplanation,
  streamExplainTarget,
} from '../../../services/aiExplainer';
import { buildExplainMessages } from '../../../services/explanationContext';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { useTabsStore } from '../../../state/tabsStore';
import { useTranslationStore } from '../../../state/translationStore';
import type { GlossaryEntry, GlossaryMention, NormalizedRect } from '../../../types/paper';
import { PinDock } from '../../pinboard/PinDock';
import { TermInspectorPane } from '../TermInspectorPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MountedView {
  container: HTMLDivElement;
  unmount: () => void;
}

const activeViews: MountedView[] = [];

function renderIntoDom(element: ReactElement): MountedView {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
  const view: MountedView = {
    container,
    unmount: () => {
      act(() => {
        root?.unmount();
      });
      container.remove();
    },
  };
  activeViews.push(view);
  return view;
}

const RECT_P3: NormalizedRect = { x: 0.12, y: 0.28, width: 0.3, height: 0.03 };
const RECT_P4: NormalizedRect = { x: 0.14, y: 0.44, width: 0.32, height: 0.03 };
const RECT_P5: NormalizedRect = { x: 0.12, y: 0.62, width: 0.28, height: 0.03 };

const SAMPLE_GLOSSARY: Record<string, GlossaryEntry> = {
  MHA: {
    term: 'MHA',
    expansion: 'Multi-Head Attention',
    contextSentence:
      'We employ Multi-Head Attention (MHA) so the model attends to information from different representation subspaces.',
    definedPage: 4,
    definedRect: RECT_P4,
    kind: 'acronym',
  },
  SDPA: {
    term: 'SDPA',
    expansion: 'Scaled Dot-Product Attention',
    contextSentence:
      'We call our particular attention Scaled Dot-Product Attention (SDPA) and scale by 1/√d_k.',
    definedPage: 3,
    definedRect: RECT_P3,
    kind: 'acronym',
  },
  d_k: {
    term: 'd_k',
    expansion: 'dimension of keys and queries',
    contextSentence: 'The input consists of queries and keys of dimension d_k, and values of dimension d_v.',
    definedPage: 3,
    definedRect: { x: 0.12, y: 0.22, width: 0.12, height: 0.025 },
    kind: 'symbol',
  },
};

function createTestTab(): string {
  const tabId = useTabsStore.getState().createTab({
    fileName: 'Attention Is All You Need.pdf',
    sampleId: 'attention',
    activate: true,
    persist: false,
  });
  return tabId;
}

beforeEach(() => {
  setLocale('zh-CN');
  useTabsStore.setState({ tabs: [], activeTabId: null });
  useTranslationStore.getState().clearAllTranslations();
  useLayoutStore.setState({
    dockCollapsed: false,
    rightSidebarTab: 'terms',
    dockWidth: 340,
  });
  useOverlayStore.setState({
    toast: null,
    translateSettingsOpen: false,
  });
  usePreferencesStore.setState({
    translateProfile: {
      ...DEFAULT_TRANSLATE_PROFILE,
      providerKind: 'deterministic_eval',
      model: 'deterministic-eval-v1',
      targetLang: 'zh-CN',
    },
  });
});

afterEach(() => {
  while (activeViews.length > 0) {
    activeViews.pop()?.unmount();
  }
  vi.restoreAllMocks();
});

describe('TermInspectorPane 5-layer anatomy & interactions', () => {
  it('renders empty state guide card with quick clickable in-paper glossary chips', () => {
    const tabId = createTestTab();
    const onJump = vi.fn();

    const { container } = renderIntoDom(
      <TermInspectorPane
        tabId={tabId}
        glossaryMap={SAMPLE_GLOSSARY}
        onJump={onJump}
      />,
    );

    expect(container.querySelector('[data-term-state="empty"]')).not.toBeNull();
    expect(container.textContent).toContain('点击任意术语或数学符号查看详解');

    const mhaChip = container.querySelector<HTMLButtonElement>('[data-glossary-quick-chip="MHA"]');
    expect(mhaChip).not.toBeNull();

    act(() => {
      mhaChip!.click();
    });

    const active = useTabsStore.getState().tabs.find((t) => t.id === tabId)?.activeTermLookup;
    expect(active).not.toBeNull();
    expect(active?.glossaryEntry?.term).toBe('MHA');
    expect(container.querySelector('[data-term-state="active"]')).not.toBeNull();
    expect(container.textContent).toContain('Multi-Head Attention');
  });

  it('renders all 5 layers for curated lexicon term scaled-dot-product-attention and pins cleanly', () => {
    const tabId = createTestTab();
    const onJump = vi.fn();
    const onPinGlossary = vi.fn();

    const payload: TermLookupPayload = {
      key: 'id:scaled-dot-product-attention',
      sourceKind: 'lexicon',
      termId: 'scaled-dot-product-attention',
      zh: '缩放点积注意力',
      en: 'scaled dot-product attention',
      sourcePage: 4,
      sourceRect: RECT_P4,
      sourceBlockId: 'p4-b2',
      sourceBlockText:
        'We call our particular attention Scaled Dot-Product Attention and divide by sqrt(d_k).',
      translatedBlockText:
        '我们将这种特定的注意力称为缩放点积注意力，并在 softmax 之前除以 √d_k 进行缩放。',
    };

    useTabsStore.getState().inspectTerm(tabId, payload);

    const { container } = renderIntoDom(
      <TermInspectorPane
        tabId={tabId}
        glossaryMap={SAMPLE_GLOSSARY}
        paperHash="hash-attention"
        paperTitle="Attention Is All You Need"
        onJump={onJump}
        onPinGlossary={onPinGlossary}
      />,
    );

    // Layer 1: Header card with ZH title, EN original, NLP domain badge, and Pin button
    const header = container.querySelector('[data-term-layer="header"]');
    expect(header?.textContent).toContain('缩放点积注意力');
    expect(header?.textContent).toContain('scaled dot-product attention');
    expect(header?.textContent).toContain('自然语言处理');

    // Layer 2: In-paper contextual definition matched via expansion + jump button
    const inPaper = container.querySelector('[data-term-layer="in-paper"]');
    expect(inPaper?.textContent).toContain('SDPA');
    expect(inPaper?.textContent).toContain('Scaled Dot-Product Attention');
    const jumpDefBtn = Array.from(inPaper?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('定位定义 p.3'),
    );
    expect(jumpDefBtn).toBeDefined();
    act(() => {
      jumpDefBtn!.click();
    });
    expect(onJump).toHaveBeenCalledWith(3, RECT_P3);

    // Layer 3: Instant offline academic dictionary (summary, intuition callout, InlineMath formulaHint)
    const dict = container.querySelector('[data-term-layer="dictionary"]');
    expect(dict?.textContent).toContain('核心直觉');
    expect(dict?.textContent).toContain('饱和区');
    expect(dict?.querySelector('[data-inline-math="true"]')).not.toBeNull();
    expect(dict?.querySelector('sub')?.textContent).toBe('k');

    // Layer 4: Context snippet + AI trigger button
    const aiLayer = container.querySelector('[data-term-layer="ai"]');
    expect(aiLayer?.textContent).toContain('当前语境片段');
    expect(aiLayer?.textContent).toContain('缩放点积注意力');
    expect(aiLayer?.querySelector('[data-term-ai-trigger="true"]')).not.toBeNull();

    // Pin to pinboard callback receives matched GlossaryEntry
    const pinBtn = Array.from(header?.querySelectorAll('button') ?? []).find((btn) =>
      btn.textContent?.includes('钉到钉板'),
    );
    expect(pinBtn).toBeDefined();
    act(() => {
      pinBtn!.click();
    });
    expect(onPinGlossary).toHaveBeenCalledWith(SAMPLE_GLOSSARY.SDPA);
  });

  it('renders math symbol d_k using InlineMath in header & formula layers with localized domain badge', () => {
    const tabId = createTestTab();
    const onJump = vi.fn();

    const payload: TermLookupPayload = {
      key: 'sym:d_k',
      sourceKind: 'math',
      symbol: 'd_k',
      zh: '键/查询维度',
      en: 'd_k',
      sourcePage: 3,
      sourceRect: RECT_P3,
    };

    useTabsStore.getState().inspectTerm(tabId, payload);

    const { container } = renderIntoDom(
      <TermInspectorPane
        tabId={tabId}
        glossaryMap={SAMPLE_GLOSSARY}
        onJump={onJump}
      />,
    );

    const header = container.querySelector('[data-term-layer="header"]');
    const headerMath = header?.querySelector('[data-inline-math="true"]');
    expect(headerMath).not.toBeNull();
    expect(headerMath?.querySelector('sub')?.textContent).toBe('k');
    expect(header?.textContent).toContain('键/查询维度');
    expect(header?.textContent).toContain('自然语言处理');

    const dict = container.querySelector('[data-term-layer="dictionary"]');
    expect(dict?.textContent).toContain('点积');
    expect(dict?.querySelector('[data-inline-math="true"]')).not.toBeNull();
  });

  it('switches active term when clicking an earlier pill in the history trail', () => {
    const tabId = createTestTab();
    const onJump = vi.fn();

    const firstTerm: TermLookupPayload = {
      key: 'id:scaled-dot-product-attention',
      sourceKind: 'lexicon',
      termId: 'scaled-dot-product-attention',
      zh: '缩放点积注意力',
      en: 'scaled dot-product attention',
      sourcePage: 4,
    };
    const secondTerm: TermLookupPayload = {
      key: 'sym:d_k',
      sourceKind: 'math',
      symbol: 'd_k',
      zh: '键向量维度',
      en: 'd_k',
      sourcePage: 3,
    };

    useTabsStore.getState().inspectTerm(tabId, firstTerm);
    useTabsStore.getState().inspectTerm(tabId, secondTerm);

    const { container } = renderIntoDom(
      <TermInspectorPane tabId={tabId} onJump={onJump} />,
    );

    // Currently inspecting d_k
    expect(container.querySelector('[data-term-key="sym:d_k"]')).not.toBeNull();

    const historyPill = container.querySelector<HTMLButtonElement>(
      '[data-term-history-key="id:scaled-dot-product-attention"]',
    );
    expect(historyPill).not.toBeNull();

    act(() => {
      historyPill!.click();
    });

    expect(container.querySelector('[data-term-key="id:scaled-dot-product-attention"]')).not.toBeNull();
    expect(useTabsStore.getState().tabs.find((t) => t.id === tabId)?.activeTermLookup?.key).toBe(
      'id:scaled-dot-product-attention',
    );
  });

  it('aggregates & deduplicates full-paper mentions across glossary, backlinks, translation blocks, and cached page lines and jumps on click', () => {
    const tabId = createTestTab();
    const onJump = vi.fn();

    // Attach a mock pdfDoc handle to test getCachedPageLines aggregation
    const fakePdfDoc = { numPages: 6 } as unknown as PDFDocumentProxy;
    useTabsStore.setState((state) => ({
      tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, pdfDoc: fakePdfDoc } : t)),
    }));
    cachePageLines(fakePdfDoc, {
      5: [
        {
          pageNumber: 5,
          text: 'Multi-Head Attention allows jointly attending to subspaces at p.5.',
          rect: RECT_P5,
          baseline: RECT_P5.y + RECT_P5.height,
          column: 'full',
          chars: [],
        },
      ],
    });

    // Translation store block on page 4
    useTranslationStore.getState().setPageBlocks(tabId, 4, [
      {
        id: 'p4-block-1',
        pageNumber: 4,
        text: 'Multi-Head Attention runs h parallel attention layers.',
        translated: '多头注意力并行执行 h 层注意力计算。',
        rect: RECT_P4,
        lineCount: 2,
        isHeading: false,
        isCaption: false,
        segments: [
          {
            kind: 'ruby',
            text: '多头注意力',
            ruby: 'multi-head attention',
            termId: 'multi-head-attention',
          },
          { kind: 'text', text: '并行执行 h 层注意力计算。' },
        ],
      },
    ]);

    const glossaryMentionsByPage: Record<number, GlossaryMention[]> = {
      3: [
        {
          id: 'gm-p3',
          term: 'MHA',
          pageNumber: 3,
          rect: RECT_P3,
          rawText: 'MHA module',
        },
      ],
    };

    // Duplicate backlink at same p.3 rect should deduplicate cleanly
    const backlinksMap = {
      [glossaryPinId('MHA')]: [
        {
          citationId: 'bl-p3-dup',
          pageNumber: 3,
          rect: RECT_P3,
          rawText: 'MHA',
        },
      ],
    };

    useTabsStore.getState().inspectTerm(tabId, {
      key: 'id:multi-head-attention',
      sourceKind: 'lexicon',
      termId: 'multi-head-attention',
      zh: '多头注意力',
      en: 'multi-head attention',
      sourcePage: 4,
      glossaryEntry: SAMPLE_GLOSSARY.MHA,
    });

    const { container } = renderIntoDom(
      <TermInspectorPane
        tabId={tabId}
        glossaryMap={SAMPLE_GLOSSARY}
        glossaryMentionsByPage={glossaryMentionsByPage}
        backlinksMap={backlinksMap}
        onJump={onJump}
      />,
    );

    const mentionsSection = container.querySelector('[data-term-layer="mentions"]');
    expect(mentionsSection?.textContent).toContain('全篇出现（3）');

    const p3Btn = mentionsSection?.querySelector<HTMLButtonElement>('[data-term-mention-page="3"]');
    const p4Btn = mentionsSection?.querySelector<HTMLButtonElement>('[data-term-mention-page="4"]');
    const p5Btn = mentionsSection?.querySelector<HTMLButtonElement>('[data-term-mention-page="5"]');
    expect(p3Btn).not.toBeNull();
    expect(p4Btn).not.toBeNull();
    expect(p5Btn).not.toBeNull();

    act(() => {
      p5Btn!.click();
    });
    expect(onJump).toHaveBeenCalledWith(5, RECT_P5);
  });

  it('triggers on-demand AI contextual explanation, renders pure-React markdown + InlineMath, and shows settings CTA when unconfigured', async () => {
    const tabId = createTestTab();
    const onJump = vi.fn();
    const onOpenSettings = vi.fn();

    vi.spyOn(desktopAdapter, 'getExplanation').mockResolvedValue(null);
    vi.spyOn(desktopAdapter, 'putExplanation').mockResolvedValue();

    useTabsStore.getState().inspectTerm(tabId, {
      key: 'id:scaled-dot-product-attention',
      sourceKind: 'lexicon',
      termId: 'scaled-dot-product-attention',
      zh: '缩放点积注意力',
      en: 'scaled dot-product attention',
      sourcePage: 4,
      sourceBlockText: 'We scale the dot products by 1/sqrt(d_k) before softmax.',
      translatedBlockText: '我们在 softmax 前将点积除以 √d_k 以防止梯度消失。',
    });

    const { container } = renderIntoDom(
      <TermInspectorPane
        tabId={tabId}
        glossaryMap={SAMPLE_GLOSSARY}
        paperHash="hash-attention"
        paperTitle="Attention Is All You Need"
        onJump={onJump}
        onOpenSettings={onOpenSettings}
      />,
    );

    const triggerBtn = container.querySelector<HTMLButtonElement>('[data-term-ai-trigger="true"]');
    expect(triggerBtn).not.toBeNull();

    await act(async () => {
      triggerBtn!.click();
      await Promise.resolve();
    });

    const aiLayer = container.querySelector('[data-term-layer="ai"]');
    expect(aiLayer?.textContent).toContain('本段中的精确作用');
    expect(aiLayer?.textContent).toContain('缩放点积注意力');
    expect(aiLayer?.textContent).toContain('一句话核心直觉');
    // Formula hint inside AI markdown renders via InlineMath
    expect(aiLayer?.querySelector('[data-inline-math="true"]')).not.toBeNull();

    // Switch profile to unconfigured OpenAI-compat -> shows settings button
    act(() => {
      usePreferencesStore.setState({
        translateProfile: {
          ...DEFAULT_TRANSLATE_PROFILE,
          providerKind: 'openai_compat',
          apiBaseUrl: 'https://api.deepseek.com/v1',
          apiKey: '',
          model: 'deepseek-chat',
        },
      });
    });

    const settingsBtn = Array.from(aiLayer?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('翻译设置'),
    );
    expect(settingsBtn).toBeDefined();
    act(() => {
      settingsBtn!.click();
    });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('aborts in-flight streaming AI request when switching to another term', async () => {
    const tabId = createTestTab();
    vi.spyOn(desktopAdapter, 'getExplanation').mockResolvedValue(null);
    vi.spyOn(desktopAdapter, 'cancelRequest').mockResolvedValue();

    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(desktopAdapter, 'postSse').mockImplementation(
      async (_url, _headers, _body, onChunk, opts) => {
        capturedSignal = opts?.signal;
        onChunk('### 正在流式生成\n- 第一条要点');
        return new Promise<void>((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            const err = new Error('Request aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
    );

    usePreferencesStore.setState({
      translateProfile: {
        ...DEFAULT_TRANSLATE_PROFILE,
        providerKind: 'openai_compat',
        apiBaseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-test-secret',
        model: 'deepseek-chat',
        targetLang: 'zh-CN',
      },
    });

    useTabsStore.getState().inspectTerm(tabId, {
      key: 'id:scaled-dot-product-attention',
      sourceKind: 'lexicon',
      termId: 'scaled-dot-product-attention',
      zh: '缩放点积注意力',
      en: 'scaled dot-product attention',
      sourcePage: 4,
    });

    const { container } = renderIntoDom(
      <TermInspectorPane tabId={tabId} onJump={vi.fn()} />,
    );

    const triggerBtn = container.querySelector<HTMLButtonElement>('[data-term-ai-trigger="true"]');
    expect(triggerBtn).not.toBeNull();

    await act(async () => {
      triggerBtn!.click();
      await Promise.resolve();
    });

    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);
    expect(container.textContent).toContain('第一条要点');

    // Switch term while streaming -> aborts in-flight signal and clears prior AI output
    await act(async () => {
      useTabsStore.getState().inspectTerm(tabId, {
        key: 'sym:d_k',
        sourceKind: 'math',
        symbol: 'd_k',
        zh: '键/查询维度',
        en: 'd_k',
        sourcePage: 3,
      });
      await Promise.resolve();
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(container.querySelector('[data-term-key="sym:d_k"]')).not.toBeNull();
    expect(container.textContent).not.toContain('第一条要点');
  });
});

describe('PinDock unified right sidebar tabs & collapse rail', () => {
  it('switches between Term Inspector and Pinboard via accessible tablist and collapsed rail toggles', () => {
    const tabId = createTestTab();
    useLayoutStore.setState({ dockCollapsed: false, rightSidebarTab: 'terms' });

    const { container } = renderIntoDom(
      <PinDock
        tabId={tabId}
        currentPage={1}
        citations={[]}
        assetsMap={{}}
        items={[]}
        glossaryMap={SAMPLE_GLOSSARY}
        onPinAsset={vi.fn()}
        onUnpin={vi.fn()}
        onToggleCollapse={vi.fn()}
        onMove={vi.fn()}
        onJump={vi.fn()}
        onExpandCrop={vi.fn()}
        onResetCrop={vi.fn()}
        onClear={vi.fn()}
      />,
    );

    const tablist = container.querySelector('[role="tablist"]');
    expect(tablist).not.toBeNull();

    const termsTab = container.querySelector<HTMLButtonElement>('#right-dock-tab-terms');
    const pinsTab = container.querySelector<HTMLButtonElement>('#right-dock-tab-pins');
    expect(termsTab?.getAttribute('aria-selected')).toBe('true');
    expect(pinsTab?.getAttribute('aria-selected')).toBe('false');
    expect(container.querySelector('[data-term-inspector="true"]')).not.toBeNull();

    // Switch to Pins tab
    act(() => {
      pinsTab!.click();
    });
    expect(useLayoutStore.getState().rightSidebarTab).toBe('pins');
    expect(container.querySelector('[data-term-inspector="true"]')).toBeNull();
    expect(container.textContent).toContain('暂无钉选');

    // Collapse dock -> shows compact rail with quick toggles for both terms and pins
    act(() => {
      useLayoutStore.getState().setDockCollapsed(true);
    });
    expect(container.querySelector('[data-right-dock-collapsed="true"]')).not.toBeNull();
    const railTermsBtn = container.querySelector<HTMLButtonElement>('[data-dock-rail-tab="terms"]');
    const railPinsBtn = container.querySelector<HTMLButtonElement>('[data-dock-rail-tab="pins"]');
    expect(railTermsBtn).not.toBeNull();
    expect(railPinsBtn).not.toBeNull();

    // Clicking rail terms toggle expands dock directly to Term Inspector
    act(() => {
      railTermsBtn!.click();
    });
    expect(useLayoutStore.getState().dockCollapsed).toBe(false);
    expect(useLayoutStore.getState().rightSidebarTab).toBe('terms');
    expect(container.querySelector('[data-term-inspector="true"]')).not.toBeNull();
  });
});

describe('explanationContext & aiExplainer term prompt support', () => {
  it('builds contextual term prompts and realistic deterministic_eval Chinese explanations', async () => {
    vi.spyOn(desktopAdapter, 'getExplanation').mockResolvedValue(null);
    vi.spyOn(desktopAdapter, 'putExplanation').mockResolvedValue();

    const termRequest = {
      kind: 'term' as const,
      title: '缩放点积注意力 (scaled dot-product attention)',
      assetKey: 'scaled-dot-product-attention',
      text: 'We compute the dot products of the query with all keys, divide each by sqrt(d_k).',
      termZh: '缩放点积注意力',
      termEn: 'scaled dot-product attention',
      sourceBlockText:
        'We compute the dot products of the query with all keys, divide each by sqrt(d_k), and apply a softmax function.',
      translatedBlockText:
        '我们计算查询与所有键的点积，各自除以 √d_k，再施加 softmax 函数得到值向量的权重。',
      pageNumber: 4,
      paperHash: 'hash-attention',
      paperTitle: 'Attention Is All You Need',
      glossaryTerms: [SAMPLE_GLOSSARY.SDPA, SAMPLE_GLOSSARY.MHA],
    };

    const msgs = buildExplainMessages(termRequest, 'zh-CN');
    expect(msgs.system).toContain('点击段落');
    expect(msgs.user).toContain('缩放点积注意力');
    expect(msgs.user).toContain('本段中的精确作用');
    expect(msgs.contextText).toContain('Clicked paragraph (original source, p. 4)');
    expect(msgs.contextText).toContain('Clicked paragraph (translated, p. 4)');

    const deterministicMd = buildDeterministicOfflineExplanation(termRequest, 'zh-CN');
    expect(deterministicMd).toContain('缩放点积注意力');
    expect(deterministicMd).toContain('本段中的精确作用');
    expect(deterministicMd).toContain('√d_k');
    expect(deterministicMd).toContain('一句话核心直觉');

    const streamed = await streamExplainTarget(termRequest, {
      profile: {
        ...DEFAULT_TRANSLATE_PROFILE,
        providerKind: 'deterministic_eval',
        targetLang: 'zh-CN',
      },
      onChunk: () => {},
    });
    expect(streamed.cached).toBe(false);
    expect(streamed.markdown).toBe(deterministicMd);
  });

  it('renders localized EN summaryEn for synthesized offline glossary fallbacks in EN locale', () => {
    const tabId = createTestTab();
    const wsjGlossary: Record<string, GlossaryEntry> = {
      WSJ: {
        term: 'WSJ',
        expansion: 'Wall Street Journal',
        contextSentence: 'We trained on the Wall Street Journal (WSJ) portion of the Penn Treebank.',
        definedPage: 9,
        definedRect: RECT_P5,
        kind: 'acronym',
      },
    };
    useTabsStore.getState().inspectTerm(tabId, {
      key: 'WSJ',
      zh: 'WSJ',
      en: 'Wall Street Journal',
      sourceKind: 'glossary',
      sourcePage: 9,
    });

    setLocale('en');
    const { container } = renderIntoDom(
      <TermInspectorPane
        tabId={tabId}
        glossaryMap={wsjGlossary}
        glossaryMentionsByPage={{}}
        backlinksMap={{}}
        paperHash="hash-attention"
        paperTitle="Attention Is All You Need"
        onJump={vi.fn()}
      />,
    );

    const dictLayer = container.querySelector('[data-term-layer="dictionary"]');
    expect(dictLayer).not.toBeNull();
    expect(dictLayer!.textContent).toContain(
      'Abbreviation/term defined on page 9: WSJ stands for Wall Street Journal.',
    );
    expect(dictLayer!.textContent).not.toContain('论文第 9 页');

    act(() => {
      setLocale('zh-CN');
    });
    expect(dictLayer!.textContent).toContain('论文第 9 页定义的缩写/术语：WSJ 表示 Wall Street Journal。');
  });

  it('renders EN TermInspectorPane with zero leaked Han characters for built-in lexicon matches (SNR, SGD, ERCOT, MHA, d_k)', () => {
    const HAN_RE = /\p{Script=Han}/u;
    const tabId = createTestTab();
    setLocale('en');

    const mixedGlossary: Record<string, GlossaryEntry> = {
      SNR: {
        term: 'SNR',
        expansion: 'signal-to-noise ratio',
        contextSentence: 'The combined network signal-to-noise ratio (SNR) of GW150914 is 24.',
        definedPage: 3,
        definedRect: RECT_P3,
        kind: 'acronym',
      },
      SGD: {
        term: 'SGD',
        expansion: 'stochastic gradient descent',
        contextSentence: 'We optimize the network using stochastic gradient descent (SGD) with momentum.',
        definedPage: 1,
        definedRect: RECT_P4,
        kind: 'acronym',
      },
      ERCOT: {
        term: 'ERCOT',
        expansion: 'Electric Reliability Council of Texas',
        contextSentence: 'We study wholesale prices in the Electric Reliability Council of Texas (ERCOT).',
        definedPage: 1,
        definedRect: RECT_P5,
        kind: 'acronym',
      },
      MHA: SAMPLE_GLOSSARY.MHA,
      d_k: SAMPLE_GLOSSARY.d_k,
    };

    const { container } = renderIntoDom(
      <TermInspectorPane
        tabId={tabId}
        glossaryMap={mixedGlossary}
        glossaryMentionsByPage={{}}
        backlinksMap={{}}
        paperHash="hash-benchmark"
        paperTitle="Benchmark Paper"
        onJump={vi.fn()}
      />,
    );

    // 1. Click SNR quick chip (simulating LIGO p.3 SNR matching built-in lexicon)
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-glossary-quick-chip="SNR"]')!.click();
    });
    expect(container.querySelector('[data-term-layer="header"] h2')?.textContent).toBe('SNR');
    expect(container.textContent).not.toContain('信噪比');
    expect(HAN_RE.test(container.textContent ?? '')).toBe(false);

    // 2. Inspect ResNet SGD (even with Chinese zh field populated on TermLookupPayload)
    act(() => {
      useTabsStore.getState().inspectTerm(tabId, {
        key: 'gloss:SGD',
        sourceKind: 'glossary',
        termId: 'sgd',
        zh: '随机梯度下降',
        en: 'stochastic gradient descent',
        symbol: 'SGD',
        glossaryEntry: mixedGlossary.SGD,
        sourcePage: 1,
        sourceBlockText: mixedGlossary.SGD.contextSentence,
      });
    });
    expect(container.querySelector('[data-term-layer="header"] h2')?.textContent).toBe('SGD');
    expect(container.querySelector('[data-term-layer="history"]')?.textContent).toContain('SNR');
    expect(container.querySelector('[data-term-layer="history"]')?.textContent).toContain('SGD');
    expect(container.textContent).not.toContain('随机梯度下降');
    expect(HAN_RE.test(container.textContent ?? '')).toBe(false);

    // 3. Inspect EnergyEcon ERCOT
    act(() => {
      useTabsStore.getState().inspectTerm(tabId, {
        key: 'gloss:ERCOT',
        sourceKind: 'glossary',
        termId: 'sym:ERCOT',
        zh: '得克萨斯电力可靠性委员会',
        en: 'Electric Reliability Council of Texas',
        symbol: 'ERCOT',
        glossaryEntry: mixedGlossary.ERCOT,
        sourcePage: 1,
        sourceBlockText: mixedGlossary.ERCOT.contextSentence,
      });
    });
    expect(container.querySelector('[data-term-layer="header"] h2')?.textContent).toBe('ERCOT');
    expect(HAN_RE.test(container.textContent ?? '')).toBe(false);

    // 4. Built-in lexicon term WITHOUT curated summaryEn/intuitionEn + matchedGlossary (MHA)
    //    -> synthesizes EN offline summary from glossary & omits Chinese-only intuitionZh
    act(() => {
      useTabsStore.getState().inspectTerm(tabId, {
        key: 'gloss:MHA',
        sourceKind: 'glossary',
        termId: 'multi-head-attention',
        zh: '多头注意力',
        en: 'Multi-Head Attention',
        symbol: 'MHA',
        glossaryEntry: mixedGlossary.MHA,
        sourcePage: 4,
      });
    });
    expect(container.querySelector('[data-term-layer="header"] h2')?.textContent).toBe('MHA');
    const mhaDict = container.querySelector('[data-term-layer="dictionary"]')?.textContent ?? '';
    expect(mhaDict).toContain('Abbreviation/term defined on page 4: MHA stands for Multi-Head Attention.');
    expect(mhaDict).not.toContain('Core intuition');
    expect(HAN_RE.test(container.textContent ?? '')).toBe(false);

    // 5. Built-in lexicon term WITHOUT summaryEn/intuitionEn AND WITHOUT matchedGlossary
    act(() => {
      useTabsStore.getState().inspectTerm(tabId, {
        key: 'id:layer-normalization',
        sourceKind: 'lexicon',
        termId: 'layer-normalization',
        zh: '层归一化',
        en: 'layer normalization',
        sourcePage: 3,
      });
    });
    expect(container.querySelector('[data-term-layer="header"] h2')?.textContent).toBe(
      'layer normalization',
    );
    expect(HAN_RE.test(container.textContent ?? '')).toBe(false);

    // 6. Math symbol d_k in EN mode -> renders InlineMath heading with EN expansion, zero Han
    act(() => {
      useTabsStore.getState().inspectTerm(tabId, {
        key: 'sym:d_k',
        sourceKind: 'math',
        termId: 'sym:d_k',
        symbol: 'd_k',
        zh: '键/查询维度',
        en: 'd_k',
        sourcePage: 3,
      });
    });
    expect(container.querySelector('[data-term-layer="header"]')?.textContent).toContain(
      'dimension of keys and queries',
    );
    expect(HAN_RE.test(container.textContent ?? '')).toBe(false);

    // 7. Switching back to zh-CN restores Chinese heading & intuition cleanly
    act(() => {
      setLocale('zh-CN');
    });
    expect(container.querySelector('[data-term-layer="header"]')?.textContent).toContain('键/查询维度');
    expect(container.querySelector('[data-term-layer="dictionary"]')?.textContent).toContain('核心直觉');
  });
});
