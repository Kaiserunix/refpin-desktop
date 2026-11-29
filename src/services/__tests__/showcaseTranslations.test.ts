import { describe, expect, it } from 'vitest';
import {
  lookupShowcaseTranslation,
  normalizeShowcaseSkeleton,
  SHOWCASE_TRANSLATIONS,
  type ShowcasePaperId,
} from '../showcaseTranslations';

const COMMON_ENGLISH_PROSE_WORDS = new Set([
  'the',
  'and',
  'two',
  'our',
  'while',
  'we',
  'it',
  'has',
  'for',
  'with',
  'from',
  'that',
  'this',
  'which',
  'where',
  'into',
  'using',
  'between',
  'however',
  'therefore',
  'additive',
  'dot',
  'product',
  'gradients',
  'instead',
  'then',
  'also',
  'only',
  'both',
  'each',
  'such',
  'more',
  'most',
  'than',
  'very',
  'can',
  'may',
  'will',
  'should',
  'been',
  'were',
  'are',
  'was',
  'have',
  'had',
  'does',
  'did',
  'not',
  'but',
  'because',
  'since',
  'although',
  'whereas',
  'thus',
  'hence',
  'shows',
  'shown',
  'show',
  'method',
  'model',
  'layer',
  'training',
  'network',
  'results',
  'performance',
  'left',
  'right',
  'top',
  'bottom',
  'middle',
  'row',
  'set',
  'all',
  'get',
  'why',
  'key',
  'value',
  'values',
  'keys',
  'panel',
  'table',
  'figure',
  'section',
  'big',
  'base',
  'plain',
  'option',
  'step',
  'class',
  'vs',
  'error',
  'test',
  'function',
  'attention',
  'residual',
  'learning',
  'gravitational',
  'wave',
  'strain',
]);

