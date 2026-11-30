import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LinesByPage, TextLine } from '../../engine/types';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { indexParsedPages } from '../pageIndex';

afterEach(() => vi.restoreAllMocks());

describe('background PDF indexing', () => {
  it('keeps document identities separate and stops a closed tab between batches', async () => {
    const lines: LinesByPage = Object.fromEntries(Array.from({length: 40}, (_, i) =>
      [i + 1, [{ text: '注意力机制' } as TextLine]]));
    let firstOpen = true;
    const save = vi.spyOn(desktopAdapter, 'indexPaperPages').mockImplementation(async (hash, pages) => {
      if (hash === 'first') firstOpen = false;
      return pages.length;
    });
    const first = indexParsedPages('first', lines, () => firstOpen);
    const second = indexParsedPages('second', lines, () => true);
    expect(save).not.toHaveBeenCalled();
    await Promise.all([first, second]);
    const batches = (id: string) => save.mock.calls.filter(([hash]) => hash === id).map(([, pages]) => pages);
    expect(batches('first').map(batch => batch.length)).toEqual([16]);
    expect(batches('second').map(batch => batch.length)).toEqual([16, 16, 8]);
    expect(batches('second').flat().at(-1)).toEqual({pageNumber: 40, text: '注意力机制'});
  });
});
