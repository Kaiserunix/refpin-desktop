import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { describe, expect, it } from 'vitest';
import {
  detectPageLayoutZones,
  ensureDocLayoutPrior,
  isTwoColumnBand,
  resetLayoutZonesCache,
} from '../layoutZones';
import type { TextLine } from '../types';
import { textLine } from './fixtures';

const OPS = pdfjsLib.OPS;

function mockOpPage(
  pageNumber: number,
  fnArray: number[],
  argsArray: unknown[],
  width = 1000,
  height = 1000,
): PDFPageProxy {
  return {
    pageNumber,
    getViewport: () => ({
      width,
      height,
      scale: 1,
      // Identity top-down viewport transform for simple coordinate assertions
      transform: [1, 0, 0, 1, 0, 0],
    }),
    getOperatorList: async () => ({ fnArray, argsArray }),
  } as unknown as PDFPageProxy;
}

describe('isTwoColumnBand', () => {
  it('rejects single-column pages containing scattered chart or table fragments', () => {
    const oneColLines: TextLine[] = [
      // Full-width prose lines
      ...[0.1, 0.12, 0.14, 0.16, 0.18].map((y) =>
        textLine('This is a full-width single column academic prose line across the page.', {
          x: 0.12,
          y,
          width: 0.76,
        }),
      ),
      // 4 short fragments on left and 4 on right (which broke legacy left>=4 && right>=4)
      ...[0.3, 0.34, 0.38, 0.42].map((y) => textLine('North 18.5 GW', { x: 0.2, y, width: 0.1 })),
      ...[0.3, 0.34, 0.38, 0.42].map((y) => textLine('marginal cost', { x: 0.65, y, width: 0.12 })),
    ];
    expect(isTwoColumnBand(oneColLines, false)).toBe(false);
    expect(isTwoColumnBand(oneColLines)).toBe(false);
  });

  it('detects both full two-column pages and half-page figure + prose pages (ResNet p4)', () => {
    const rightColProse = [0.1, 0.13, 0.16, 0.19, 0.22, 0.25].map((y) =>
      textLine('Residual Network based on plain network.', { x: 0.505, y, width: 0.38 }),
    );
    expect(isTwoColumnBand(rightColProse, true)).toBe(true);
    expect(isTwoColumnBand(rightColProse)).toBe(true);
  });
});