describe('showcaseTranslations corpus integrity', () => {
  it('covers all 5 papers and all 28 golden showcase pages with unique ids', () => {
    const expectedPages: Record<ShowcasePaperId, number[]> = {
      attention: [1, 3, 4, 5, 6, 8, 10, 13],
      resnet: [1, 2, 4, 5, 6, 8],
      'ligo-gw150914': [2, 3, 4, 6, 7],
      'topological-pk': [4, 6, 7, 14],
      'energy-econ-dc': [3, 5, 7, 10, 17],
    };

    const ids = new Set<string>();
    const pagesByPaper = new Map<ShowcasePaperId, Set<number>>();

    for (const entry of SHOWCASE_TRANSLATIONS) {
      expect(ids.has(entry.id), `duplicate entry id: ${entry.id}`).toBe(false);
      ids.add(entry.id);
      if (!pagesByPaper.has(entry.paper)) {
        pagesByPaper.set(entry.paper, new Set());
      }
      pagesByPaper.get(entry.paper)!.add(entry.page);
    }

    expect(SHOWCASE_TRANSLATIONS.length).toBeGreaterThanOrEqual(249);

    let totalPages = 0;
    for (const [paper, pages] of Object.entries(expectedPages) as Array<[ShowcasePaperId, number[]]>) {
      const covered = [...(pagesByPaper.get(paper) ?? [])].sort((a, b) => a - b);
      expect(covered, `covered showcase pages for ${paper}`).toEqual(pages);
      totalPages += covered.length;
    }
    expect(totalPages).toBe(28);
  });

  it('has zero English prose residue, zero gibberish loops, zero truncation, and zero fused footnotes across all entries', () => {
    for (const entry of SHOWCASE_TRANSLATIONS) {
      const zh = entry.zh;
      expect(zh.trim().length, `${entry.id} non-empty`).toBeGreaterThan(0);

      // Strip URLs, emails, and underscore math identifiers before scanning for leaked English words
      const stripped = zh
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/\S+@\S+/g, ' ')
        .replace(/\{[^}]+\}/g, ' ')
        .replace(/\b[A-Za-z]+_[A-Za-z0-9_]+\b/g, ' ')
        .replace(/LayerNorm\([^)]+\)/g, ' ')
        .replace(/Sublayer\([^)]+\)/g, ' ')
        .replace(/mAP@\[[^\]]+\]/g, ' ');

      const latinWords = stripped.match(/\b[A-Za-z]{2,}\b/g) ?? [];
      const leaked = latinWords.filter((w) => COMMON_ENGLISH_PROSE_WORDS.has(w.toLowerCase()));
      expect(leaked, `${entry.id} English function/prose word residue`).toEqual([]);

      // Zero adjacent repeated 2-3 char Chinese noun loops (e.g. 参数参数, 关系关系)
      const loops = zh.match(/([\u4e00-\u9fff]{2,3})\1/g);
      expect(loops, `${entry.id} gibberish repetition loop`).toBeNull();

      // Zero mid-character/mid-verb truncation endings
      expect(zh, `${entry.id} clipped clause ending`).not.toMatch(/(?:表现出|关系显|进一步分|在保)。$/);
      expect(zh.trim(), `${entry.id} dangling Chinese preposition`).not.toMatch(/[于与及或在把将被的]$/);

      // Zero fused footnote digits like gradients4 / error3 / competitions1
      const fused = (stripped.match(/\b[a-z]{3,}[1-9]\b/g) ?? []).filter(
        (w) => !/^(?:conv\d|val\d|top\d|fig\d|tab\d|eq\d|p05|l1|h1)$/i.test(w),
      );
      expect(fused, `${entry.id} fused footnote digit`).toEqual([]);

      // Zero mid-sentence ASCII commas/semicolons/parentheses wrapping Chinese text
      expect(stripped, `${entry.id} ASCII punctuation in CJK`).not.toMatch(
        /[\u4e00-\u9fff][,;:]\s*[\u4e00-\u9fff]|[\u4e00-\u9fff]\([^)]*[\u4e00-\u9fff][^)]*\)/,
      );
    }
  });

  it('includes canonical multi-domain academic terminology for ruby furigana across all 5 papers', () => {
    const byPaper = (paper: ShowcasePaperId) =>
      SHOWCASE_TRANSLATIONS.filter((e) => e.paper === paper)
        .map((e) => e.zh)
        .join('\n');

    const att = byPaper('attention');
    for (const term of [
      '词元',
      '缩放点积注意力',
      '加性注意力',
      '多头注意力',
      '自注意力',
      '前馈网络',
      '位置编码',
      '残差连接',
      '层归一化',
      '梯度',
      '归一化指数',
      '丢弃法',
      '束搜索',
    ]) {
      expect(att, `attention missing term ${term}`).toContain(term);
    }

    const res = byPaper('resnet');
    for (const term of [
      '残差学习',
      '残差网络',
      '捷径连接',
      '恒等映射',
      '退化问题',
      '批归一化',
      '瓶颈结构',
      '特征图',
      '随机梯度下降',
      '过拟合',
      '图像分类',
      '目标检测',
    ]) {
      expect(res, `resnet missing term ${term}`).toContain(term);
    }

    const ligo = byPaper('ligo-gw150914');
    for (const term of [
      '引力波',
      '双黑洞并合',
      '应变',
      '干涉仪',
      '数值相对论',
      '广义相对论',
      '匹配滤波',
      '误报率',
      '信噪比',
      '时频谱图',
      '啁啾质量',
      '光度距离',
      '红移',
      '热噪声',
      '散粒噪声',
      '旋进',
      '铃宕',
    ]) {
      expect(ligo, `ligo missing term ${term}`).toContain(term);
    }

    const tpk = byPaper('topological-pk');
    for (const term of [
      '药代动力学',
      '持续同调',
      '延迟嵌入',
      '肠肝循环',
      '血药浓度',
      '房室模型',
      '连通分量',
      '持续图',
      '瓶颈距离',
      '瓦瑟斯坦距离',
      '稀疏采样',
      '拓扑特征',
      '置信区间',
    ]) {
      expect(tpk, `topological-pk missing term ${term}`).toContain(term);
    }

    const eec = byPaper('energy-econ-dc');
    for (const term of [
      '批发市场',
      '批发价格',
      '电网扩容',
      '输电拥堵',
      '节点边际电价',
      '零售电价',
      '居民电价',
      '售电商',
      '违约概率',
      '峰值负荷',
      '蒙特卡洛模拟',
      '对冲比例',
      '数据中心',
      '管制输电',
    ]) {
      expect(eec, `energy-econ-dc missing term ${term}`).toContain(term);
    }
  });

  it('resolves every curated entry via lookupShowcaseTranslation', () => {
    for (const entry of SHOWCASE_TRANSLATIONS) {
      const hit = lookupShowcaseTranslation(entry.en, 'zh-CN');
      expect(hit, `lookup failed for ${entry.id}`).toBe(entry.zh);
    }
  });
});

