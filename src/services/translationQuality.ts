export interface TranslationCleanlinessReport {
  clean: boolean;
  englishResidueWords: string[];
  englishResidueRatePct: number;
  functionWordResidueCount: number;
  functionWordResidue: string[];
  gibberishRepetitionCount: number;
  gibberishMatches: string[];
  truncatedEnding: boolean;
  truncatedMatch: string | null;
  fusedFootnoteCount: number;
  fusedFootnotes: string[];
  asciiPunctuationCount: number;
  issues: string[];
}

/**
 * Common English function, connective, determiner, auxiliary, and high-frequency prose words
 * that MUST NEVER remain untranslated inside Simplified Chinese academic translations.
 */
export const ENGLISH_FUNCTION_PROSE_WORDS: ReadonlySet<string> = new Set([
  // Determiners, articles, pronouns, quantifiers
  'the',
  'a',
  'an',
  'this',
  'that',
  'these',
  'those',
  'we',
  'us',
  'our',
  'ours',
  'it',
  'its',
  'they',
  'them',
  'their',
  'theirs',
  'he',
  'she',
  'his',
  'her',
  'you',
  'your',
  'who',
  'whom',
  'whose',
  'which',
  'what',
  'where',
  'when',
  'why',
  'how',
  'all',
  'both',
  'each',
  'every',
  'either',
  'neither',
  'some',
  'any',
  'many',
  'much',
  'few',
  'several',
  'such',
  'same',
  'other',
  'another',
  'more',
  'most',
  'less',
  'least',
  'one',
  'two',
  'three',
  'four',
  'five',
  'first',
  'second',
  'third',
  // Prepositions & conjunctions & discourse connectives
  'and',
  'or',
  'but',
  'nor',
  'yet',
  'so',
  'for',
  'with',
  'from',
  'into',
  'onto',
  'upon',
  'over',
  'under',
  'above',
  'below',
  'between',
  'among',
  'through',
  'across',
  'within',
  'without',
  'toward',
  'towards',
  'about',
  'around',
  'against',
  'after',
  'before',
  'during',
  'until',
  'unless',
  'while',
  'whereas',
  'although',
  'though',
  'because',
  'since',
  'if',
  'than',
  'as',
  'at',
  'by',
  'in',
  'of',
  'on',
  'to',
  'up',
  'out',
  'off',
  'via',
  'per',
  'however',
  'therefore',
  'thus',
  'hence',
  'instead',
  'then',
  'also',
  'only',
  'very',
  'still',
  'even',
  'just',
  'now',
  'here',
  'there',
  'moreover',
  'furthermore',
  'nevertheless',
  'otherwise',
  'similarly',
  'conversely',
  'respectively',
  'specifically',
  'particularly',
  'especially',
  'generally',
  'typically',
  'usually',
  'often',
  'always',
  'never',
  'already',
  'solely',
  'entirely',
  'simply',
  'directly',
  // Auxiliaries & frequent prose verbs
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'do',
  'does',
  'did',
  'can',
  'could',
  'may',
  'might',
  'will',
  'would',
  'should',
  'must',
  'not',
  'using',
  'use',
  'used',
  'uses',
  'show',
  'shows',
  'shown',
  'make',
  'makes',
  'made',
  'take',
  'takes',
  'taken',
  'give',
  'gives',
  'given',
  'find',
  'found',
  'get',
  'set',
  'see',
  'seen',
  'keep',
  'allow',
  'allows',
  'provide',
  'provides',
  'require',
  'requires',
  'achieve',
  'achieves',
  'compute',
  'computes',
  'computed',
  'perform',
  'performs',
  'apply',
  'applies',
  'based',
  'including',
  'following',
  // High-frequency untranslated academic prose content words
  'additive',
  'dot-product',
  'dot',
  'scaled',
  'multi-head',
  'self-attention',
  'feed-forward',
  'gradients',
  'gradient',
  'method',
  'methods',
  'model',
  'models',
  'layer',
  'layers',
  'training',
  'network',
  'networks',
  'results',
  'result',
  'performance',
  'attention',
  'function',
  'functions',
  'compatibility',
  'hidden',
  'values',
  'value',
  'keys',
  'key',
  'queries',
  'query',
  'weights',
  'weight',
  'matrix',
  'multiplication',
  'dimension',
  'dimensions',
  'scaling',
  'factor',
  'practice',
  'theoretical',
  'complexity',
  'faster',
  'space-efficient',
  'left',
  'right',
]);

