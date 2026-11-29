// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TermLookupPayload } from '../../../domain/desktop';
import type { TranslatedBlock } from '../../../engine/pdfParagraphs';
import { resolveTermDisplayStyle } from '../../../services/termDefinitions';
import { annotateRubySegments } from '../../../services/termRuby';
import type { GlossaryEntry, RichSegment } from '../../../types/paper';
import { OverlayBlockView } from '../OverlayBlockView';
import { OverlayRichText } from '../OverlayRichText';
import { computePageTypographyScale, PdfPageSheet } from '../PdfPageSheet';
import type { PDFDocumentProxy } from 'pdfjs-dist';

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

afterEach(() => {
  vi.restoreAllMocks();
  while (activeViews.length > 0) {
    activeViews.pop()?.unmount();
  }
});

describe('OverlayTypography: Choice 1.1, InlineMath, Headings, and Page-Uniform Scale', () => {
  it('(a) Choice 1.1 renders <ruby><rt> for short single-word 词元/token and .overlay-term-underline (no <rt>) for 缩放点积注意力/scaled dot-product attention', () => {
    const sourceText =
      'Each input token is projected and processed by scaled dot-product attention.';
    const zhText = '每个输入词元经投影后由缩放点积注意力处理。';
    const segments = annotateRubySegments([{ kind: 'text', text: zhText }], {
      mode: 'smart',
      sourceText,
    });

    // Verify termRuby keeps seg.kind === 'ruby' & seg.ruby intact while assigning Choice 1.1 displayStyle
    const rubySegs = segments.filter(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> => s.kind === 'ruby',
    );
    expect(rubySegs.map((s) => [s.text, s.ruby, s.displayStyle])).toEqual([
      ['词元', 'token', 'ruby'],
      ['缩放点积注意力', 'scaled dot-product attention', 'underline'],
    ]);
    for (const seg of rubySegs) {
      expect(seg.displayStyle).toBe(
        resolveTermDisplayStyle({
          baseZh: seg.text,
          enRuby: seg.ruby,
          mode: 'smart',
          isHeading: false,
        }),
      );
    }

    const view = renderIntoDom(
      <OverlayRichText text={zhText} segments={segments} rubyTermMode="smart" />,
    );

    const rubyBtn = view.container.querySelector<HTMLElement>(
      '[role="button"].overlay-ruby-btn[data-term-id="token"]',
    );
    expect(rubyBtn).not.toBeNull();
    expect(rubyBtn?.tagName).toBe('SPAN');
    expect(rubyBtn?.getAttribute('data-segment-kind')).toBe('ruby');
    expect(rubyBtn?.getAttribute('data-term-style')).toBe('ruby');
    const rubyEl = rubyBtn?.querySelector('ruby.overlay-ruby-term');
    const rtEl = rubyBtn?.querySelector('rt.overlay-ruby-rt');
    expect(rubyEl).not.toBeNull();
    expect(rtEl?.textContent).toBe('token');

    const underlineBtn = view.container.querySelector<HTMLElement>(
      '[role="button"].overlay-term-underline[data-term-id="scaled-dot-product-attention"]',
    );
    expect(underlineBtn).not.toBeNull();
    expect(underlineBtn?.tagName).toBe('SPAN');
    expect(underlineBtn?.getAttribute('data-segment-kind')).toBe('ruby');
    expect(underlineBtn?.getAttribute('data-term-style')).toBe('underline');
    expect(underlineBtn?.getAttribute('title')).toBe('缩放点积注意力 · scaled dot-product attention');
    expect(underlineBtn?.textContent).toBe('缩放点积注意力');
    expect(underlineBtn?.querySelector('rt')).toBeNull();
    expect(underlineBtn?.querySelector('ruby')).toBeNull();

    // Verify 'underline' mode keeps seg.kind === 'ruby' & seg.ruby (M7) while rendering zero <rt>
    const underlineSegs = annotateRubySegments([{ kind: 'text', text: zhText }], {
      mode: 'underline',
      sourceText,
    });
    expect(underlineSegs.filter((s) => s.kind === 'ruby' && s.ruby)).toHaveLength(2);
    const underlineView = renderIntoDom(
      <OverlayRichText text={zhText} segments={underlineSegs} rubyTermMode="underline" />,
    );
    expect(underlineView.container.querySelectorAll('rt')).toHaveLength(0);
    expect(underlineView.container.querySelectorAll('[role="button"].overlay-term-underline')).toHaveLength(2);
  });

  it('(b) headings NEVER render <rt> even in smart or all rubyTermMode', () => {
    const headingText = '3.2 词元与缩放点积注意力';
    const segments = annotateRubySegments([{ kind: 'text', text: headingText }], {
      mode: 'smart',
      isHeading: true,
    });

    const headingBlock: TranslatedBlock = {
      id: 'p3-h1',
      pageNumber: 3,
      text: '3.2 Tokens and Scaled Dot-Product Attention',
      translated: headingText,
      segments,
      rect: { x: 0.12, y: 0.14, width: 0.72, height: 0.025 },
      lineCount: 1,
      isHeading: true,
      isCaption: false,
    };

    const pageScale = computePageTypographyScale([headingBlock], 820, 1060);

    for (const mode of ['smart', 'all', 'underline'] as const) {
      const view = renderIntoDom(
        <OverlayBlockView
          block={headingBlock}
          pageWidth={820}
          pageHeight={1060}
          citations={[]}
          pageTypoScale={pageScale}
          rubyTermMode={mode}
        />,
      );

      const root = view.container.querySelector<HTMLElement>('[data-overlay-block-id="p3-h1"]');
      expect(root?.getAttribute('data-overlay-kind')).toBe('heading');
      expect(view.container.querySelectorAll('rt')).toHaveLength(0);
      expect(view.container.querySelectorAll('ruby')).toHaveLength(0);
      expect(view.container.querySelectorAll('[role="button"].overlay-term-underline').length).toBeGreaterThan(0);
    }
  });

  it('(c) clicking curated ruby term, underlined term, and InlineMath d_k invokes onTermClick with full TermLookupPayload', () => {
    const onTermClick = vi.fn<(payload: TermLookupPayload, anchor: HTMLElement) => void>();
    const onMentionClick = vi.fn();

    const mhaEntry: GlossaryEntry = {
      term: 'MHA',
      expansion: 'Multi-Head Attention',
      contextSentence: 'We use Multi-Head Attention (MHA).',
      definedPage: 4,
      definedRect: { x: 0.1, y: 0.2, width: 0.2, height: 0.02 },
      kind: 'acronym',
    };

    const segments: RichSegment[] = [
      { kind: 'text', text: '输入' },
      { kind: 'ruby', text: '词元', ruby: 'token', termId: 'token', displayStyle: 'ruby' },
      { kind: 'text', text: '经过' },
      {
        kind: 'ruby',
        text: '缩放点积注意力',
        ruby: 'scaled dot-product attention',
        termId: 'scaled-dot-product-attention',
        displayStyle: 'underline',
      },
      { kind: 'text', text: '与' },
      { kind: 'glossary', term: 'MHA', label: '多头注意力', ruby: 'MHA', entry: mhaEntry },
      { kind: 'text', text: '，缩放因子为 ' },
      { kind: 'math', text: 'd_k' },
      { kind: 'text', text: '。' },
    ];

    const blockRect = { x: 0.12, y: 0.3, width: 0.76, height: 0.08 };
    const blockContext = {
      pageNumber: 3,
      blockId: 'p3-b2',
      rect: blockRect,
      sourceText: 'Input tokens pass through scaled dot-product attention with factor d_k.',
      translatedText: '输入词元经过缩放点积注意力与多头注意力，缩放因子为 d_k。',
    };

    const view = renderIntoDom(
      <OverlayRichText
        text={blockContext.translatedText}
        segments={segments}
        rubyTermMode="smart"
        blockContext={blockContext}
        onTermClick={onTermClick}
        onMentionClick={onMentionClick}
      />,
    );

    // 1. Click curated ruby term (词元 / token)
    const tokenBtn = view.container.querySelector<HTMLElement>(
      '[role="button"].overlay-ruby-btn[data-term-id="token"]',
    );
    expect(tokenBtn).not.toBeNull();
    act(() => {
      tokenBtn!.click();
    });

    expect(onTermClick).toHaveBeenCalledTimes(1);
    expect(onTermClick.mock.calls[0][0]).toMatchObject({
      key: 'id:token',
      sourceKind: 'lexicon',
      termId: 'token',
      zh: '词元',
      en: 'token',
      sourcePage: 3,
      sourceRect: blockRect,
      sourceBlockId: 'p3-b2',
      sourceBlockText: blockContext.sourceText,
      translatedBlockText: blockContext.translatedText,
    });
    expect(onTermClick.mock.calls[0][1]).toBe(tokenBtn);

    // 2. Click underlined term (缩放点积注意力 / scaled dot-product attention)
    const sdpaBtn = view.container.querySelector<HTMLElement>(
      '[role="button"].overlay-term-underline[data-term-id="scaled-dot-product-attention"]',
    );
    expect(sdpaBtn).not.toBeNull();
    act(() => {
      sdpaBtn!.click();
    });

    expect(onTermClick).toHaveBeenCalledTimes(2);
    expect(onTermClick.mock.calls[1][0]).toMatchObject({
      key: 'id:scaled-dot-product-attention',
      sourceKind: 'lexicon',
      termId: 'scaled-dot-product-attention',
      zh: '缩放点积注意力',
      en: 'scaled dot-product attention',
      sourcePage: 3,
      sourceRect: blockRect,
      sourceBlockId: 'p3-b2',
      sourceBlockText: blockContext.sourceText,
      translatedBlockText: blockContext.translatedText,
    });
    expect(onTermClick.mock.calls[1][1]).toBe(sdpaBtn);

    // 3. Click InlineMath symbol `d_k` (renders <sub>k</sub> inside interactive button)
    const mathBtn = view.container.querySelector<HTMLButtonElement>(
      'button.overlay-math-interactive[data-math-symbol="d_k"]',
    );
    expect(mathBtn).not.toBeNull();
    expect(mathBtn?.querySelector('sub')?.textContent).toBe('k');
    act(() => {
      mathBtn!.click();
    });

    expect(onTermClick).toHaveBeenCalledTimes(3);
    expect(onTermClick.mock.calls[2][0]).toMatchObject({
      key: 'sym:d_k',
      sourceKind: 'math',
      termId: 'sym:d_k',
      symbol: 'd_k',
      en: 'd_k',
      sourcePage: 3,
      sourceRect: blockRect,
      sourceBlockId: 'p3-b2',
      sourceBlockText: blockContext.sourceText,
      translatedBlockText: blockContext.translatedText,
    });
    expect(onTermClick.mock.calls[2][0].zh.length).toBeGreaterThan(0);
    expect(onTermClick.mock.calls[2][1]).toBe(mathBtn);

    // 4. Active text selection suppresses term click so drag-selecting across terms works smoothly
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '词元',
    } as Selection);
    act(() => {
      tokenBtn!.click();
      sdpaBtn!.click();
      mathBtn!.click();
    });
    expect(onTermClick).toHaveBeenCalledTimes(3);

    // 5. Fallback to onMentionClick for glossary segments when onTermClick is not provided
    vi.restoreAllMocks();
    const fallbackView = renderIntoDom(
      <OverlayRichText
        text={blockContext.translatedText}
        segments={segments}
        rubyTermMode="smart"
        onMentionClick={onMentionClick}
      />,
    );
    const glossBtn = fallbackView.container.querySelector<HTMLElement>(
      '[role="button"][data-segment-kind="glossary"]',
    );
    expect(glossBtn).not.toBeNull();
    act(() => {
      glossBtn!.click();
    });
    expect(onMentionClick).toHaveBeenCalledTimes(1);
  });

  it('(d) computePageTypographyScale produces uniform bodyFs/bodyLh across body paragraphs and respects role hierarchy', () => {
    const pageWidth = 820;
    const pageHeight = 1060;

    // Three body paragraphs with slightly varying raw origLinePx (14.5px, 15.2px, 16.0px)
    // plus a heading, a caption, and a bottom footnote.
    const bodyA: TranslatedBlock = {
      id: 'p3-body-a',
      pageNumber: 3,
      text: 'In practice, we compute the attention function on a set of queries simultaneously.',
      translated: '在实践中，我们同时在一组查询上计算缩放点积注意力函数，将其打包为矩阵输入。',
      segments: annotateRubySegments(
        [{ kind: 'text', text: '在实践中，我们同时在一组查询上计算缩放点积注意力函数，将其打包为矩阵输入。' }],
        { mode: 'smart' },
      ),
      rect: { x: 0.12, y: 0.2, width: 0.76, height: (4 * 14.5) / pageHeight },
      lineCount: 4,
      isHeading: false,
      isCaption: false,
    };

    const bodyB: TranslatedBlock = {
      id: 'p3-body-b',
      pageNumber: 3,
      text: 'The two most commonly used attention functions are additive attention and dot-product attention.',
      translated: '最常用的两种函数是加性注意力与点积注意力，二者在理论复杂度上高度相近。',
      segments: annotateRubySegments(
        [{ kind: 'text', text: '最常用的两种函数是加性注意力与点积注意力，二者在理论复杂度上高度相近。' }],
        { mode: 'smart' },
      ),
      rect: { x: 0.12, y: 0.34, width: 0.76, height: (5 * 15.2) / pageHeight },
      lineCount: 5,
      isHeading: false,
      isCaption: false,
    };

    const bodyC: TranslatedBlock = {
      id: 'p3-body-c',
      pageNumber: 3,
      text: 'While for small values of d_k the two mechanisms perform similarly, dot-product scales faster.',
      translated: '当维度较小时，两种机制表现接近，但矩阵乘法在现代硬件上具备更高的吞吐效率。',
      rect: { x: 0.12, y: 0.48, width: 0.76, height: (3 * 16.0) / pageHeight },
      lineCount: 3,
      isHeading: false,
      isCaption: false,
    };

    const heading: TranslatedBlock = {
      id: 'p3-heading',
      pageNumber: 3,
      text: '3.2.1 Scaled Dot-Product Attention',
      translated: '3.2.1 缩放点积注意力',
      rect: { x: 0.12, y: 0.12, width: 0.5, height: 22 / pageHeight },
      lineCount: 1,
      isHeading: true,
      isCaption: false,
    };

    const caption: TranslatedBlock = {
      id: 'p3-caption',
      pageNumber: 3,
      text: 'Figure 2: (left) Scaled Dot-Product Attention.',
      translated: '图 2：（左）缩放点积注意力结构示意图。',
      rect: { x: 0.14, y: 0.68, width: 0.72, height: 26 / pageHeight },
      lineCount: 2,
      isHeading: false,
      isCaption: true,
    };

    const footnote: TranslatedBlock = {
      id: 'p3-footnote',
      pageNumber: 3,
      text: '⁴ To illustrate why the dot products get large, assume independent components.',
      translated: '⁴ 为说明点积为何随维度增大而变大，假设各分量相互独立。',
      rect: { x: 0.12, y: 0.86, width: 0.76, height: 24 / pageHeight },
      lineCount: 2,
      isHeading: false,
      isCaption: false,
    };

    const scale = computePageTypographyScale(
      [heading, bodyA, bodyB, bodyC, caption, footnote],
      pageWidth,
      pageHeight,
    );

    // Median of body line heights (14.5, 15.2, 16.0) is 15.2 -> bodyFs = round2(15.2 * 0.74) = 11.25
    expect(scale.medianBodyLinePx).toBe(15.2);
    expect(scale.bodyFs).toBe(11.25);
    expect(scale.bodyLh).toBe(1.38);
    expect(scale.headingFs).toBe(13.05);
    expect(scale.headingLh).toBe(1.28);
    expect(scale.captionFs).toBe(9.9);
    expect(scale.captionLh).toBe(1.32);
    expect(scale.footnoteFs).toBe(9.45);
    expect(scale.footnoteLh).toBe(1.28);

    const view = renderIntoDom(
      <div>
        {[heading, bodyA, bodyB, bodyC, caption, footnote].map((block) => (
          <OverlayBlockView
            key={block.id}
            block={block}
            pageWidth={pageWidth}
            pageHeight={pageHeight}
            citations={[]}
            pageTypoScale={scale}
            rubyTermMode="smart"
          />
        ))}
      </div>,
    );

    const bodyEls = ['p3-body-a', 'p3-body-b', 'p3-body-c'].map(
      (id) => view.container.querySelector<HTMLElement>(`[data-overlay-block-id="${id}"]`)!,
    );

    // Every non-overflowing body paragraph locks to the EXACT SAME bodyFs and bodyLh (0 variance)
    for (const el of bodyEls) {
      expect(el).not.toBeNull();
      expect(el.getAttribute('data-overlay-kind')).toBe('body');
      expect(el.getAttribute('data-body-fs')).toBe(String(scale.bodyFs));
      expect(el.style.fontSize).toBe(`${scale.bodyFs}px`);
      expect(el.style.lineHeight).toBe(String(scale.bodyLh));
    }
    // bodyA has compact ruby 查询/query (<rt>) so it gets top clearance; underline-only bodyB & plain bodyC do not
    expect(parseFloat(bodyEls[0].style.paddingTop)).toBeGreaterThan(0);
    expect(bodyEls[1].style.paddingTop).toBe('');
    expect(bodyEls[2].style.paddingTop).toBe('');

    const headingEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p3-heading"]',
    )!;
    expect(headingEl.getAttribute('data-overlay-kind')).toBe('heading');
    expect(headingEl.style.fontSize).toBe(`${scale.headingFs}px`);
    expect(headingEl.style.lineHeight).toBe(String(scale.headingLh));

    const captionEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p3-caption"]',
    )!;
    expect(captionEl.getAttribute('data-overlay-kind')).toBe('caption');
    expect(captionEl.style.fontSize).toBe(`${scale.captionFs}px`);
    expect(captionEl.style.lineHeight).toBe(String(scale.captionLh));

    const footnoteEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p3-footnote"]',
    )!;
    expect(footnoteEl.getAttribute('data-overlay-kind')).toBe('footnote');
    expect(footnoteEl.style.fontSize).toBe(`${scale.footnoteFs}px`);
    expect(footnoteEl.style.lineHeight).toBe(String(scale.footnoteLh));
  });

  it('(e) compact ruby blocks reserve top clearance while underline-only blocks avoid padding inflation and lock to identical bodyFs/bodyLh', () => {
    const pageWidth = 820;
    const pageHeight = 1060;
    const rubyBody: TranslatedBlock = {
      id: 'p3-ruby-body',
      pageNumber: 3,
      text: 'Each token is projected into a continuous vector.',
      translated: '每个词元都被投影为连续向量表示。',
      segments: annotateRubySegments([{ kind: 'text', text: '每个词元都被投影为连续向量表示。' }], {
        mode: 'smart',
        sourceText: 'Each token is projected into a continuous vector.',
      }),
      rect: { x: 0.12, y: 0.2, width: 0.76, height: (4 * 15) / pageHeight },
      lineCount: 4,
      isHeading: false,
      isCaption: false,
    };

    const underlineBody: TranslatedBlock = {
      id: 'p3-underline-body',
      pageNumber: 3,
      text: 'Scaled dot-product attention operates in parallel across heads.',
      translated: '缩放点积注意力在多个头之间并行执行计算。',
      segments: annotateRubySegments([{ kind: 'text', text: '缩放点积注意力在多个头之间并行执行计算。' }], {
        mode: 'smart',
        sourceText: 'Scaled dot-product attention operates in parallel across heads.',
      }),
      rect: { x: 0.12, y: 0.32, width: 0.76, height: (4 * 15) / pageHeight },
      lineCount: 4,
      isHeading: false,
      isCaption: false,
    };

    const scale = computePageTypographyScale([rubyBody, underlineBody], pageWidth, pageHeight);

    const view = renderIntoDom(
      <div>
        <OverlayBlockView
          block={rubyBody}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
          pageTypoScale={scale}
          rubyTermMode="smart"
        />
        <OverlayBlockView
          block={underlineBody}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
          pageTypoScale={scale}
          rubyTermMode="smart"
        />
      </div>,
    );

    const rubyEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p3-ruby-body"]',
    )!;
    const underlineEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p3-underline-body"]',
    )!;

    // Identical canonical bodyFs & bodyLh across both paragraphs
    expect(rubyEl.style.fontSize).toBe(`${scale.bodyFs}px`);
    expect(underlineEl.style.fontSize).toBe(`${scale.bodyFs}px`);
    expect(rubyEl.style.lineHeight).toBe(String(scale.bodyLh));
    expect(underlineEl.style.lineHeight).toBe(String(scale.bodyLh));

    // Only the block with actual <rt> reserves ruby top clearance
    expect(parseFloat(rubyEl.style.paddingTop)).toBeGreaterThan(0);
    expect(underlineEl.style.paddingTop).toBe('');
    expect(rubyEl.querySelectorAll('rt.overlay-ruby-rt')).toHaveLength(1);
    expect(underlineEl.querySelectorAll('rt.overlay-ruby-rt')).toHaveLength(0);
  });

  it('(f) left-aligns short math-heavy bridge clauses (data-align-left="true") while keeping standard body paragraphs justified', () => {
    const pageWidth = 820;
    const pageHeight = 1060;

    const mathBridge: TranslatedBlock = {
      id: 'p5-bridge',
      pageNumber: 5,
      text: 'and W^O ∈ ℝ^{h d_v×d_{model}}.',
      translated: '及 W^O ∈ ℝ^{h d_v×d_{model}}。',
      segments: [
        { kind: 'text', text: '及 ' },
        { kind: 'math', text: 'W^O ∈ ℝ^{h d_v×d_{model}}' },
        { kind: 'text', text: '。' },
      ],
      rect: { x: 0.14, y: 0.45, width: 0.72, height: 0.025 },
      lineCount: 1,
      isHeading: false,
      isCaption: false,
    };

    const standardBody: TranslatedBlock = {
      id: 'p5-prose',
      pageNumber: 5,
      text: 'Multi-head attention allows the model to jointly attend to information from different representation subspaces at different positions.',
      translated: '多头注意力使模型能够同时关注来自不同位置的不同表示子空间的信息，而单头平均操作会抑制这一能力。',
      segments: [
        {
          kind: 'text',
          text: '多头注意力使模型能够同时关注来自不同位置的不同表示子空间的信息，而单头平均操作会抑制这一能力。',
        },
      ],
      rect: { x: 0.14, y: 0.5, width: 0.72, height: 0.06 },
      lineCount: 3,
      isHeading: false,
      isCaption: false,
    };

    const scale = computePageTypographyScale([mathBridge, standardBody], pageWidth, pageHeight);
    const view = renderIntoDom(
      <div>
        <OverlayBlockView
          block={mathBridge}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
          pageTypoScale={scale}
          rubyTermMode="smart"
        />
        <OverlayBlockView
          block={standardBody}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
          pageTypoScale={scale}
          rubyTermMode="smart"
        />
      </div>,
    );

    const bridgeEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p5-bridge"]',
    )!;
    const proseEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p5-prose"]',
    )!;

    expect(bridgeEl.getAttribute('data-align-left')).toBe('true');
    expect(bridgeEl.className).toContain('text-left');
    expect(bridgeEl.querySelector('.overlay-math-span')?.className).toContain('whitespace-nowrap');
    expect(proseEl.getAttribute('data-align-left')).toBeNull();
  });

  it('(g) places hover peek controls in the open right margin (left-full) to avoid upper-sibling overlap, falling back to bottom-full on narrow right margins', () => {
    const pageWidth = 820;
    const pageHeight = 1060;
    const wideMarginBlock: TranslatedBlock = {
      id: 'p5-all-4',
      pageNumber: 5,
      text: 'The attention weights are computed by softmax over scaled dot products.',
      translated: '注意力权重通过对缩放点积应用归一化指数计算得到。',
      rect: { x: 0.12, y: 0.25, width: 0.76, height: 0.06 },
      lineCount: 2,
      isHeading: false,
      isCaption: false,
    };
    const narrowMarginBlock: TranslatedBlock = {
      id: 'p5-narrow-right',
      pageNumber: 5,
      text: 'Full-bleed paragraph extending near right edge.',
      translated: '延伸至右侧窄边距处的宽栏正文段落。',
      rect: { x: 0.12, y: 0.35, width: 0.87, height: 0.06 },
      lineCount: 2,
      isHeading: false,
      isCaption: false,
    };

    const view = renderIntoDom(
      <div>
        <OverlayBlockView
          block={wideMarginBlock}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
        />
        <OverlayBlockView
          block={narrowMarginBlock}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
        />
      </div>,
    );

    const wideEl = view.container.querySelector<HTMLElement>('[data-overlay-block-id="p5-all-4"]')!;
    expect(wideEl.className).toContain('overflow-hidden');
    expect(wideEl.querySelector('[data-overlay-controls]')).toBeNull();

    act(() => {
      wideEl.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    });

    const wideControls = wideEl.querySelector<HTMLElement>('[data-overlay-controls]');
    expect(wideControls).not.toBeNull();
    expect(wideControls?.className).toContain('left-full');
    expect(wideControls?.className).toContain('top-0');
    expect(wideControls?.className).not.toContain('bottom-full');
    expect(wideEl.className).toContain('overflow-visible');

    const narrowEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p5-narrow-right"]',
    )!;
    act(() => {
      narrowEl.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    });
    const narrowControls = narrowEl.querySelector<HTMLElement>('[data-overlay-controls]');
    expect(narrowControls).not.toBeNull();
    expect(narrowControls?.className).toContain('bottom-full');
    expect(narrowControls?.className).not.toContain('top-0.5');
  });

  it('(h) anchors centered page-1 headings to symmetric block.rect rather than right-expanded safeSlotRect, and guards ruby+citation blocks against overlap', () => {
    const pageWidth = 744;
    const pageHeight = 1052;
    const centeredTitle: TranslatedBlock = {
      id: 'p1-top-1',
      pageNumber: 1,
      text: '基于注意力机制的神经机器翻译研究',
      translated: '基于注意力机制的神经机器翻译研究',
      rect: { x: 170 / pageWidth, y: 0.08, width: 404 / pageWidth, height: 28 / pageHeight },
      // Simulates right-expanded safeSlotRect (width=505) that previously shifted title ~50px right
      safeSlotRect: { x: 170 / pageWidth, y: 0.08, width: 505 / pageWidth, height: 34 / pageHeight },
      lineCount: 1,
      isHeading: true,
      isCaption: false,
    };

    const rubyCitationBlock: TranslatedBlock = {
      id: 'p2-col-1',
      pageNumber: 2,
      text: 'As shown in Fig. 1, the decoder applies Eq. (1) over value vectors.',
      translated: '如 图 1 所示，解码器通过 式(1) 对值向量加权求和。',
      segments: [
        { kind: 'text', text: '如 ' },
        {
          kind: 'citation',
          label: '图 1',
          citation: {
            id: 'c-fig-1',
            kind: 'figure',
            rawText: '图 1',
            targetKeys: ['fig-1'],
            pageNumber: 2,
            lineY: 0.2,
            rect: { x: 0.1, y: 0.2, width: 0.04, height: 0.015 },
          },
        },
        { kind: 'text', text: ' 所示，' },
        { kind: 'ruby', text: '解码器', ruby: 'decoder', termId: 'decoder', displayStyle: 'ruby' },
        { kind: 'text', text: '通过 ' },
        {
          kind: 'citation',
          label: '式(1)',
          citation: {
            id: 'c-eq-1',
            kind: 'equation',
            rawText: '式(1)',
            targetKeys: ['eq-1'],
            pageNumber: 2,
            lineY: 0.22,
            rect: { x: 0.12, y: 0.22, width: 0.05, height: 0.015 },
          },
        },
        { kind: 'text', text: ' 对' },
        { kind: 'ruby', text: '值', ruby: 'value', termId: 'value', displayStyle: 'ruby' },
        { kind: 'text', text: '向量加权求和。' },
      ],
      rect: { x: 0.08, y: 0.2, width: 0.4, height: 0.08 },
      lineCount: 4,
      isHeading: false,
      isCaption: false,
    };

    const plainRubyBlock: TranslatedBlock = {
      id: 'p2-col-2',
      pageNumber: 2,
      text: 'Each token is mapped into an embedding.',
      translated: '每个词元被映射为向量表示。',
      segments: [
        { kind: 'text', text: '每个' },
        { kind: 'ruby', text: '词元', ruby: 'token', termId: 'token', displayStyle: 'ruby' },
        { kind: 'text', text: '被映射为向量表示。' },
      ],
      rect: { x: 0.52, y: 0.2, width: 0.4, height: 0.06 },
      lineCount: 3,
      isHeading: false,
      isCaption: false,
    };

    const scale = computePageTypographyScale([rubyCitationBlock, plainRubyBlock], pageWidth, pageHeight);
    const view = renderIntoDom(
      <div>
        <OverlayBlockView
          block={centeredTitle}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
          pageTypoScale={scale}
          rubyTermMode="smart"
        />
        <OverlayBlockView
          block={rubyCitationBlock}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
          pageTypoScale={scale}
          rubyTermMode="smart"
        />
        <OverlayBlockView
          block={plainRubyBlock}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
          pageTypoScale={scale}
          rubyTermMode="smart"
        />
      </div>,
    );

    // Centered heading keeps symmetric block.rect width (404 + 4 = 408px), NOT expanded safeSlotRect width (505 + 5 = 510px)
    const titleEl = view.container.querySelector<HTMLElement>('[data-overlay-block-id="p1-top-1"]')!;
    expect(titleEl.getAttribute('data-centered')).toBe('true');
    const titleLeft = parseFloat(titleEl.style.left);
    const titleWidth = parseFloat(titleEl.style.width);
    expect(titleLeft).toBeCloseTo(168, 0);
    expect(titleWidth).toBeCloseTo(408, 0);
    expect(titleLeft + titleWidth / 2).toBeCloseTo(pageWidth / 2, 1);
    // Vertical height still preserves safeSlotRect height (34 + 1 + 3 = 38px)
    expect(parseFloat(titleEl.style.height)).toBeCloseTo(38, 1);

    // Dual-column ruby + citation block activates compact ruby/citation clearance guard; plain ruby block does not
    const rcEl = view.container.querySelector<HTMLElement>('[data-overlay-block-id="p2-col-1"]')!;
    const plainEl = view.container.querySelector<HTMLElement>('[data-overlay-block-id="p2-col-2"]')!;
    expect(rcEl.getAttribute('data-ruby-citation-guard')).toBe('true');
    expect(rcEl.className).toContain('[&_.overlay-citation-chip]:leading-none');
    expect(rcEl.className).toContain('[&_.overlay-citation-chip]:align-[0.16em]');
    expect(rcEl.className).toContain('[&_.overlay-ruby-rt]:top-[0.26em]');
    expect(plainEl.getAttribute('data-ruby-citation-guard')).toBeNull();
  });

  it('(j) keeps EN [Orig] controls whitespace-nowrap with 38px right-margin threshold and covers p5-all-3 bottom descenders with maxBottom clamping', () => {
    const pageWidth = 820;
    const pageHeight = 1000;

    // Right margin = 32px (< 38px) -> must fall back to bottom-full instead of squeezing EN "Orig" into narrow margin
    const tightRightMarginBlock: TranslatedBlock = {
      id: 'p5-tight-32',
      pageNumber: 5,
      text: 'Block leaving 32px right margin.',
      translated: '右侧留白仅 32px 的正文段落。',
      rect: { x: 0.1, y: 0.2, width: (pageWidth - 0.1 * pageWidth - 32 - 3) / pageWidth, height: 0.04 },
      lineCount: 2,
      isHeading: false,
      isCaption: false,
    };

    // Mirrors Attention p.5 p5-all-3 with deep W_i^Q subscript descenders
    const p5All3: TranslatedBlock = {
      id: 'p5-all-3',
      pageNumber: 5,
      text: 'Where the projections are parameter matrices W_i^Q, W_i^K, W_i^V',
      translated: '其中投影为参数矩阵 W_i^Q、W_i^K、W_i^V',
      rect: { x: 0.1757, y: 0.2545, width: 0.6459, height: 0.0184 },
      safeSlotRect: { x: 0.1757, y: 0.2545, width: 0.6459, height: 0.0159 },
      lineCount: 1,
      isHeading: false,
      isCaption: false,
    };

    const view = renderIntoDom(
      <div>
        <OverlayBlockView
          block={tightRightMarginBlock}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
        />
        <OverlayBlockView
          block={p5All3}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
        />
        <OverlayBlockView
          block={{ ...p5All3, id: 'p5-all-3-clamped' }}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          maxBottom={271}
          citations={[]}
        />
      </div>,
    );

    const tightEl = view.container.querySelector<HTMLElement>('[data-overlay-block-id="p5-tight-32"]')!;
    act(() => {
      tightEl.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    });
    const controls = tightEl.querySelector<HTMLElement>('[data-overlay-controls]')!;
    expect(controls).not.toBeNull();
    expect(controls.className).toContain('whitespace-nowrap');
    expect(controls.className).toContain('bottom-full');
    const peekBtn = controls.querySelector<HTMLButtonElement>('button')!;
    expect(peekBtn.className).toContain('whitespace-nowrap');

    // Unclamped p5-all-3 uses padTop=1 + padBottom=3 -> 15.9 + 4 = 19.9px, covering full 18.4px rect bottom + anti-aliased comma tails
    const p5El = view.container.querySelector<HTMLElement>('[data-overlay-block-id="p5-all-3"]')!;
    const p5Top = parseFloat(p5El.style.top);
    const p5Height = parseFloat(p5El.style.height);
    expect(p5Height).toBeCloseTo(19.9, 1);
    expect(p5Top + p5Height).toBeGreaterThanOrEqual((0.2545 + 0.0184) * pageHeight - 1e-6);

    // Clamped block strictly respects maxBottom = 271 without overlapping next block's slotTop
    const clampedEl = view.container.querySelector<HTMLElement>(
      '[data-overlay-block-id="p5-all-3-clamped"]',
    )!;
    expect(parseFloat(clampedEl.style.top) + parseFloat(clampedEl.style.height)).toBeLessThanOrEqual(271);
  });

  it('(i) PdfPageSheet passes { willReadFrequently: true } on the initial main canvas getContext("2d") call', async () => {
    const contextCalls: Array<{ type: string; options: unknown }> = [];
    const fakeCtx = {
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) })),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      clip: vi.fn(),
      drawImage: vi.fn(),
      stroke: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(function (this: HTMLCanvasElement, type: string, options?: unknown) {
        contextCalls.push({ type, options });
        return fakeCtx as unknown as ReturnType<HTMLCanvasElement['getContext']>;
      });

    const mockPdf = {
      numPages: 1,
      getPage: vi.fn(async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale, scale }),
        render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
        streamTextContent: () =>
          new ReadableStream({
            start(controller) {
              controller.close();
            },
          }),
      })),
    } as unknown as PDFDocumentProxy;

    renderIntoDom(
      <PdfPageSheet
        pdfDoc={mockPdf}
        pageNumber={1}
        scale={1}
        isVisible={true}
        pageWidth={600}
        pageHeight={800}
        citations={[]}
        glossaryMentions={[]}
        showTranslationOverlay={false}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(contextCalls.length).toBeGreaterThanOrEqual(1);
    expect(contextCalls[0]).toEqual({ type: '2d', options: { willReadFrequently: true } });

    // Corner page watermark uses full AA text-paper-muted (never /70 sub-AA opacity)
    const watermark = Array.from(document.querySelectorAll('span')).find(
      (el) => el.textContent === '1' && el.className.includes('bottom-2 right-3'),
    );
    expect(watermark).toBeTruthy();
    expect(watermark?.className).toContain('text-paper-muted');
    expect(watermark?.className).not.toContain('text-paper-muted/70');
    getContextSpy.mockRestore();
  });

  it('(k) suppresses ruby in ultra-tight slots (<20px) when fitting <rt> would crush fontSize below 0.78x canonical body size (LIGO p3-left-5)', () => {
    const pageWidth = 744;
    const pageHeight = 1000;

    // Simulate LIGO p.3 p3-left-5: single-line tight slot (~17.7px) alongside normal 11px body blocks
    const p3Left5: TranslatedBlock = {
      id: 'p3-left-5',
      pageNumber: 3,
      text: 'Total mass in the detector frame is about 70 solar masses.',
      translated: '探测器参考系下的总质量约为 70 倍太阳质量。',
      segments: [
        { kind: 'ruby', text: '探测器', ruby: 'detector', termId: 'detector', displayStyle: 'ruby' },
        { kind: 'text', text: '参考系下的总质量约为 70 倍太阳质量。' },
      ],
      rect: { x: 0.08, y: 0.42, width: 0.4, height: 0.0137 },
      lineCount: 1,
      isHeading: false,
      isCaption: false,
    };

    const pageTypoScale = {
      bodyFs: 11.01,
      bodyLh: 1.38,
      headingFs: 13.5,
      headingLh: 1.28,
      captionFs: 9.8,
      captionLh: 1.32,
      footnoteFs: 9.0,
      footnoteLh: 1.28,
      medianBodyLinePx: 14.5,
    };

    // Mock layout box metrics so Stage 2 DOM refinement sees ruby pushing height > 17.7px until fs drops to ~6.8px
    // (where overflow stops, yet fs < 11.01 * 0.78), while suppressing ruby fits cleanly at canonical 11.01px.
    const clientHeightSpy = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('data-overlay-block-id') === 'p3-left-5') {
          return parseFloat(this.style.height) || 17.7;
        }
        return 0;
      });
    const clientWidthSpy = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('data-overlay-block-id') === 'p3-left-5') {
          return parseFloat(this.style.width) || 302;
        }
        return 0;
      });
    const scrollWidthSpy = vi
      .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('data-overlay-block-id') === 'p3-left-5') {
          return parseFloat(this.style.width) || 302;
        }
        return 0;
      });
    const scrollHeightSpy = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('data-overlay-block-id') === 'p3-left-5') {
          const fs = parseFloat(this.style.fontSize) || 11;
          const lh = parseFloat(this.style.lineHeight) || 1.38;
          const padTop = parseFloat(this.style.paddingTop) || 0;
          const suppressed = this.getAttribute('data-ruby-suppressed') === 'true';
          // With ruby visible, <rt> + padTop requires ~fs*lh + padTop + 5px; when suppressed, fits in fs*lh
          return suppressed ? Math.ceil(fs * lh) : Math.ceil(padTop + fs * lh + 5.5);
        }
        return 0;
      });

    try {
      const view = renderIntoDom(
        <OverlayBlockView
          block={p3Left5}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          citations={[]}
          pageTypoScale={pageTypoScale}
          rubyTermMode="smart"
        />,
      );

      const el = view.container.querySelector<HTMLElement>('[data-overlay-block-id="p3-left-5"]')!;
      expect(el).toBeTruthy();
      // slotH = 13.7 + 1 + 3 = 17.7 (< ULTRA_TIGHT_RUBY_SLOT_H=20)
      expect(parseFloat(el.style.height)).toBeCloseTo(17.7, 1);
      // Ruby must be suppressed rather than crushing prose to 6.8px micro-text
      expect(el.getAttribute('data-ruby-suppressed')).toBe('true');
      expect(el.getAttribute('data-overlay-overflow')).toBe('false');
      expect(parseFloat(el.style.fontSize)).toBeGreaterThanOrEqual(10.5);
      expect(parseFloat(el.style.paddingTop || '0')).toBe(0);
    } finally {
      clientHeightSpy.mockRestore();
      clientWidthSpy.mockRestore();
      scrollWidthSpy.mockRestore();
      scrollHeightSpy.mockRestore();
    }
  });
});