describe('ensureDocLayoutPrior', () => {
  it('caches document prior in WeakMap and detects PRL-style unheaded bibliography ranges', async () => {
    let getPageCalls = 0;
    const pageTexts: Record<number, string[]> = {
      1: ['Observation of Gravitational Waves', 'We report the first direct detection of gravitational waves.'],
      2: [
        '[1] A. Einstein, Sitzungsber. Preuss. Akad. Wiss. 1916.',
        '[2] B. Abbott et al., Phys. Rev. Lett. 2016.',
        '[3] C. Cutler et al., Phys. Rev. D 1994.',
        '[4] D. Shoemaker et al., Classical Quantum Gravity 2010.',
      ],
      3: [
        '[5] E. Flanagan and S. Hughes, Phys. Rev. D 1998.',
        '[6] F. Pretorius, Phys. Rev. Lett. 2005.',
        '[7] G. Lovelace et al., Phys. Rev. D 2012.',
        '[8] H. Pan et al., Phys. Rev. D 2014.',
      ],
    };

    const doc = {
      numPages: 3,
      getPage: async (p: number) => {
        getPageCalls += 1;
        const lines = pageTexts[p] ?? [];
        return {
          pageNumber: p,
          getViewport: () => ({ width: 1000, height: 1000, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
          getTextContent: async () => ({
            items: lines.map((str, idx) => ({
              str,
              width: 720,
              transform: [12, 0, 0, 12, 100, 120 + idx * 24],
            })),
          }),
        };
      },
    } as unknown as PDFDocumentProxy;

    const first = await ensureDocLayoutPrior(doc);
    const second = await ensureDocLayoutPrior(doc);
    expect(first).toBe(second);
    expect(getPageCalls).toBe(3);
    expect(first.isTwoCol).toBe(false);
    expect(first.refRange).toBeNull();
    expect(first.unheadedRefRange).toMatchObject({ startPage: 2, endPage: 3 });

    resetLayoutZonesCache(doc);
  });
});

describe('detectPageLayoutZones', () => {
  it('clusters tiny raster spectrogram strips tile-first into one figure hull and emits figureRects', async () => {
    const fnArray: number[] = [];
    const argsArray: unknown[] = [];
    // 20 narrow adjacent spectrogram strips (w = 0.004 each, below 0.045 individually, merged = 0.12)
    for (let i = 0; i < 20; i += 1) {
      fnArray.push(OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore);
      argsArray.push([], [4, 0, 0, 120, 160 + i * 6, 200], [`img_${i}`], []);
    }
    const page = mockOpPage(2, fnArray, argsArray);
    const lines = [
      textLine('FIG. 1. Strain time-frequency representation of GW150914.', { x: 0.1, y: 0.36, width: 0.78 }),
    ];

    const result = await detectPageLayoutZones(page, lines, { docIsTwoCol: false });
    const figZone = result.zones.find((z) => z.kind === 'figure');
    expect(figZone).toBeDefined();
    expect(figZone!.rect.width).toBeGreaterThanOrEqual(0.11);
    expect(figZone!.rect.height).toBeGreaterThanOrEqual(0.11);
    expect(result.figureRects).toHaveLength(1);
    // Caption is carved out and marked separately
    const capZone = result.zones.find((z) => z.kind === 'caption');
    expect(capZone).toBeDefined();
    expect(figZone!.rect.y + figZone!.rect.height).toBeLessThanOrEqual(capZone!.rect.y);
  });

  it('applies OPS.clip intersection so matplotlib log-scale bars do not bleed onto body prose below', async () => {
    // Axes clip box [180..480, 100..280]; 12 log-scale bars extending to y=46000!
    const fnArray: number[] = [OPS.save, OPS.constructPath, OPS.clip, OPS.endPath];
    const argsArray: unknown[] = [[], [[OPS.rectangle], [180, 100, 300, 180], [180, 100, 480, 280]], [], []];
    for (let i = 0; i < 12; i += 1) {
      const bx = 200 + i * 20;
      fnArray.push(OPS.constructPath, OPS.fillStroke);
      argsArray.push([[OPS.rectangle], [bx, 180, 12, 46000], [bx, 180, bx + 12, 46180]], []);
    }
    fnArray.push(OPS.restore);
    argsArray.push([]);

    const page = mockOpPage(11, fnArray, argsArray);
    const lines = [
      textLine('Data centers in', { x: 0.22, y: 0.295, width: 0.14 }),
      textLine('Figure 7: Different levers act on different stages.', { x: 0.12, y: 0.35, width: 0.76 }),
      textLine('Our findings show that residential electricity cost impacts are substantial.', {
        x: 0.12,
        y: 0.55,
        width: 0.76,
      }),
    ];

    const result = await detectPageLayoutZones(page, lines, { docIsTwoCol: false });
    const chartZone = result.zones.find((z) => z.kind === 'chart');
    expect(chartZone).toBeDefined();
    // Chart absorbs the floating axis label above Figure 7, clipped strictly above caption (y < 0.35)
    expect(chartZone!.rect.y + chartZone!.rect.height).toBeLessThan(0.35);
    // Discussion prose at y=0.55 is completely untouched
    expect(
      result.zones.some((z) => z.kind !== 'caption' && z.rect.y <= 0.55 && z.rect.y + z.rect.height >= 0.56),
    ).toBe(false);
  });

  it('detects Booktabs ruled tables while preserving NeurIPS page-1 title banners and borderless 3x3 tables', async () => {
    // 1) Page 1 NeurIPS title banner (2 rules framing a large title) must NOT become a table
    const titlePage = mockOpPage(
      1,
      [OPS.constructPath, OPS.stroke, OPS.constructPath, OPS.stroke],
      [
        [[OPS.moveTo, OPS.lineTo], [180, 100, 820, 100], [180, 100, 820, 100]],
        [],
        [[OPS.moveTo, OPS.lineTo], [180, 170, 820, 170], [180, 170, 820, 170]],
        [],
      ],
    );
    const titleLine = textLine('Attention Is All You Need', { x: 0.3, y: 0.12, width: 0.4 });
    titleLine.rect.height = 0.024;
    const titleZones = await detectPageLayoutZones(titlePage, [titleLine], { docIsTwoCol: false });
    expect(titleZones.zones.filter((z) => z.kind === 'table')).toHaveLength(0);

    // 2) Booktabs 3-rule table on page 6 MUST be detected as a table zone
    const booktabsPage = mockOpPage(
      6,
      [OPS.constructPath, OPS.stroke, OPS.constructPath, OPS.stroke, OPS.constructPath, OPS.stroke],
      [
        [[OPS.moveTo, OPS.lineTo], [190, 140, 810, 140], [190, 140, 810, 140]],
        [],
        [[OPS.moveTo, OPS.lineTo], [190, 175, 810, 175], [190, 175, 810, 175]],
        [],
        [[OPS.moveTo, OPS.lineTo], [190, 240, 810, 240], [190, 240, 810, 240]],
        [],
      ],
    );
    const booktabsZones = await detectPageLayoutZones(
      booktabsPage,
      [textLine('Table 1: Maximum path lengths.', { pageNumber: 6, x: 0.19, y: 0.11, width: 0.5 })],
      { docIsTwoCol: false },
    );
    expect(booktabsZones.zones.filter((z) => z.kind === 'table')).toHaveLength(1);

    // 3) Borderless 3-row x 3-col clinical table MUST be detected without rules
    const borderlessPage = mockOpPage(4, [], []);
    const gridLines: TextLine[] = [
      textLine('Descriptor', { pageNumber: 4, x: 0.12, y: 0.30, width: 0.14 }),
      textLine('Class', { pageNumber: 4, x: 0.40, y: 0.30, width: 0.08 }),
      textLine('Meaning', { pageNumber: 4, x: 0.62, y: 0.30, width: 0.16 }),
      textLine('Pers_Ratio', { pageNumber: 4, x: 0.12, y: 0.32, width: 0.14 }),
      textLine('A', { pageNumber: 4, x: 0.40, y: 0.32, width: 0.04 }),
      textLine('Peak isolation', { pageNumber: 4, x: 0.62, y: 0.32, width: 0.16 }),
      textLine('Entropy_PE', { pageNumber: 4, x: 0.12, y: 0.34, width: 0.14 }),
      textLine('A', { pageNumber: 4, x: 0.40, y: 0.34, width: 0.04 }),
      textLine('Multi-scale', { pageNumber: 4, x: 0.62, y: 0.34, width: 0.15 }),
    ];
    const borderlessZones = await detectPageLayoutZones(borderlessPage, gridLines, { docIsTwoCol: false });
    expect(borderlessZones.zones.filter((z) => z.kind === 'table')).toHaveLength(1);
  });

  it('detects numbered equations with fraction bars and unnumbered centered display equations', async () => {
    const page = mockOpPage(
      4,
      [OPS.constructPath, OPS.stroke],
      [[[OPS.moveTo, OPS.lineTo], [580, 598, 616, 598], [580, 598, 616, 598]], []],
    );
    const body = textLine('In practice, we compute the attention function on a set of queries simultaneously.', {
      pageNumber: 4,
      x: 0.176,
      y: 0.52,
      width: 0.648,
    });
    const eqMain: TextLine = {
      ...textLine('Attention(Q, K, V ) = softmax(QK^T / √dk)V', { pageNumber: 4, x: 0.36, y: 0.59, width: 0.28 }),
      hasMathFontOrPua: true,
    };
    const eqNum = textLine('(1)', { pageNumber: 4, x: 0.805, y: 0.59, width: 0.02 });
    const unnumberedEq: TextLine = {
      ...textLine('FFN(x) = max(0, xW1 + b1)W2 + b2', { pageNumber: 4, x: 0.35, y: 0.72, width: 0.3 }),
      hasMathFontOrPua: true,
    };

    const result = await detectPageLayoutZones(page, [body, eqMain, eqNum, unnumberedEq], {
      docIsTwoCol: false,
    });
    const eqZones = result.zones.filter((z) => z.kind === 'equation');
    expect(eqZones).toHaveLength(2);
    // Body prose line at y=0.52 is never flagged as an equation
    expect(eqZones.every((z) => z.rect.y > 0.55)).toBe(true);
  });
});
