import { describe, expect, it } from 'vitest';
import type { GlossaryEntry } from '../../types/paper';
import { ACADEMIC_RUBY_LEXICON } from '../termRuby';
import {
  ACADEMIC_TERM_DEFINITIONS,
  MATH_SYMBOL_DEFINITIONS,
  formatOfflineIntuition,
  formatOfflineSummaryEn,
  getDomainLabel,
  lookupTermDefinition,
  resolveTermDisplayStyle,
  type TermDomain,
} from '../termDefinitions';

const DUMMY_RECT = { x: 0.1, y: 0.1, width: 0.12, height: 0.02 };
const HAN_RE = /\p{Script=Han}/u;
const PLACEHOLDER_RE = /(?:TODO|FIXME|TBD|占位|待补充|常见学术术语|该领域的重要概念)/i;

describe('termDefinitions: ACADEMIC_TERM_DEFINITIONS 100% coverage & quality', () => {
  it('covers 100% of ACADEMIC_RUBY_LEXICON entries by exact entry.id with real non-placeholder definitions', () => {
    expect(ACADEMIC_RUBY_LEXICON.length).toBeGreaterThanOrEqual(160);
    expect(Object.keys(ACADEMIC_TERM_DEFINITIONS)).toHaveLength(ACADEMIC_RUBY_LEXICON.length);

    const seenSummaries = new Set<string>();
    const missingIds: string[] = [];

    for (const entry of ACADEMIC_RUBY_LEXICON) {
      const def = ACADEMIC_TERM_DEFINITIONS[entry.id];
      if (!def) {
        missingIds.push(entry.id);
        continue;
      }

      expect(def.id).toBe(entry.id);
      expect(def.zh).toBe(entry.zh);
      expect(def.en).toBe(entry.en);
      const electrical = ['grid-reinforcement', 'transmission-congestion', 'peak-demand',
        'load-forecast', 'load-profile', 'demand-response', 'renewable-energy'].includes(entry.id);
      expect(def.domain).toBe(electrical ? 'ee_power' : entry.domain ?? 'general');
      expect(def.isSymbol).toBe(false);

      // Publication-quality, non-placeholder Chinese summary & intuition
      expect(def.summaryZh.trim().length).toBeGreaterThanOrEqual(16);
      expect(HAN_RE.test(def.summaryZh)).toBe(true);
      expect(PLACEHOLDER_RE.test(def.summaryZh)).toBe(false);

      expect(def.intuitionZh?.trim().length ?? 0).toBeGreaterThanOrEqual(10);
      expect(HAN_RE.test(def.intuitionZh ?? '')).toBe(true);
      expect(PLACEHOLDER_RE.test(def.intuitionZh ?? '')).toBe(false);

      // Every concept must have its own distinct explanation
      expect(seenSummaries.has(def.summaryZh)).toBe(false);
      seenSummaries.add(def.summaryZh);

      // Direct lookup by termId always succeeds
      expect(lookupTermDefinition({ termId: entry.id })).toBe(def);
    }

    expect(missingIds).toEqual([]);
  });

  it('provides >= 40 rich math symbol & acronym definitions covering all core paper symbols', () => {
    expect(MATH_SYMBOL_DEFINITIONS.length).toBeGreaterThanOrEqual(40);

    const ids = new Set<string>();
    for (const sym of MATH_SYMBOL_DEFINITIONS) {
      expect(ids.has(sym.id)).toBe(false);
      ids.add(sym.id);
      expect(sym.isSymbol).toBe(true);
      expect(sym.summaryZh.trim().length).toBeGreaterThanOrEqual(16);
      expect(HAN_RE.test(sym.summaryZh)).toBe(true);
      expect(PLACEHOLDER_RE.test(sym.summaryZh)).toBe(false);
      expect(sym.intuitionZh?.trim().length ?? 0).toBeGreaterThanOrEqual(10);
    }

    const requiredSymbols = [
      'd_k',
      'd_v',
      'd_model',
      'Q',
      'K',
      'V',
      'W_i^Q',
      'W_i^K',
      'W_i^V',
      'W^O',
      'PE',
      'h',
      'N',
      'L',
      'softmax',
      'ReLU',
      'LayerNorm',
      'BLEU',
      'F(x)',
      'H(x)',
      'BN',
      'CNN',
      'RNN',
      'LSTM',
      'SNR',
      'h(t)',
      'M_⊙',
      'GW',
      'LIGO',
      'GR',
      'NR',
      'TDA',
      'PK',
      'PD',
      'ERCOT',
      'LMP',
      'MW',
      '∇',
      'λ',
      'σ',
      'θ',
      'Σ',
      'ℝ',
    ];

    for (const sym of requiredSymbols) {
      const found = lookupTermDefinition({ symbol: sym });
      expect(found, `Expected symbol "${sym}" to resolve`).not.toBeNull();
      expect(found?.isSymbol).toBe(true);
      expect(found?.summaryZh.length).toBeGreaterThan(15);
    }
  });
});

