import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { TranslatedBlock } from '../../../src/engine/pdfParagraphs';
import type { InlineCitation, GlossaryMention } from '../../../src/types/paper';
import { computeRegionPixelMae, decodePng, sampleCornerBackgroundRgb } from '../pngDiff.mjs';
import {
  computeKendallTau,
  deterministicTranslateText,
  formatMarkdownScorecard,
  intersectionUnionArea,
  scorePaper,
  srgbDeltaE,
  summarizeCorpusScores,
  unionRectsArea,
  wcagContrastRatio,
  type PageEvalInput,
} from '../scoring';

function makeBlock(overrides: Partial<TranslatedBlock> = {}): TranslatedBlock {
  return {
    id: 'p1-all-1',
    pageNumber: 1,
    text: 'We propose a simple architecture achieving 28.4 BLEU in [1] and Fig. 1.',
    translated: '我们提出了一种简洁的架构，在 [1] 和 Fig. 1 中取得了 28.4 BLEU。',
    rect: { x: 0.15, y: 0.55, width: 0.7, height: 0.08 },
    safeSlotRect: { x: 0.15, y: 0.55, width: 0.7, height: 0.08 },
    lineCount: 4,
    isHeading: false,
    isCaption: false,
    column: 'full',
    ...overrides,
  };
}

