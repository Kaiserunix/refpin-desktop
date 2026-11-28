import { describe, expect, it } from 'vitest';
import {
  restoreTranslatedSegments,
  tokenizeBlockText,
} from '../translationTokens';
import type { GlossaryEntry, GlossaryMention, InlineCitation } from '../../types/paper';

const DUMMY_RECT = { x: 0.1, y: 0.2, width: 0.05, height: 0.015 };

function makeCitation(
  id: string,
  rawText: string,
  kind: InlineCitation['kind'] = 'reference',
  targetKeys: string[] = [],
): InlineCitation {
  return {
    id,
    kind,
    rawText,
    targetKeys: targetKeys.length ? targetKeys : [id],
    pageNumber: 2,
    rect: DUMMY_RECT,
    lineY: 0.2,
  };
}

function makeGlossaryMention(id: string, term: string, rawText = term): GlossaryMention {
  return {
    id,
    term,
    rawText,
    pageNumber: 2,
    rect: DUMMY_RECT,
  };
}

const SAMPLE_GLOSSARY: Record<string, GlossaryEntry> = {
  MHA: {
    term: 'MHA',
    expansion: 'Multi-Head Attention',
    contextSentence: 'We use Multi-Head Attention (MHA).',
    definedPage: 1,
    definedRect: DUMMY_RECT,
    kind: 'acronym',
  },
  IN: {
    term: 'IN',
    expansion: 'Instance Normalization',
    contextSentence: 'Instance Normalization (IN) stabilizes style transfer.',
    definedPage: 1,
    definedRect: DUMMY_RECT,
    kind: 'acronym',
  },
};

