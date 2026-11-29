import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { describe, expect, it } from 'vitest';
import type { PageLayoutZones } from '../../types/paper';
import {
  attachSafeSlotRects,
  extractPdfPageBlocks,
  groupParagraphBlocks,
  isCaptionText,
  isHeadingText,
} from '../pdfParagraphs';
import type { TextLine } from '../types';
import { textLine } from './fixtures';

describe('isHeadingText and isCaptionText', () => {
  it('recognizes numbered and Title-Case section headings while rejecting lowercase table/prose false positives', () => {
    expect(isHeadingText('3.1 Encoder')).toBe(true);
    expect(isHeadingText('3.4 Embeddings and Softmax')).toBe(true);
    expect(isHeadingText('5.2 Hardware and Schedule')).toBe(true);
    expect(isHeadingText('B. Object Detection Improvements')).toBe(true);
    expect(isHeadingText('II. OBSERVATION')).toBe(true);
    expect(isHeadingText('III. DETECTORS')).toBe(true);
    expect(isHeadingText('Abstract')).toBe(true);
    expect(isHeadingText('Discussion')).toBe(true);

    // Baseline bugs that MUST be false
    expect(isHeadingText('method')).toBe(false);
    expect(isHeadingText('background equivalent to over 67 400 years of data')).toBe(false);
    expect(isHeadingText('0.50 (cents/kWh, peak season)')).toBe(false);
  });

  it('recognizes Roman, no-dot, and continued captions while rejecting inline prose references', () => {
    expect(isCaptionText('TABLE I. Source parameters for GW150914.')).toBe(true);
    expect(isCaptionText('Fig 7. Topological signatures: persistence encodes peak isolation.')).toBe(true);
    expect(isCaptionText('Table 6. (continued) (b) The nine PTI descriptors.')).toBe(true);

    expect(isCaptionText('Fig. 3) that measures gravitational-wave strain')).toBe(false);
    expect(isCaptionText('Fig. 4 shows the search significance.')).toBe(false);
    expect(isCaptionText('Table 13 compares the localization results.')).toBe(false);
  });
});