/**
 * Case-insensitive proper nouns, architectures, datasets, optimizers, geographic/institution names,
 * and domain constants allowed to remain in Latin script inside Chinese academic prose.
 */
const ALLOWED_PROPER_NOUNS_LOWER: ReadonlySet<string> = new Set([
  'transformer',
  'transformers',
  'bert',
  'roberta',
  'gpt',
  'resnet',
  'resnext',
  'convnext',
  'vgg',
  'alexnet',
  'googlenet',
  'inception',
  'densenet',
  'mobilenet',
  'vit',
  'swin',
  'imagenet',
  'cifar',
  'coco',
  'mnist',
  'pascal',
  'voc',
  'squad',
  'glue',
  'wmt',
  'bleu',
  'rouge',
  'ligo',
  'virgo',
  'kagra',
  'hanford',
  'livingston',
  'ercot',
  'texas',
  'california',
  'pjm',
  'caiso',
  'nyiso',
  'miso',
  'spp',
  'adam',
  'adamw',
  'rmsprop',
  'adagrad',
  'dropout',
  'relu',
  'gelu',
  'silu',
  'swish',
  'softmax',
  'layernorm',
  'batchnorm',
  'groupnorm',
  'nvidia',
  'pytorch',
  'tensorflow',
  'cuda',
  'keras',
  'jax',
  'python',
  'rust',
  'typescript',
  'javascript',
  'linux',
  'windows',
  'macos',
  'chromium',
  'webview2',
  'tauri',
  'sqlite',
  'monte',
  'carlo',
  'takens',
  'wasserstein',
  'betti',
  'vietoris',
  'rips',
  'fabry',
  'perot',
  'pérot',
  'einstein',
  'newton',
  'gauss',
  'gaussian',
  'bayesian',
  'markov',
  'fourier',
  'laplace',
  'lagrange',
  'lagrangian',
  'hamiltonian',
  'euclidean',
  'riemannian',
  'kerr',
  'schwarzschild',
  'doppler',
  'poisson',
  'chebyshev',
  'boltzmann',
  'shannon',
  'kullback',
  'leibler',
  'vaswani',
  'bahdanau',
  'luong',
  'kaiming',
  'xavier',
  'glorot',
  'capex',
  'opex',
  'refpin',
  'latex',
  'bibtex',
  'arxiv',
  'github',
  'openai',
  'deepseek',
  'qwen',
  'llama',
  'claude',
  'gemini',
  'ollama',
  'siliconflow',
  'bytenet',
  'convs2s',
  'gnmt',
  'wordpiece',
  'sentencepiece',
  'bpe',
  'lora',
  'flashattention',
  'unet',
  'yolo',
  'detr',
  'clip',
  'elmo',
  'glove',
  'word2vec',
  'fasttext',
  'scipy',
  'numpy',
  'pandas',
  'scikit',
  'matlab',
  'et',
  'al',
  'vs',
  // Scientific & engineering units
  'hz',
  'khz',
  'mhz',
  'ghz',
  'thz',
  'gw',
  'mw',
  'kw',
  'mwh',
  'kwh',
  'gwh',
  'twh',
  'km',
  'cm',
  'mm',
  'nm',
  'um',
  'μm',
  'ms',
  'ns',
  'us',
  'μs',
  'min',
  'hr',
  'hrs',
  'sec',
  'mpc',
  'gpc',
  'kpc',
  'pc',
  'kg',
  'mg',
  'ug',
  'μg',
  'ml',
  'mol',
  'mmol',
  'db',
  'deg',
  'rad',
  'yr',
  'gyr',
  'myr',
  'ev',
  'kev',
  'mev',
  'gev',
  'tev',
  'usd',
  'eur',
  'gb',
  'mb',
  'kb',
  'tb',
  'pb',
  'flops',
  'gflops',
  'tflops',
  'fps',
  'bps',
  'kbps',
  'mbps',
  'gbps',
  // Flattened math variables commonly preserved verbatim
  'dk',
  'dv',
  'dmodel',
  'dff',
  // Asset labels when standalone
  'fig',
  'tab',
  'eq',
  'alg',
]);

