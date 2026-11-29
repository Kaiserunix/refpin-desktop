// @vitest-environment jsdom
import { act, createRef, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PaperTabSession, TermLookupPayload } from '../../../domain/desktop';
import type { TranslatedBlock } from '../../../engine/pdfParagraphs';
import type { DesktopTranslationController } from '../../../services/useDesktopTranslation';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import type { PageLayoutZones, PaperAsset } from '../../../types/paper';
import {
  clearReaderCropCache,
  getCachedReaderCrop,
  interleavePageContent,
  rectOverlapRatio,
} from '../ReaderAssetCard';
import {
  differsFromSourceText,
  ReflowReaderView,
  type ReflowReaderHandle,
  type ReflowReaderViewProps,
} from '../ReflowReaderView';

vi.mock('../../../engine/assetExtractor', () => ({
  recropPageRegion: vi.fn(async () => 'data:image/png;base64,MOCK_LAZY_CROP'),
}));

import { recropPageRegion } from '../../../engine/assetExtractor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MountedView {
  container: HTMLDivElement;
  rerender: (el: ReactElement) => void;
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
    rerender: (nextEl: ReactElement) => {
      act(() => {
        root?.render(nextEl);
      });
    },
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

function makeBlock(overrides: Partial<TranslatedBlock> & { id: string }): TranslatedBlock {
  return {
    pageNumber: 1,
    text: 'Sample source paragraph text for testing.',
    translated: '用于测试的示例译文段落内容。',
    rect: { x: 0.1, y: 0.2, width: 0.8, height: 0.08 },
    lineCount: 2,
    isHeading: false,
    isCaption: false,
    ...overrides,
  };
}

function makeAsset(overrides: Partial<PaperAsset> & { key: string }): PaperAsset {
  return {
    kind: 'figure',
    label: 'Figure 1',
    caption: 'Figure 1: The Transformer model architecture.',
    pageNumber: 1,
    cropRect: { x: 0.15, y: 0.3, width: 0.7, height: 0.25 },
    imageUrl: 'data:image/png;base64,PRE_EXTRACTED_FIG1',
    ...overrides,
  };
}

function makeTab(overrides: Partial<PaperTabSession> = {}): PaperTabSession {
  return {
    id: 'tab-test-1',
    fileName: 'attention.pdf',
    filePath: null,
    sampleId: 'attention',
    paperHash: 'hash-attention',
    pdfDoc: null,
    numPages: 2,
    currentPage: 1,
    scale: 1,
    scrollTop: 0,
    isOpening: false,
    isParsing: false,
    parseProgress: 100,
    error: null,
    isImageOnly: false,
    outline: [],
    assetsMap: {},
    referencesMap: {},
    citationsByPage: {},
    glossaryMap: {
      MHA: {
        term: 'MHA',
        expansion: 'Multi-Head Attention',
        contextSentence: 'We use Multi-Head Attention (MHA) in each layer.',
        definedPage: 1,
        definedRect: { x: 0.1, y: 0.2, width: 0.4, height: 0.05 },
        kind: 'acronym',
      },
    },
    glossaryMentionsByPage: {},
    backlinksMap: {},
    refRange: null,
    docIsTwoCol: false,
    zonesByPage: {},
    pinnedItems: [],
    highlights: [],
    jumpHistory: [],
    historyCursor: -1,
    historyVisible: false,
    activeTermLookup: null,
    termHistory: [],
    ...overrides,
  };
}

function makeTranslation(
  blocksByPage: Record<number, TranslatedBlock[]>,
  overrides: Partial<DesktopTranslationController> = {},
): DesktopTranslationController {
  return {
    blocksByPage,
    donePages: Object.keys(blocksByPage).length,
    running: false,
    error: null,
    retryBlock: vi.fn(async () => {}),
    clearCacheAndRetranslate: vi.fn(async () => {}),
    resume: vi.fn(),
    stop: vi.fn(),
    ...overrides,
  };
}

function makeProps(overrides: Partial<ReflowReaderViewProps> = {}): ReflowReaderViewProps {
  return {
    tab: makeTab(),
    translation: makeTranslation({}),
    rubyTermMode: 'smart',
    onPageChange: vi.fn(),
    onLocateInPdf: vi.fn(),
    onPinAsset: vi.fn(),
    onExplainAsset: vi.fn(),
    onOpenSettings: vi.fn(),
    onMentionHover: vi.fn(),
    onMentionLeave: vi.fn(),
    onMentionClick: vi.fn(),
    onTermClick: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useLayoutStore.getState().setReaderSourceMode('translated');
  useOverlayStore.getState().setLightboxItem(null);
  usePreferencesStore.getState().setTheme('light');
  usePreferencesStore.getState().setKeepFigureColor(true);
});

afterEach(() => {
  while (activeViews.length > 0) {
    activeViews.pop()?.unmount();
  }
});

