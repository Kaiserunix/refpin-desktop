import type { OutlineItem } from '../types/paper';

export interface SectionBlock {
  pageNumber: number;
  rect: { y: number };
  text: string;
  isHeading?: boolean;
}

export interface PaperSection<T extends SectionBlock = SectionBlock> {
  title: string;
  blocks: T[];
}

const heading = /^(?:abstract|introduction|related work|methods?|results?|discussion|conclusions?|references|appendix(?:\s+[a-z])?(?:[.: ]+.{1,72})?|\d+(?:\.\d+)*\.?\s+[\p{L}][^.!?]{0,84})$/iu;

export function isSectionHeading(block: SectionBlock) {
  return block.isHeading || heading.test(block.text.trim());
}

/** Input is the PDF extractor's column-aware reading order. Coordinates only locate bookmarks. */
export function partitionSections<T extends SectionBlock>(
  blocks: readonly T[], outline: readonly OutlineItem[] = [], charBudget = 12000,
): PaperSection<T>[] {
  const starts = new Map<number, string>();
  const pages = new Map<number, number[]>();
  blocks.forEach((block, i) => {
    const indices = pages.get(block.pageNumber) ?? [];
    indices.push(i);
    pages.set(block.pageNumber, indices);
  });
  function visit(item: OutlineItem) {
    const indices = item.pageNumber === null ? undefined : pages.get(item.pageNumber);
    const y = item.destY;
    if (indices?.length && item.title.trim() && (y === undefined || Number.isFinite(y) && y >= 0 && y <= 1)) {
      const closest = indices.reduce((best, i) => {
        if (y === undefined) return best;
        const distance = (index: number) => Math.abs(blocks[index].rect.y - y);
        return distance(i) < distance(best) ? i : best;
      });
      const sameTitle = indices.find(i => blocks[i].text.trim().toLowerCase() === item.title.trim().toLowerCase()
        && (y === undefined || Math.abs(blocks[i].rect.y - y) < 0.1));
      const index = sameTitle ?? closest;
      if (!starts.has(index)) starts.set(index, item.title.trim());
    }
    item.children.forEach(visit);
  }
  outline.forEach(visit);
  if (!starts.size) blocks.forEach((block, i) => {
    if (isSectionHeading(block)) starts.set(i, block.text.trim());
  });
  const sections: PaperSection<T>[] = [];
  let current: PaperSection<T> | undefined;
  let size = 0;
  blocks.forEach((block, i) => {
    const title = starts.get(i);
    if (!current || title || (!starts.size && size + block.text.length > charBudget)) {
      current = { title: title ?? '', blocks: [] };
      sections.push(current);
      size = 0;
    }
    current.blocks.push(block);
    size += block.text.length;
  });
  return sections;
}

export interface ContextPair { source: string; target: string }

export async function translateSections<T extends SectionBlock>(
  sections: readonly PaperSection<T>[],
  options: {
    concurrency: number;
    currentPage: () => number;
    signal: AbortSignal;
    translate: (section: PaperSection<T>, block: T, context: ContextPair[], visible: boolean) => Promise<ContextPair | null>;
    review: (section: PaperSection<T>) => Promise<void>;
  },
) {
  const cursors = sections.map(section => ({ section, next: 0, busy: false, context: [] as ContextPair[] }));
  const reviews: Promise<void>[] = [];
  let failed = false;
  let failure: unknown;
  function fail(error: unknown) {
    if (!failed) failure = error;
    failed = true;
  }
  async function worker() {
    while (!failed && !options.signal.aborted) {
      const available = cursors.filter(c => !c.busy && c.next < c.section.blocks.length);
      const page = options.currentPage();
      const visible = available.find(c => c.section.blocks.some(b => b.pageNumber === page));
      const cursor = visible ?? available[0];
      if (!cursor) return;
      cursor.busy = true;
      try {
        const block = cursor.section.blocks[cursor.next];
        const committed = await options.translate(cursor.section, block, cursor.context, !!visible);
        options.signal.throwIfAborted();
        if (committed) cursor.context = [...cursor.context.slice(-1), {
          source: committed.source.slice(-450), target: committed.target.slice(-450),
        }];
        cursor.next++;
        if (cursor.next === cursor.section.blocks.length) {
          reviews.push(options.review(cursor.section).catch(fail));
        }
      } catch (error) { fail(error); }
      finally { cursor.busy = false; }
    }
  }
  const limit = Math.min(sections.length, Math.max(1, Math.min(4, Math.floor(options.concurrency) || 3)));
  await Promise.all(Array.from({ length: limit }, worker));
  await Promise.all(reviews);
  options.signal.throwIfAborted();
  if (failed) throw failure;
}
