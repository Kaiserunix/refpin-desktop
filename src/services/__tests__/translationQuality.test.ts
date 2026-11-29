import { describe, expect, it } from 'vitest';
import {
  auditTranslationCleanliness,
  normalizeChineseTypography,
} from '../translationQuality';

describe('translationQuality: auditTranslationCleanliness', () => {
  it('passes clean publication-grade Simplified Chinese with proper nouns, units, formulas, anchors, and ruby <rt>', () => {
    const cleanText =
      '在 Transformer 架构中，我们采用缩放点积注意力与<ruby>词元<rt>token</rt></ruby>表征 [[C0]]，在 ImageNet 和 WMT14 上将 1/√d_k 作为缩放因子，并在 LIGO Hanford 与 Livingston 探测器（35 Hz，18.5 GW，410 Mpc，36 M⊙）以及 ERCOT Texas 电网（120 MWh、25 kWh、10 km、5 ms、70 kg）的对比实验中表现稳健，参见 Fig. 2 与 Eq. (1)。';

    const report = auditTranslationCleanliness(cleanText);
    expect(report.clean).toBe(true);
    expect(report.englishResidueWords).toEqual([]);
    expect(report.englishResidueRatePct).toBe(0);
    expect(report.functionWordResidueCount).toBe(0);
    expect(report.gibberishRepetitionCount).toBe(0);
    expect(report.truncatedEnding).toBe(false);
    expect(report.fusedFootnoteCount).toBe(0);
    expect(report.asciiPunctuationCount).toBe(0);
  });

  it('catches legacy untranslated English residue (two, our, While, it, has, Dot-product, Additive, gradients4)', () => {
    const dirtyScreenshotText =
      'The two 最常用的注意力函数为 Additive 注意力与 Dot-product 注意力。While our 算法计算，it has 极小 gradients4. 该方法在多组实验设置下表现出。';

    const report = auditTranslationCleanliness(dirtyScreenshotText);
    expect(report.clean).toBe(false);
    expect(report.functionWordResidueCount).toBeGreaterThanOrEqual(5);
    expect(report.englishResidueWords.map((w) => w.toLowerCase())).toEqual(
      expect.arrayContaining(['the', 'two', 'additive', 'dot-product', 'while', 'our', 'it', 'has', 'gradients']),
    );
    expect(report.fusedFootnoteCount).toBe(1);
    expect(report.fusedFootnotes).toContain('gradients4');
    expect(report.truncatedEnding).toBe(true);
    expect(report.truncatedMatch).toContain('表现出');
    expect(report.asciiPunctuationCount).toBeGreaterThan(0);
  });

  it('detects gibberish bigram repetition loops and 4-run hash-stem word salads', () => {
    const salad =
      '该模型通过模块约束特征参数计算关系关系，并在参数参数层和特征特征提取中形成状态状态与策略策略。';
    const report = auditTranslationCleanliness(salad);
    expect(report.clean).toBe(false);
    expect(report.gibberishRepetitionCount).toBeGreaterThanOrEqual(5);
    expect(report.gibberishMatches).toEqual(
      expect.arrayContaining(['关系关系', '参数参数', '特征特征', '状态状态', '策略策略']),
    );
  });

  it('detects mid-character / mid-verb clipped endings while allowing valid Chinese endings', () => {
    for (const clipped of [
      '在多组实验设置与消融对比下均表现出。',
      '通过显式刻画关键变量之间的交互关系显。',
      '结合上下文约束后进一步分。',
      '该设计在保。',
      '上述分析在保持结构清晰的',
    ]) {
      const rep = auditTranslationCleanliness(clipped);
      expect(rep.truncatedEnding, clipped).toBe(true);
      expect(rep.clean, clipped).toBe(false);
    }

    const validEnding = '该方法是基于注意力机制且高度有效的。';
    const validRep = auditTranslationCleanliness(validEnding);
    expect(validRep.truncatedEnding).toBe(false);
    expect(validRep.clean).toBe(true);
  });

  it('distinguishes fused footnote digits (gradients4, error3) from technical identifiers (conv3, val1, layer1, fig1, top5, p05, l1, h1)', () => {
    const technicalOk =
      '在 ResNet-50 的 conv3 与 layer1 模块上评估 val1、fig1、tab1、eq1、dim1、top1、top5、p05、l1 与 h1 指标。';
    const okReport = auditTranslationCleanliness(technicalOk);
    expect(okReport.fusedFootnoteCount).toBe(0);
    expect(okReport.clean).toBe(true);

    const fusedBad = '该过程导致极小的 gradients4，同时在训练中产生 error3 与 competitions1。';
    const badReport = auditTranslationCleanliness(fusedBad);
    expect(badReport.fusedFootnoteCount).toBe(3);
    expect(badReport.fusedFootnotes).toEqual(['gradients4', 'error3', 'competitions1']);
  });

  it('does not trap currency amounts ($16.7 billion ... $24.1 billion) as LaTeX math when auditing', () => {
    const leakyCurrencyProse =
      '年度成本为 $16.7 billion annually, compared with $24.1 billion 的基准方案。';
    const rep = auditTranslationCleanliness(leakyCurrencyProse);
    expect(rep.clean).toBe(false);
    expect(rep.englishResidueWords.map((w) => w.toLowerCase())).toContain('compared');
    expect(rep.englishResidueWords.map((w) => w.toLowerCase())).toContain('with');
  });
});

describe('translationQuality: normalizeChineseTypography', () => {
  it('converts mid-paragraph ASCII punctuation in Chinese prose to full-width without breaking decimals, versions, asset refs, URLs, or anchors', () => {
    const raw =
      '在 3.2.1 节中, 我们设置缩放因子为 0.5 (参见 Fig. 2, Table 1 和 Eq. (1)). 具体推导见 [[C0]] 与 [[M0]]; 参考代码位于 https://example.com/a.b?x=1,2 (开源地址): 最终复杂度为 O(n^2).';
    const normalized = normalizeChineseTypography(raw);

    expect(normalized).toContain('3.2.1');
    expect(normalized).toContain('0.5');
    expect(normalized).toContain('Fig. 2');
    expect(normalized).toContain('Table 1');
    expect(normalized).toContain('Eq. (1)');
    expect(normalized).toContain('[[C0]]');
    expect(normalized).toContain('[[M0]]');
    expect(normalized).toContain('https://example.com/a.b?x=1,2');
    expect(normalized).toContain('O(n^2)');

    expect(normalized).toContain('在 3.2.1 节中，');
    expect(normalized).toContain('（参见 Fig. 2，Table 1 和 Eq. (1)）。');
    expect(normalized).toContain('[[M0]]；');
    expect(normalized).toContain('（开源地址）：');
    expect(normalized).toMatch(/O\(n\^2\)。$/);
  });

  it('leaves pure English text untouched', () => {
    const en = 'In Section 3.2.1, we use 0.5 scaling (see Fig. 2).';
    expect(normalizeChineseTypography(en)).toBe(en);
  });
});
