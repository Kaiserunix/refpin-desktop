import { describe, expect, it } from 'vitest';
import { partitionSections, translateSections, type SectionBlock } from '../sectionPartition';
import type { OutlineItem } from '../../types/paper';

function block(pageNumber: number, text: string, y = 0, isHeading = false): SectionBlock {
  return { pageNumber, text, rect: { y }, isHeading };
}

function bookmark(title: string, pageNumber: number | null, destY?: number, children: OutlineItem[] = []): OutlineItem {
  return { id: title, title, pageNumber, destY, children };
}

describe('section boundaries', () => {
  it('aligns nested bookmarks to reading-order blocks across columns and pages', () => {
    const blocks = [
      block(1, 'Abstract', 0.1), block(1, 'left column', 0.8),
      block(1, 'right column', 0.12), block(2, 'continued', 0.1),
      block(2, 'right column starts here', 0.35), block(2, 'last', 0.82),
    ];
    const outline = [bookmark('Overview', 1, 0.1, [bookmark('Experiments', 2, 0.37)])];
    expect(partitionSections(blocks, outline)).toEqual([
      { title: 'Overview', blocks: blocks.slice(0, 4) },
      { title: 'Experiments', blocks: blocks.slice(4) },
    ]);
  });

  it('uses the matching title to distinguish columns with the same bookmark y', () => {
    const blocks = [block(1, 'a', 0.2), block(1, 'b', 0.2), block(1, 'Methods', 0.2)];
    expect(partitionSections(blocks, [bookmark('Methods', 1, 0.2)]))
      .toEqual([{ title: '', blocks: blocks.slice(0, 2) }, { title: 'Methods', blocks: blocks.slice(2) }]);
  });

  it('falls back from unusable bookmarks to flagged and inferred headings', () => {
    const blocks = [block(1, 'Abstract'), block(1, 'abstract text'),
      block(1, '1. Introduction'), block(2, '2.3 Method'), block(3, 'Limitations', 0, true), block(3, 'Appendix A')];
    const invalid = [bookmark('No destination', null), bookmark('Unknown page', 99), bookmark('Bad y', 1, 30)];
    expect(partitionSections(blocks, invalid).map(s => s.title))
      .toEqual(['Abstract', '1. Introduction', '2.3 Method', 'Limitations', 'Appendix A']);
  });

  it('budgets synthetic sections at paragraph boundaries, including an oversized paragraph', () => {
    const blocks = [block(1, '1234'), block(2, 'abcd'), block(2, 'a very long paragraph'), block(3, 'zz')];
    expect(partitionSections(blocks, [], 8).map(s => s.blocks))
      .toEqual([blocks.slice(0, 2), blocks.slice(2, 3), blocks.slice(3)]);
    expect(partitionSections([])).toEqual([]);
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

describe('section translation scheduling', () => {
  it('starts the visible section first, and yields after the current block on a jump', async () => {
    const sections = [1, 2, 3, 4, 5].map(page => ({
      title: String(page), blocks: [block(page, page + 'a'), block(page, page + 'b')],
    }));
    const release = deferred();
    const fifthStarted = deferred();
    const launched = deferred();
    const log: string[] = [];
    const active = new Set<string>();
    let page = 3;
    const run = translateSections(sections, {
      concurrency: 3, currentPage: () => page, signal: new AbortController().signal,
      async translate(s, b, _context, visible) {
        expect(visible).toBe(b.pageNumber === page);
        expect(active.has(s.title)).toBe(false);
        active.add(s.title);
        expect(active.size).toBeLessThanOrEqual(3);
        log.push(b.text);
        if (log.length === 3) launched.resolve();
        if (b.text === '3a') await release.promise;
        if (b.text === '1a' || b.text === '2a') await fifthStarted.promise;
        if (b.text === '5a') fifthStarted.resolve();
        active.delete(s.title);
        return { source: b.text, target: b.text };
      },
      async review() {},
    });
    await launched.promise;
    expect(log).toEqual(['3a', '1a', '2a']);
    page = 5;
    release.resolve();
    await run;
    expect(log[3]).toBe('5a');
    expect(log).toHaveLength(10);
    for (const { title } of sections) expect(log.indexOf(title + 'a')).toBeLessThan(log.indexOf(title + 'b'));
  });

  it('inherits the last two committed pairs in its own section, including cached translations', async () => {
    const cache = new Map([['first', 'cached']]);
    const blocks = ['first', 'second', 'third', 'fourth'].map(text => block(1, text));
    const contextLog: string[][] = [];
    await translateSections([{ title: 'section', blocks }], {
      concurrency: 3, currentPage: () => 1, signal: new AbortController().signal,
      async translate(_section, b, context) {
        contextLog.push(context.map(pair => pair.source + '/' + pair.target));
        return { source: b.text, target: cache.get(b.text) ?? 'draft' };
      },
      async review() { expect(contextLog).toHaveLength(4); },
    });
    expect(contextLog).toEqual([[], ['first/cached'], ['first/cached', 'second/draft'], ['second/draft', 'third/draft']]);
  });

  it('surfaces a failed commit and stops the section before the next block or polish', async () => {
    const calls: string[] = [];
    const run = translateSections([{ title: 'section', blocks: [block(1, 'one'), block(1, 'two')] }], {
      concurrency: 1, currentPage: () => 1, signal: new AbortController().signal,
      async translate(_section, b) { calls.push(b.text); throw new Error('SQLite write failure'); },
      async review() { calls.push('review'); },
    });
    await expect(run).rejects.toThrow('SQLite write failure');
    expect(calls).toEqual(['one']);
  });
});