describe('termDefinitions: resolveTermDisplayStyle (User Choice 1.1)', () => {
  it('renders compact single-word glosses as ruby in smart mode without stretching Chinese kerning', () => {
    const compactCases: Array<[string, string]> = [
      ['词元', 'token'],
      ['查询', 'query'],
      ['应变', 'strain'],
      ['注意力', 'attention'],
      ['编码器', 'encoder'],
      ['解码器', 'decoder'],
      ['键', 'key'],
      ['困惑度', 'perplexity'],
    ];

    for (const [baseZh, enRuby] of compactCases) {
      expect(
        resolveTermDisplayStyle({ baseZh, enRuby, mode: 'smart' }),
        `${baseZh} + ${enRuby}`,
      ).toBe('ruby');
    }
  });

  it('downgrades multi-word, long, or overly wide glosses to dotted underline in smart mode', () => {
    const underlineCases: Array<[string, string]> = [
      ['缩放点积注意力', 'scaled dot-product attention'],
      ['双黑洞并合', 'binary black hole merger'],
      ['匹配滤波', 'matched filtering'],
      ['序列转导', 'sequence transduction'],
      ['词元化', 'tokenization'],
      ['自注意力', 'self-attention'],
      // Width ratio guard (0.92): prevents wide overhang gaps on 1-2 char bases
      ['值', 'value'],
      ['嵌入', 'embedding'],
      ['梯度', 'gradient'],
      ['波形', 'waveform'],
    ];

    for (const [baseZh, enRuby] of underlineCases) {
      expect(
        resolveTermDisplayStyle({ baseZh, enRuby, mode: 'smart' }),
        `${baseZh} + ${enRuby}`,
      ).toBe('underline');
    }
  });

  it('never renders ruby on headings across all modes, keeping headings clean', () => {
    expect(
      resolveTermDisplayStyle({ baseZh: '词元', enRuby: 'token', mode: 'smart', isHeading: true }),
    ).toBe('underline');
    expect(
      resolveTermDisplayStyle({ baseZh: '词元', enRuby: 'token', mode: 'all', isHeading: true }),
    ).toBe('underline');
    expect(
      resolveTermDisplayStyle({
        baseZh: '词元',
        enRuby: 'token',
        mode: 'underline',
        isHeading: true,
      }),
    ).toBe('underline');
    expect(
      resolveTermDisplayStyle({ baseZh: '词元', enRuby: '', mode: 'smart', isHeading: true }),
    ).toBe('none');
    expect(
      resolveTermDisplayStyle({ baseZh: '词元', enRuby: 'token', mode: 'off', isHeading: true }),
    ).toBe('none');
  });

  it('honors underline, all, and off display modes accurately', () => {
    // underline: always dotted underline, zero <rt>
    expect(resolveTermDisplayStyle({ baseZh: '词元', enRuby: 'token', mode: 'underline' })).toBe(
      'underline',
    );
    expect(
      resolveTermDisplayStyle({
        baseZh: '缩放点积注意力',
        enRuby: 'scaled dot-product attention',
        mode: 'underline',
      }),
    ).toBe('underline');

    // all: ruby for any valid ZH+EN pair, underline for non-pair (e.g. EN-only or missing ruby)
    expect(resolveTermDisplayStyle({ baseZh: '词元', enRuby: 'token', mode: 'all' })).toBe('ruby');
    expect(
      resolveTermDisplayStyle({
        baseZh: '缩放点积注意力',
        enRuby: 'scaled dot-product attention',
        mode: 'all',
      }),
    ).toBe('ruby');
    expect(resolveTermDisplayStyle({ baseZh: 'MHA', enRuby: 'MHA', mode: 'all' })).toBe(
      'underline',
    );
    expect(resolveTermDisplayStyle({ baseZh: '词元', mode: 'all' })).toBe('underline');

    // off: always none
    expect(resolveTermDisplayStyle({ baseZh: '词元', enRuby: 'token', mode: 'off' })).toBe('none');
    expect(
      resolveTermDisplayStyle({
        baseZh: '缩放点积注意力',
        enRuby: 'scaled dot-product attention',
        mode: 'off',
      }),
    ).toBe('none');
  });
});

