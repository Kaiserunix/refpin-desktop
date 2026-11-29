import { describe, expect, it } from 'vitest';
import { cleanPdfSelectedText, differsFromSourceText } from '../textCleanup';

describe('cleanPdfSelectedText', () => {
  it('repairs wrapped English words and preserves inline compounds', () => {
    expect(cleanPdfSelectedText('inter- \r\n  operable real-time data')).toBe('interoperable real-time data');
    expect(cleanPdfSelectedText('a-\nb-\nc')).toBe('abc');
  });

  it('joins hard breaks and collapses spaces within paragraphs', () => {
    expect(cleanPdfSelectedText('  First\tline \n second    line.  ')).toBe('First line second line.');
  });

  it('keeps paragraph boundaries, including after a hyphen', () => {
    expect(cleanPdfSelectedText('first-\r\n  \r\nnext\n\n\nthird')).toBe('first-\n\nnext\n\nthird');
  });

  it('normalizes ligatures and mathematical minus signs', () => {
    expect(cleanPdfSelectedText('ﬀ ﬁ ﬂ ﬃ ﬄ −1')).toBe('ff fi fl ffi ffl -1');
  });

  it('avoids gaps in CJK text, keeping mixed-language words and paragraphs', () => {
    expect(cleanPdfSelectedText('中文， \n 断 行。\n\n模型 PDF\n reader')).toBe('中文，断行。\n\n模型 PDF reader');
  });
});

describe('differsFromSourceText', () => {
  it('treats CJK Compatibility Ideographs, CJK/punctuation whitespace, and math underscore tweaks as identical', () => {
    expect(
      differsFromSourceText(
        '近年来，神经机器翻译显著提升了长句的表达能力。',
        '近年来，神经机器翻译显著提升了长句的表达能力。',
      ),
    ).toBe(false);

    expect(
      differsFromSourceText(
        '然而 ，中文长句中的指代与语序问题仍然突出，其总体结构如图 1 所示。',
        '然而，中文长句中的指代与语序问题仍然突出，其总体结构如图1所示。',
      ),
    ).toBe(false);

    expect(
      differsFromSourceText(
        '相关的前期工作可以参考文献 [1] 与 [2]，其中 d_k 为每个头的维度。',
        '相关的前期工作可以参考文献[1]与[2]，其中dk为每个头的维度。',
      ),
    ).toBe(false);

    expect(differsFromSourceText('Attention Is All You Need', '')).toBe(false);
    expect(differsFromSourceText('Attention Is All You Need', null)).toBe(false);
  });

  it('returns true for genuine translations and substantive wording changes', () => {
    expect(differsFromSourceText('Attention Is All You Need', '注意力即你所需')).toBe(true);
    expect(
      differsFromSourceText(
        'The Transformer relies entirely on self-attention.',
        'Transformer 完全依赖自注意力机制。',
      ),
    ).toBe(true);
    expect(differsFromSourceText('The model is fast.', 'The model is accurate.')).toBe(true);
  });
});