describe('R1D-resilient skeleton normalization and attention p4 resolution', () => {
  it('normalizes pre-R1D and post-R1D footnote/math artifacts identically', () => {
    expect(normalizeShowcaseSkeleton('extremely small gradients4.')).toBe(
      normalizeShowcaseSkeleton('extremely small gradients⁴.'),
    );
    expect(normalizeShowcaseSkeleton('4To illustrate why the dot products get large')).toBe(
      normalizeShowcaseSkeleton('⁴ To illustrate why the dot products get large'),
    );
    expect(normalizeShowcaseSkeleton('scale the dot products by √1 . dk')).toBe(
      normalizeShowcaseSkeleton('scale the dot products by 1/√d_k.'),
    );
    expect(normalizeShowcaseSkeleton('dimension dmodel = 512 and dk = dv')).toBe(
      normalizeShowcaseSkeleton('dimension d_{model} = 512 and d_k = d_v'),
    );
  });

  it('resolves BOTH pre-R1D and post-R1D variants of attention p4 blocks cleanly', () => {
    const preR1dP4Block7 =
      'While for small values of dk the two mechanisms perform similarly, additive attention outperforms dot product attention without scaling for larger values of dk [3]. We suspect that for large values of dk, the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients4. To counteract this effect, we scale the dot products by √1 . dk';
    const preR1dP4Block7Tok =
      'While for small values of dk the two mechanisms perform similarly, additive attention outperforms dot product attention without scaling for larger values of dk [[C0]]. We suspect that for large values of dk, the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients4. To counteract this effect, we scale the dot products by [[M0]] . dk';

    const postR1dP4Block7 =
      'While for small values of d_k the two mechanisms perform similarly, additive attention outperforms dot product attention without scaling for larger values of d_k [3]. We suspect that for large values of d_k, the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients⁴. To counteract this effect, we scale the dot products by 1/√d_k.';
    const postR1dP4Block7Tok =
      'While for small values of [[M0]] the two mechanisms perform similarly, additive attention outperforms dot product attention without scaling for larger values of [[M1]] [[C0]]. We suspect that for large values of [[M2]], the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients⁴. To counteract this effect, we scale the dot products by [[M3]].';

    const prePlain = lookupShowcaseTranslation(preR1dP4Block7, 'zh-CN');
    const postPlain = lookupShowcaseTranslation(postR1dP4Block7, 'zh-CN');
    expect(prePlain).toBeTruthy();
    expect(postPlain).toBe(prePlain);
    expect(prePlain).toContain('加性注意力');
    expect(prePlain).toContain('点积注意力');
    expect(prePlain).toContain('梯度');
    expect(prePlain).toContain('⁴');
    expect(prePlain).toContain('1/√d_k');
    expect(prePlain).not.toMatch(/\b(?:While|two|our|it|has|gradients4)\b/);

    const preTokOut = lookupShowcaseTranslation(preR1dP4Block7, 'zh-CN', preR1dP4Block7Tok);
    expect(preTokOut).toContain('[[C0]]');
    expect(preTokOut).toContain('[[M0]]');

    const postTokOut = lookupShowcaseTranslation(postR1dP4Block7, 'zh-CN', postR1dP4Block7Tok);
    expect(postTokOut).toContain('[[C0]]');
    expect(postTokOut).toContain('[[M0]]');
    expect(postTokOut).toContain('[[M1]]');
    expect(postTokOut).toContain('[[M2]]');
    expect(postTokOut).toContain('[[M3]]');
    expect(postTokOut).not.toContain('[3]');

    // Also works when caller passes ONLY tokenizedText as sourceText (no separate tokenizedText arg)
    const tokOnlyOut = lookupShowcaseTranslation(postR1dP4Block7Tok, 'zh-CN');
    expect(tokOnlyOut).toContain('[[C0]]');
    expect(tokOnlyOut).toContain('[[M0]]');
    expect(tokOnlyOut).toContain('[[M3]]');
  });

  it('resolves pre-R1D split and post-R1D merged attention p4 Footnote 4 + p4-all-6 scaling factor', () => {
    const p4Block6Pre =
      'The two most commonly used attention functions are additive attention [[C0]], and dot-product (multiplicative) attention. Dot-product attention is identical to our algorithm, except for the scaling factor . Additive attention computes the compatibility function using a feed-forward network with a single hidden layer. While the two are similar in theoretical complexity, dot-product attention is much faster and more space-efficient in practice, since it can be implemented using highly optimized matrix multiplication code.';
    const p4Block6Post =
      'The two most commonly used attention functions are additive attention [[C0]], and dot-product (multiplicative) attention. Dot-product attention is identical to our algorithm, except for the scaling factor [[M0]]. Additive attention computes the compatibility function using a feed-forward network with a single hidden layer. While the two are similar in theoretical complexity, dot-product attention is much faster and more space-efficient in practice, since it can be implemented using highly optimized matrix multiplication code.';

    const outPre = lookupShowcaseTranslation(p4Block6Pre, 'zh-CN');
    const outPost = lookupShowcaseTranslation(p4Block6Post, 'zh-CN');
    expect(outPre).toContain('[[C0]]');
    expect(outPre).toContain('加性注意力');
    expect(outPost).toContain('[[C0]]');
    expect(outPost).toContain('[[M0]]');

    const fn4Pre1 =
      '4To illustrate why the dot products get large, assume that the components of q and k are independent random Pd variables with mean 0 and variance 1. Then their dot product, [[M0]]';
    const fn4Pre2 = 'qiki, has mean 0 and variance dk.';
    const fn4Merged =
      '⁴ To illustrate why the dot products get large, assume that the components of q and k are independent random variables with mean 0 and variance 1. Then their dot product, q · k = ∑_{i=1}^{d_k} q_i k_i, has mean 0 and variance d_k.';

    expect(lookupShowcaseTranslation(fn4Pre1, 'zh-CN')).toContain('[[M0]]');
    expect(lookupShowcaseTranslation(fn4Pre2, 'zh-CN')).toContain('方差为 d_k');
    expect(lookupShowcaseTranslation(fn4Merged, 'zh-CN')).toContain('方差为 d_k');
  });

  it('closes the parenthesis cleanly in LIGO p.3 localization paragraph (both split and merged variants)', () => {
    const ligoP3Merged =
      'Only the LIGO detectors were observing at the time of GW150914. The Virgo detector was being upgraded, and GEO 600, though not sufficiently sensitive to detect this event, was operating but not in observational mode. With only two detectors the source position is primarily determined by the relative arrival time and localized to an area of approximately 600 deg² (90% credible region) [39,46].';
    const ligoP3MergedTok =
      'Only the LIGO detectors were observing at the time of GW150914. The Virgo detector was being upgraded, and GEO 600, though not sufficiently sensitive to detect this event, was operating but not in observational mode. With only two detectors the source position is primarily determined by the relative arrival time and localized to an area of approximately 600 deg² (90% credible region) [[C0]].';

    const plainOut = lookupShowcaseTranslation(ligoP3Merged, 'zh-CN');
    expect(plainOut).toContain('定位面积约 600 deg²（90% 置信区间）[39,46]。');

    const tokOut = lookupShowcaseTranslation(ligoP3Merged, 'zh-CN', ligoP3MergedTok);
    expect(tokOut).toContain('定位面积约 600 deg²（90% 置信区间）[[C0]]。');
    expect(tokOut).not.toContain('[39,46]');
  });

  it('preserves v/c and f/c³ in LIGO p.3 Fig. 2 caption instead of corrupting them into v=c / f=c³', () => {
    const ligoFig2Raw =
      'FIG. 2. Top: Estimated gravitational-wave strain amplitude from GW150914 projected onto H1. This shows the full bandwidth of the waveforms, without the filtering used for Fig. 1. The inset images show numerical relativity models of the black hole horizons as the black holes coalesce. Bottom: The Keplerian effective black hole separation in units of Schwarzschild radii (RS 1⁄4 2GM=c2) and the effective relative velocity given by the post-Newtonian parameter v=c 1⁄4 ðGMπf=c3Þ1=3, where f is the gravitational-wave frequency calculated with numerical relativity and M is the total mass (value from Table I).';
    const ligoFig2Tok =
      'FIG. 2. Top: Estimated gravitational-wave strain amplitude from GW150914 projected onto H1. This shows the full bandwidth of the waveforms, without the filtering used for [[C0]]. The inset images show numerical relativity models of the black hole horizons as the black holes coalesce. Bottom: The Keplerian effective black hole separation in units of Schwarzschild radii (RS 1⁄4 2GM=c2) and the effective relative velocity given by the post-Newtonian parameter [[M0]] 1⁄4 ðGMπ[[M1]]3Þ1=3, where f is the gravitational-wave frequency calculated with numerical relativity and M is the total mass (value from [[C1]]).';

    const out = lookupShowcaseTranslation(ligoFig2Raw, 'zh-CN', ligoFig2Tok)!;
    expect(out).toBeTruthy();
    expect(out).toContain('[[C0]]');
    expect(out).toContain('[[C1]]');
    expect(out).toContain('v/c = (GMπ f/c³)^(1/3)');
    expect(out).not.toContain('[[M0]]');
    expect(out).not.toContain('[[M1]]');
    expect(out).not.toContain('v=c');
    expect(out).not.toContain('f=c');
  });
});