describe('paragraph splitting, consortium filtering, prose rescue, and safeSlotRect', () => {
  it('splits \\parskip=0pt indented paragraphs and caps 38-line mega-blocks', () => {
    const lines: TextLine[] = [];
    // Paragraph 1: 4 lines ending with a period
    for (let i = 0; i < 4; i += 1) {
      lines.push(
        textLine(
          i === 3 ? 'final sentence of the first paragraph.' : 'continuous body prose filling the full column width',
          { x: 0.505, y: 0.1 + i * 0.015, width: 0.386 },
        ),
      );
    }
    // Paragraph 2: starts immediately (no vertical gap!) with a 0.019 first-line indent
    lines.push(
      textLine('Table 8 shows the results on the COCO validation set', {
        x: 0.524,
        y: 0.16,
        width: 0.367,
      }),
    );
    // Continue for 24 more unbroken lines to verify the 22-line cap
    for (let i = 1; i <= 24; i += 1) {
      lines.push(
        textLine(
          i === 17 ? 'another full sentence ending right here.' : 'continuous body prose filling the full column width',
          { x: 0.505, y: 0.16 + i * 0.015, width: 0.386 },
        ),
      );
    }

    const blocks = groupParagraphBlocks(lines, 10, 'right');
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    expect(blocks[0].text).toContain('final sentence of the first paragraph.');
    expect(blocks[1].text.startsWith('Table 8 shows the results')).toBe(true);
    expect(blocks.every((b) => b.lineCount <= 22)).toBe(true);
  });

  it('skips bibliography pages, consortium author rosters, and affiliation pages', async () => {
    const mockDoc = (pages: Record<number, TextLine[]>) =>
      ({
        numPages: Object.keys(pages).length,
        getPage: async (p: number) =>
          ({
            pageNumber: p,
            getViewport: () => ({ width: 1000, height: 1000, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
            getTextContent: async () => ({ items: [] }),
          }) as unknown as PDFPageProxy,
      }) as unknown as PDFDocumentProxy;

    const refLines = [
      textLine('[1] A. Vaswani et al. Attention is all you need. NeurIPS 2017.', { pageNumber: 10, x: 0.12, y: 0.2, width: 0.72 }),
    ];
    const authorLines = [
      textLine('B. P. Abbott,1 R. Abbott,1 T. D. Abbott,2 M. R. Abernathy,1 F. Acernese,3 K. Ackley,5 C. Adams,6', {
        pageNumber: 12,
        x: 0.08,
        y: 0.2,
        width: 0.84,
      }),
    ];
    const affLines = [
      textLine('10 LIGO, Massachusetts Institute of Technology, Cambridge, Massachusetts 02139, USA', { pageNumber: 14, x: 0.08, y: 0.1, width: 0.8 }),
      textLine('11 California Institute of Technology, Pasadena, California 91125, USA', { pageNumber: 14, x: 0.08, y: 0.12, width: 0.75 }),
      textLine('12 Max Planck Institute for Gravitational Physics, Hannover, Germany', { pageNumber: 14, x: 0.08, y: 0.14, width: 0.75 }),
      textLine('13 Cardiff University, Cardiff CF24 3AA, United Kingdom', { pageNumber: 14, x: 0.08, y: 0.16, width: 0.7 }),
    ];

    const doc = mockDoc({ 10: refLines, 12: authorLines, 14: affLines });
    const emptyZones = (p: number): PageLayoutZones => ({ pageNumber: p, isTwoCol: false, zones: [], figureRects: [] });

    expect(
      await extractPdfPageBlocks(doc, 10, undefined, {
        docIsTwoCol: false,
        refRange: { startPage: 10, startY: 0.1, endPage: 11, endY: 0.9 },
        lines: refLines,
        layoutZones: emptyZones(10),
      }),
    ).toEqual([]);

    expect(
      await extractPdfPageBlocks(doc, 12, undefined, {
        docIsTwoCol: false,
        refRange: null,
        lines: authorLines,
        layoutZones: emptyZones(12),
      }),
    ).toEqual([]);

    expect(
      await extractPdfPageBlocks(doc, 14, undefined, {
        docIsTwoCol: false,
        refRange: null,
        lines: affLines,
        layoutZones: emptyZones(14),
      }),
    ).toEqual([]);
  });

  it('rescues left-aligned short prose lines outside protected zones and computes zero-bleed safeSlotRect', async () => {
    const lines = [
      textLine('In practice we compute the attention function on queries simultaneously', { x: 0.176, y: 0.50, width: 0.648 }),
      textLine('the matrix of outputs as:', { x: 0.176, y: 0.553, width: 0.158 }),
      textLine('Scaled Dot-Product Attention', { x: 0.24, y: 0.15, width: 0.19 }),
      textLine('method', { x: 0.20, y: 0.30, width: 0.05 }),
      textLine('Figure 2: Multi-Head Attention consists of several attention layers.', { x: 0.176, y: 0.24, width: 0.648 }),
      textLine('by at most 0.12 cents/kWh.', { x: 0.176, y: 0.72, width: 0.198 }),
    ];

    const layoutZones: PageLayoutZones = {
      pageNumber: 4,
      isTwoCol: false,
      figureRects: [{ x: 0.22, y: 0.10, width: 0.56, height: 0.13 }],
      zones: [
        { kind: 'figure', rect: { x: 0.22, y: 0.10, width: 0.56, height: 0.13 } },
        { kind: 'caption', rect: { x: 0.176, y: 0.24, width: 0.648, height: 0.014 } },
        { kind: 'table', rect: { x: 0.18, y: 0.29, width: 0.62, height: 0.12 } },
        { kind: 'equation', rect: { x: 0.32, y: 0.59, width: 0.50, height: 0.03 } },
      ],
    };

    const doc = {
      numPages: 1,
      getPage: async () =>
        ({
          pageNumber: 4,
          getViewport: () => ({ width: 1000, height: 1000, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
          getTextContent: async () => ({ items: [] }),
        }) as unknown as PDFPageProxy,
    } as unknown as PDFDocumentProxy;

    const blocks = await extractPdfPageBlocks(doc, 4, undefined, {
      docIsTwoCol: false,
      refRange: null,
      lines,
      layoutZones,
    });

    const texts = blocks.map((b) => b.text);
    // Protected chart label and table header "method" must be skipped
    expect(texts.some((t) => t.includes('Scaled Dot-Product Attention'))).toBe(false);
    expect(texts.some((t) => t === 'method')).toBe(false);
    // Caption and left-aligned short prose lines must be preserved
    expect(texts.some((t) => t.startsWith('Figure 2:'))).toBe(true);
    expect(texts.some((t) => t.includes('the matrix of outputs as:'))).toBe(true);
    expect(texts.some((t) => t.includes('by at most 0.12 cents/kWh.'))).toBe(true);

    // safeSlotRect above the table (y=0.29) and equation (y=0.59) must never bleed downward
    const captionBlock = blocks.find((b) => b.isCaption)!;
    expect(captionBlock.safeSlotRect).toBeDefined();
    expect(captionBlock.safeSlotRect!.y + captionBlock.safeSlotRect!.height).toBeLessThanOrEqual(0.288);

    const shortOutputBlock = blocks.find((b) => b.text.includes('the matrix of outputs as:'))!;
    expect(shortOutputBlock.safeSlotRect).toBeDefined();
    expect(shortOutputBlock.safeSlotRect!.y + shortOutputBlock.safeSlotRect!.height).toBeLessThanOrEqual(0.588);
  });

  it('clamps safeSlotRect strictly above the next block in the same column', () => {
    const blocks = attachSafeSlotRects(
      [
        {
          id: 'p1-all-1',
          pageNumber: 1,
          text: 'First paragraph.',
          rect: { x: 0.12, y: 0.2, width: 0.76, height: 0.08 },
          lineCount: 4,
          isHeading: false,
          isCaption: false,
        },
        {
          id: 'p1-all-2',
          pageNumber: 1,
          text: 'Second paragraph.',
          rect: { x: 0.12, y: 0.31, width: 0.76, height: 0.08 },
          lineCount: 4,
          isHeading: false,
          isCaption: false,
        },
      ],
      [],
    );
    expect(blocks[0].safeSlotRect!.y + blocks[0].safeSlotRect!.height).toBeCloseTo(0.307, 3);
  });

  it('prevents safeSlotRect maxSlack from grazing ungrouped skipped lines below a block (LIGO p7)', () => {
    const skippedLine = textLine('203 000 years. This translates to a false alarm probability', {
      pageNumber: 7,
      x: 0.085,
      y: 0.813,
      width: 0.4,
    });
    const blocks = attachSafeSlotRects(
      [
        {
          id: 'p7-left-1',
          pageNumber: 7,
          text: 'Across the three search classes this bound is 1 in',
          rect: { x: 0.085, y: 0.75, width: 0.4, height: 0.06 },
          lineCount: 4,
          isHeading: false,
          isCaption: false,
          column: 'left',
        },
      ],
      [],
      [skippedLine],
    );
    expect(blocks[0].safeSlotRect!.y + blocks[0].safeSlotRect!.height).toBeLessThanOrEqual(0.811);
  });

  it('converts genuinely raised footnote superscripts to Unicode while keeping normal-baseline identifiers untouched', () => {
    const bodyFh = 0.0126;
    const bodyBase = 0.5126;
    const withCharMetrics = (text: string, raisedIndices: number[], opts?: { y?: number; width?: number }) => {
      const line = textLine(text, { y: opts?.y ?? 0.5, width: opts?.width ?? 0.65 });
      const raisedSet = new Set(raisedIndices);
      line.chars.forEach((c, idx) => {
        if (raisedSet.has(idx)) {
          c.fontHeight = 0.0088;
          c.baselineY = bodyBase - 0.0046;
        } else {
          c.fontHeight = bodyFh;
          c.baselineY = bodyBase;
        }
      });
      return line;
    };

    const prose1 = withCharMetrics(
      'pushing the softmax function into regions where it has extremely small gradients4. Next sentence.',
      ['pushing the softmax function into regions where it has extremely small gradients'.length],
      { y: 0.48 },
    );
    const prose2 = withCharMetrics(
      'Our ResNet models won competitions1, reduced training error3, and used conv3, conv4, val1, val2, p05, L1, H1.',
      [
        'Our ResNet models won competitions'.length,
        'Our ResNet models won competitions1, reduced training error'.length,
      ],
      { y: 0.55 },
    );
    const footnote = withCharMetrics(
      '4To illustrate why the dot products get large, assume independent random variables.',
      [0],
      { y: 0.88 },
    );

    const blocks = groupParagraphBlocks([prose1, prose2, footnote], 4, 'all');
    expect(blocks).toHaveLength(3);
    expect(blocks[0].text).toContain('gradients⁴.');
    expect(blocks[0].text).not.toContain('gradients4');
    expect(blocks[1].text).toContain('competitions¹,');
    expect(blocks[1].text).toContain('error³,');
    expect(blocks[1].text).toContain('conv3, conv4, val1, val2, p05, L1, H1.');
    expect(blocks[2].text.startsWith('⁴ To illustrate why')).toBe(true);
  });

  it('normalizes lowered single-letter math subscripts idempotently from line.chars metrics', () => {
    const bodyFh = 0.0126;
    const bodyBase = 0.4126;
    const line = textLine('dimension dk, dv, dmodel and W1 with qi and ki plus already d_k.', {
      y: 0.4,
      width: 0.65,
    });
    const loweredSpans = [
      ['dimension d', 'k'],
      ['dimension dk, d', 'v'],
      ['dimension dk, dv, d', 'model'],
      ['dimension dk, dv, dmodel and W', '1'],
      ['dimension dk, dv, dmodel and W1 with q', 'i'],
      ['dimension dk, dv, dmodel and W1 with qi and k', 'i'],
      ['dimension dk, dv, dmodel and W1 with qi and ki plus already d_', 'k'],
    ];
    const lowered = new Set<number>();
    for (const [prefix, sub] of loweredSpans) {
      for (let k = 0; k < sub.length; k += 1) lowered.add(prefix.length + k);
    }
    line.chars.forEach((c, idx) => {
      c.fontHeight = lowered.has(idx) ? 0.0088 : bodyFh;
      c.baselineY = lowered.has(idx) ? bodyBase + 0.002 : bodyBase;
    });

    const blocks = groupParagraphBlocks([line], 4, 'all');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toBe('dimension d_k, d_v, d_model and W_1 with q_i and k_i plus already d_k.');
  });
});
