import { describe, expect, it, vi } from 'vitest';
import { getDocument, type PDFPageProxy } from 'pdfjs-dist';
import {
  computePdfFingerprint,
  computeLegacyFingerprint,
  estimateGlyphWidthWeight,
  extractPageLines,
  loadPdfDocument,
  loadReaderPdf,
  textLinesFromRow,
} from '../pdfLoader';
import { detectCitations } from '../citationDetector';
import { annotationDoc } from './fixtures';

vi.mock('pdfjs-dist', () => ({
  getDocument: vi.fn(), GlobalWorkerOptions: {},
  Util: { transform: (_identity: number[], item: number[]) => item },
}));

it('retains font size and true baseline across separately positioned PDF citation glyphs', async () => {
  const page = {
    getViewport: () => ({ width: 1000, height: 1000, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
    getTextContent: async () => ({ items: [
      { str: 'Evidence', width: 65, transform: [12, 0, 0, 12, 80, 200] },
      { str: '14', width: 9, transform: [8, 0, 0, 8, 147, 195] },
    ] }),
  } as unknown as PDFPageProxy;
  const lines = await extractPageLines(page, 1);
  expect(lines.map(line => line.text)).toEqual(['Evidence14']);
  expect(lines[0].chars[8]).toMatchObject({ ch: '1', fontHeight: 0.008, baselineY: 0.195 });
  const result = await detectCitations(annotationDoc(), { 1: lines }, {
    referencesMap: { 'ref-14': { key: 'ref-14', index: 14, pageNumber: 3, rawText: 'Work.' } },
  });
  expect(result[1].map(c => [c.rawText, c.targetKeys])).toEqual([['14', ['ref-14']]]);
});

describe('extractPageLines geometry and normalization hardening', () => {
  const mockPage = (items: object[], styles?: Record<string, { fontFamily?: string }>) =>
    ({
      getViewport: () => ({ width: 1000, height: 1000, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
      getTextContent: async () => ({ items, styles }),
    }) as unknown as PDFPageProxy;

  it('filters 90-degree rotated margin stamps while keeping horizontal body text and column rules unchanged', async () => {
    const page = mockPage([
      // 90-degree rotated arXiv stamp: tx = [0, -12, 12, 0, 52, 680]
      { str: 'arXiv:1512.03385v1 [cs.CV] 10 Dec 2015', width: 220, transform: [0, -12, 12, 0, 52, 680] },
      // Horizontal right-column body line
      { str: 'such degradation is not caused by overfitting', width: 320, transform: [10, 0, 0, 10, 510, 680] },
    ]);
    const lines = await extractPageLines(page, 1);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe('such degradation is not caused by overfitting');
    // TextLine.column rule remains unchanged (width <= 0.62 && centerX >= 0.5 -> 'right')
    expect(lines[0].column).toBe('right');
  });

  it('records hasMathFontOrPua before NFKC normalization and normalizes Kangxi radicals while preserving superscripts', async () => {
    const page = mockPage(
      [
        // Kangxi radical '⼀' (U+2F00) + ligature 'ﬁ' + Unicode superscript '¹⁴'
        { str: '⼀个ﬁ测试¹⁴', width: 120, transform: [12, 0, 0, 12, 100, 120], fontName: 'g_f1' },
        // Mathematical italic '𝑁' (U+1D441) gets NFKC'd to 'N', but hasMathFontOrPua must stay true
        { str: '𝑁 = 4', width: 60, transform: [12, 0, 0, 12, 350, 220], fontName: 'g_f2' },
        // CMap PUA glyph + CMMI font name
        { str: '\uE001x', width: 40, transform: [12, 0, 0, 12, 350, 320], fontName: 'CMMI10' },
      ],
      { g_f1: { fontFamily: 'sans-serif' }, g_f2: { fontFamily: 'serif' } },
    );
    const lines = await extractPageLines(page, 1);
    expect(lines[0].text).toBe('一个fi测试¹⁴');
    expect(lines[0].hasMathFontOrPua).toBe(false);
    expect(lines[1].text).toBe('N = 4');
    expect(lines[1].hasMathFontOrPua).toBe(true);
    expect(lines[2].hasMathFontOrPua).toBe(true);
  });

  it('splits non-superscript axis-tick glue while preserving superscript citations and 1-col math kerning', () => {
    // Axis tick with smaller font and wide gap ("price" + "0.25")
    const tickSplit = textLinesFromRow(
      [
        { text: 'Incremental residential price', x: 0.14, y: 0.25, width: 0.17, height: 0.012, baseline: 0.262 },
        { text: '0.25', x: 0.322, y: 0.254, width: 0.022, height: 0.008, baseline: 0.262 },
      ],
      10,
      false,
    );
    expect(tickSplit.map((l) => l.text)).toEqual(['Incremental residential price', '0.25']);

    // Baseline jump split across gap > 0.006
    const baseSplit = textLinesFromRow(
      [
        { text: 'detectors', x: 0.1, y: 0.79, width: 0.08, height: 0.012, baseline: 0.802 },
        { text: '-0.4', x: 0.188, y: 0.783, width: 0.02, height: 0.009, baseline: 0.792 },
      ],
      2,
      false,
    );
    expect(baseSplit.map((l) => l.text)).toEqual(['detectors', '-0.4']);

    // Same-font 1-col inline math kerning gap stays unified (e.g., around $d_k$)
    const mathMerge = textLinesFromRow(
      [
        { text: 'dimension', x: 0.17, y: 0.4, width: 0.09, height: 0.012, baseline: 0.412 },
        { text: 'dk', x: 0.284, y: 0.4, width: 0.018, height: 0.012, baseline: 0.412 },
        { text: 'and values', x: 0.322, y: 0.4, width: 0.09, height: 0.012, baseline: 0.412 },
      ],
      4,
      false,
    );
    expect(mathMerge.map((l) => l.text)).toEqual(['dimension dk and values']);

    // Never bridges a 2-column center gutter even when twoColumnPage is false
    const gutterSplit = textLinesFromRow(
      [
        { text: 'Left: the', x: 0.42, y: 0.796, width: 0.048, height: 0.011, baseline: 0.807 },
        { text: '18-layer plain net is of a similar form', x: 0.505, y: 0.795, width: 0.38, height: 0.011, baseline: 0.806 },
      ],
      4,
      false,
    );
    expect(gutterSplit).toHaveLength(2);
  });

  it('assigns subscript boxes to their parent line rather than the following body line', async () => {
    const page = mockPage([
      { str: '6.9', width: 20, transform: [12, 0, 0, 12, 300, 788] },
      { str: '−0.4', width: 18, transform: [8.4, 0, 0, 8.4, 322, 791.5] },
      { str: 'amount and inverted (to account for the detectors', width: 312, transform: [12, 0, 0, 12, 85, 802] },
    ]);
    const lines = await extractPageLines(page, 2);
    expect(lines.some((l) => l.text.includes('detectors−0.4') || l.text.includes('detectors-0.4'))).toBe(false);
    expect(lines.some((l) => l.text.includes('amount and inverted'))).toBe(true);
  });

  it('snaps hanging TeX radicals to their radicands and formats lowered single-letter subscripts', async () => {
    // Mirrors attention.pdf p.4 lines 0.4776 & 0.4914: hanging √ sits ~0.78*h above its radicand d
    const page = mockPage([
      { str: 'queries and keys of dimension', width: 198, transform: [12.58, 0, 0, 12.58, 176.5, 490.2] },
      { str: 'd', width: 8.5, transform: [12.58, 0, 0, 12.58, 378.5, 490.2] },
      { str: 'k', width: 6.9, transform: [8.81, 0, 0, 8.81, 387.0, 492.1] },
      { str: ', and values of dimension', width: 166.7, transform: [12.58, 0, 0, 12.58, 395.0, 490.2] },
      { str: 'd', width: 8.5, transform: [12.58, 0, 0, 12.58, 565.8, 490.2] },
      { str: 'v', width: 6.5, transform: [8.81, 0, 0, 8.81, 574.3, 492.1] },
      { str: '. We compute', width: 90, transform: [12.58, 0, 0, 12.58, 582.0, 490.2] },
      { str: 'query with all keys, divide each by', width: 228, transform: [12.58, 0, 0, 12.58, 176.5, 504.0] },
      { str: '√', width: 13.56, transform: [12.58, 0, 0, 12.58, 408.58, 494.2] },
      { str: 'd', width: 8.48, transform: [12.58, 0, 0, 12.58, 422.14, 504.0] },
      { str: 'k', width: 6.92, transform: [8.81, 0, 0, 8.81, 430.61, 505.86] },
      { str: ', and apply a softmax', width: 160, transform: [12.58, 0, 0, 12.58, 438.62, 504.0] },
    ]);
    const lines = await extractPageLines(page, 4);
    expect(lines.map((l) => l.text)).toEqual([
      'queries and keys of dimension d_k, and values of dimension d_v. We compute',
      'query with all keys, divide each by √d_k, and apply a softmax',
    ]);
    for (const line of lines) {
      expect(line.chars.length).toBe(line.text.length);
    }
  });

  it('reconstructs inline stacked fractions (1/√d_k) without misclassifying W_i^Q super+subscripts', async () => {
    const page = mockPage([
      // Inline stacked fraction mirroring attention.pdf p.4 y=0.7614
      { str: 'extremely small gradients', width: 168, transform: [12.58, 0, 0, 12.58, 176.47, 773.98] },
      { str: '4', width: 5.7, transform: [8.81, 0, 0, 8.81, 348.49, 769.42] },
      { str: '. To counteract this effect, we scale the dot products by', width: 359, transform: [12.58, 0, 0, 12.58, 355.0, 773.98] },
      { str: '1', width: 6.49, transform: [8.81, 0, 0, 8.81, 729.19, 769.03] },
      { str: '√', width: 10.69, transform: [8.81, 0, 0, 8.81, 720.15, 772.45] },
      { str: 'd', width: 6.78, transform: [8.81, 0, 0, 8.81, 730.84, 779.3] },
      { str: 'k', width: 6.17, transform: [6.29, 0, 0, 6.29, 737.62, 780.63] },
      { str: '.', width: 4.07, transform: [12.58, 0, 0, 12.58, 746.69, 773.98] },
      // Simultaneous super+subscript variable W_i^Q on another line must NOT turn into W Q/i
      { str: 'Where the projections are parameter matrices', width: 287.9, transform: [12.58, 0, 0, 12.58, 175.71, 269.33] },
      { str: 'W', width: 15.37, transform: [12.58, 0, 0, 12.58, 467.15, 269.33] },
      { str: 'Q', width: 10.25, transform: [8.81, 0, 0, 8.81, 484.78, 263.28] },
      { str: 'i', width: 4.61, transform: [8.81, 0, 0, 8.81, 482.52, 272.83] },
      { str: 'and matrix', width: 70, transform: [12.58, 0, 0, 12.58, 500.0, 269.33] },
    ]);
    const lines = await extractPageLines(page, 4);
    const fracLine = lines.find((l) => l.text.includes('dot products by'));
    expect(fracLine?.text).toBe('extremely small gradients4. To counteract this effect, we scale the dot products by 1/√d_k.');
    expect(fracLine?.chars.length).toBe(fracLine?.text.length);

    const wLine = lines.find((l) => l.text.includes('parameter matrices'));
    expect(wLine?.text).toContain('W_iQ');
    expect(wLine?.text).not.toContain('Q/i');
  });

  it('coalesces inline CMEX summation limits (∑_{i=1}^{d_k}) without stealing q_i subscript', async () => {
    const page = mockPage([
      { str: 'Then their dot product, q · k =', width: 190, transform: [11.32, 0, 0, 11.32, 392.18, 909.09] },
      { str: 'P', width: 15.89, transform: [11.32, 0, 0, 11.32, 586.37, 900.6] },
      { str: 'd', width: 6.28, transform: [7.55, 0, 0, 7.55, 602.26, 903.71] },
      { str: 'k', width: 6.17, transform: [6.29, 0, 0, 6.29, 608.53, 905.48] },
      { str: 'i', width: 4.35, transform: [7.55, 0, 0, 7.55, 602.26, 912.55] },
      { str: '=1', width: 15.11, transform: [7.55, 0, 0, 7.55, 606.61, 912.55] },
      { str: 'q', width: 6.73, transform: [11.32, 0, 0, 11.32, 625.04, 909.09] },
      { str: 'i', width: 4.35, transform: [7.55, 0, 0, 7.55, 631.77, 910.35] },
      { str: 'k', width: 7.84, transform: [11.32, 0, 0, 11.32, 636.93, 909.09] },
      { str: 'i', width: 4.36, transform: [7.55, 0, 0, 7.55, 644.77, 910.35] },
      { str: ', has mean 0 and variance', width: 150, transform: [11.32, 0, 0, 11.32, 649.94, 909.09] },
      { str: 'd', width: 7.8, transform: [11.32, 0, 0, 11.32, 804.41, 909.09] },
      { str: 'k', width: 6.45, transform: [7.55, 0, 0, 7.55, 812.21, 910.43] },
      { str: '.', width: 3.65, transform: [11.32, 0, 0, 11.32, 819.68, 909.09] },
    ]);
    const lines = await extractPageLines(page, 4);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe('Then their dot product, q · k = ∑_{i=1}^{d_k} q_i k_i, has mean 0 and variance d_k.');
    expect(lines[0].chars.length).toBe(lines[0].text.length);
  });

  it('distributes multi-character TextItem box.width proportionally across narrow/wide/uppercase/CJK glyphs', () => {
    expect(estimateGlyphWidthWeight('i')).toBe(0.44);
    expect(estimateGlyphWidthWeight(' ')).toBe(0.42);
    expect(estimateGlyphWidthWeight('W')).toBe(1.35);
    expect(estimateGlyphWidthWeight('注')).toBe(1.55);
    expect(estimateGlyphWidthWeight('B')).toBe(1.12);
    expect(estimateGlyphWidthWeight('a')).toBe(0.92);

    const sample = 'less time to train. Our model achieves 28.4 BLEU on the WMT 2014 English-';
    const boxX = 0.235;
    const boxW = 0.532;
    const [line] = textLinesFromRow(
      [{ text: sample, x: boxX, y: 0.615, width: boxW, height: 0.013, baseline: 0.628 }],
      1,
      false,
    );

    expect(line.chars.length).toBe(sample.length);
    const totalCharWidth = line.chars.reduce((s, c) => s + c.rect.width, 0);
    expect(totalCharWidth).toBeCloseTo(boxW, 6);
    expect(line.chars[0].rect.x).toBeCloseTo(boxX, 6);
    const last = line.chars[line.chars.length - 1];
    expect(last.rect.x + last.rect.width).toBeCloseTo(boxX + boxW, 6);

    // Narrow prefix shifts "BLEU" left vs uniform division and widens uppercase "BLEU"
    const idx = sample.indexOf('BLEU');
    const bleuStart = line.chars[idx].rect.x;
    const bleuEnd = line.chars[idx + 3].rect.x + line.chars[idx + 3].rect.width;
    const bleuWidth = bleuEnd - bleuStart;
    const uniformStart = boxX + (idx / sample.length) * boxW;
    const uniformWidth = (4 / sample.length) * boxW;

    expect(bleuStart).toBeLessThan(uniformStart - 0.01);
    expect(bleuWidth).toBeGreaterThan(uniformWidth * 1.25);
  });
});

describe('PDF fingerprint', () => {
  it('hashes the entire visible byte range through 2 MiB, independent of the filename', async () => {
    const storage = new Uint8Array(2 * 1024 * 1024 + 2);
    const view = storage.subarray(1, -1);
    view[400] = 123;
    const expected = '1b6fab299452f572dbdd8fcc652218045b4719522c0f86e128bd782250a8e671';
    expect(await computePdfFingerprint(view, 'first.pdf')).toBe("v2-" + expected);
    expect(await computePdfFingerprint(view.slice().buffer, 'renamed.pdf')).toBe('v2-' + expected);
  });

  it('hashes the length and three 512 KiB samples of larger inputs', async () => {
    const chunk = 512 * 1024;
    const bytes = new Uint8Array(5 * chunk + 17);
    const middle = Math.floor((bytes.length - chunk) / 2);
    bytes[chunk - 1] = 11;
    bytes[middle] = 22;
    bytes[bytes.length - 1] = 33;
    // SHA-256 of the big-endian uint64 length followed by the three sample windows.
    const expected = '86528238c1c76b1e487bd86bce225f0cad2bef31386995d887d85d318c0b683d';
    expect(await computeLegacyFingerprint(bytes)).toBe(expected);
    const first = await computePdfFingerprint(bytes);
    bytes[chunk] = 44; // Outside all three samples.
    expect(await computeLegacyFingerprint(bytes)).toBe(expected);
    expect(await computePdfFingerprint(bytes)).not.toBe(first);
    expect(await computePdfFingerprint(bytes.subarray(1))).not.toBe(expected);
  });

  it('hashes a sample URL locally', async () => {
    const url = '/samples/attention.pdf';
    expect(await computePdfFingerprint(url)).toBe('552195fc09654f3618785e70a3fe0eddb68ea18eb737b343e2ccd1b88f225b22');
  });

  it('computes the reader hash before pdf.js detaches the supplied bytes', async () => {
    const source = new Uint8Array([1, 7, 12]);
    const expected = 'a08cb7dfcfe38a94aff64739b7953ba48a0c4f75b2544bacf3ed2ac560d6bf01';
    const doc = annotationDoc();
    vi.mocked(getDocument).mockImplementationOnce((options) => {
      const { data } = options as { data: Uint8Array };
      structuredClone(data, { transfer: [data.buffer] });
      return { promise: Promise.resolve(doc) } as ReturnType<typeof getDocument>;
    });
    expect(await loadReaderPdf(source.buffer, 'test.pdf')).toEqual({ doc, paperHash: 'v2-' + expected, legacyHash: expected });
    expect(source.byteLength).toBe(0);
  });

  it('destroys a pending loading task on abort', async () => {
    const controller = new AbortController();
    const destroy = vi.fn(async () => {});
    vi.mocked(getDocument).mockReturnValueOnce({
      promise: new Promise(() => {}), destroy,
    } as unknown as ReturnType<typeof getDocument>);
    const pending = loadPdfDocument('/samples/attention.pdf', controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(destroy).toHaveBeenCalledOnce();
  });
});