describe('termDefinitions: lookupTermDefinition & getDomainLabel', () => {
  it('matches by exact termId, ZH, EN, and aliases while disambiguating overlapping concepts', () => {
    expect(lookupTermDefinition({ termId: 'scaled-dot-product-attention' })?.zh).toBe(
      '缩放点积注意力',
    );
    expect(lookupTermDefinition({ termId: 'query-vector' })?.zh).toBe('查询向量');
    expect(lookupTermDefinition({ termId: 'query' })?.zh).toBe('查询');

    // ZH & zhAliases
    expect(lookupTermDefinition({ zh: '标记词元' })?.id).toBe('token');
    expect(lookupTermDefinition({ zh: '编码器-解码器注意力' })?.id).toBe('cross-attention');
    expect(lookupTermDefinition({ zh: '隔室模型' })?.id).toBe('compartmental-model');
    expect(lookupTermDefinition({ zh: '批发电价' })?.id).toBe('wholesale-price');

    // Disambiguate when both zh & en are provided
    expect(lookupTermDefinition({ zh: '查询向量', en: 'query' })?.id).toBe('query-vector');
    expect(lookupTermDefinition({ zh: '查询', en: 'query' })?.id).toBe('query');

    // Case-insensitive EN & enAliases
    expect(lookupTermDefinition({ en: 'TOKENS' })?.id).toBe('token');
    expect(lookupTermDefinition({ en: 'False Alarm Rate' })?.id).toBe('false-alarm-rate');
    expect(lookupTermDefinition({ en: 'locational marginal pricing' })?.id).toBe('lmp');
    expect(lookupTermDefinition({ en: 'ResNet' })?.id).toBe('residual-network');
    expect(lookupTermDefinition({ en: 'query' })?.id).toBe('query');
  });

  it('normalizes LaTeX braces, styling macros, spaces, and Unicode subscripts for math symbols', () => {
    expect(lookupTermDefinition({ symbol: 'd_k' })?.id).toBe('sym:d_k');
    expect(lookupTermDefinition({ symbol: 'd_{k}' })?.id).toBe('sym:d_k');
    expect(lookupTermDefinition({ symbol: 'dₖ' })?.id).toBe('sym:d_k');
    expect(lookupTermDefinition({ symbol: '$d_{k}$' })?.id).toBe('sym:d_k');

    expect(lookupTermDefinition({ symbol: 'd_{model}' })?.id).toBe('sym:d_model');
    expect(lookupTermDefinition({ symbol: 'd_{\\text{model}}' })?.id).toBe('sym:d_model');
    expect(lookupTermDefinition({ symbol: 'd_{\\mathrm{model}}' })?.id).toBe('sym:d_model');

    expect(lookupTermDefinition({ symbol: 'W_i^Q' })?.id).toBe('sym:W_i^Q');
    expect(lookupTermDefinition({ symbol: 'W_{i}^{Q}' })?.id).toBe('sym:W_i^Q');
    expect(lookupTermDefinition({ symbol: 'W^Q_i' })?.id).toBe('sym:W_i^Q');
    expect(lookupTermDefinition({ symbol: 'W^{O}' })?.id).toBe('sym:W^O');

    expect(lookupTermDefinition({ symbol: 'M_{\\odot}' })?.id).toBe('sym:M_sun');
    expect(lookupTermDefinition({ symbol: 'M_sun' })?.id).toBe('sym:M_sun');
    expect(lookupTermDefinition({ symbol: '\\nabla' })?.id).toBe('sym:nabla');
    expect(lookupTermDefinition({ symbol: '\\mathbb{R}' })?.id).toBe('sym:R');
    expect(lookupTermDefinition({ symbol: 'F ( x )' })?.id).toBe('sym:F(x)');

    // Greek case sensitivity: uppercase Σ vs lowercase σ stay distinct
    expect(lookupTermDefinition({ symbol: 'Σ' })?.id).toBe('sym:Sigma');
    expect(lookupTermDefinition({ symbol: 'σ' })?.id).toBe('sym:sigma');
    expect(lookupTermDefinition({ symbol: '\\Sigma' })?.id).toBe('sym:Sigma');
    expect(lookupTermDefinition({ symbol: '\\sigma' })?.id).toBe('sym:sigma');

    // Direct termId lookup works for both prefixed (`sym:d_k`) and bare (`d_k`) symbol keys
    expect(lookupTermDefinition({ termId: 'sym:d_k' })?.id).toBe('sym:d_k');
    expect(lookupTermDefinition({ termId: 'd_k' })?.id).toBe('sym:d_k');
  });

  it('resolves or cleanly synthesizes definitions from paper glossaryEntry without false domain hijacks', () => {
    const knownGlossary: GlossaryEntry = {
      term: 'MHA',
      expansion: 'Multi-Head Attention',
      contextSentence: 'We use Multi-Head Attention (MHA) in each encoder block.',
      definedPage: 3,
      definedRect: DUMMY_RECT,
      kind: 'acronym',
    };
    const linked = lookupTermDefinition({ glossaryEntry: knownGlossary });
    expect(linked?.id).toBe('multi-head-attention');

    // Acronym collision with a different paper-specific expansion should NOT hijack to pharmacodynamics
    const collidingGlossary: GlossaryEntry = {
      term: 'PD',
      expansion: 'Parkinson Disease',
      contextSentence: 'We evaluate gait markers in Parkinson Disease (PD) cohorts.',
      definedPage: 2,
      definedRect: DUMMY_RECT,
      kind: 'acronym',
    };
    const synthesizedCollision = lookupTermDefinition({ glossaryEntry: collidingGlossary });
    expect(synthesizedCollision).not.toBeNull();
    expect(synthesizedCollision?.id).toBe('glossary:PD');
    expect(synthesizedCollision?.summaryZh).toContain('Parkinson Disease');
    expect(synthesizedCollision?.summaryZh).toContain('第 2 页');
    expect(synthesizedCollision?.summaryEn).toBe(
      'Abbreviation/term defined on page 2: PD stands for Parkinson Disease.',
    );
    expect(synthesizedCollision?.intuitionZh).toBe(collidingGlossary.contextSentence);

    // Paper-defined custom math symbol
    const customSymbolGlossary: GlossaryEntry = {
      term: 'κ_eff',
      expansion: 'effective thermal conductivity',
      contextSentence: 'Here κ_eff denotes the effective thermal conductivity of the composite.',
      definedPage: 5,
      definedRect: DUMMY_RECT,
      kind: 'symbol',
    };
    const synthesizedSym = lookupTermDefinition({ glossaryEntry: customSymbolGlossary });
    expect(synthesizedSym?.id).toBe('glossary:κ_eff');
    expect(synthesizedSym?.domain).toBe('math');
    expect(synthesizedSym?.isSymbol).toBe(true);
    expect(synthesizedSym?.summaryZh).toContain('effective thermal conductivity');
    expect(synthesizedSym?.summaryEn).toBe(
      'Symbol defined on page 5: κ_eff stands for effective thermal conductivity.',
    );

    // Unknown query returns null
    expect(lookupTermDefinition({ en: 'completely-unknown-xyz-term' })).toBeNull();
    expect(lookupTermDefinition({})).toBeNull();
  });

  it('returns localized labels for every TermDomain in zh and en', () => {
    const domains: TermDomain[] = ['nlp', 'cv', 'physics', 'pharma', 'econ', 'ee_power', 'math', 'general'];
    for (const domain of domains) {
      const zh = getDomainLabel(domain, 'zh');
      const en = getDomainLabel(domain, 'en');
      expect(zh.length).toBeGreaterThan(0);
      expect(HAN_RE.test(zh)).toBe(true);
      expect(en.length).toBeGreaterThan(0);
      expect(/[A-Za-z]/.test(en)).toBe(true);
    }
  });

  it('never leaks Han characters via formatOfflineSummaryEn or formatOfflineIntuition in EN mode across all curated definitions', () => {
    const allDefs = [
      ...Object.values(ACADEMIC_TERM_DEFINITIONS),
      ...MATH_SYMBOL_DEFINITIONS,
    ];
    for (const def of allDefs) {
      const enSummary = formatOfflineSummaryEn(def);
      expect(enSummary.length, `Expected non-empty EN summary for ${def.id}`).toBeGreaterThan(0);
      expect(HAN_RE.test(enSummary), `Leaked Han in EN summary for ${def.id}: ${enSummary}`).toBe(
        false,
      );

      const enIntuition = formatOfflineIntuition(def, 'en');
      if (enIntuition) {
        expect(
          HAN_RE.test(enIntuition),
          `Leaked Han in EN intuition for ${def.id}: ${enIntuition}`,
        ).toBe(false);
      }
    }

    // Curated EN definitions exist for key cross-paper acronyms (SNR, SGD, ERCOT)
    expect(lookupTermDefinition({ termId: 'snr' })?.summaryEn).toContain('Signal-to-Noise Ratio');
    expect(lookupTermDefinition({ termId: 'sym:SNR' })?.summaryEn).toContain('Signal-to-Noise Ratio');
    expect(lookupTermDefinition({ termId: 'sgd' })?.summaryEn).toContain('Stochastic Gradient Descent');
    expect(lookupTermDefinition({ symbol: 'ERCOT' })?.summaryEn).toContain(
      'Electric Reliability Council of Texas',
    );

    // Synthesized EN glossary entry preserves English context as intuitionEn while omitting Han context
    const enGloss = lookupTermDefinition({
      glossaryEntry: {
        term: 'WSJ',
        expansion: 'Wall Street Journal',
        contextSentence: 'We evaluate on the Wall Street Journal (WSJ) benchmark.',
        definedPage: 9,
        definedRect: DUMMY_RECT,
        kind: 'acronym',
      },
    });
    expect(formatOfflineIntuition(enGloss!, 'en')).toBe(
      'We evaluate on the Wall Street Journal (WSJ) benchmark.',
    );

    const zhGloss = lookupTermDefinition({
      glossaryEntry: {
        term: 'XYZ',
        expansion: 'Custom Metric',
        contextSentence: '本文提出自定义评测指标 XYZ。',
        definedPage: 2,
        definedRect: DUMMY_RECT,
        kind: 'acronym',
      },
    });
    expect(formatOfflineIntuition(zhGloss!, 'en')).toBeUndefined();
    expect(formatOfflineIntuition(zhGloss!, 'zh')).toBe('本文提出自定义评测指标 XYZ。');
  });
});
