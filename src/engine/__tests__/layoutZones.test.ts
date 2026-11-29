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

  it('keeps two-column mode when a long full-width figure caption accompanies aligned left/right prose (LIGO p2)', () => {
    const lines: TextLine[] = [
      ...[0.06, 0.075, 0.09, 0.15, 0.165].map((y) =>
        textLine('properties of space-time in the strong-field regime', { x: 0.085, y, width: 0.4 }),
      ),
      ...[0.06, 0.075, 0.09, 0.105, 0.12].map((y) =>
        textLine('the coincident signal GW150914 shown in Fig. 1.', { x: 0.515, y, width: 0.4 }),
      ),
      ...Array.from({ length: 12 }, (_, idx) =>
        textLine(
          idx === 0
            ? 'FIG. 1. The gravitational-wave event GW150914 observed by the LIGO Hanford and Livingston detectors.'
            : 'Continued full-width caption text describing strain time series and numerical relativity templates.',
          { x: 0.085, y: 0.72 + idx * 0.015, width: 0.83 },
        ),
      ),
    ];
    expect(isTwoColumnBand(lines, true)).toBe(true);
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

  it('clamps figureRects below top running headers and 2-col prose/Roman headings (LIGO p2 & p4)', async () => {
    const page = mockOpPage(
      2,
      [OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore],
      [[], [820, 0, 0, 480, 90, 210], ['fig1_img'], []],
    );
    const lines: TextLine[] = [
      textLine('PRL 116, 061102 (2016)', { pageNumber: 2, x: 0.085, y: 0.0335, width: 0.176 }),
      textLine('PHYSICAL REVIEW LETTERS', { pageNumber: 2, x: 0.343, y: 0.0272, width: 0.313 }),
      textLine('12 FEBRUARY 2016', { pageNumber: 2, x: 0.792, y: 0.0359, width: 0.123 }),
      textLine('properties of space-time in the strong-field regime', { pageNumber: 2, x: 0.085, y: 0.061, width: 0.4 }),
      textLine('nonlinear dynamics of highly disturbed black holes.', { pageNumber: 2, x: 0.085, y: 0.076, width: 0.4 }),
      textLine('II. OBSERVATION', { pageNumber: 2, x: 0.21, y: 0.13, width: 0.15 }),
      textLine('On September 14, 2015 at 09:50:45 UTC, the LIGO', { pageNumber: 2, x: 0.102, y: 0.152, width: 0.383 }),
      textLine('Hanford, WA, and Livingston, LA, observatories detected', { pageNumber: 2, x: 0.085, y: 0.168, width: 0.4 }),
      textLine('the coincident signal GW150914 shown in Fig. 1.', { pageNumber: 2, x: 0.515, y: 0.061, width: 0.4 }),
      textLine('matched-filter analyses that use relativistic models', { pageNumber: 2, x: 0.515, y: 0.122, width: 0.4 }),
      textLine('pact binary waveforms [44] recovered GW150914 as the', { pageNumber: 2, x: 0.515, y: 0.137, width: 0.4 }),
      textLine('most significant event from each detector observed', { pageNumber: 2, x: 0.515, y: 0.152, width: 0.4 }),
      textLine('FIG. 1. The gravitational-wave event GW150914 observed by LIGO.', { pageNumber: 2, x: 0.085, y: 0.71, width: 0.83 }),
    ];

    // Simulate an overly tall assetExtractor cropRect intruding over running header & prose
    const result = await detectPageLayoutZones(page, lines, {
      docIsTwoCol: true,
      assets: [
        {
          key: 'fig-1',
          kind: 'figure',
          label: 'Figure 1',
          caption: 'FIG. 1.',
          pageNumber: 2,
          imageUrl: '',
          cropRect: { x: 0.08, y: 0.038, width: 0.84, height: 0.66 },
        },
      ],
    });
    expect(result.isTwoCol).toBe(true);
    expect(result.figureRects).toHaveLength(1);
    // Must stay strictly below the running header (y=0.047) AND the last prose line above the figure (y=0.181)
    expect(result.figureRects[0].y).toBeGreaterThan(0.18);
  });

  it('guards flush-left prose tails above numbered equations (Energy p17) and flush-left prose lines with math symbols (LIGO p7)', async () => {
    const page = mockOpPage(17, [], []);
    const lines: TextLine[] = [
      textLine('residential price [61] less the annual share for transmission and distribution', {
        pageNumber: 17,
        x: 0.118,
        y: 0.333,
        width: 0.765,
      }),
      textLine('cash are', { pageNumber: 17, x: 0.118, y: 0.349, width: 0.058 }),
      { ...textLine('Ct = hF + (1 − h)λt,', { pageNumber: 17, x: 0.178, y: 0.376, width: 0.151 }), hasMathFontOrPua: true },
      textLine('(9)', { pageNumber: 17, x: 0.864, y: 0.376, width: 0.021 }),
    ];
    const eqResult = await detectPageLayoutZones(page, lines, { docIsTwoCol: false });
    const eq9 = eqResult.zones.find((z) => z.kind === 'equation');
    expect(eq9).toBeDefined();
    // Flush-left "cash are" at y=0.349..0.361 must NOT be swallowed by Eq (9) at y=0.376
    expect(eq9!.rect.y).toBeGreaterThan(0.365);

    // LIGO p7 flush-left continuation line with math glyph must NOT become a centered display equation
    const ligoPage = mockOpPage(7, [], []);
    const ligoLines: TextLine[] = [
      ...[0.75, 0.766, 0.782, 0.797, 0.813].map((y) =>
        textLine('Across the three search classes this bound is 1 in 203 000 years.', {
          pageNumber: 7,
          x: 0.085,
          y,
          width: 0.4,
        }),
      ),
      {
        ...textLine('< 2 × 10−7, corresponding to 5.1σ.', {
          pageNumber: 7,
          x: 0.085,
          y: 0.828,
          width: 0.242,
        }),
        hasMathFontOrPua: true,
      },
      ...[0.75, 0.766, 0.782, 0.797, 0.813].map((y) =>
        textLine('Right column prose establishing two-column page geometry cleanly.', {
          pageNumber: 7,
          x: 0.515,
          y,
          width: 0.4,
        }),
      ),
    ];
    const ligoZones = await detectPageLayoutZones(ligoPage, ligoLines, { docIsTwoCol: true });
    expect(ligoZones.zones.filter((z) => z.kind === 'equation')).toHaveLength(0);
  });

  it('absorbs panel tags (a, b) and decimal quantity callouts ("38.9 GW announced") above charts instead of treating them as heading barriers', async () => {
    const page = mockOpPage(
      3,
      [OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore],
      [[], [760, 0, 0, 340, 120, 235], ['energy_fig1'], []],
    );
    const lines: TextLine[] = [
      textLine('a', { pageNumber: 3, x: 0.19, y: 0.215, width: 0.009 }),
      textLine('b', { pageNumber: 3, x: 0.42, y: 0.215, width: 0.009 }),
      textLine('38.9 GW announced', { pageNumber: 3, x: 0.193, y: 0.227, width: 0.093 }),
      textLine('120', { pageNumber: 3, x: 0.428, y: 0.233, width: 0.017 }),
      textLine('Fig. 1 | Nearly flat 38.9 GW data-centre demand and supply expansion.', {
        pageNumber: 3,
        x: 0.12,
        y: 0.6,
        width: 0.76,
      }),
    ];
    const result = await detectPageLayoutZones(page, lines, { docIsTwoCol: false });
    expect(result.figureRects).toHaveLength(1);
    expect(result.figureRects[0].y).toBeLessThanOrEqual(0.216);
  });

  it('rejects stacked math-fraction equations (LIGO p.3 chirp mass) from borderless tables and classifies them as equations', async () => {
    // Fraction bars for c^3 / G and 5 / 96 (mathBars: width < 0.06) + main fraction bar (width = 0.0927)
    const page = mockOpPage(
      3,
      [
        OPS.constructPath,
        OPS.fill,
        OPS.constructPath,
        OPS.fill,
        OPS.constructPath,
        OPS.fill,
      ],
      [
        [[OPS.rectangle], [165.4, 400.4, 92.7, 0.6], [165.4, 400.4, 258.1, 401.0]],
        [],
        [[OPS.rectangle], [281.0, 400.4, 15.2, 0.6], [281.0, 400.4, 296.2, 401.0]],
        [],
        [[OPS.rectangle], [307.9, 400.4, 17.1, 0.6], [307.9, 400.4, 325.0, 401.0]],
        [],
      ],
    );
    const lines: TextLine[] = [
      // Left-column prose above and below
      ...[0.28, 0.296, 0.312, 0.328, 0.344].map((y) =>
        textLine('the lower frequencies, such evolution is characterized by', {
          pageNumber: 3,
          x: 0.085,
          y,
          width: 0.4,
        }),
      ),
      textLine('the chirp mass [11]', { pageNumber: 3, x: 0.085, y: 0.3515, width: 0.1356 }),
      // Right-column prose establishing two-column layout
      ...[0.54, 0.556, 0.572, 0.588, 0.604].map((y) =>
        textLine('Right column prose establishing two-column PRL layout cleanly.', {
          pageNumber: 3,
          x: 0.515,
          y,
          width: 0.4,
        }),
      ),
      // Stacked chirp-mass equation fragments (overlapping vertical y-bands)
      { ...textLine('3 \u0014', { pageNumber: 3, x: 0.2893, y: 0.3721, width: 0.0186 }), rect: { x: 0.2893, y: 0.3721, width: 0.0186, height: 0.0183 } },
      { ...textLine('\u0015', { pageNumber: 3, x: 0.4158, y: 0.3721, width: 0.0089 }), rect: { x: 0.4158, y: 0.3721, width: 0.0089, height: 0.0133 } },
      { ...textLine('3=5', { pageNumber: 3, x: 0.229, y: 0.3811, width: 0.018 }), rect: { x: 0.229, y: 0.3811, width: 0.018, height: 0.0093 } },
      { ...textLine('ðm_1 m_2Þ', { pageNumber: 3, x: 0.1758, y: 0.3817, width: 0.0532 }), rect: { x: 0.1758, y: 0.3817, width: 0.0532, height: 0.0159 } },
      { ...textLine('c', { pageNumber: 3, x: 0.281, y: 0.3817, width: 0.0084 }), rect: { x: 0.281, y: 0.3817, width: 0.0084, height: 0.0133 } },
      { ...textLine('5 −8=3 −11=3 _', { pageNumber: 3, x: 0.3122, y: 0.3817, width: 0.1017 }), rect: { x: 0.3122, y: 0.3817, width: 0.1017, height: 0.019 }, hasMathFontOrPua: true },
      { ...textLine('3=5', { pageNumber: 3, x: 0.4247, y: 0.3821, width: 0.018 }), rect: { x: 0.4247, y: 0.3821, width: 0.018, height: 0.0093 } },
      { ...textLine('M 1⁄4', { pageNumber: 3, x: 0.1222, y: 0.3907, width: 0.0385 }), rect: { x: 0.1222, y: 0.3907, width: 0.0385, height: 0.0133 } },
      { ...textLine('1=5 1⁄4', { pageNumber: 3, x: 0.2395, y: 0.3907, width: 0.0367 }), rect: { x: 0.2395, y: 0.3907, width: 0.0367, height: 0.0184 } },
      { ...textLine('π', { pageNumber: 3, x: 0.3278, y: 0.3907, width: 0.0086 }), rect: { x: 0.3278, y: 0.3907, width: 0.0086, height: 0.0133 } },
      { ...textLine('f', { pageNumber: 3, x: 0.3641, y: 0.3907, width: 0.0089 }), rect: { x: 0.3641, y: 0.3907, width: 0.0089, height: 0.0133 } },
      { ...textLine('f', { pageNumber: 3, x: 0.4064, y: 0.3907, width: 0.0089 }), rect: { x: 0.4064, y: 0.3907, width: 0.0089, height: 0.0133 } },
      { ...textLine(';', { pageNumber: 3, x: 0.4435, y: 0.3907, width: 0.0046 }), rect: { x: 0.4435, y: 0.3907, width: 0.0046, height: 0.0133 } },
      { ...textLine('G 96', { pageNumber: 3, x: 0.2822, y: 0.3998, width: 0.0429 }), rect: { x: 0.2822, y: 0.3998, width: 0.0429, height: 0.0133 } },
      { ...textLine('ðm_1 þ m_2Þ', { pageNumber: 3, x: 0.1654, y: 0.4005, width: 0.074 }), rect: { x: 0.1654, y: 0.4005, width: 0.074, height: 0.0159 } },
      textLine('where f and f_ are the observed frequency and its time', {
        pageNumber: 3,
        x: 0.085,
        y: 0.4283,
        width: 0.4002,
      }),
    ];

    const result = await detectPageLayoutZones(page, lines, { docIsTwoCol: true });
    expect(result.zones.filter((z) => z.kind === 'table')).toHaveLength(0);
    const eqZones = result.zones.filter((z) => z.kind === 'equation');
    expect(eqZones).toHaveLength(1);
    expect(eqZones[0].rect.x).toBeLessThan(0.13);
    expect(eqZones[0].rect.y).toBeLessThan(0.375);
    expect(eqZones[0].rect.width).toBeGreaterThan(0.31);
    expect(eqZones[0].rect.height).toBeGreaterThan(0.04);
  });

  it('rejects inline prose-math fragments (LIGO p.1 abstract uncertainties & p.6 inline radical ", where E_c is the dimensionless") while keeping real display equations', async () => {
    // 1) LIGO p.1 abstract inline uncertainty subscripts overlapping full-width prose + inline ", with 3.0..."
    const p1Page = mockOpPage(1, [], []);
    const p1Lines: TextLine[] = [
      textLine(
        'In the source frame, the initial black hole masses are 36+5 M⊙ and 29+4 M⊙, and the final black hole mass is',
        { pageNumber: 1, x: 0.173, y: 0.267, width: 0.654 },
      ),
      {
        ...textLine('62+4 M⊙, with 3.0+0.5 M⊙ c2 radiated in gravitational waves. All uncertainties define 90% intervals.', {
          pageNumber: 1,
          x: 0.173,
          y: 0.284,
          width: 0.654,
        }),
        hasMathFontOrPua: true,
      },
      { ...textLine('−4', { pageNumber: 1, x: 0.189, y: 0.292, width: 0.013 }), hasMathFontOrPua: true },
      { ...textLine('−0.5', { pageNumber: 1, x: 0.285, y: 0.292, width: 0.021 }), hasMathFontOrPua: true },
      // Standalone indented inline prose clause fragment with ", with 3.0..."
      {
        ...textLine('2^{+4}_{-4} M_\\odot, with 3.0^{+0.5}_{-0.5}', {
          pageNumber: 1,
          x: 0.22,
          y: 0.42,
          width: 0.24,
        }),
        hasMathFontOrPua: true,
      },
      textLine('These observations demonstrate the existence of binary stellar-mass black hole systems.', {
        pageNumber: 1,
        x: 0.173,
        y: 0.301,
        width: 0.654,
      }),
    ];
    const p1Result = await detectPageLayoutZones(p1Page, p1Lines, { docIsTwoCol: true });
    expect(p1Result.zones.filter((z) => z.kind === 'equation')).toHaveLength(0);

    // 2) LIGO p.6 inline radical ", where E_c is the dimensionless" in left column
    const p6Page = mockOpPage(6, [], []);
    const p6Lines: TextLine[] = [
      textLine('event is ranked according to the detection statistic', {
        pageNumber: 6,
        x: 0.085,
        y: 0.248,
        width: 0.4,
      }),
      textLine('η_c 1⁄4', { pageNumber: 6, x: 0.085, y: 0.266, width: 0.033 }),
      {
        ...textLine('2Ec=ð1 þ E_n=E_cÞ, where E_c is the dimensionless', {
          pageNumber: 6,
          x: 0.14,
          y: 0.266,
          width: 0.346,
        }),
        hasMathFontOrPua: true,
      },
      textLine('coherent signal energy obtained by cross-correlating the', {
        pageNumber: 6,
        x: 0.085,
        y: 0.282,
        width: 0.4,
      }),
      ...[0.248, 0.266, 0.282, 0.298].map((y) =>
        textLine('Right column body prose establishing two-column geometry cleanly.', {
          pageNumber: 6,
          x: 0.515,
          y,
          width: 0.4,
        }),
      ),
    ];
    const p6Result = await detectPageLayoutZones(p6Page, p6Lines, { docIsTwoCol: true });
    expect(p6Result.zones.filter((z) => z.kind === 'equation')).toHaveLength(0);

    // 3) Genuine unnumbered multi-line display equation with "where head_i = Attention(...)" stays detected!
    const multiHeadPage = mockOpPage(5, [], []);
    const multiHeadLines: TextLine[] = [
      textLine('Multi-head attention allows the model to jointly attend to information from different subspaces.', {
        pageNumber: 5,
        x: 0.176,
        y: 0.125,
        width: 0.648,
      }),
      {
        ...textLine('MultiHead(Q, K, V ) = Concat(head1, ..., headh)W^O', {
          pageNumber: 5,
          x: 0.31,
          y: 0.18,
          width: 0.38,
        }),
        hasMathFontOrPua: true,
      },
      {
        ...textLine('where head_i = Attention(QW_i^Q, KW_i^K, VW_i^V)', {
          pageNumber: 5,
          x: 0.30,
          y: 0.20,
          width: 0.4,
        }),
        hasMathFontOrPua: true,
      },
    ];
    const mhResult = await detectPageLayoutZones(multiHeadPage, multiHeadLines, { docIsTwoCol: false });
    expect(mhResult.zones.filter((z) => z.kind === 'equation')).toHaveLength(1);
  });
});