/**
 * Technical alphanumeric identifiers that are NOT fused footnote digits
 * (e.g. `conv3`, `val1`, `layer1`, `fig1`, `tab1`, `eq1`, `dim1`, `top1`, `top5`, `p05`, `l1`, `h1`).
 */
const ALLOWED_ALNUM_IDENTIFIER_RE =
  /^(?:conv|val|layer|block|stage|fig|tab|eq|sec|ref|dim|top|deg|resnet|resnext|vgg|gpt|llama|qwen|bert|wmt|cifar|float|bfloat|fp|bf|uint|int|log|norm|exp|step|tier|phase|level|rank|type|part|case|node|zone|band|cell|port|bus|line|gen|unit|sub|aux|img|vec|mat|var|col|row|bit|sha|md|utf|http|tls|ipv|html|css|cuda|win|gw|lvt|p0|l|h|v|a|p|m|c|g|t|f|s|r|b|k|d)[0-9]+(?:_[a-z0-9]+)?$/i;

const HASH_SALAD_STEM_RUN_RE =
  /(?:特征|机制|模块|约束|映射|权重|结构|过程|指标|参数|表示|关系|策略|状态|序列|空间){4,}/g;

const BIGRAM_REPEAT_RE = /([\u4e00-\u9fff]{2,3})\1/g;

const KNOWN_TRUNCATED_ENDING_RE =
  /(?:表现出|关系显|进一步分|在保|在保持|均表|显著降|有效缓|保持良|取得一|刻画关|结合上|该设计在|通过显式|在多组实验)[。；]?$/;

const DANGLING_PARTICLE_BEFORE_STOP_RE =
  /[\u4e00-\u9fff][于与及或在把将被对向由从按沿朝且而但若虽因则既并仍已正将较最更很太][。；]$/;

const DANGLING_END_WITHOUT_STOP_RE = /[\u4e00-\u9fff][于与及或在把将被的]$/;

const SAFE_INLINE_DOLLAR_MATH_RE =
  /\$(?!\s)(?!\d+(?:[.,]\d+)?(?:\s*(?:million|billion|trillion|thousand|k|m|b|t|%|\/[A-Za-z]+)|\s+[A-Za-z]{2,}|\$))(?:[^$\n]{0,118}[^\s$])\$/gi;

function stripSafeDollarMath(text: string, replacer: (m: string) => string): string {
  return text.replace(SAFE_INLINE_DOLLAR_MATH_RE, (full) => {
    const inner = full.slice(1, -1);
    // Reject currency prose spans like "$16.7 billion annually, compared with $"
    if (/[a-z]{3,}\s+[a-z]{3,}/i.test(inner.replace(/\\text\{[^}]*\}/g, ''))) {
      return full;
    }
    if (!/[\\^_=<>≤≥≈≠±×·÷√∞α-ωΑ-Ωℝℤℕℂ∈∀∃∑∏∫∂∇+-]|^[A-Za-z]$/.test(inner)) {
      return full;
    }
    return replacer(full);
  });
}

/**
 * Masks ruby `<rt>` / `<rp>`, `[[C/G/M]]` anchors, `[[T:zh|en]]` tags, URLs, math expressions,
 * parenthetical author-year citations, and asset references prior to English residue auditing.
 */
