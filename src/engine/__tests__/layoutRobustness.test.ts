import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { describe, it, expect, vi } from 'vitest';
import { extractPageLines } from '../pdfLoader';
import { extractPdfPageBlocks, groupParagraphBlocks } from '../pdfParagraphs';
import { detectPageLayoutZones, suppressRunningMargins } from '../layoutZones';
import { columnRuns } from '../columnGutters';
import { readingOrder } from '../utils';
import { textLine } from './fixtures';
import { mapParsedLayoutToPageZones, runVisualPageLayoutParse } from '../../services/visualLayoutParser';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { DEFAULT_LAYOUT_PARSER_CONFIG } from '../../domain/desktop';

function textItem(str: string, x: number, y: number, width: number) {
  return { str, width: width * 1000, height: 11, transform: [11, 0, 0, 11, x * 1000, y * 1000] };
}
function pdfPage(items: ReturnType<typeof textItem>[]) {
  return {
    pageNumber: 1, getViewport: () => ({ width: 1000, height: 1000, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
    getTextContent: async () => ({ items }), getOperatorList: async () => ({ fnArray: [], argsArray: [] })
  } as unknown as PDFPageProxy;
}

describe('academic page geometry', () => {
  it.each([2, 3])('keeps %i narrow columns in reading order around a spanning title', async count => {
    const width = 0.86 / count - 0.009;
    const items = [textItem('A wide title across every column', 0.08, 0.1, 0.82)];
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < count; col++) items.push(textItem(`Column ${col} contains academic prose line ${row}`,
        0.07 + col * 0.86 / count, 0.25 + row * 0.016, width));
    }
    const page = pdfPage(items);
    const lines = await extractPageLines(page, 1);
    expect(lines).toHaveLength(1 + 6 * count);
    const ordered = readingOrder(lines);
    for (let col = 0; col < count; col++) {
      expect(ordered.slice(1 + col * 6, 1 + (col + 1) * 6).every(l => l.text.startsWith('Column ' + col))).toBe(true);
    }
    const blocks = await extractPdfPageBlocks({ getPage: async () => page } as unknown as PDFDocumentProxy, 1, undefined,
      { lines, refRange: null, docIsTwoCol: true, layoutZones: { pageNumber: 1, isTwoCol: true, zones: [], figureRects: [] } });
    expect(blocks.slice(1).map(b => b.text.slice(0, 8))).toEqual(Array.from({ length: count }, (_, i) => 'Column ' + i));
  });
  it('reads a two-column spanning figure caption without interrupting the third column', () => {
    const lines = [
      textLine('Full page title', { x: 0.08, y: 0.09, width: 0.84 }),
      textLine('Spanning figure caption', { x: 0.08, y: 0.34, width: 0.55 }),
      textLine('First column below figure', { x: 0.08, y: 0.41, width: 0.24 }),
      textLine('Second column below figure', { x: 0.37, y: 0.41, width: 0.24 }),
      textLine('Third column starts here', { x: 0.68, y: 0.2, width: 0.24 }),
      textLine('Third column continues', { x: 0.68, y: 0.41, width: 0.24 }),
    ];
    expect(columnRuns(lines, [0.34, 0.66]).flatMap(run => run.lines)).toEqual(lines);
  });
  it('keeps a smaller numbered footnote separate from the final body line', () => {
    const body = textLine('A final result reported in the paper.', { y: 0.78, width: 0.6 });
    const note = textLine('1 Further details are in the supplement.', { y: 0.794, width: 0.46 });
    note.rect.height = body.rect.height * 0.85;
    expect(groupParagraphBlocks([body, note], 2, 'foot', true).map(block => block.text)).toEqual([body.text, note.text]);
  });
  it('removes rotated arXiv stamps and consecutive review numbers before joining native text runs', async () => {
    const items = Array.from({ length: 5 }, (_, i) => [
      textItem(String(i + 1).padStart(3, '0'), 0.07, 0.2 + i * 0.018, 0.016),
      textItem('The body line continues here.', 0.092, 0.2 + i * 0.018, 0.5),
    ]).flat();
    items.push({ ...textItem('arXiv:2401.12345v2 [cs.CL]', 0.02, 0.4, 0.32), transform: [0, 11, -11, 0, 20, 400] });
    items.push(textItem('________', 0.1, 0.8, 0.2));
    expect((await extractPageLines(pdfPage(items), 1)).map(l => l.text)).toEqual(Array(5).fill('The body line continues here.'));
  });
  it('suppresses repeated marginal text without removing its appearance in the body', () => {
    const pages = Object.fromEntries([1, 2, 3].map(p => [p, [textLine('Conference proofs ' + p, { y: 0.075 }),
    textLine('Conference proofs ' + p, { y: 0.25 }), textLine('Journal footer', { y: 0.92 })]]));
    expect(suppressRunningMargins(pages)[2].map(l => l.text)).toEqual(['Conference proofs 2']);
  });
  it('splits structural headings and list items and preserves compound hyphens', () => {
    const texts = ['Abstract', 'We train a trans-', 'former using self-', 'attention end-to-', 'end.',
      '1. Introduction', '3.2 Experiments', 'Appendix A', 'Theorem 1', 'Lemma 2', 'Algorithm 1',
      '• First item', '2) Second item'];
    const blocks = groupParagraphBlocks(texts.map((t, i) => textLine(t, { y: 0.2 + i * 0.015, width: 0.42 })), 2, 'one', true);
    expect(blocks.map(b => b.text)).toEqual(['Abstract', 'We train a transformer using self-attention end-to-end.', ...texts.slice(5)]);
  });
  it('protects all rows of a numbered cases block and keeps the following prose', async () => {
    const lines = [
      textLine('We define the following piecewise function.', { y: 0.22, width: 0.67 }),
      ...['f(x) = { x', '2x + y = z', 'x = 0', 'x = 1', 'x = 2'].map((s, i) => textLine(s, { y: 0.26 + i * 0.018, x: 0.35, width: 0.23 })),
      textLine('(2a)', { x: 0.83, y: 0.278, width: 0.04 }),
      textLine('These conditions hold for every observed sample.', { y: 0.38, width: 0.7 }),
    ];
    const page = pdfPage([]);
    const layoutZones = await detectPageLayoutZones(page, lines, { docIsTwoCol: false });
    const equation = layoutZones.zones.find(z => z.kind === 'equation' && z.rect.x + z.rect.width > 0.84);
    expect(equation?.rect.y).toBeLessThanOrEqual(0.26);
    expect(equation!.rect.y + equation!.rect.height).toBeGreaterThanOrEqual(0.344);
    const blocks = await extractPdfPageBlocks({ getPage: async () => page } as unknown as PDFDocumentProxy, 2, undefined, { lines, docIsTwoCol: false, refRange: null, layoutZones });
    expect(blocks.map(b => b.text)).toEqual([lines[0].text, lines.at(-1)!.text]);
  });
  it('keeps PDF anchors when the backend detects only a subset of protected regions', () => {
    const rect = { x: 0.1, y: 0.2, width: 0.7, height: 0.25 };
    const caption = { x: 0.1, y: 0.45, width: 0.7, height: 0.025 };
    const mapped = mapParsedLayoutToPageZones({      
paperHash: 'p', pageNumber: 1, engine: 'local_onnx',
      zones: [{ kind: 'figure', rect: { ...rect, height: 0.275 }, confidence: 0.95 }]    
},
      {        
pageNumber: 1, isTwoCol: false, figureRects: [], zones: [{ kind: 'caption', rect: caption, sourceKey: 'fig-1' },
        { kind: 'equation', rect: { ...rect, y: 0.6 } }]      
});
    expect(mapped.zones.map(z => z.kind)).toEqual(['caption', 'equation', 'figure']);
    expect(mapped.figureRects[0].y + mapped.figureRects[0].height).toBeCloseTo(caption.y);
  });
  it('reopens cached pages without requesting or rasterizing a PDF page', async () => {
    const cached = { paperHash: 'p', pageNumber: 1, engine: 'local_onnx' as const, zones: [] };
    const lookup = vi.spyOn(desktopAdapter, 'layoutCacheGet').mockResolvedValue(cached);
    try {
      const getPage = vi.fn();
      const result = await runVisualPageLayoutParse({        
pdfDoc: { getPage } as unknown as PDFDocumentProxy,
        paperHash: 'p', pageNumber: 1, config: { ...DEFAULT_LAYOUT_PARSER_CONFIG, engine: 'local_onnx' }      
});
      expect(result.parsed).toEqual(cached);
      expect(getPage).not.toHaveBeenCalled();
    } finally { lookup.mockRestore(); }
  });
});

