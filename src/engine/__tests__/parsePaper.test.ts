import type { PDFDocumentProxy } from 'pdfjs-dist';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { detectCitations } from '../citationDetector';
import { getCachedPageLines } from '../pageLinesCache';
import { parsePaper, parsePaperCitations, type ScannedPaper } from '../parsePaper';
import { extractPageLines } from '../pdfLoader';
import { useTabsStore } from '../../state/tabsStore';
import { annotationDoc, textLine } from './fixtures';

vi.mock('../pdfLoader', () => ({ extractPageLines: vi.fn() }));
beforeEach(() => vi.mocked(extractPageLines).mockReset());

describe('reader parse lifecycle (multi-tab store)', () => {
  it('keeps the same merged citations and bibliography in the reader and evaluation entry', async () => {
    const line = textLine('See Fig. 2 and [3].');
    const digit = line.chars[line.text.indexOf('2')].rect;
    const doc = {
      ...annotationDoc([
        {
          subtype: 'Link',
          dest: [0, { name: 'Fit' }],
          rect: [digit.x, digit.y, digit.x + digit.width, digit.y + digit.height],
        },
      ]),
      numPages: 2,
    } as PDFDocumentProxy;
    vi.mocked(extractPageLines).mockImplementation(async (_, page) =>
      page === 1
        ? [line]
        : [
            textLine('References', { pageNumber: 2 }),
            textLine('[3] A. Smith. 2020. Example.', { pageNumber: 2, y: 0.4 }),
          ],
    );
    const evaluation = await parsePaperCitations(doc);
    const reader = await parsePaper(doc);
    expect(reader.citationsByPage).toEqual(evaluation.citationsByPage);
    expect(reader.referencesMap).toEqual(evaluation.referencesMap);
    expect(reader.referencesMap['ref-3']).toBeDefined();
    expect(reader.docIsTwoCol).toBe(false);
    expect(reader.refRange).toMatchObject({ startPage: 2, endPage: 2 });
    expect(reader.zonesByPage?.[1]).toMatchObject({ pageNumber: 1, isTwoCol: false });
    expect(reader.zonesByPage?.[2]).toMatchObject({ pageNumber: 2, isTwoCol: false });
    expect(
      reader.citationsByPage[1].map((c) => [c.id, c.rawText, c.targetKeys, c.nativeDest?.pageNumber]),
    ).toEqual([
      ['cite-1-0', 'Fig. 2', ['fig-2'], 1],
      ['cite-1-1', '[3]', ['ref-3'], undefined],
    ]);
  });

  it('publishes compact lines per document and cleans up on tab close', async () => {
    const doc = annotationDoc();
    doc.destroy = vi.fn(async () => {});
    const line = textLine('See Fig. 2a.');
    vi.mocked(extractPageLines).mockResolvedValue([line]);
    const result = await parsePaper(doc);
    expect(result.isImageOnly).toBe(false);
    expect(getCachedPageLines(doc)).toEqual({
      1: [{ text: line.text, pageNumber: 1, rect: line.rect }],
    });

    const store = useTabsStore.getState();
    const tabId = store.createTab({ fileName: 'local.pdf', filePath: 'C:\\papers\\local.pdf' });
    store.installDocument(tabId, { pdfDoc: doc, fileName: 'local.pdf', paperHash: 'hash' });
    store.setTabParseResult(tabId, result);

    const installed = useTabsStore.getState().tabs.find((tab) => tab.id === tabId);
    expect(installed).toMatchObject({
      paperHash: 'hash',
      backlinksMap: { 'fig-2': [{ rawText: 'Fig. 2a' }] },
    });

    store.closeTab(tabId);
    expect(doc.destroy).toHaveBeenCalledOnce();
    expect(useTabsStore.getState().tabs.find((tab) => tab.id === tabId)).toBeUndefined();
  });

  it('handles scanned hybrid pages with progressive applyPage', async () => {
    const doc = { ...annotationDoc(), numPages: 3 } as PDFDocumentProxy;
    vi.mocked(extractPageLines).mockImplementation(async (_, page) =>
      page === 1 ? [textLine('See Fig. 3.')] : [],
    );
    let paper!: ScannedPaper;
    await parsePaper(doc, undefined, undefined, (session) => {
      paper = session;
    });
    expect([...paper.pending]).toEqual([2, 3]);
    const signal = new AbortController().signal;
    const first = await paper.applyPage(2, [textLine('见图 1 和 [4]。', { pageNumber: 2 })], signal);
    expect(first.backlinksMap['fig-1']).toHaveLength(1);
    expect(first.backlinksMap['fig-3']).toHaveLength(1);
  });

  it('propagates aborts from the native citation pass', async () => {
    const controller = new AbortController();
    const getPage = vi.fn(async () => {
      controller.abort();
      throw new Error('document destroyed');
    });
    const doc = { getPage } as unknown as PDFDocumentProxy;
    await expect(
      detectCitations(doc, { 1: [], 2: [] }, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(getPage).toHaveBeenCalledTimes(1);
  });
});