function maskNonProseForAudit(raw: string): string {
  const preMasked = raw
    // Strip HTML ruby furigana (<rt>...</rt> and <rp>...</rp>) while keeping base text
    .replace(/<rt\b[^>]*>[\s\S]*?<\/rt>/gi, '')
    .replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, '')
    .replace(/<\/?ruby\b[^>]*>/gi, '')
    // Unwrap inline [[T:中文|English]] ruby markup to keep only the Chinese base text
    .replace(/\[\[T:([^|\]]+)\|[^\]]+\]\]/g, '$1')
    // Strip [[C0]], [[G0]], [[M0]] placeholder tokens
    .replace(/\[\[[CGM]\d+\]\]/g, ' ')
    // Strip URLs and emails
    .replace(/https?:\/\/\S+|www\.\S+|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, ' ');

  return stripSafeDollarMath(preMasked, () => ' ')
    // Strip delimited \(...\) LaTeX math and LaTeX commands
    .replace(/\\\([^)\n]{1,140}\\\)/g, ' ')
    .replace(/\\[A-Za-z]+(?:\{[^}\n]{0,40}\}|[_^](?:\{[^}\n]{0,30}\}|[A-Za-z0-9+-]+))*/g, ' ')
      // Strip Big-O / asymptotic expressions and math function invocations
      .replace(/(?<![A-Za-z0-9_])[OΘΩ]\([^()\n]{1,64}\)/g, ' ')
      .replace(
        /\b(?:softmax|Attention|MultiHead|Concat|LayerNorm|BatchNorm|ReLU|GELU|FFN|Sublayer|PE|sin|cos|exp|log|argmax|argmin)\s*\([^()\n]{1,96}\)/g,
        ' ',
      )
      // Strip subscripted/superscripted math symbols like d_k, d_{model}, W_i^Q, 1/√d_k
      .replace(
        /(?<![A-Za-z0-9_])(?:[0-9]+\s*\/\s*)?√\s*\(?[A-Za-z0-9_{}^+-]+\)?/g,
        ' ',
      )
      .replace(
        /(?<![A-Za-z0-9_])[A-Za-zα-ωΑ-Ω](?:_\{[^}\n]{1,24}\}|_[A-Za-z0-9]+|\^\{[^}\n]{1,24}\}|\^[A-Za-z0-9+-]+)+/g,
        ' ',
      )
      // Strip parenthetical / inline author-year citations like (Vaswani et al., 2017)
      .replace(
        /[（(][A-Z][A-Za-z\-'\s&,.]+(?:et\s+al\.?,?\s*)?\d{4}[a-z]?(?:[;,]\s*[A-Z][A-Za-z\-'\s&,.]+\d{4}[a-z]?)*[）)]/g,
        ' ',
      )
      .replace(/\b[A-Z][A-Za-z-]+\s+et\s+al\.?/g, ' ')
      // Strip asset references (Fig. 2, Figure 2, Table I, Eq. (1), Sec. 3.2, Alg. 1)
      .replace(
        /\b(?:Fig(?:ure)?s?|Tab(?:le)?s?|Eq(?:uation)?s?|Sec(?:tion)?s?|Alg(?:orithm)?s?)\.?\s*[（(]?\s*[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)?\s*[）)]?/gi,
        ' ',
      )
      // Strip solar-mass and common unit compounds (e.g. M⊙, 35 Hz, 18.5 GW)
      .replace(/\bM[⊙☉]/g, ' ');
}

function isAllowedLatinToken(token: string): boolean {
  if (!token) return true;
  // Single-letter mathematical variables (Q, K, V, d, n, k, x, y, N, L)
  if (token.length === 1) return true;
  // Pure digits / Roman numerals / numeric expressions
  if (/^\d+(?:[.,]\d+)*$/.test(token)) return true;
  // Allowed technical alphanumeric identifiers (conv3, val1, ResNet-50, WMT14, GW150914)
  if (ALLOWED_ALNUM_IDENTIFIER_RE.test(token)) return true;
  if (/^(?:ResNet|ResNeXt|VGG|GPT|Llama|Qwen|BERT|BLEU|WMT|CIFAR|GW|LVT|Top|top|F|L|H|P|V|A|T|B|N|D|M)-\d+[A-Za-z]*$/i.test(token)) {
    return true;
  }
  const lower = token.toLowerCase();
  if (ALLOWED_PROPER_NOUNS_LOWER.has(lower)) return true;

  // ALL-CAPS acronyms (2+ uppercase letters/digits, e.g. BERT, LIGO, ERCOT, SGD, SNR, LMP, MHA, FFN, GPU)
  // Guard against all-caps English prose words of >= 3 letters like "THE" or "AND" if they are function words
  if (/^[A-Z][A-Z0-9]{1,10}$/.test(token)) {
    if (token.length >= 3 && ENGLISH_FUNCTION_PROSE_WORDS.has(lower)) {
      return false;
    }
    return true;
  }

  // CamelCase proper product/method names like LayerNorm, BatchNorm, FlashAttention, ResNet, ImageNet, MultiHead
  if (/^[A-Z][a-z]+[A-Z][A-Za-z0-9]*$/.test(token)) {
    return true;
  }

  // Hyphenated tokens where every segment is allowed (e.g. Fabry-Pérot, Monte-Carlo, ResNet-50)
  if (token.includes('-')) {
    const parts = token.split('-').filter(Boolean);
    if (parts.length >= 2 && parts.every((part) => isAllowedLatinToken(part))) {
      return true;
    }
  }

  return false;
}