describe('interleavePageContent pure helper', () => {
  it('merges single-column blocks, assetsMap entries, and non-overlapping zones while deduplicating captions', () => {
    const blocks: TranslatedBlock[] = [
      makeBlock({
        id: 'p1-b1',
        text: '1 Introduction',
        translated: '1 引言',
        isHeading: true,
        rect: { x: 0.1, y: 0.08, width: 0.4, height: 0.03 },
      }),
      makeBlock({
        id: 'p1-b2',
        text: 'Introductory paragraph before figure.',
        translated: '图表之前的引言段落。',
        rect: { x: 0.1, y: 0.14, width: 0.8, height: 0.1 },
      }),
      makeBlock({
        id: 'p1-cap1',
        text: 'Figure 1: The Transformer model architecture.',
        translated: '图 1：Transformer 模型架构。',
        isCaption: true,
        rect: { x: 0.12, y: 0.56, width: 0.76, height: 0.04 },
      }),
      makeBlock({
        id: 'p1-b3',
        text: 'Paragraph after figure and before display equation.',
        translated: '图表之后、独立公式之前的正文段落。',
        rect: { x: 0.1, y: 0.63, width: 0.8, height: 0.08 },
      }),
      makeBlock({
        id: 'p1-b4',
        text: 'Closing paragraph after equation.',
        translated: '公式之后的总结段落。',
        rect: { x: 0.1, y: 0.82, width: 0.8, height: 0.08 },
      }),
    ];

    const assetsMap: Record<string, PaperAsset> = {
      'fig-1': makeAsset({
        key: 'fig-1',
        kind: 'figure',
        label: 'Figure 1',
        pageNumber: 1,
        cropRect: { x: 0.15, y: 0.28, width: 0.7, height: 0.26 },
      }),
      'sec-1': makeAsset({
        key: 'sec-1',
        kind: 'section',
        label: '1 Introduction',
        pageNumber: 1,
        cropRect: { x: 0.1, y: 0.08, width: 0.4, height: 0.03 },
      }),
    };

    const pageZones: PageLayoutZones = {
      pageNumber: 1,
      isTwoCol: false,
      figureRects: [],
      zones: [
        // Heavily overlaps fig-1 (> 0.30) -> must be skipped
        {
          kind: 'figure',
          rect: { x: 0.16, y: 0.29, width: 0.68, height: 0.24 },
        },
        // Non-overlapping equation zone (overlap === 0 <= 0.30) -> must be included!
        {
          kind: 'equation',
          rect: { x: 0.2, y: 0.73, width: 0.6, height: 0.06 },
        },
        // Non-visual zones -> must be ignored
        {
          kind: 'header_footer',
          rect: { x: 0.1, y: 0.01, width: 0.8, height: 0.02 },
        },
        {
          kind: 'caption',
          rect: { x: 0.12, y: 0.56, width: 0.76, height: 0.04 },
        },
      ],
    };

    const flow = interleavePageContent({
      pageNumber: 1,
      blocks,
      assetsMap,
      pageZones,
      docIsTwoCol: false,
    });

    // Caption p1-cap1 was deduplicated into fig-1, sec-1 skipped, overlapping zone skipped, eq zone included
    expect(flow.map((item) => item.id)).toEqual([
      'p1-b1',
      'p1-b2',
      'asset:fig-1',
      'p1-b3',
      'asset:zone-p1-equation-1',
      'p1-b4',
    ]);

    const figItem = flow.find((item) => item.id === 'asset:fig-1');
    expect(figItem?.kind).toBe('asset');
    if (figItem?.kind === 'asset') {
      expect(figItem.captionBlock?.id).toBe('p1-cap1');
      expect(figItem.captionBlock?.translated).toBe('图 1：Transformer 模型架构。');
    }
  });

  it('respects the exact 0.30 overlap threshold between assetsMap and zonesByPage', () => {
    const base = { x: 0.1, y: 0.2, width: 0.4, height: 0.2 };
    // Exact 30% horizontal overlap (0.12 / 0.40 = 0.30)
    const exact30 = { x: 0.38, y: 0.2, width: 0.4, height: 0.2 };
    // 35% overlap (0.14 / 0.40 = 0.35)
    const over30 = { x: 0.36, y: 0.2, width: 0.4, height: 0.2 };

    expect(rectOverlapRatio(base, exact30)).toBeCloseTo(0.3, 6);
    expect(rectOverlapRatio(base, over30)).toBeCloseTo(0.35, 6);

    const flow = interleavePageContent({
      pageNumber: 1,
      blocks: [],
      assetsMap: {
        'fig-1': makeAsset({ key: 'fig-1', cropRect: base }),
      },
      pageZones: {
        pageNumber: 1,
        isTwoCol: false,
        figureRects: [],
        zones: [
          { kind: 'chart', rect: exact30 },
          { kind: 'table', rect: over30 },
        ],
      },
    });

    // exact30 (<= 0.30) is included; over30 (> 0.30) is excluded
    expect(flow).toHaveLength(2);
    expect(flow.map((i) => i.id)).toEqual(['asset:fig-1', 'asset:zone-p1-chart-1']);
  });

  it('orders two-column academic pages cleanly: top-spanning -> left col -> right col -> bottom-spanning', () => {
    const blocks: TranslatedBlock[] = [
      makeBlock({
        id: 'top-title',
        text: 'Deep Residual Learning for Image Recognition',
        translated: '用于图像识别的深度残差学习',
        isHeading: true,
        column: 'full',
        rect: { x: 0.12, y: 0.06, width: 0.76, height: 0.05 },
      }),
      makeBlock({
        id: 'left-1',
        text: 'Left column first paragraph.',
        translated: '左栏第一段。',
        column: 'left',
        rect: { x: 0.06, y: 0.2, width: 0.41, height: 0.12 },
      }),
      makeBlock({
        id: 'left-2',
        text: 'Left column second paragraph below figure.',
        translated: '左栏图下第二段。',
        column: 'left',
        rect: { x: 0.06, y: 0.56, width: 0.41, height: 0.1 },
      }),
      makeBlock({
        id: 'right-1',
        text: 'Right column first paragraph.',
        translated: '右栏第一段。',
        column: 'right',
        rect: { x: 0.53, y: 0.2, width: 0.41, height: 0.15 },
      }),
      makeBlock({
        id: 'right-2',
        text: 'Right column second paragraph.',
        translated: '右栏第二段。',
        column: 'right',
        rect: { x: 0.53, y: 0.45, width: 0.41, height: 0.15 },
      }),
      makeBlock({
        id: 'tab-1-cap',
        text: 'Table 1: Bottom spanning comparison results.',
        translated: '表 1：底部跨栏对比结果。',
        isCaption: true,
        column: 'full',
        rect: { x: 0.08, y: 0.72, width: 0.84, height: 0.03 },
      }),
    ];

    const assetsMap: Record<string, PaperAsset> = {
      'fig-2': makeAsset({
        key: 'fig-2',
        kind: 'figure',
        label: 'Figure 2',
        pageNumber: 1,
        cropRect: { x: 0.07, y: 0.35, width: 0.39, height: 0.18 },
      }),
      'tab-1': makeAsset({
        key: 'tab-1',
        kind: 'table',
        label: 'Table 1',
        caption: 'Table 1: Bottom spanning comparison results.',
        pageNumber: 1,
        cropRect: { x: 0.08, y: 0.76, width: 0.84, height: 0.16 },
      }),
    };

    const flow = interleavePageContent({
      pageNumber: 1,
      blocks,
      assetsMap,
      pageZones: { pageNumber: 1, isTwoCol: true, zones: [], figureRects: [] },
      docIsTwoCol: true,
    });

    expect(flow.map((item) => item.id)).toEqual([
      'top-title',
      'left-1',
      'asset:fig-2',
      'left-2',
      'right-1',
      'right-2',
      'asset:tab-1',
    ]);
  });

  it('upgrades truncated multi-panel assetsMap figures to fuller pageZones union BEFORE step 2 and merges adjacent top banners', () => {
    // Simulates energy-econ-dc p.3 (assetsMap only cropped bottom panels c/d/e, while pageZones.figureRects
    // covers all 5 panels a-e) and topological-pk p.4 (separate captionless top banner zone right above fig-1).
    const blocks: TranslatedBlock[] = [
      makeBlock({
        id: 'p3-top-prose',
        pageNumber: 3,
        text: 'Results overview paragraph.',
        translated: '结果概述段落。',
        rect: { x: 0.08, y: 0.06, width: 0.84, height: 0.08 },
      }),
      makeBlock({
        id: 'p3-cap',
        pageNumber: 3,
        text: 'Fig. 1 | Multi-panel capacity outlook.',
        translated: '图 1｜多面板装机容量展望。',
        isCaption: true,
        rect: { x: 0.08, y: 0.62, width: 0.84, height: 0.04 },
      }),
    ];

    const truncatedFig = makeAsset({
      key: 'fig-1',
      kind: 'figure',
      label: 'Figure 1',
      pageNumber: 3,
      cropRect: { x: 0.08, y: 0.36, width: 0.84, height: 0.24 },
      imageUrl: 'data:image/png;base64,TRUNCATED_BOTTOM_ONLY',
    });

    const fullPanelsRect = { x: 0.07, y: 0.22, width: 0.86, height: 0.38 };
    const topBannerRect = { x: 0.08, y: 0.175, width: 0.84, height: 0.032 };

    const flow = interleavePageContent({
      pageNumber: 3,
      blocks,
      assetsMap: { 'fig-1': truncatedFig },
      pageZones: {
        pageNumber: 3,
        isTwoCol: false,
        figureRects: [fullPanelsRect],
        zones: [
          { kind: 'figure', rect: topBannerRect },
          { kind: 'figure', rect: fullPanelsRect, sourceKey: 'fig-1' },
        ],
      },
    });

    // Only ONE unified Figure 1 card — no duplicate orphan banner card!
    const assets = flow.filter((item) => item.kind === 'asset');
    expect(assets).toHaveLength(1);
    const figItem = assets[0];
    expect(figItem.id).toBe('asset:fig-1');
    if (figItem.kind === 'asset') {
      // Expanded upward to include both panels a/b (0.22) AND the adjacent top banner (0.175),
      // clamped below p3-top-prose (bottom = 0.14)
      expect(figItem.rect.y).toBeLessThanOrEqual(0.175);
      expect(figItem.rect.y).toBeGreaterThanOrEqual(0.14);
      expect(figItem.rect.y + figItem.rect.height).toBeGreaterThanOrEqual(0.6);
      // Stale truncated imageUrl cleared so ReaderAssetCard triggers a fresh recrop
      expect(figItem.asset.imageUrl).toBeUndefined();
      expect(figItem.captionBlock?.id).toBe('p3-cap');
    }
  });
});