describe('translationTokens outbound tokenizer & 3-tier fuzzy parser', () => {
  it('assigns unique indexed ASCII tokens for citations, glossary, and inline math with zero dedup drops', () => {
    const text =
      'As shown in Fig. 2, MHA [14] outperforms [14] with d_{model}=512 and O(n^2) complexity in Fig. 2.';
    const citations = [
      makeCitation('c-fig-1', 'Fig. 2', 'figure', ['fig-2']),
      makeCitation('c-ref-1', '[14]', 'reference', ['ref-14']),
      makeCitation('c-ref-2', '[14]', 'reference', ['ref-14']),
      makeCitation('c-fig-2', 'Fig. 2', 'figure', ['fig-2']),
    ];
    const glossary = [makeGlossaryMention('g-mha-1', 'MHA')];

    const tokenized = tokenizeBlockText(text, citations, glossary);

    expect(tokenized.tokenizedText).toContain('[[C0]]');
    expect(tokenized.tokenizedText).toContain('[[C1]]');
    expect(tokenized.tokenizedText).toContain('[[C2]]');
    expect(tokenized.tokenizedText).toContain('[[C3]]');
    expect(tokenized.tokenizedText).toContain('[[G0]]');
    expect(tokenized.tokenizedText).toContain('[[M0]]');
    expect(tokenized.tokenizedText).toContain('[[M1]]');
    expect(tokenized.citations).toHaveLength(4);
    expect(tokenized.glossaryMentions).toHaveLength(1);
    expect(tokenized.mathSpans).toEqual(['d_{model}=512', 'O(n^2)']);

    const translated =
      '如 [[C0]] 所示，[[G0]] [[C1]] 在 [[M0]] 和 [[M1]] 复杂度下优于 [[C2]]，参见 [[C3]]。';
    const restored = restoreTranslatedSegments(translated, tokenized, SAMPLE_GLOSSARY);

    const citationSegs = restored.segments.filter((s) => s.kind === 'citation');
    const glossarySegs = restored.segments.filter((s) => s.kind === 'glossary');
    const mathSegs = restored.segments.filter((s) => s.kind === 'math');

    expect(citationSegs).toHaveLength(4);
    expect(citationSegs.map((s) => (s.kind === 'citation' ? s.citation.id : ''))).toEqual([
      'c-fig-1',
      'c-ref-1',
      'c-ref-2',
      'c-fig-2',
    ]);
    expect(glossarySegs).toHaveLength(1);
    expect(glossarySegs[0].kind === 'glossary' && glossarySegs[0].entry?.expansion).toBe(
      'Multi-Head Attention',
    );
    expect(mathSegs.map((s) => (s.kind === 'math' ? s.text : ''))).toEqual([
      'd_{model}=512',
      'O(n^2)',
    ]);
    expect(restored.text).not.toContain('[[');
    expect(restored.text).toBe(
      '如 Fig. 2 所示，MHA [14] 在 d_{model}=512 和 O(n^2) 复杂度下优于 [14]，参见 Fig. 2。',
    );
  });

  it('enforces boundary-safe glossary matching so short terms like IN never match inside training or INPUT', () => {
    const text = 'During training on INPUT tensors, IN stabilizes activations.';
    const mentions = [makeGlossaryMention('g-in', 'IN')];

    const tokenized = tokenizeBlockText(text, [], mentions);

    expect(tokenized.tokenizedText).toBe(
      'During training on INPUT tensors, [[G0]] stabilizes activations.',
    );
    expect(tokenized.glossaryMentions).toHaveLength(1);

    // When IN does NOT appear as a standalone token at all, zero glossary tokens are emitted
    const noMatch = tokenizeBlockText('During training on MAIN INPUT tensors.', [], mentions);
    expect(noMatch.tokenizedText).toBe('During training on MAIN INPUT tensors.');
    expect(noMatch.glossaryMentions).toHaveLength(0);
  });

  it('detects Greek/operator/LaTeX inline math while ignoring hyphenated prose, preceding words, and currency', () => {
    const text =
      'Our self-attention model costs $100 where α denotes learning rate, sets β_1 = 0.9, 1/√d_k scaling, and \\frac{1}{2} dropout.';
    const tokenized = tokenizeBlockText(text);

    expect(tokenized.tokenizedText).toContain('self-attention');
    expect(tokenized.tokenizedText).toContain('$100');
    expect(tokenized.tokenizedText).toContain('where [[M');
    expect(tokenized.mathSpans).not.toContain('where α');
    expect(tokenized.mathSpans).toContain('α');
    expect(tokenized.mathSpans.some((m) => m.includes('β_1 = 0.9'))).toBe(true);
    expect(tokenized.mathSpans.some((m) => m.includes('1/√d_k'))).toBe(true);
    expect(tokenized.mathSpans.some((m) => m.includes('\\frac{1}{2}'))).toBe(true);
  });

  it('recovers Tier-1 fuzzy bracket variants ([C0], 【C0】, ⟦C0⟧, (C0), spaced/mismatched) and ignores out-of-bounds tokens', () => {
    const citations = [
      makeCitation('c0', 'Fig. 2', 'figure', ['fig-2']),
      makeCitation('c1', '[14]', 'reference', ['ref-14']),
      makeCitation('c2', 'Table I', 'table', ['tab-1']),
    ];
    const glossary = [makeGlossaryMention('g0', 'MHA')];
    const tokenized = tokenizeBlockText(
      'Fig. 2 and [14] and Table I with MHA and d_k = 64.',
      citations,
      glossary,
    );

    const fuzzyModelOutput =
      '参见【C0】与⟦C1⟧以及(C2)，使用[ G 0 ]并保持[[M0]不变，且不误伤(M9)芯片名称。';
    const restored = restoreTranslatedSegments(fuzzyModelOutput, tokenized, SAMPLE_GLOSSARY);

    const citSegs = restored.segments.filter((s) => s.kind === 'citation');
    const glossSegs = restored.segments.filter((s) => s.kind === 'glossary');
    const mathSegs = restored.segments.filter((s) => s.kind === 'math');

    expect(citSegs).toHaveLength(3);
    expect(glossSegs).toHaveLength(1);
    expect(mathSegs).toHaveLength(1);
    expect(restored.text).toContain('(M9)');
    expect(restored.text).not.toContain('【C0】');
    expect(restored.text).not.toContain('⟦C1⟧');
  });

  it('recovers Tier-2 localized spans (图 2, 表 1 for Table I, 式 (3), [14], boundary-safe glossary) when brackets are stripped', () => {
    const citations = [
      makeCitation('c-fig', 'Fig. 2', 'figure', ['fig-2']),
      makeCitation('c-tab', 'Table I', 'table', ['tab-1']),
      makeCitation('c-eq', 'Eq. (3)', 'equation', ['eq-3']),
      makeCitation('c-ref', '[14]', 'reference', ['ref-14']),
    ];
    const glossary = [
      makeGlossaryMention('g-in', 'IN'),
      makeGlossaryMention('g-mha', 'MHA'),
    ];
    const tokenized = tokenizeBlockText(
      'See Fig. 2, Table I, Eq. (3), [14] using IN and MHA with d_{model}=512.',
      citations,
      glossary,
    );

    // Small 7B model completely stripped all [[C/G/M]] anchors and translated labels into Chinese
    const strippedOutput =
      '在training阶段，如图 2、表 1、式 (3) 与 [14] 所示，使用IN与MHA模块并将维度设为 d_{model}=512。';
    const restored = restoreTranslatedSegments(strippedOutput, tokenized, SAMPLE_GLOSSARY);

    const citSegs = restored.segments.filter((s) => s.kind === 'citation');
    const glossSegs = restored.segments.filter((s) => s.kind === 'glossary');
    const mathSegs = restored.segments.filter((s) => s.kind === 'math');

    expect(citSegs).toHaveLength(4);
    expect(citSegs.map((s) => (s.kind === 'citation' ? s.label : ''))).toEqual([
      '图 2',
      '表 1',
      '式 (3)',
      '[14]',
    ]);
    expect(glossSegs).toHaveLength(2);
    expect(glossSegs.map((s) => (s.kind === 'glossary' ? s.term : ''))).toEqual(['IN', 'MHA']);
    expect(mathSegs).toHaveLength(1);
    expect(restored.text).toBe(strippedOutput);
  });

  it('guarantees 100% citation recall via Tier-3 trailing chips even when model deletes citations or duplicate occurrences', () => {
    const citations = [
      makeCitation('c-ref-a', '[14]', 'reference', ['ref-14']),
      makeCitation('c-ref-b', '[14]', 'reference', ['ref-14']),
      makeCitation('c-fig', 'Fig. 5', 'figure', ['fig-5']),
    ];
    const tokenized = tokenizeBlockText(
      'Prior work [14] and [14] match Fig. 5.',
      citations,
    );

    // Model kept only one [[C0]] and dropped [[C1]] and [[C2]] completely
    const droppedOutput = '先前研究 [[C0]] 验证了该趋势。';
    const restored = restoreTranslatedSegments(droppedOutput, tokenized);

    const citSegs = restored.segments.filter((s) => s.kind === 'citation');
    expect(citSegs).toHaveLength(3);
    expect(citSegs.map((s) => (s.kind === 'citation' ? s.citation.id : ''))).toEqual([
      'c-ref-a',
      'c-ref-b',
      'c-fig',
    ]);
    expect(restored.text).toBe('先前研究 [14] 验证了该趋势。 [14] Fig. 5');
  });

  it('binds repeated [[C0]] tokens to unused identical citations and tolerates Tier-2 math whitespace changes', () => {
    const citations = [
      makeCitation('c-ref-1', '[14]', 'reference', ['ref-14']),
      makeCitation('c-ref-2', '[14]', 'reference', ['ref-14']),
    ];
    const tokenized = tokenizeBlockText(
      'Method [14] extends [14] with d_{model}=512.',
      citations,
    );

    // Model mistakenly emitted [[C0]] twice instead of [[C0]] & [[C1]] and stripped [[M0]] with extra spaces
    const restored = restoreTranslatedSegments(
      '方法 [[C0]] 扩展了 [[C0]] 且维度为 d_{model} = 512。',
      tokenized,
    );
    const citSegs = restored.segments.filter((s) => s.kind === 'citation');
    const mathSegs = restored.segments.filter((s) => s.kind === 'math');

    expect(citSegs).toHaveLength(2);
    expect(citSegs.map((s) => (s.kind === 'citation' ? s.citation.id : ''))).toEqual([
      'c-ref-1',
      'c-ref-2',
    ]);
    expect(mathSegs).toHaveLength(1);
    expect(mathSegs[0].kind === 'math' && mathSegs[0].text).toBe('d_{model} = 512');
  });
});