function detectFusedFootnotes(text: string): string[] {
  const masked = maskNonProseForAudit(text);
  const matches: string[] = [];
  const re = /(?<![A-Za-z0-9_])([A-Za-z]{3,})([1-9]\d?)(?=[.,;:!?。，；：)\]\s]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    const full = m[0];
    if (ALLOWED_ALNUM_IDENTIFIER_RE.test(full)) continue;
    // Skip uppercase catalog/model IDs like GW150914, P100, WMT14, VGG16, BPE2
    if (/^[A-Z]{2,}[0-9]+$/.test(full)) continue;
    // Skip scientific units with numeric exponents like deg2, km2, cm2, ms2
    if (/^(?:deg|km|cm|mm|nm|ms|ns|hz|kw|mw|gw)[23]$/i.test(full)) continue;
    matches.push(full);
  }
  return matches;
}

function detectAsciiPunctuationInChineseProse(text: string): number {
  if (!/\p{Script=Han}/u.test(text)) return 0;
  const masked = maskNonProseForAudit(text)
    // Mask decimals, version numbers, ratios
    .replace(/\b\d+(?:\.\d+)+\b/g, ' ')
    .replace(/\b\d+:\d+\b/g, ' ')
    // Mask section numbering at start of line
    .replace(/^\s*\d+(?:\.\d+)*\./g, ' ');

  let count = 0;
  // ASCII comma/semicolon/colon/period directly after Han or right-fullwidth bracket
  const afterHan = masked.match(/[\u4e00-\u9fff）\]」》]\s*(?:[.,;:]|\.(?!\.))/g);
  if (afterHan) count += afterHan.length;

  // ASCII punctuation before Han (e.g. "Transformer, 该模型" or "0.5. 在此")
  const beforeHan = masked.match(/(?<=[A-Za-z0-9])\s*[.,;:]\s+(?=[\u4e00-\u9fff])/g);
  if (beforeHan) count += beforeHan.length;

  // ASCII parentheses containing Han or immediately adjacent to Han
  const asciiParens = masked.match(/\([^()\n]*[\u4e00-\u9fff][^()\n]*\)|(?<=[\u4e00-\u9fff])\s*\([^()\n]{1,40}\)/g);
  if (asciiParens) count += asciiParens.length;

  return count;
}

/**
 * Audits Simplified Chinese translation output for untranslated English prose residue,
 * gibberish bigram/noun repetition loops, mid-word truncation, fused footnote digits,
 * and ASCII punctuation leaks inside Chinese prose.
 */
