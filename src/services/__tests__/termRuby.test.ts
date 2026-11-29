import { describe, expect, it } from 'vitest';
import type { GlossaryEntry, RichSegment } from '../../types/paper';
import {
  ACADEMIC_RUBY_LEXICON,
  annotateRubySegments,
  stripRubySegments,
} from '../termRuby';
import { segmentsToPlainText } from '../translationTokens';

const DUMMY_RECT = { x: 0.1, y: 0.1, width: 0.1, height: 0.02 };

describe('termRuby: ACADEMIC_RUBY_LEXICON & annotateRubySegments', () => {
  it('contains >= 140 curated multi-domain academic terms including explicit 词元/token', () => {
    expect(ACADEMIC_RUBY_LEXICON.length).toBeGreaterThanOrEqual(140);

    const tokenEntry = ACADEMIC_RUBY_LEXICON.find((e) => e.id === 'token');
    expect(tokenEntry).toBeDefined();
    expect(tokenEntry?.zh).toBe('词元');
    expect(tokenEntry?.en).toBe('token');
    expect(tokenEntry?.zhAliases).toContain('标记词元');

    const domains = new Set(ACADEMIC_RUBY_LEXICON.map((e) => e.domain));
    expect(domains).toEqual(new Set(['nlp', 'cv', 'physics', 'pharma', 'econ', 'general']));
  });

  it('annotates user example 词元 -> token and prefers longest-match-first compounds (缩放点积注意力 before 注意力)', () => {
    const segments: RichSegment[] = [
      {
        kind: 'text',
        text: '编码器将输入词元映射为连续向量，并采用缩放点积注意力计算上下文表征。',
      },
    ];
    const annotated = annotateRubySegments(segments, {
      mode: 'smart',
      sourceText:
        'The encoder maps input tokens to continuous vectors and applies scaled dot-product attention.',
    });

    const rubySegs = annotated.filter(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> => s.kind === 'ruby',
    );
    expect(rubySegs.map((s) => `${s.text}:${s.ruby}`)).toEqual([
      '编码器:encoder',
      '词元:token',
      '缩放点积注意力:scaled dot-product attention',
    ]);
    // Plain text projection must remain exact Chinese without ruby leakage
    expect(segmentsToPlainText(annotated)).toBe(
      '编码器将输入词元映射为连续向量，并采用缩放点积注意力计算上下文表征。',
    );
  });

  it('enforces smart mode per-block dedup (advancing past seen compounds), maxPerBlock (5 body / 2 heading), all mode, and off mode', () => {
    const text =
      '多头注意力并行执行多个投影，因此多头注意力结合前馈网络、层归一化、残差连接、位置编码、词元与梯度计算。';
    const base: RichSegment[] = [{ kind: 'text', text }];

    // smart mode (body): deduplicates 2nd 多头注意力 without partially annotating 注意力, and caps at 5
    const smartBody = annotateRubySegments(base, { mode: 'smart', isHeading: false });
    const smartBodyRubies = smartBody.filter(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> => s.kind === 'ruby',
    );
    expect(smartBodyRubies).toHaveLength(5);
    expect(smartBodyRubies.filter((s) => s.termId === 'multi-head-attention')).toHaveLength(1);
    expect(smartBodyRubies.some((s) => s.text === '注意力')).toBe(false);

    // smart mode (heading): caps at 2
    const smartHeading = annotateRubySegments(base, { mode: 'smart', isHeading: true });
    const smartHeadingRubies = smartHeading.filter((s) => s.kind === 'ruby');
    expect(smartHeadingRubies).toHaveLength(2);

    // all mode: annotates both occurrences of 多头注意力 and all remaining terms without cap
    const allAnnotated = annotateRubySegments(base, { mode: 'all' });
    const allRubies = allAnnotated.filter(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> => s.kind === 'ruby',
    );
    expect(allRubies.length).toBeGreaterThanOrEqual(8);
    expect(allRubies.filter((s) => s.termId === 'multi-head-attention')).toHaveLength(2);

    // off mode on fresh segments returns segments untouched
    const offFresh = annotateRubySegments(base, { mode: 'off' });
    expect(offFresh).toBe(base);

    // off mode on previously annotated segments strips ruby cleanly back to original text
    const offToggled = annotateRubySegments(smartBody, { mode: 'off' });
    expect(offToggled.some((s) => s.kind === 'ruby')).toBe(false);
    expect(segmentsToPlainText(offToggled)).toBe(text);

    // Idempotent toggle smart -> all -> smart
    const backToSmart = annotateRubySegments(allAnnotated, { mode: 'smart' });
    expect(backToSmart.filter((s) => s.kind === 'ruby')).toHaveLength(5);
    expect(stripRubySegments(backToSmart)).toEqual([{ kind: 'text', text }]);
  });

  it('never mis-annotates generic single-char compounds like 关键 / 数值 / 阈值 / 均值, while annotating 查询、键与值 when sourceText has query/key/value', () => {
    const falsePositiveTrap: RichSegment[] = [
      {
        kind: 'text',
        text: '关键变量在数值相对论中具有稳定的均值与阈值。',
      },
    ];
    const trapAnnotated = annotateRubySegments(falsePositiveTrap, {
      mode: 'all',
      sourceText: 'Critical variables in numerical relativity maintain stable means and thresholds.',
    });
    const trapRubies = trapAnnotated.filter(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> => s.kind === 'ruby',
    );
    expect(trapRubies.map((r) => r.text)).toEqual(['数值相对论']);
    expect(trapRubies.some((r) => r.text === '键' || r.text === '值')).toBe(false);

    // Explicit Q/K/V enumeration with sourceText containing queries, keys, values
    const qkvSegs: RichSegment[] = [
      { kind: 'text', text: '注意力函数将查询、键与值映射到输出。' },
    ];
    const qkvAnnotated = annotateRubySegments(qkvSegs, {
      mode: 'all',
      sourceText: 'An attention function maps a query and a set of key-value pairs (keys and values) to an output.',
    });
    const qkvRubies = qkvAnnotated.filter(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> => s.kind === 'ruby',
    );
    expect(qkvRubies.map((r) => `${r.text}:${r.ruby}`)).toEqual(
      expect.arrayContaining(['查询:query', '键:key', '值:value']),
    );
  });

  it('links paper glossaryMap entries onto matching ruby terms and preserves citations & math untouched', () => {
    const glossaryMap: Record<string, GlossaryEntry> = {
      MHA: {
        term: 'MHA',
        expansion: 'Multi-Head Attention',
        contextSentence: 'We use Multi-Head Attention (MHA).',
        definedPage: 1,
        definedRect: DUMMY_RECT,
        kind: 'acronym',
      },
      EHC: {
        term: 'EHC',
        expansion: 'enterohepatic circulation',
        contextSentence: 'Enterohepatic circulation (EHC) produces secondary peaks.',
        definedPage: 2,
        definedRect: DUMMY_RECT,
        kind: 'acronym',
      },
    };

    const segs: RichSegment[] = [
      { kind: 'text', text: '采用多头注意力与肠肝循环建模' },
      { kind: 'math', text: '1/√d_k' },
      {
        kind: 'glossary',
        term: 'MHA',
        label: '多头注意力',
        entry: glossaryMap.MHA,
      },
      {
        kind: 'glossary',
        term: 'MHA',
        label: 'MHA',
        entry: glossaryMap.MHA,
      },
    ];

    const annotated = annotateRubySegments(segs, {
      mode: 'smart',
      glossaryMap,
      sourceText: 'Multi-Head Attention and enterohepatic circulation.',
    });

    const mhaRuby = annotated.find(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> =>
        s.kind === 'ruby' && s.text === '多头注意力',
    );
    expect(mhaRuby?.ruby).toBe('multi-head attention');
    expect(mhaRuby?.entry).toBe(glossaryMap.MHA);

    const ehcRuby = annotated.find(
      (s): s is Extract<RichSegment, { kind: 'ruby' }> =>
        s.kind === 'ruby' && s.text === '肠肝循环',
    );
    expect(ehcRuby?.ruby).toBe('enterohepatic circulation');
    expect(ehcRuby?.entry).toBe(glossaryMap.EHC);

    // Math segment stays untouched
    expect(annotated.some((s) => s.kind === 'math' && s.text === '1/√d_k')).toBe(true);

    // Localized Chinese glossary segment gets ruby: 'MHA', while English glossary 'MHA' gets no English-over-English ruby
    const glossSegs = annotated.filter(
      (s): s is Extract<RichSegment, { kind: 'glossary' }> => s.kind === 'glossary',
    );
    expect(glossSegs[0]?.ruby).toBe('MHA');
    expect(glossSegs[1]?.ruby).toBeUndefined();
  });

  it('covers all 5 benchmark domains cleanly (CV, Physics, Pharma, Econ)', () => {
    const multiDomain: RichSegment[] = [
      {
        kind: 'text',
        text: '残差连接与批归一化提升分类性能；引力波干涉仪通过匹配滤波探测双黑洞并合；持续同调分析药代动力学中的血药浓度；节点边际电价反映批发市场的输电拥堵。',
      },
    ];
    const allAnnotated = annotateRubySegments(multiDomain, { mode: 'all' });
    const terms = allAnnotated
      .filter((s): s is Extract<RichSegment, { kind: 'ruby' }> => s.kind === 'ruby')
      .map((s) => `${s.text}:${s.ruby}`);

    expect(terms).toEqual(
      expect.arrayContaining([
        '残差连接:residual connection',
        '批归一化:batch normalization',
        '引力波:gravitational wave',
        '干涉仪:interferometer',
        '匹配滤波:matched filtering',
        '双黑洞并合:binary black hole merger',
        '持续同调:persistent homology',
        '药代动力学:pharmacokinetics',
        '血药浓度:plasma concentration',
        '节点边际电价:LMP',
        '批发市场:wholesale market',
        '输电拥堵:transmission congestion',
      ]),
    );
  });
});
