import { describe, expect, it, vi } from 'vitest';
import { getDocument, type PDFPageProxy } from 'pdfjs-dist';
import {
  computePdfFingerprint,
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
});

describe('PDF fingerprint', () => {
  it('hashes the entire visible byte range through 2 MiB, independent of the filename', async () => {
    const storage = new Uint8Array(2 * 1024 * 1024 + 2);
    const view = storage.subarray(1, -1);
    view[400] = 123;
    const expected = '1b6fab299452f572dbdd8fcc652218045b4719522c0f86e128bd782250a8e671';
    expect(await computePdfFingerprint(view, 'first.pdf')).toBe(expected);
    expect(await computePdfFingerprint(view.slice().buffer, 'renamed.pdf')).toBe(expected);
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
    expect(await computePdfFingerprint(bytes)).toBe(expected);
    bytes[chunk] = 44; // Outside all three samples.
    expect(await computePdfFingerprint(bytes)).toBe(expected);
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
    expect(await loadReaderPdf(source.buffer, 'test.pdf')).toEqual({ doc, paperHash: expected });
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