describe('ReflowReaderView component', () => {
  it('supports global translated vs bilingual toggle and per-paragraph original expand/collapse', () => {
    const blocksPage1: TranslatedBlock[] = [
      makeBlock({
        id: 'b-title',
        text: 'Attention Is All You Need',
        translated: '注意力即你所需',
        isHeading: true,
        rect: { x: 0.15, y: 0.08, width: 0.7, height: 0.05 },
        segments: [
          { kind: 'ruby', text: '注意力', ruby: 'attention', termId: 'attention' },
          { kind: 'text', text: '即你所需' },
        ],
      }),
      makeBlock({
        id: 'b-p1',
        text: 'The dominant sequence transduction models are based on complex recurrent networks.',
        translated: '主流序列转导模型基于复杂的循环神经网络。',
        rect: { x: 0.1, y: 0.22, width: 0.8, height: 0.1 },
      }),
      makeBlock({
        id: 'b-p2',
        text: 'We propose a new simple network architecture, the Transformer.',
        translated: '我们提出了一种新的简洁网络架构 Transformer。',
        rect: { x: 0.1, y: 0.36, width: 0.8, height: 0.1 },
      }),
    ];

    const props = makeProps({
      tab: makeTab({ numPages: 1 }),
      translation: makeTranslation({ 1: blocksPage1 }),
    });

    const { container } = renderIntoDom(<ReflowReaderView {...props} />);

    // Page 1 title is rendered as <h1> with ZERO <rt> elements inside headings
    const h1 = container.querySelector('h1');
    expect(h1?.textContent).toContain('注意力即你所需');
    expect(container.querySelectorAll('h1 rt, h2 rt, h3 rt')).toHaveLength(0);

    // Default 'translated' mode: no original English paragraphs shown initially
    expect(container.querySelectorAll('[data-reader-original-text]')).toHaveLength(0);

    // Per-paragraph expand/collapse in 'translated' mode
    const toggleP1 = container.querySelector<HTMLButtonElement>(
      '[data-reader-toggle-original="b-p1"]',
    );
    expect(toggleP1).not.toBeNull();
    expect(toggleP1?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      toggleP1?.click();
    });

    expect(toggleP1?.getAttribute('aria-expanded')).toBe('true');
    const origP1 = container.querySelector('[data-reader-original-text="b-p1"]');
    expect(origP1?.textContent).toContain('dominant sequence transduction models');
    expect(container.querySelector('[data-reader-original-text="b-p2"]')).toBeNull();

    // Collapse back
    act(() => {
      toggleP1?.click();
    });
    expect(container.querySelector('[data-reader-original-text="b-p1"]')).toBeNull();

    // Global switch to 'bilingual' mode shows original text for every translated block
    const bilingualBtn = container.querySelector<HTMLButtonElement>(
      '[data-reader-source-btn="bilingual"]',
    );
    expect(bilingualBtn).not.toBeNull();

    act(() => {
      bilingualBtn?.click();
    });

    expect(useLayoutStore.getState().readerSourceMode).toBe('bilingual');
    expect(container.querySelector('[data-reader-original-text="b-p1"]')).not.toBeNull();
    expect(container.querySelector('[data-reader-original-text="b-p2"]')).not.toBeNull();

    // Switch back to 'translated' mode
    const translatedBtn = container.querySelector<HTMLButtonElement>(
      '[data-reader-source-btn="translated"]',
    );
    act(() => {
      translatedBtn?.click();
    });
    expect(useLayoutStore.getState().readerSourceMode).toBe('translated');
    expect(container.querySelectorAll('[data-reader-original-text]')).toHaveLength(0);
  });

  it('fires onTermClick when clicking ruby, glossary, or math segments, and routes citations to onMentionClick', () => {
    const onTermClick = vi.fn();
    const onMentionClick = vi.fn();

    const richBlock = makeBlock({
      id: 'b-rich',
      pageNumber: 3,
      text: 'Each token uses MHA scaled by d_k as in [14].',
      translated: '每个词元使用按 d_k 缩放的 MHA [14]。',
      rect: { x: 0.1, y: 0.25, width: 0.8, height: 0.1 },
      segments: [
        { kind: 'text', text: '每个' },
        { kind: 'ruby', text: '词元', ruby: 'token', termId: 'token' },
        { kind: 'text', text: '使用按 ' },
        { kind: 'math', text: 'd_k' },
        { kind: 'text', text: ' 缩放的 ' },
        {
          kind: 'glossary',
          term: 'MHA',
          label: '多头注意力',
          ruby: 'MHA',
        },
        { kind: 'text', text: ' ' },
        {
          kind: 'citation',
          label: '[14]',
          citation: {
            id: 'cite-14',
            kind: 'reference',
            rawText: '[14]',
            targetKeys: ['ref-14'],
            pageNumber: 3,
            rect: { x: 0.4, y: 0.25, width: 0.05, height: 0.02 },
            lineY: 0.26,
          },
        },
        { kind: 'text', text: '。' },
      ],
    });

    const props = makeProps({
      tab: makeTab({ numPages: 3, currentPage: 3 }),
      translation: makeTranslation({ 3: [richBlock] }),
      onTermClick,
      onMentionClick,
    });

    const { container } = renderIntoDom(<ReflowReaderView {...props} />);

    // 1. Click ruby term
    const rubyEl = container.querySelector<HTMLElement>('[data-segment-kind="ruby"]');
    expect(rubyEl).not.toBeNull();
    act(() => {
      rubyEl?.click();
    });
    expect(onTermClick).toHaveBeenCalledTimes(1);
    const rubyPayload = onTermClick.mock.calls[0][0] as TermLookupPayload;
    expect(rubyPayload.zh).toBe('词元');
    expect(rubyPayload.en).toBe('token');
    expect(rubyPayload.sourcePage).toBe(3);
    expect(rubyPayload.sourceBlockId).toBe('b-rich');

    // 2. Click math segment
    const mathEl = container.querySelector<HTMLElement>('[data-segment-kind="math"]');
    expect(mathEl).not.toBeNull();
    act(() => {
      mathEl?.click();
    });
    expect(onTermClick).toHaveBeenCalledTimes(2);
    const mathPayload = onTermClick.mock.calls[1][0] as TermLookupPayload;
    expect(mathPayload.sourceKind).toBe('math');
    expect(mathPayload.symbol).toBe('d_k');
    expect(mathPayload.key).toBe('sym:d_k');

    // 3. Click glossary segment
    const glossaryEl = container.querySelector<HTMLElement>('[data-segment-kind="glossary"]');
    expect(glossaryEl).not.toBeNull();
    act(() => {
      glossaryEl?.click();
    });
    expect(onTermClick).toHaveBeenCalledTimes(3);
    const glossPayload = onTermClick.mock.calls[2][0] as TermLookupPayload;
    expect(glossPayload.sourceKind).toBe('glossary');
    expect(glossPayload.key).toBe('gloss:MHA');

    // 4. Click citation chip -> fires onMentionClick, NOT onTermClick
    const citationEl = container.querySelector<HTMLElement>('[data-segment-kind="citation"]');
    expect(citationEl).not.toBeNull();
    act(() => {
      citationEl?.click();
    });
    expect(onMentionClick).toHaveBeenCalledTimes(1);
    expect(onTermClick).toHaveBeenCalledTimes(3);
  });

  it('renders data-reader-page markers, exposes scrollToPage handle, and invokes onLocateInPdf', () => {
    const onPageChange = vi.fn();
    const onLocateInPdf = vi.fn();
    const readerRef = createRef<ReflowReaderHandle>();

    const props = makeProps({
      tab: makeTab({ numPages: 3, currentPage: 1 }),
      translation: makeTranslation({
        1: [makeBlock({ id: 'p1-b1', pageNumber: 1 })],
        2: [
          makeBlock({
            id: 'p2-b1',
            pageNumber: 2,
            rect: { x: 0.1, y: 0.15, width: 0.8, height: 0.08 },
          }),
          makeBlock({
            id: 'p2-b2',
            pageNumber: 2,
            rect: { x: 0.1, y: 0.65, width: 0.8, height: 0.08 },
          }),
        ],
        3: [makeBlock({ id: 'p3-b1', pageNumber: 3 })],
      }),
      onPageChange,
      onLocateInPdf,
    });

    const { container } = renderIntoDom(<ReflowReaderView ref={readerRef} {...props} />);

    // All pages have data-reader-page markers
    expect(container.querySelector('[data-reader-page="1"]')).not.toBeNull();
    expect(container.querySelector('[data-reader-page="2"]')).not.toBeNull();
    expect(container.querySelector('[data-reader-page="3"]')).not.toBeNull();

    // Mock scrollIntoView on target block to verify imperative navigation
    const targetBlock = container.querySelector<HTMLElement>('[data-reader-block-id="p2-b2"]');
    expect(targetBlock).not.toBeNull();
    const scrollIntoViewSpy = vi.fn();
    if (targetBlock) {
      targetBlock.scrollIntoView = scrollIntoViewSpy;
    }

    act(() => {
      readerRef.current?.scrollToPage(2, { x: 0.1, y: 0.64, width: 0.8, height: 0.06 });
    });

    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
    expect(onPageChange).toHaveBeenCalledWith(2);
    expect(
      container.querySelector('[data-reader-current-page]')?.getAttribute('data-reader-current-page'),
    ).toBe('2');

    // Toolbar Locate PDF button calls onLocateInPdf with current visible page (2)
    const toolbarLocateBtn = container.querySelector<HTMLButtonElement>(
      '[data-reader-locate-pdf="toolbar"]',
    );
    expect(toolbarLocateBtn).not.toBeNull();
    act(() => {
      toolbarLocateBtn?.click();
    });
    expect(onLocateInPdf).toHaveBeenCalledWith(2);

    // Page-section divider Locate PDF button calls onLocateInPdf with that section's page (3)
    const page3LocateBtn = container.querySelector<HTMLButtonElement>(
      '[data-reader-page-locate="3"]',
    );
    expect(page3LocateBtn).not.toBeNull();
    act(() => {
      page3LocateBtn?.click();
    });
    expect(onLocateInPdf).toHaveBeenCalledWith(3);
  });

  it('renders inline figure cards and display equation plaques, wires Pin/Explain/Locate/Lightbox, and isolates lazy crop cache per pdfDoc', async () => {
    const onPinAsset = vi.fn();
    const onExplainAsset = vi.fn();
    const onLocateInPdf = vi.fn();
    const mockDocA = { numPages: 1 } as unknown as PDFDocumentProxy;
    const mockDocB = { numPages: 1 } as unknown as PDFDocumentProxy;
    clearReaderCropCache(mockDocA);
    clearReaderCropCache(mockDocB);

    const figAsset = makeAsset({
      key: 'fig-1',
      label: 'Figure 1',
      pageNumber: 1,
      cropRect: { x: 0.15, y: 0.25, width: 0.7, height: 0.22 },
      imageUrl: 'data:image/png;base64,FIG1_IMG',
    });

    const eqZoneRect = { x: 0.2, y: 0.62, width: 0.6, height: 0.06 };
    const tab = makeTab({
      pdfDoc: mockDocA,
      numPages: 1,
      currentPage: 1,
      assetsMap: { 'fig-1': figAsset },
      zonesByPage: {
        1: {
          pageNumber: 1,
          isTwoCol: false,
          figureRects: [],
          zones: [{ kind: 'equation', rect: eqZoneRect }],
        },
      },
    });

    const props = makeProps({
      tab,
      translation: makeTranslation({
        1: [
          makeBlock({
            id: 'p1-cap',
            text: 'Figure 1: Architecture overview.',
            translated: '图 1：架构总览。',
            isCaption: true,
            rect: { x: 0.15, y: 0.49, width: 0.7, height: 0.04 },
          }),
        ],
      }),
      onPinAsset,
      onExplainAsset,
      onLocateInPdf,
    });

    const { container } = renderIntoDom(<ReflowReaderView {...props} />);

    // Wait for lazy equation crop microtask
    await act(async () => {
      await Promise.resolve();
    });

    // Caption deduplicated inside <figcaption> and NOT rendered as a standalone paragraph block
    expect(container.querySelector('[data-reader-block-id="p1-cap"]')).toBeNull();
    const figCard = container.querySelector<HTMLElement>('[data-reader-asset-key="fig-1"]');
    expect(figCard).not.toBeNull();
    expect(figCard?.querySelector('figcaption')?.textContent).toContain('图 1：架构总览。');

    // Clicking figure image opens Lightbox via overlayStore and forwards asset.kind
    const imgBtn = figCard?.querySelector<HTMLButtonElement>('img')?.closest('button');
    expect(imgBtn).not.toBeNull();
    act(() => {
      imgBtn?.click();
    });
    expect(useOverlayStore.getState().lightboxItem).toMatchObject({
      imageUrl: 'data:image/png;base64,FIG1_IMG',
      title: 'Figure 1',
      pageNumber: 1,
      kind: 'figure',
    });

    // Clicking Pin, AI Explain, and Locate on the figure card fires callbacks
    const cardButtons = Array.from(figCard!.querySelectorAll<HTMLButtonElement>('button'));
    const pinBtn = cardButtons.find((b) => b.title.includes('Figure 1') && b.textContent?.match(/Pin|钉住/));
    const explainBtn = cardButtons.find((b) => b.textContent?.match(/Explain|解释/));
    const locateBtn = cardButtons.find((b) => b.textContent?.match(/Locate|定位/));
    expect(pinBtn).toBeDefined();
    expect(explainBtn).toBeDefined();
    expect(locateBtn).toBeDefined();

    act(() => {
      pinBtn?.click();
      explainBtn?.click();
      locateBtn?.click();
    });
    expect(onPinAsset).toHaveBeenCalledWith(expect.objectContaining({ key: 'fig-1' }));
    expect(onExplainAsset).toHaveBeenCalledWith(expect.objectContaining({ key: 'fig-1' }));
    expect(onLocateInPdf).toHaveBeenCalledWith(1, figAsset.cropRect);

    // Display equation plaque lazily cropped via recropPageRegion and cached strictly on mockDocA (never mockDocB!)
    const eqCard = container.querySelector<HTMLElement>('[data-reader-asset-kind="equation"]');
    expect(eqCard).not.toBeNull();
    expect(recropPageRegion).toHaveBeenCalledTimes(1);
    expect(getCachedReaderCrop(mockDocA, 1, eqZoneRect)).toBe('data:image/png;base64,MOCK_LAZY_CROP');
    expect(getCachedReaderCrop(mockDocB, 1, eqZoneRect)).toBeUndefined();
  });

  it('throttles scroll-driven onPageChange via requestAnimationFrame and triggers translatePage via IntersectionObserver', () => {
    const onPageChange = vi.fn();
    const translatePage = vi.fn();

    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    const origIO = globalThis.IntersectionObserver;

    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    window.cancelAnimationFrame = vi.fn();

    let capturedIOCb: IntersectionObserverCallback | null = null;
    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds = [];
      constructor(cb: IntersectionObserverCallback) {
        capturedIOCb = cb;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      takeRecords = vi.fn(() => []);
    }
    globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;

    try {
      const controller = {
        ...makeTranslation({
          1: [makeBlock({ id: 'p1-b1', pageNumber: 1 })],
          2: [makeBlock({ id: 'p2-b1', pageNumber: 2 })],
        }),
        translatePage,
      } as DesktopTranslationController & { translatePage: (p: number) => void };

      const props = makeProps({
        tab: makeTab({ numPages: 5, currentPage: 1 }),
        translation: controller,
        onPageChange,
      });

      const { container } = renderIntoDom(<ReflowReaderView {...props} />);
      const scrollRoot = container.querySelector<HTMLDivElement>('[data-reader-root]')!;
      const p1 = container.querySelector<HTMLElement>('[data-reader-page="1"]')!;
      const p2 = container.querySelector<HTMLElement>('[data-reader-page="2"]')!;
      const p3 = container.querySelector<HTMLElement>('[data-reader-page="3"]')!;
      const p4 = container.querySelector<HTMLElement>('[data-reader-page="4"]')!;
      const p5 = container.querySelector<HTMLElement>('[data-reader-page="5"]')!;

      // Simulate viewport scrolled so page 2 is at top anchor
      scrollRoot.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
      p1.getBoundingClientRect = () => new DOMRect(0, -600, 700, 500);
      p2.getBoundingClientRect = () => new DOMRect(0, 40, 700, 500);
      p3.getBoundingClientRect = () => new DOMRect(0, 620, 700, 500);
      p4.getBoundingClientRect = () => new DOMRect(0, 1200, 700, 500);
      p5.getBoundingClientRect = () => new DOMRect(0, 1800, 700, 500);

      // Fire multiple rapid scroll events -> only ONE rAF queued!
      act(() => {
        scrollRoot.dispatchEvent(new Event('scroll'));
        scrollRoot.dispatchEvent(new Event('scroll'));
        scrollRoot.dispatchEvent(new Event('scroll'));
      });
      expect(rafCallbacks).toHaveLength(1);
      expect(onPageChange).not.toHaveBeenCalled();

      act(() => {
        rafCallbacks.shift()?.(16);
      });
      expect(onPageChange).toHaveBeenCalledTimes(1);
      expect(onPageChange).toHaveBeenCalledWith(2);

      // Simulate IntersectionObserver observing page 4 -> calls translatePage for un-translated pages
      expect(capturedIOCb).not.toBeNull();
      act(() => {
        capturedIOCb!(
          [{ isIntersecting: true, target: p4 } as unknown as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      expect(translatePage).toHaveBeenCalledWith(4);
      expect(translatePage).toHaveBeenCalledWith(5);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
      globalThis.IntersectionObserver = origIO;
    }
  });

  it('applies soft-matte figure attenuation strictly to figures/charts in Dark & Sepia while inverting tables/algorithms/equations with .pdf-image on bg-paper-bg', () => {
    usePreferencesStore.getState().setTheme('dark');
    usePreferencesStore.getState().setKeepFigureColor(true);

    const figAsset = makeAsset({
      key: 'fig-dark',
      kind: 'figure',
      label: 'Figure 2',
      pageNumber: 1,
      imageUrl: 'data:image/png;base64,DARK_FIG',
    });
    const tabAsset = makeAsset({
      key: 'tab-dark',
      kind: 'table',
      label: 'Table 1',
      pageNumber: 1,
      cropRect: { x: 0.1, y: 0.42, width: 0.8, height: 0.16 },
      imageUrl: 'data:image/png;base64,DARK_TAB',
    });
    const eqAsset = makeAsset({
      key: 'eq-1',
      kind: 'equation',
      label: 'Eq. (1)',
      pageNumber: 1,
      cropRect: { x: 0.2, y: 0.65, width: 0.6, height: 0.06 },
      imageUrl: 'data:image/png;base64,EQ1_IMG',
    });

    const props = makeProps({
      tab: makeTab({
        numPages: 1,
        assetsMap: { 'fig-dark': figAsset, 'tab-dark': tabAsset, 'eq-1': eqAsset },
      }),
      translation: makeTranslation({ 1: [] }),
    });

    const { container } = renderIntoDom(<ReflowReaderView {...props} />);
    const figBtn = container.querySelector<HTMLButtonElement>(
      '[data-reader-asset-key="fig-dark"] button[data-figure-matte]',
    );
    const figImg = container.querySelector<HTMLImageElement>(
      '[data-reader-asset-key="fig-dark"] img',
    );
    const tabBtn = container.querySelector<HTMLButtonElement>(
      '[data-reader-asset-key="tab-dark"] button[data-figure-matte]',
    );
    const tabImg = container.querySelector<HTMLImageElement>(
      '[data-reader-asset-key="tab-dark"] img',
    );
    const eqImg = container.querySelector<HTMLImageElement>('[data-reader-asset-key="eq-1"] img');

    // Figures keep warm dark matte (#e8e3da) and attenuation filter without .pdf-image
    expect(figBtn?.getAttribute('data-figure-matte')).toBe('true');
    expect(figBtn?.className).toContain('bg-[#e8e3da]');
    expect(figImg?.style.filter).toContain('brightness(0.92)');
    expect(figImg?.className).not.toContain('pdf-image');

    // Tables invert cleanly via .pdf-image on bg-paper-bg (never glaring #f6f5f2 light matte)
    expect(tabBtn?.getAttribute('data-figure-matte')).toBe('false');
    expect(tabBtn?.className).toContain('bg-paper-bg');
    expect(tabBtn?.className).not.toContain('bg-[#f6f5f2]');
    expect(tabImg?.className).toContain('pdf-image');
    expect(tabImg?.style.filter).toBe('');

    expect(eqImg?.className).toContain('pdf-image');
  });

  it('suppresses its redundant sticky header and top page badge when embedded inside a PaperWorkspace pane that already renders TopBar', () => {
    const props = makeProps({
      tab: makeTab({ numPages: 15, currentPage: 4 }),
      translation: makeTranslation({
        4: [makeBlock({ id: 'p4-b1', pageNumber: 4 })],
        5: [makeBlock({ id: 'p5-b1', pageNumber: 5 })],
      }),
    });

    const { container } = renderIntoDom(
      <section data-paper-pane="true">
        <header data-paper-whisper-header="true" />
        <ReflowReaderView {...props} />
      </section>,
    );

    expect(container.querySelector('[data-reader-standalone-header="true"]')).toBeNull();
    expect(container.querySelector('[data-reader-block-id="p4-b1"]')).not.toBeNull();

    // Top visible page band omits redundant "第 4 页 / 15" right beneath TopBar's "4 / 15"
    const topDivider = container.querySelector('[data-reader-page-divider="4"]')!;
    expect(topDivider).not.toBeNull();
    expect(topDivider.textContent).not.toContain('/ 15');
    expect(topDivider.textContent).not.toContain('第 4 页');
    expect(topDivider.querySelector('[data-reader-page-locate="4"]')).not.toBeNull();

    // Inter-page dividers stay quiet ("p.5") without repeating "/ 15"
    const page5Divider = container.querySelector('[data-reader-page-divider="5"]')!;
    expect(page5Divider.textContent).toContain('p.5');
    expect(page5Divider.textContent).not.toContain('/ 15');
  });

  it('normalizes CJK Compatibility Ideographs with NFKC in differsFromSourceText so Bilingual mode never duplicates Chinese paragraphs, and passes asset.kind to Lightbox for tables', () => {
    // PDF CJK Compatibility Ideographs: 力(U+F98A), 句(U+F906), 了(U+F9BA), 年(U+F98E), 更(U+F901)
    expect(
      differsFromSourceText(
        '近年来，神经机器翻译显著提升了长句的表达能力并带来更高精度。',
        '近年来，神经机器翻译显著提升了长句的表达能力并带来更高精度。',
      ),
    ).toBe(false);
    expect(
      differsFromSourceText('Attention Is All You Need', '注意力即你所需'),
    ).toBe(true);

    useLayoutStore.getState().setReaderSourceMode('bilingual');
    const zhCompatBlock = makeBlock({
      id: 'zh-compat-1',
      pageNumber: 1,
      text: '近年来，神经机器翻译显著提升了长句的表达能力并带来更好效果。',
      translated: '近年来，神经机器翻译显著提升了长句的表达能力并带来更好效果。',
      rect: { x: 0.1, y: 0.15, width: 0.8, height: 0.08 },
    });
    const enTranslatedBlock = makeBlock({
      id: 'en-trans-1',
      pageNumber: 1,
      text: 'The Transformer relies entirely on self-attention.',
      translated: 'Transformer 完全依赖自注意力机制。',
      rect: { x: 0.1, y: 0.3, width: 0.8, height: 0.08 },
    });
    const renamedTable = makeAsset({
      key: 'tab-1',
      kind: 'table',
      label: 'Figure comparison',
      caption: 'Table 1: Renamed table comparison.',
      pageNumber: 1,
      cropRect: { x: 0.1, y: 0.5, width: 0.8, height: 0.2 },
      imageUrl: 'data:image/png;base64,TAB1_IMG',
    });

    const props = makeProps({
      tab: makeTab({
        numPages: 1,
        assetsMap: { 'tab-1': renamedTable },
      }),
      translation: makeTranslation({ 1: [zhCompatBlock, enTranslatedBlock] }),
    });

    const { container } = renderIntoDom(<ReflowReaderView {...props} />);
    // NFKC-identical Chinese block must NOT duplicate original text in Bilingual mode
    expect(container.querySelector('[data-reader-original-text="zh-compat-1"]')).toBeNull();
    // Genuine EN -> ZH block DOES show original English text in Bilingual mode
    expect(container.querySelector('[data-reader-original-text="en-trans-1"]')?.textContent).toContain(
      'Transformer relies entirely',
    );

    // Clicking a Table card (even if titled "Figure comparison") passes kind: 'table' to Lightbox
    const tableCard = container.querySelector<HTMLElement>('[data-reader-asset-key="tab-1"]')!;
    const tableImgBtn = tableCard.querySelector<HTMLButtonElement>('img')?.closest('button');
    expect(tableImgBtn).not.toBeNull();
    act(() => {
      tableImgBtn?.click();
    });
    expect(useOverlayStore.getState().lightboxItem).toMatchObject({
      imageUrl: 'data:image/png;base64,TAB1_IMG',
      title: 'Figure comparison',
      pageNumber: 1,
      kind: 'table',
    });
  });
});
