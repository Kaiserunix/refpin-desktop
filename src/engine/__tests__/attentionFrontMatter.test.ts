import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageFrontMatter } from '../frontMatter';
import { collectPageCaptions, detectPageLayoutZones } from '../layoutZones';
import { extractPageLines } from '../pdfLoader';
import { extractPdfPageBlocks, mergeLinesToText } from '../pdfParagraphs';
import { textLine } from './fixtures';

describe('Attention Is All You Need PDF', () => {
  let doc: PDFDocumentProxy;
  const previousWorker = GlobalWorkerOptions.workerSrc;
  beforeAll(async () => {
    GlobalWorkerOptions.workerSrc = 'pdfjs-dist/build/pdf.worker.mjs';
    const url = new URL('../../../public/samples/attention.pdf', import.meta.url);
    doc = await getDocument({ url, isEvalSupported: false, verbosity: 0 }).promise;
  });
  afterAll(async () => {
    await doc?.destroy();
    GlobalWorkerOptions.workerSrc = previousWorker;
  });

  async function extract(pageNumber: number) {
    const page = await doc.getPage(pageNumber);
    const lines = await extractPageLines(page, pageNumber);
    const layout = await detectPageLayoutZones(page, lines);
    return { lines, layout };
  }

  it('keeps the permissions, title, each byline and abstract in their own source bounds', async () => {
    const { lines, layout } = await extract(1);
    expect(layout.zones.filter(z => z.kind === 'table' || z.kind === 'equation')).toEqual([]);
    const blocks = await extractPdfPageBlocks(doc, 1);
    expect(blocks.filter(b => b.blockRole === 'title')).toMatchObject([
      { text: 'Attention Is All You Need', isHeading: true },
    ]);
    expect(blocks.find(b => b.text.startsWith('Provided proper attribution'))).toMatchObject({
      blockRole: 'footnote', isHeading: false,
    });
    const bylines = [
      ['Ashish Vaswani', 'Google Brain', 'avaswani@google.com'],
      ['Noam Shazeer', 'Google Brain', 'noam@google.com'],
      ['Niki Parmar', 'Google Research', 'nikip@google.com'],
      ['Jakob Uszkoreit', 'Google Research', 'usz@google.com'],
      ['Llion Jones', 'Google Research', 'llion@google.com'],
      ['Aidan N. Gomez', 'University of Toronto', 'aidan@cs.toronto.edu'],
      ['Łukasz Kaiser', 'Google Brain', 'lukaszkaiser@google.com'],
      ['Illia Polosukhin', 'illia.polosukhin@gmail.com'],
    ];
    const authors = blocks.filter(b => b.blockRole === 'author');
    expect(authors.map(b => b.text.replace(/[∗*†‡]/g, '').replace(/\s+/g, ' ').trim()))
      .toEqual(bylines.map(parts => parts.join(' ')));
    for (const [i, author] of authors.entries()) {
      const source = lines.filter(l => {
        const cy = l.rect.y + l.rect.height / 2;
        const cx = l.rect.x + l.rect.width / 2;
        return cx >= author.rect.x && cx <= author.rect.x + author.rect.width &&
          cy >= author.rect.y && cy <= author.rect.y + author.rect.height;
      });
      expect(source.map(l => l.text).join(' ')).toBe(author.text);
      expect(author.lineCount).toBe(bylines[i].length);
    }
    const abstract = blocks.findIndex(b => b.text === 'Abstract');
    expect(abstract).toBeGreaterThan(-1);
    expect(blocks[abstract + 1].text).toContain('WMT 2014 English-to-German translation task');
  });

  it('preserves both architecture figures, equation (1), and the first comparison table', async () => {
    for (const [page, key] of [[3, 'fig-1'], [4, 'fig-2']] as const) {
      const { lines, layout } = await extract(page);
      expect(layout.zones).toContainEqual(expect.objectContaining({ kind: 'figure', sourceKey: key }));
      if (page === 4) {
        const number = lines.find(l => l.text.trim() === '(1)')!;
        const cy = number.rect.y + number.rect.height / 2;
        expect(layout.zones.some(z => z.kind === 'equation' && z.rect.y <= cy && cy <= z.rect.y + z.rect.height)).toBe(true);
      }
    }
    const { lines, layout } = await extract(6);
    const caption = collectPageCaptions(lines, 6, layout.isTwoCol).find(c => c.key === 'tab-1')!;
    const bottom = caption.rect.y + caption.rect.height;
    expect(layout.zones.some(z => z.kind === 'table' && z.rect.y >= bottom - 0.01 && z.rect.y < bottom + 0.05)).toBe(true);
  });
});

it.each([
  ['English-', 'to-German translation', 'English-to-German translation'],
  ['English-', 'to-French translation', 'English-to-French translation'],
  ['trans-', 'former', 'transformer'],
  ['self-', 'attention', 'self-attention'],
  ['end-to-', 'end', 'end-to-end'],
  ['ordinary', 'words', 'ordinary words'],
  ['注意', '力机制', '注意力机制'],
])('merges "%s" with "%s"', (first, second, expected) => {
  expect(mergeLinesToText([textLine(first), textLine(second)])).toBe(expected);
});

it('keeps a single author with a title-cased affiliation and does not absorb the following figure', () => {
  const lines = [
    textLine('Proceedings of the Conference on Vision', { x: 0.1, y: 0.04 }),
    textLine('Learning from Multiple Views', { x: 0.23, y: 0.11 }),
    textLine('of the Same Scene', { x: 0.3, y: 0.136 }),
    textLine('Ada Martin* ‡', { x: 0.39, y: 0.21 }),
    textLine('Acme Labs', { x: 0.41, y: 0.225 }),
    textLine('ada@example.org', { x: 0.38, y: 0.24 }),
    textLine('Figure 1. A comparison', { x: 0.35, y: 0.27 }),
    textLine('Abstract', { x: 0.43, y: 0.31 }),
    textLine('These paragraphs are set in regular body type.', { x: 0.12, y: 0.34 }),
  ];
  lines[0].rect.height = 0.03;
  lines[1].rect.height = lines[2].rect.height = 0.023;
  lines[3].hasMathFontOrPua = true;
  expect(pageFrontMatter(lines, 1).map(g => [g.role, g.lines.map(l => l.text)])).toEqual([
    ['footnote', [lines[0].text]],
    ['title', [lines[1].text, lines[2].text]],
    ['author', [lines[3].text, lines[4].text, lines[5].text]],
  ]);
  expect(pageFrontMatter(lines, 2)).toEqual([]);
});