describe('anchor preservation across all 5 domains and edge cases', () => {
  it('preserves adjacent and nested math/glossary anchors in topological-pk without duplication', () => {
    const raw =
      'Measurement noise. Additive Gaussian noise, σ from 0 to 10% of Cmax. Loop detection was retained across the tested gradient: the EHC cycle was detected in 20/20 realizations at every σ, and the endogenous cycle in ≥ 17/20 (85%) at every σ. For orientation, 20/20 detections give an exact Clopper–Pearson 95% CI of 83.2– 100%, and 17/20 gives 62.1–96.8%; these small-sample intervals do not justify a claim of certainty. Pers_Ratio drifted upward at high noise (EHC: 0.31 → 0.54 from σ = 0 to 10%), as expected since noise adds shallow prominence to the persistence spectrum. Detection of the presence of a cycle is far more robust than its precise magnitude.';
    const tok =
      'Measurement noise. Additive Gaussian noise, [[M0]] from 0 to 10% of Cmax. Loop detection was retained across the tested gradient: the EHC cycle was detected in 20/20 realizations at every [[M1]], and the endogenous cycle in [[M2]] (85%) at every [[M3]]. For orientation, 20/20 detections give an exact Clopper–Pearson 95% CI of 83.2– 100%, and 17/20 gives 62.1–96.8%; these small-sample intervals do not justify a claim of certainty. Pers_Ratio drifted upward at high noise (EHC: 0.31 [[M4]] from [[M5]] to 10%), as expected since noise adds shallow prominence to the persistence spectrum. Detection of the presence of a cycle is far more robust than its precise magnitude.';

    const out = lookupShowcaseTranslation(raw, 'zh-CN', tok)!;
    expect(out).toBeTruthy();
    for (const anchor of ['[[M0]]', '[[M1]]', '[[M2]]', '[[M3]]', '[[M4]]', '[[M5]]']) {
      expect(out).toContain(anchor);
    }
    // Every σ was replaced cleanly with its matching anchor rather than duplicated
    expect(out).not.toContain('σ');
    expect(out).not.toContain('≥ 17/20');
  });

  it('preserves dense multi-citation + glossary + math anchors on resnet p4', () => {
    const raw =
      'Our implementation for ImageNet follows the practice in [21, 41]. The image is resized with its shorter side randomly sampled in [256, 480] for scale augmentation [41]. A 224×224 crop is randomly sampled from an image or its horizontal flip, with the per-pixel mean subtracted [21]. The standard color augmentation in [21] is used. We adopt batch normalization (BN) [16] right after each convolution and before activation, following [16]. We initialize the weights as in [13] and train all plain/residual nets from scratch. We use SGD with a mini-batch size of 256. The learning rate starts from 0.1 and is divided by 10 when the error plateaus, and the models are trained for up to 60 × 104 iterations. We use a weight decay of 0.0001 and a momentum of 0.9. We do not use dropout [14], following the practice in [16].';
    const tok =
      'Our implementation for ImageNet follows the practice in [[C0]]. The image is resized with its shorter side randomly sampled in [[C1]] for scale augmentation [[C2]]. A [[M0]] crop is randomly sampled from an image or its horizontal flip, with the per-pixel mean subtracted [[C3]]. The standard color augmentation in [[C4]] is used. We adopt batch normalization (BN) [[C5]] right after each convolution and before activation, following [[C6]]. We initialize the weights as in [[C7]] and train all plain/residual nets from scratch. We use [[G0]] with a mini-batch size of 256. The learning rate starts from 0.1 and is divided by 10 when the error plateaus, and the models are trained for up to 60 [[M1]] iterations. We use a weight decay of 0.0001 and a momentum of 0.9. We do not use dropout [[C8]], following the practice in [[C9]].';

    const out = lookupShowcaseTranslation(raw, 'zh-CN', tok)!;
    expect(out).toBeTruthy();
    for (let i = 0; i <= 9; i += 1) {
      expect(out).toContain(`[[C${i}]]`);
    }
    expect(out).toContain('[[G0]]');
    expect(out).toContain('[[M0]]');
    expect(out).toContain('[[M1]]');
    expect(out).not.toContain('[21, 41]');
    expect(out).not.toContain('224×224');
  });

  it('returns null for non-Chinese target languages and arbitrary non-showcase sentences', () => {
    expect(lookupShowcaseTranslation('Attention Is All You Need', 'en')).toBeNull();
    expect(lookupShowcaseTranslation('Attention Is All You Need', 'en-US')).toBeNull();
    expect(
      lookupShowcaseTranslation(
        'Quantum chromodynamics predicts color confinement at low energies in non-Abelian gauge theories.',
        'zh-CN',
      ),
    ).toBeNull();
    expect(lookupShowcaseTranslation('', 'zh-CN')).toBeNull();
  });
});
