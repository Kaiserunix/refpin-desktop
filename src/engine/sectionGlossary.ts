import type { GlossaryTerm, TranslationRecord } from '../domain/desktop';
import type { PdfParagraphBlock } from './pdfParagraphs';
import { isSectionHeading, type SectionBlock } from './sectionPartition';
import { findTermSpans, mentionsTerm } from '../services/explanationContext';
import { hasExactAnchors, type TokenizedBlock } from '../services/translationTokens';

export interface SectionTranslationBlock extends PdfParagraphBlock {
  blockHash: string;
  tokenized: TokenizedBlock;
}

export function matchesTranslationTerm(text: string, term: string) {
  return mentionsTerm(text.toLowerCase(), term.toLowerCase());
}

export function matchGlossary(terms: readonly GlossaryTerm[], source: string, context = '') {
  const block = source.toLowerCase();
  const text = block + '\n' + context.toLowerCase();
  const evidence = new Map<string, number>();
  const hits = terms.flatMap(term => {
    const spans = findTermSpans(text, term.term.toLowerCase());
    if (!spans.length) return [];
    const inBlock = spans[0].start < block.length;
    if (inBlock && term.domain && !term.alternatives.length) {
      evidence.set(term.domain, (evidence.get(term.domain) ?? 0) + term.term.length);
    }
    return [{ term, spans, inBlock }];
  });
  hits.sort((a, b) => Number(b.term.locked) - Number(a.term.locked) ||
    Number(b.inBlock) - Number(a.inBlock) || b.term.term.length - a.term.term.length);
  let budget = 1000;
  const claimed: { start: number; end: number }[] = [];
  const result = [];
  for (const { term: t, spans } of hits) {
    const free = spans.filter(s => !claimed.some(c => c.start < s.end && s.start < c.end));
    if (!free.length) continue;
    let translation = t.translation;
    let score = evidence.get(t.domain ?? '') ?? 0;
    if (!t.locked) for (const alt of t.alternatives) {
      const weight = evidence.get(alt.domain) ?? 0;
      if (weight > score) { translation = alt.translation; score = weight; }
    }
    const size = t.term.length + translation.length;
    if (size > budget) continue;
    budget -= size;
    claimed.push(...free);
    result.push({ term: t.term, translation, locked: t.locked });
    if (result.length === 18) break;
  }
  return result;
}

export function paperMetadata(run: { blocks: SectionBlock[]; title: string; abstractText?: string; arxivCategory?: string }) {
  const headings = run.blocks.filter(isSectionHeading).map(b => b.text.slice(0, 120)).slice(0, 48);
  const start = run.blocks.findIndex(b => /^abstract\b/i.test(b.text.trim()));
  const abstract: string[] = [];
  if (start !== -1) {
    for (const b of run.blocks.slice(start, start + 6)) {
      if (abstract.length && isSectionHeading(b)) break;
      abstract.push(b.text);
    }
  }
  const abstractText = (run.abstractText || abstract.join(' ')).slice(0, 3200);
  const title = run.title.slice(0, 360);
  const firstPage = run.blocks.filter(b => b.pageNumber === 1).map(b => b.text).join(' ');
  const arxivCategory = run.arxivCategory || /arxiv\s*:\s*(?:[a-z-]+\/)?[\d.]+(?:v\d+)?\s*\[([a-z][a-z.-]+)\]/i.exec(firstPage)?.[1];
  return { title, abstractText, headings, arxivCategory };
}

export function glossaryCoverage(metadata: string, terms: GlossaryTerm[]) {
  const covered = terms.filter(t => matchesTranslationTerm(metadata, t.term)).map(t => t.term);
  const coveredSpans = covered.flatMap(t => findTermSpans(metadata.toLowerCase(), t.toLowerCase()));
  const uncovered = metadata.split('');
  for (const { start, end } of coveredSpans) uncovered.fill(' ', start, end);
  return { covered, needsExtraction: /[\p{L}]{2}/u.test(uncovered.join('')) };
}

export function uncoveredTerms(items: unknown[], metadata: string, terms: GlossaryTerm[]) {
  const known = new Set(terms.map(t => t.term.toLowerCase()));
  const result = [];
  for (const item of items.slice(0, 24)) {
    if (!item || typeof item !== 'object' || !('term' in item) || !('translation' in item)
      || typeof item.term !== 'string' || typeof item.translation !== 'string') continue;
    const term = item.term.trim(), translation = item.translation.trim();
    if (term.length < 2 || term.length > 100 || !translation || translation.length > 160 ||
      known.has(term.toLowerCase()) || !matchesTranslationTerm(metadata, term)) continue;
    known.add(term.toLowerCase());
    result.push({ term, translation });
  }
  return result;
}

export function preparePolishEntries(changes: unknown[], blocks: SectionTranslationBlock[], cache: Record<string, TranslationRecord>,
  terms: GlossaryTerm[], restore: (block: SectionTranslationBlock, encoded: string) => { text: string }) {
  const patch = new Map<string, string>();
  for (const change of changes) {
    if (!change || typeof change !== 'object' || !('blockHash' in change) || !('text' in change) ||
      typeof change.blockHash !== 'string' || typeof change.text !== 'string' || !change.text.trim() ||
      patch.has(change.blockHash)) throw new Error('Invalid section polish patch.');
    const block = blocks.find(b => b.blockHash === change.blockHash);
    if (!block || !hasExactAnchors(block.tokenized.tokenizedText, change.text)) throw new Error('Invalid polish anchor or block.');
    const restored = restore(block, change.text).text;
    if (terms.some(t => t.locked && matchesTranslationTerm(block.text, t.term) && !restored.includes(t.translation))) {
      throw new Error('Polish changed a locked term.');
    }
    patch.set(block.blockHash, change.text);
  }
  return blocks.map(b => {
    const old = cache[b.blockHash];
    const encodedText = patch.get(b.blockHash) ?? old.encodedText!;
    return { blockHash: b.blockHash, baseHash: old.baseHash, encodedText, translatedText: restore(b, encodedText).text };
  });
}