export function auditTranslationCleanliness(
  zhText: string,
  sourceText?: string,
): TranslationCleanlinessReport {
  void sourceText;
  const raw = (zhText ?? '').trim();
  if (!raw) {
    return {
      clean: true,
      englishResidueWords: [],
      englishResidueRatePct: 0,
      functionWordResidueCount: 0,
      functionWordResidue: [],
      gibberishRepetitionCount: 0,
      gibberishMatches: [],
      truncatedEnding: false,
      truncatedMatch: null,
      fusedFootnoteCount: 0,
      fusedFootnotes: [],
      asciiPunctuationCount: 0,
      issues: [],
    };
  }

  const fusedFootnotes = detectFusedFootnotes(raw);
  const masked = maskNonProseForAudit(raw);

  // Extract residual Latin prose tokens (keeping trailing digits so technical IDs like conv3/layer1/top5 stay intact)
  const englishResidueWords: string[] = [];
  const functionWordResidue: string[] = [];
  const latinWordRe = /[A-Za-z][A-Za-z0-9'-]{1,}/g;
  let m: RegExpExecArray | null;
  while ((m = latinWordRe.exec(masked)) !== null) {
    const token = m[0].replace(/^['-]+|['-]+$/g, '');
    if (token.length < 2) continue;
    if (isAllowedLatinToken(token)) continue;
    // For fused footnotes like "gradients4", audit the alpha stem cleanly (avoiding duplicate "gradients4" + "gradients")
    const isFused = fusedFootnotes.includes(token);
    const normalizedToken = isFused ? token.replace(/\d+$/, '') : token;
    if (normalizedToken.length < 2 || isAllowedLatinToken(normalizedToken)) continue;
    englishResidueWords.push(normalizedToken);
    const lower = normalizedToken.toLowerCase();
    if (ENGLISH_FUNCTION_PROSE_WORDS.has(lower)) {
      functionWordResidue.push(normalizedToken);
    } else if (normalizedToken.includes('-')) {
      const subParts = normalizedToken.split('-').filter(Boolean);
      if (subParts.some((p) => ENGLISH_FUNCTION_PROSE_WORDS.has(p.toLowerCase()))) {
        functionWordResidue.push(normalizedToken);
      }
    }
  }

  // Also include base words of fused footnotes (e.g. "gradients4" -> "gradients") if not already counted
  for (const fused of fusedFootnotes) {
    const stem = fused.replace(/\d+$/, '');
    if (stem.length >= 2 && !isAllowedLatinToken(stem)) {
      if (!englishResidueWords.includes(stem)) {
        englishResidueWords.push(stem);
      }
      if (
        ENGLISH_FUNCTION_PROSE_WORDS.has(stem.toLowerCase()) &&
        !functionWordResidue.includes(stem)
      ) {
        functionWordResidue.push(stem);
      }
    }
  }

  const hanCount = (masked.match(/\p{Script=Han}/gu) ?? []).length;
  const residueChars = englishResidueWords.reduce((sum, w) => sum + w.length, 0);
  const denom = hanCount + residueChars;
  const englishResidueRatePct =
    denom > 0 ? Number(((residueChars / denom) * 100).toFixed(2)) : 0;

  // Gibberish repetition loops & 4+ hash-stem word-salad runs
  const gibberishMatches: string[] = [];
  BIGRAM_REPEAT_RE.lastIndex = 0;
  while ((m = BIGRAM_REPEAT_RE.exec(masked)) !== null) {
    gibberishMatches.push(m[0]);
  }
  HASH_SALAD_STEM_RUN_RE.lastIndex = 0;
  while ((m = HASH_SALAD_STEM_RUN_RE.exec(masked)) !== null) {
    if (!gibberishMatches.includes(m[0])) {
      gibberishMatches.push(m[0]);
    }
  }

  // Mid-character / mid-verb truncation detection
  let truncatedEnding = false;
  let truncatedMatch: string | null = null;
  const knownTrunc = KNOWN_TRUNCATED_ENDING_RE.exec(masked.trim());
  const particleTrunc = DANGLING_PARTICLE_BEFORE_STOP_RE.exec(masked.trim());
  const danglingNoStop = DANGLING_END_WITHOUT_STOP_RE.exec(masked.trim());
  if (knownTrunc) {
    truncatedEnding = true;
    truncatedMatch = knownTrunc[0];
  } else if (particleTrunc) {
    truncatedEnding = true;
    truncatedMatch = particleTrunc[0];
  } else if (danglingNoStop) {
    truncatedEnding = true;
    truncatedMatch = danglingNoStop[0];
  } else {
    // Check unbalanced Chinese parentheses in body prose (often a sign of mid-clause clipping)
    const openZh = (masked.match(/（/g) ?? []).length;
    const closeZh = (masked.match(/）/g) ?? []).length;
    if (openZh > closeZh) {
      truncatedEnding = true;
      truncatedMatch = 'unclosed （';
    }
  }

  const asciiPunctuationCount = detectAsciiPunctuationInChineseProse(raw);

  const issues: string[] = [];
  if (functionWordResidue.length > 0) {
    issues.push(`function-word-residue(${functionWordResidue.join(',')})`);
  }
  if (englishResidueRatePct >= 2.5) {
    issues.push(`english-residue-rate(${englishResidueRatePct}%)`);
  }
  if (gibberishMatches.length > 0) {
    issues.push(`gibberish-repetition(${gibberishMatches.join(',')})`);
  }
  if (truncatedEnding) {
    issues.push(`truncated-ending(${truncatedMatch})`);
  }
  if (fusedFootnotes.length > 0) {
    issues.push(`fused-footnotes(${fusedFootnotes.join(',')})`);
  }
  if (asciiPunctuationCount > 0) {
    issues.push(`ascii-punctuation(${asciiPunctuationCount})`);
  }

  const clean =
    englishResidueRatePct < 2.5 &&
    functionWordResidue.length === 0 &&
    gibberishMatches.length === 0 &&
    !truncatedEnding &&
    fusedFootnotes.length === 0 &&
    asciiPunctuationCount === 0;

  return {
    clean,
    englishResidueWords,
    englishResidueRatePct,
    functionWordResidueCount: functionWordResidue.length,
    functionWordResidue,
    gibberishRepetitionCount: gibberishMatches.length,
    gibberishMatches,
    truncatedEnding,
    truncatedMatch,
    fusedFootnoteCount: fusedFootnotes.length,
    fusedFootnotes,
    asciiPunctuationCount,
    issues,
  };
}

/**
 * Cleanly normalizes mid-paragraph ASCII punctuation (`.`, `,`, `;`, `:`, `(`, `)`) inside
 * Chinese prose to full-width `。`, `，`, `；`, `：`, `（`, `）` WITHOUT breaking decimals (`0.5`),
 * version/section numbers (`3.2.1`), `Fig. 2`, `Table 1`, `Eq. (1)`, URLs, math expressions,
 * or `[[C/G/M]]` anchors.
 */
export function normalizeChineseTypography(text: string): string {
  if (!text || !/\p{Script=Han}/u.test(text)) return text;

  const stash: string[] = [];
  const hold = (match: string): string => {
    const idx = stash.length;
    stash.push(match);
    return `\uE000P${idx}\uE001`;
  };

  let out = text;

  // 1. Protect anchors, inline ruby tags, HTML ruby, URLs, emails
  out = out.replace(/\[\[[CGM]\d+\]\]/g, hold);
  out = out.replace(/\[\[T:[^|\]]+\|[^\]]+\]\]/g, hold);
  out = out.replace(/<ruby\b[^>]*>[\s\S]*?<\/ruby>/gi, hold);
  out = out.replace(/https?:\/\/[^\s)）\]】]+|www\.[^\s)）\]】]+/g, hold);
  out = out.replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, hold);

  // 2. Protect delimited LaTeX, Big-O, and explicit math function calls (never trapping currency spans like "$16.7 billion ... $24")
  out = stripSafeDollarMath(out, hold);
  out = out.replace(/\\\([^)\n]{1,140}\\\)/g, hold);
  out = out.replace(/(?<![A-Za-z0-9_])[OΘΩ]\([^()\n]{1,64}\)/g, hold);
  out = out.replace(
    /\b(?:softmax|Attention|MultiHead|Concat|LayerNorm|BatchNorm|ReLU|GELU|FFN|Sublayer|PE|sin|cos|exp|log|argmax|argmin)\s*\([^()\n]{1,96}\)/g,
    hold,
  );
  out = out.replace(/\\[A-Za-z]+(?:\{[^}\n]{0,40}\})*/g, hold);

  // 3. Protect asset & academic references (Fig. 2, Table 1, Eq. (1), Sec. 3.2, et al., e.g., i.e., vs.)
  out = out.replace(
    /\b(?:Fig(?:ure)?s?|Tab(?:le)?s?|Eq(?:uation)?s?|Sec(?:tion)?s?|Alg(?:orithm)?s?)\.\s*(?:\(\s*[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)?\s*\)|[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)?)/gi,
    hold,
  );
  out = out.replace(
    /\b(?:Table|Figure|Section|Algorithm|Theorem|Lemma|Proposition)\s+[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*/gi,
    hold,
  );
  out = out.replace(
    /(?:式|公式|方程)\s*\(\s*[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)?\s*\)/g,
    hold,
  );
  out = out.replace(
    /\([A-Z][A-Za-z\-'\s&,.]+(?:et\s+al\.?,?\s*)?\d{4}[a-z]?(?:[;,]\s*[A-Z][A-Za-z\-'\s&,.]+\d{4}[a-z]?)*\)/g,
    hold,
  );
  out = out.replace(/\b(?:et\s+al|e\.g|i\.e|vs|Dr|Prof|No|Vol|pp)\./gi, hold);

  // 4. Protect section numbers, version numbers, decimals, thousands-separated numbers, math tuples (Q, K, V)/(0.5, 0.9), and ratios
  out = out.replace(/^\s*\d+(?:\.\d+)*\.?(?=\s)/g, hold);
  out = out.replace(
    /[(\[]\s*(?:[-+]?\d+(?:\.\d+)?|[A-Za-z](?:_[A-Za-z0-9]+)?)(?:\s*,\s*(?:[-+]?\d+(?:\.\d+)?|[A-Za-z](?:_[A-Za-z0-9]+)?))+\s*[)\]]/g,
    hold,
  );
  out = out.replace(/\b\d+(?:\.\d+)+\b/g, hold);
  out = out.replace(/\b\d{1,3}(?:,\d{3})+\b/g, hold);
  out = out.replace(/\b\d+:\d+(?::\d+)?\b/g, hold);

  // 5. Normalize ASCII parentheses in Chinese prose
  out = out.replace(/\(([^()\n]*[\u4e00-\u9fff][^()\n]*)\)/g, '（$1）');
  out = out.replace(
    /([\u4e00-\u9fff\uE001])\s*\(([^()\n]{1,48})\)/g,
    (full, prev: string, inner: string) => {
      // Keep pure English acronym definitions or equation indices only if needed;
      // normalize short prose parentheticals adjacent to Han
      if (/^[A-Za-z0-9_.\-+*/=<>^,\s]{1,24}$/.test(inner.trim()) && /[=<>^*/]/.test(inner)) {
        return full;
      }
      return `${prev}（${inner.trim()}）`;
    },
  );

  // 6. Normalize ASCII comma, semicolon, colon, period, question, exclamation in Chinese prose
  // Comma
  out = out.replace(/([\u4e00-\u9fff）\]」》\uE001])\s*,\s*/g, '$1，');
  out = out.replace(/,\s*(?=[\u4e00-\u9fff（《「])/g, '，');

  // Semicolon
  out = out.replace(/([\u4e00-\u9fff）\]」》\uE001])\s*;\s*/g, '$1；');
  out = out.replace(/;\s*(?=[\u4e00-\u9fff（《「])/g, '；');

  // Colon
  out = out.replace(/([\u4e00-\u9fff）\]」》\uE001])\s*:\s*/g, '$1：');
  out = out.replace(/:\s+(?=[\u4e00-\u9fff（《「])/g, '：');

  // Period (never touch ellipsis `...`)
  out = out.replace(/([\u4e00-\u9fff）\]」》\uE001])\s*\.(?!\.)/g, '$1。');
  out = out.replace(/(?<=[^\d.\s])\s*\.(?!\.)(?=\s+[\u4e00-\u9fff（《「]|\s*$)/g, '。');

  // Question & exclamation marks adjacent to Han
  out = out.replace(/([\u4e00-\u9fff）\]」》\uE001])\s*\?/g, '$1？');
  out = out.replace(/([\u4e00-\u9fff）\]」》\uE001])\s*!/g, '$1！');

  // 7. Tidy spacing around Han & full-width punctuation
  out = out
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\s+([，。；：！？）》」])/g, '$1')
    .replace(/([（《「])\s+/g, '$1')
    .replace(/([，。；：！？])\s+(?=[\u4e00-\u9fff（《「])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // 8. Restore all protected spans verbatim
  out = out.replace(/\uE000P(\d+)\uE001/g, (_m, idxStr: string) => stash[Number(idxStr)] ?? '');

  return out;
}