describe('eval/immersive/scoring', () => {
  it('computes exact union area for overlapping rectangles without double-counting', () => {
    const area = unionRectsArea([
      { x: 0.1, y: 0.1, width: 0.4, height: 0.4 },
      { x: 0.3, y: 0.1, width: 0.4, height: 0.4 },
    ]);
    // Combined width 0.6 * height 0.4 = 0.24 (not 0.16 + 0.16 = 0.32)
    expect(area).toBeCloseTo(0.24, 6);

    const inter = intersectionUnionArea(
      [{ x: 0.2, y: 0.2, width: 0.4, height: 0.2 }],
      [
        { x: 0.1, y: 0.1, width: 0.3, height: 0.4 },
        { x: 0.3, y: 0.1, width: 0.3, height: 0.4 },
      ],
    );
    expect(inter).toBeCloseTo(0.08, 6);
  });

  it('computes Kendall tau rank correlation accurately', () => {
    expect(computeKendallTau([0, 1, 2, 3])).toBe(1);
    expect(computeKendallTau([3, 2, 1, 0])).toBe(-1);
    expect(computeKendallTau([0, 2, 1, 3])).toBeCloseTo(4 / 6, 5);
  });

  it('scores a clean protected page near 100 across M1-M6 and passes ship gate', () => {
    const cite: InlineCitation = {
      id: 'c1',
      kind: 'reference',
      rawText: '[1]',
      targetKeys: ['ref-1'],
      pageNumber: 1,
      rect: { x: 0.4, y: 0.57, width: 0.03, height: 0.015 },
      lineY: 0.57,
    };
    const gloss: GlossaryMention = {
      id: 'g1',
      term: 'BLEU',
      rawText: 'BLEU',
      pageNumber: 1,
      rect: { x: 0.35, y: 0.57, width: 0.04, height: 0.015 },
    };

    const captionBlock = makeBlock({
      id: 'p1-cap-1',
      isCaption: true,
      text: 'Figure 1: Model architecture overview.',
      translated: '图 1：模型架构概览。',
      rect: { x: 0.15, y: 0.42, width: 0.7, height: 0.03 },
      safeSlotRect: { x: 0.15, y: 0.42, width: 0.7, height: 0.035 },
      lineCount: 1,
    });

    const bodyBlock = makeBlock({
      id: 'p1-body-1',
      segments: [
        { kind: 'text', text: '我们提出了一种简洁的架构，取得了 28.4 ' },
        { kind: 'glossary', term: 'BLEU', label: 'BLEU', mention: gloss },
        { kind: 'text', text: ' ' },
        { kind: 'citation', citation: cite, label: '[1]' },
      ],
    });

    const page: PageEvalInput = {
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      isTwoColExpected: false,
      blocks: [captionBlock, bodyBlock],
      figureZones: [{ x: 0.2, y: 0.1, width: 0.6, height: 0.3 }],
      structZones: [{ x: 0.2, y: 0.7, width: 0.6, height: 0.12 }],
      captionTargets: [
        { key: 'fig-1', rect: captionBlock.rect, text: captionBlock.text },
      ],
      bodyProseLines: [
        { rect: { x: 0.15, y: 0.56, width: 0.7, height: 0.015 }, text: bodyBlock.text },
      ],
      excludedProseGuards: [
        { id: 'guard-1', label: 'Main body', rect: bodyBlock.rect, mustBeTranslated: true },
      ],
      forbiddenLabelLeaks: ['Scaled Dot-Product Attention'],
      citations: [cite],
      glossaryMentions: [gloss],
      hasAutoFit: true,
    };

    const report = scorePaper({
      paperId: 'clean-paper',
      title: 'Clean Paper',
      domain: 'NLP',
      pages: [page],
      proofSummary: {
        paperId: 'clean-paper',
        meanChartPixelMaePct: 0,
        maxChartPixelMaePct: 0,
        meanSeamDeltaE: 0.4,
        minWcagContrast: 12.5,
        domOverflowCount: 0,
        domBlockCount: 2,
        minFontPx: 11,
      },
    });

    expect(report.metrics.M1).toBe(100);
    expect(report.metrics.M2).toBe(100);
    expect(report.metrics.M3).toBe(100);
    expect(report.metrics.M4).toBe(100);
    expect(report.metrics.M5).toBe(100);
    expect(report.metrics.M6).toBe(100);
    expect(report.metrics.S_total).toBe(100);
    expect(report.passed).toBe(true);
  });

  it('heavily penalizes figure occlusion, table/eq leaks, ref leakage, and citation/glossary loss', () => {
    const cite1: InlineCitation = {
      id: 'c1',
      kind: 'reference',
      rawText: '[1]',
      targetKeys: ['ref-1'],
      pageNumber: 1,
      rect: { x: 0.25, y: 0.56, width: 0.02, height: 0.014 },
      lineY: 0.56,
    };
    const cite2: InlineCitation = {
      ...cite1,
      id: 'c2',
      rect: { x: 0.45, y: 0.56, width: 0.02, height: 0.014 },
    };
    const gloss: GlossaryMention = {
      id: 'g1',
      term: 'MLP',
      rawText: 'MLP',
      pageNumber: 1,
      rect: { x: 0.35, y: 0.56, width: 0.03, height: 0.014 },
    };

    const page: PageEvalInput = {
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      isTwoColExpected: true,
      blocks: [
        // Chart label leak sitting inside figure zone!
        makeBlock({
          id: 'p1-chart-leak',
          text: 'North 18.5 GW South 9.8 GW',
          translated: '北部 18.5 GW 南部 9.8 GW',
          rect: { x: 0.2, y: 0.15, width: 0.3, height: 0.12 },
          safeSlotRect: undefined,
          column: undefined,
        }),
        // Table cell leak sitting inside table zone!
        makeBlock({
          id: 'p1-tab-leak',
          text: 'method',
          translated: '方法',
          rect: { x: 0.2, y: 0.72, width: 0.25, height: 0.06 },
          safeSlotRect: undefined,
          isHeading: true,
        }),
        // Cross-gutter block + duplicate citations + lost glossary (no rich segments)
        makeBlock({
          id: 'p1-cross',
          text: 'Body text with MLP and [1] and [1] crossing gutter.',
          translated: '正文内容跨越双栏中缝。',
          rect: { x: 0.1, y: 0.54, width: 0.8, height: 0.06 },
          safeSlotRect: undefined,
        }),
        // Reference section leak
        makeBlock({
          id: 'p1-ref-leak',
          text: '[1] Vaswani et al. Attention Is All You Need.',
          translated: '[1] Vaswani 等人。',
          rect: { x: 0.1, y: 0.88, width: 0.38, height: 0.04 },
          safeSlotRect: undefined,
        }),
      ],
      figureZones: [{ x: 0.15, y: 0.1, width: 0.6, height: 0.25 }],
      structZones: [{ x: 0.15, y: 0.7, width: 0.6, height: 0.12 }],
      captionTargets: [
        { key: 'fig-1', rect: { x: 0.15, y: 0.37, width: 0.6, height: 0.03 }, text: 'Fig. 1.' },
      ],
      bodyProseLines: [
        { rect: { x: 0.1, y: 0.55, width: 0.38, height: 0.015 }, text: 'Body line 1' },
      ],
      excludedProseGuards: [],
      forbiddenLabelLeaks: ['North 18.5 GW', 'method'],
      citations: [cite1, cite2],
      glossaryMentions: [gloss],
      refRange: { startPage: 1, startY: 0.85, endPage: 1, endY: 1.0 },
      hasAutoFit: false,
    };

    const report = scorePaper({
      paperId: 'broken-paper',
      title: 'Broken Paper',
      domain: 'CV',
      pages: [page],
      staticThemeAudit: {
        hasCalibratedSurfaceVar: false,
        hasKeepFigureColorBlit: false,
        maxSeamDeltaE: 4.8,
        minWcagContrast: 11,
      },
    });

    expect(report.metrics.M1).toBeLessThan(30);
    expect(report.metrics.M2).toBeLessThan(50);
    expect(report.details.m4.refLeakBlocks).toBe(1);
    expect(report.details.m5.citationDedupDrops).toBe(1);
    expect(report.details.m5.glossaryRecall).toBe(0);
    expect(report.metrics.S_total).toBeLessThan(55);
    expect(report.passed).toBe(false);

    const summary = summarizeCorpusScores([report]);
    expect(summary.gates.allPassed).toBe(false);
    const md = formatMarkdownScorecard(summary);
    expect(md).toContain('broken-paper');
    expect(md).toContain('FAIL');
  });

  it('preserves token anchors and numbers in deterministicTranslateText and computes color metrics', () => {
    const out = deterministicTranslateText(
      'We obtain 28.4 BLEU with [[C0]] and [[G0]] in O(n^2) time.',
      1.25,
    );
    expect(out).toContain('[[C0]]');
    expect(out).toContain('[[G0]]');
    expect(out).toContain('28.4');
    expect(out).toContain('O(n^2)');

    expect(wcagContrastRatio([28, 25, 23], [255, 255, 255])).toBeGreaterThan(14);
    expect(srgbDeltaE([35, 35, 35], [35, 35, 35])).toBe(0);
    expect(srgbDeltaE([30, 29, 27], [35, 35, 35])).toBeGreaterThan(1.5);
  });

  it('decodes synthetic RGBA PNG buffers and computes exact ChartPixelMAE inside protected regions', () => {
    const buildPng = (w: number, h: number, rgba: Uint8Array) => {
      const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        const typeBuf = Buffer.from(type, 'ascii');
        const crc = Buffer.alloc(4); // decoder does not require CRC check for synthetic test
        return Buffer.concat([len, typeBuf, data, crc]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8; // bitDepth
      ihdr[9] = 6; // RGBA
      const raw = Buffer.alloc((w * 4 + 1) * h);
      for (let y = 0; y < h; y++) {
        raw[y * (w * 4 + 1)] = 0; // filter None
        Buffer.from(rgba.subarray(y * w * 4, (y + 1) * w * 4)).copy(raw, y * (w * 4 + 1) + 1);
      }
      return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    };

    const w = 40;
    const h = 40;
    const base = new Uint8Array(w * h * 4).fill(255);
    const modifiedOutside = new Uint8Array(base);
    // Paint overlay text ONLY in bottom half (y >= 24)
    for (let y = 24; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        modifiedOutside[off] = 20;
        modifiedOutside[off + 1] = 20;
        modifiedOutside[off + 2] = 20;
      }
    }

    const decodedOff = decodePng(buildPng(w, h, base));
    const decodedClean = decodePng(buildPng(w, h, modifiedOutside));

    const protectedTop = [{ x: 0.1, y: 0.1, width: 0.8, height: 0.4 }];
    const cleanDiff = computeRegionPixelMae(decodedOff, decodedClean, protectedTop);
    expect(cleanDiff.totalPixels).toBeGreaterThan(0);
    expect(cleanDiff.maePct).toBe(0);
    expect(cleanDiff.changedPixelPct).toBe(0);
    expect(sampleCornerBackgroundRgb(decodedOff)).toEqual([255, 255, 255]);

    // Now corrupt the protected top region to pure black -> MAE should be 100%
    const corrupted = new Uint8Array(base);
    for (let y = 0; y < 22; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        corrupted[off] = 0;
        corrupted[off + 1] = 0;
        corrupted[off + 2] = 0;
      }
    }
    const badDiff = computeRegionPixelMae(decodedOff, decodePng(buildPng(w, h, corrupted)), protectedTop);
    expect(badDiff.maePct).toBe(100);
    expect(badDiff.changedPixelPct).toBe(100);
  });
});
