import type { LinesByPage } from '../engine/types';
import { desktopAdapter } from '../platform/desktopAdapter';

export async function indexParsedPages(
  paperHash: string,
  lines: LinesByPage,
  isCurrentDocument: () => boolean,
): Promise<void> {
  const pages = Object.keys(lines).map(Number);
  for (let i = 0; i < pages.length; i += 16) {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (!isCurrentDocument()) return;
    const batch = pages.slice(i, i + 16)
      .filter(page => lines[page].length > 0)
      .map(pageNumber => ({
        pageNumber,
        text: lines[pageNumber].map(line => line.text).join('\n'),
      }));
    if (batch.length) await desktopAdapter.indexPaperPages(paperHash, batch);
  }
}
