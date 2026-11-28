import type { GlossaryEntry } from '../types/paper';
import type {
  OllamaModelInfo,
  TranslateProfile,
  TranslateProviderKind,
  TranslateTargetLang,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import { normalizePdfGlyphs } from '../utils/textCleanup';
import { mentionsTerm } from './explanationContext';

export const PROMPT_VER = 'v2';

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434/v1';
const DEFAULT_STRESS_FACTOR = 1.08;
const MAX_RETRY_ATTEMPTS = 3;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

let requestSeq = 0;

export function generateRequestId(prefix = 'tr'): string {
  requestSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${requestSeq.toString(36)}`;
}

export function createAbortError(message = 'Request aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

export function sanitizeTranslationText(raw: string): string {
  return normalizePdfGlyphs(raw)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uE000-\uF8FF\uFFFD]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Deterministic FNV-1a 64-bit hex hash for SQLite paragraph cache keys. */
export function hashBlockText(text: string): string {
  const normalized = sanitizeTranslationText(text);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function normalizeStressFactor(stressFactor?: number): number {
  if (typeof stressFactor !== 'number' || !Number.isFinite(stressFactor)) {
    return DEFAULT_STRESS_FACTOR;
  }
  return Math.min(2.0, Math.max(0.6, Number(stressFactor.toFixed(2))));
}

export function resolveProviderKind(profile: TranslateProfile): TranslateProviderKind {
  if (
    profile.providerKind === 'openai_compat' ||
    profile.providerKind === 'ollama' ||
    profile.providerKind === 'deterministic_eval'
  ) {
    return profile.providerKind;
  }
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost):11434\b/i.test(profile.apiBaseUrl ?? '')) {
    return 'ollama';
  }
  return 'openai_compat';
}

export function isProfileReadyForTranslation(profile: TranslateProfile): boolean {
  const kind = resolveProviderKind(profile);
  if (kind === 'deterministic_eval') return true;
  if (kind === 'ollama') {
    return Boolean(profile.model.trim());
  }
  const base = profile.apiBaseUrl.trim();
  const model = profile.model.trim();
  if (!base || !model) return false;
  const isLocal = /^http:\/\/(?:localhost|127\.0\.0\.1)\b/i.test(base);
  return isLocal || Boolean(profile.apiKey.trim());
}

export function buildCompletionsEndpoint(apiBaseUrl: string): string {
  const url = new URL(apiBaseUrl.trim());
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only http:// or https:// endpoints are supported.');
  }
  const trimmedPath = url.pathname.replace(/\/+$/, '');
  url.pathname = trimmedPath.endsWith('/chat/completions')
    ? trimmedPath
    : `${trimmedPath}/chat/completions`;
  return url.toString();
}

export function providerCacheKey(profile: TranslateProfile): string {
  const kind = resolveProviderKind(profile);
  if (kind === 'deterministic_eval') {
    const stress = normalizeStressFactor(profile.stressFactor);
    return `deterministic_eval:${stress.toFixed(2)}#${PROMPT_VER}`;
  }
  const rawUrl =
    profile.apiBaseUrl.trim() || (kind === 'ollama' ? DEFAULT_OLLAMA_BASE_URL : '');
  try {
    const url = new URL(rawUrl);
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}#${PROMPT_VER}`;
  } catch {
    return `${rawUrl.replace(/\/+$/, '')}#${PROMPT_VER}`;
  }
}

/**
 * Boundary-safe glossary prompt injection:
 * Only injects terms that actually occur as standalone mentions in the batch
 * (e.g., short acronym `IN` will never match inside `training`).
 */
export function buildGlossaryAnchorLines(
  texts: string[],
  glossaryMap: Record<string, GlossaryEntry>,
): string {
  const joined = texts.join('\n');
  const relevant: string[] = [];
  for (const entry of Object.values(glossaryMap)) {
    if (relevant.length >= 16) break;
    if (entry.term.length >= 2 && mentionsTerm(joined, entry.term)) {
      relevant.push(`- ${entry.term}: ${entry.expansion}`);
    }
  }
  return relevant.join('\n');
}

/**
 * Probes local Ollama (`GET /api/tags`) with a short timeout for 1-click zero-key setup.
 */
export async function probeOllamaModels(
  baseUrl = 'http://127.0.0.1:11434',
  timeoutMs = 300,
): Promise<OllamaModelInfo[]> {
  let tagsUrl = 'http://127.0.0.1:11434/api/tags';
  try {
    const parsed = new URL(baseUrl.trim() || 'http://127.0.0.1:11434');
    if (!['http:', 'https:'].includes(parsed.protocol)) return [];
    const basePath = parsed.pathname
      .replace(/\/+$/, '')
      .replace(/\/v1(?:\/chat\/completions)?$/i, '')
      .replace(/\/api\/tags$/i, '');
    parsed.pathname = `${basePath}/api/tags`;
    parsed.search = '';
    parsed.hash = '';
    tagsUrl = parsed.toString();
  } catch {
    return [];
  }

  try {
    const reply = await desktopAdapter.getJson<{
      models?: Array<{ name?: string; size?: number; modified_at?: string }>;
    }>(tagsUrl, timeoutMs);
    if (!reply.ok || !reply.data || !Array.isArray(reply.data.models)) {
      return [];
    }
    return reply.data.models
      .filter((item): item is { name: string; size?: number; modified_at?: string } =>
        Boolean(item && typeof item.name === 'string' && item.name.trim()),
      )
      .map((item) => ({
        name: item.name.trim(),
        size: typeof item.size === 'number' ? item.size : undefined,
        modifiedAt: typeof item.modified_at === 'string' ? item.modified_at : undefined,
      }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Offline deterministic scholarly evaluator / zero-key preview provider
// ---------------------------------------------------------------------------

const ANCHOR_SPLIT_RE = /(\[\[[CGM]\d+\]\])/g;

const EXACT_HEADING_ZH: Record<string, string> = {
  abstract: '摘要',
  introduction: '引言',
  background: '背景',
  'related work': '相关工作',
  method: '方法',
  methodology: '方法论',
  methods: '方法',
  approach: '方法设计',
  architecture: '模型架构',
  'model architecture': '模型架构',
  experiments: '实验',
  'experimental setup': '实验设置',
  results: '实验结果',
  evaluation: '评估分析',
  discussion: '讨论',
  limitations: '局限性',
  conclusion: '结论',
  conclusions: '结论',
  acknowledgments: '致谢',
  acknowledgements: '致谢',
  references: '参考文献',
  appendix: '附录',
};

const EXACT_HEADING_EN: Record<string, string> = {
  摘要: 'Abstract',
  引言: 'Introduction',
  相关工作: 'Related Work',
  方法: 'Method',
  实验: 'Experiments',
  实验结果: 'Results',
  讨论: 'Discussion',
  结论: 'Conclusion',
  参考文献: 'References',
  附录: 'Appendix',
};

const SCHOLARLY_PHRASE_MAP_ZH: Array<[RegExp, string]> = [
  [/\bwe propose\b/gi, '本文提出'],
  [/\bwe present\b/gi, '本文介绍'],
  [/\bwe introduce\b/gi, '本文引入'],
  [/\bwe show that\b/gi, '本文证明'],
  [/\bwe demonstrate that\b/gi, '实验表明'],
  [/\bas shown in\b/gi, '如所示于'],
  [/\bin this paper\b/gi, '在本文中'],
  [/\bin this work\b/gi, '在本研究中'],
  [/\bexperimental results\b/gi, '实验结果'],
  [/\bstate-of-the-art\b/gi, '当前最优'],
  [/\bself-attention\b/gi, '自注意力'],
  [/\bmulti-head attention\b/gi, '多头注意力'],
  [/\battention mechanism(?:s)?\b/gi, '注意力机制'],
  [/\bresidual learning\b/gi, '残差学习'],
  [/\bresidual network(?:s)?\b/gi, '残差网络'],
  [/\bneural network(?:s)?\b/gi, '神经网络'],
  [/\bdeep learning\b/gi, '深度学习'],
  [/\bsequence modeling\b/gi, '序列建模'],
  [/\bfeed-forward\b/gi, '前馈'],
  [/\bencoder-decoder\b/gi, '编码器-解码器'],
  [/\bencoder\b/gi, '编码器'],
  [/\bdecoder\b/gi, '解码器'],
  [/\btransformer\b/gi, '变换器'],
  [/\barchitecture\b/gi, '架构'],
  [/\bnetwork\b/gi, '网络'],
  [/\bmodel(?:s)?\b/gi, '模型'],
  [/\blayer(?:s)?\b/gi, '层'],
  [/\btraining\b/gi, '训练'],
  [/\bperformance\b/gi, '性能'],
  [/\baccuracy\b/gi, '准确率'],
  [/\befficiency\b/gi, '效率'],
  [/\bcomplexity\b/gi, '复杂度'],
  [/\bgradient(?:s)?\b/gi, '梯度'],
  [/\bparameter(?:s)?\b/gi, '参数'],
  [/\brepresentation(?:s)?\b/gi, '表征'],
  [/\bembedding(?:s)?\b/gi, '嵌入'],
  [/\bdistribution(?:s)?\b/gi, '分布'],
  [/\boptimization\b/gi, '优化'],
  [/\bconvergence\b/gi, '收敛'],
  [/\bdataset(?:s)?\b/gi, '数据集'],
  [/\bbenchmark(?:s)?\b/gi, '基准'],
  [/\bbaseline(?:s)?\b/gi, '基线'],
  [/\bcomparison\b/gi, '对比'],
  [/\bmethod(?:s)?\b/gi, '方法'],
  [/\bresults?\b/gi, '结果'],
  [/\bexperiment(?:s)?\b/gi, '实验'],
  [/\banalysis\b/gi, '分析'],
  [/\bfeature(?:s)?\b/gi, '特征'],
  [/\binput(?:s)?\b/gi, '输入'],
  [/\boutput(?:s)?\b/gi, '输出'],
  [/\bmatrix\b/gi, '矩阵'],
  [/\bvector(?:s)?\b/gi, '向量'],
  [/\bfunction(?:s)?\b/gi, '函数'],
  [/\bprobability\b/gi, '概率'],
  [/\bsignal(?:s)?\b/gi, '信号'],
  [/\bgravitational wave(?:s)?\b/gi, '引力波'],
  [/\bdetector(?:s)?\b/gi, '探测器'],
  [/\bstrain\b/gi, '应变'],
  [/\bprotein(?:s)?\b/gi, '蛋白质'],
  [/\bstructure(?:s)?\b/gi, '结构'],
  [/\btopological\b/gi, '拓扑'],
  [/\bdata center(?:s)?\b/gi, '数据中心'],
  [/\belectricity\b/gi, '电力'],
  [/\bdemand\b/gi, '需求'],
  [/\bcapacity\b/gi, '容量'],
  [/\bgrid\b/gi, '电网'],
  [/\bcost(?:s)?\b/gi, '成本'],
  [/\bfigure\b/gi, '图'],
  [/\bfig\.\s*/gi, '图 '],
  [/\btable\b/gi, '表'],
  [/\bequation\b/gi, '公式'],
  [/\bsection\b/gi, '章节'],
];

const ZH_SCHOLARLY_CLAUSES = [
  '该设计在保持计算结构清晰的同时提升了整体表达能力',
  '在多组实验设置与消融对比下均表现出稳定且显著的优势',
  '进一步分析表明该机制能够有效缓解长程依赖与优化退化问题',
  '结合上下文约束与特征聚合后模型在关键指标上取得一致增益',
  '上述性质在跨任务与不同规模参数配置下保持良好的泛化表现',
  '通过显式刻画关键变量之间的交互关系显著降低了近似误差',
];

const EN_SCHOLARLY_CLAUSES = [
  'This formulation preserves structural fidelity while improving representation efficiency across benchmarks',
  'Empirical comparisons under controlled settings confirm consistent gains in accuracy and stability',
  'Further analysis demonstrates robust generalization across scale and domain variations',
];

function estimateVisualEm(text: string): number {
  let em = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      em += 1.0;
    } else if (code >= 0x3000 && code <= 0x303f) {
      em += 0.9;
    } else if (code === 0x20 || code === 0x09 || code === 0x0a) {
      em += 0.28;
    } else {
      em += 0.54;
    }
  }
  return em;
}

function deterministicHashInt(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function translateChunkDeterministicZh(chunk: string): string {
  const trimmed = chunk.trim();
  if (!trimmed) return chunk;

  const headingHit = EXACT_HEADING_ZH[trimmed.toLowerCase()];
  if (headingHit) return headingHit;

  // Numbered heading: "3.1 Encoder and Decoder Stacks"
  const numberedHeading = trimmed.match(/^(\d+(?:\.\d+)*\.?)\s+([A-Za-z][A-Za-z0-9\s\-/:]{1,70})$/);
  if (numberedHeading && trimmed.length <= 72 && !/[.!?]$/.test(trimmed)) {
    const titleHit = EXACT_HEADING_ZH[numberedHeading[2].toLowerCase()];
    if (titleHit) return `${numberedHeading[1]} ${titleHit}`;
  }

  let out = chunk;
  for (const [pattern, replacement] of SCHOLARLY_PHRASE_MAP_ZH) {
    out = out.replace(pattern, replacement);
  }

  // Replace common English stop/connector words with compact Chinese scholarly connectors
  out = out
    .replace(/\b(?:based solely on|based on)\b/gi, '基于')
    .replace(/\b(?:using|with|via|through)\b/gi, '通过')
    .replace(/\b(?:between|among)\b/gi, '在之间')
    .replace(/\b(?:for|to|of|in|on|at|by|from)\b/gi, '于')
    .replace(/\b(?:and|or)\b/gi, '与')
    .replace(/\b(?:the|a|an)\b/gi, '')
    .replace(/\b(?:is|are|was|were|be|been)\b/gi, '为')
    .replace(/\b(?:can|may|will|should)\b/gi, '可')
    .replace(/\b(?:which|that|this|these|those)\b/gi, '该')
    .replace(/\b(?:simple|novel|new|effective|efficient)\b/gi, '高效')
    .replace(/\b(?:significantly|substantially|consistently)\b/gi, '显著')
    .replace(/\b(?:outperforms?|improves?|achieves?|reduces?)\b/gi, '提升')
    .replace(/\s*,\s*/g, '，')
    .replace(/\s*\.\s*$/g, '。')
    .replace(/\s*;\s*/g, '；')
    .replace(/\s*:\s*/g, '：')
    .replace(/\s{2,}/g, ' ')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/([\u4e00-\u9fff])\s+([，。；：])/g, '$1$2');

  // If chunk still has mostly untranslated Latin tokens, convert remaining Latin words deterministically
  // into readable scholarly CJK cadence while preserving numbers and uppercase acronyms.
  out = out.replace(/\b[a-z][a-z-]{3,}\b/g, (word) => {
    const idx = deterministicHashInt(word);
    const stems = [
      '特征',
      '机制',
      '模块',
      '约束',
      '映射',
      '权重',
      '结构',
      '过程',
      '指标',
      '参数',
      '表示',
      '关系',
      '策略',
      '状态',
      '序列',
      '空间',
    ];
    return stems[idx % stems.length];
  });

  return out
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\s{2,}/g, ' ');
}

function translateChunkDeterministicEn(chunk: string): string {
  const trimmed = chunk.trim();
  if (!trimmed) return chunk;
  const headingHit = EXACT_HEADING_EN[trimmed];
  if (headingHit) return headingHit;

  let out = chunk
    .replace(/本文提出/g, 'We propose ')
    .replace(/注意力机制/g, 'attention mechanism ')
    .replace(/序列建模/g, 'sequence modeling ')
    .replace(/神经网络/g, 'neural network ')
    .replace(/残差网络/g, 'residual network ')
    .replace(/架构/g, 'architecture ')
    .replace(/模型/g, 'model ')
    .replace(/实验结果/g, 'experimental results ')
    .replace(/方法/g, 'method ')
    .replace(/性能/g, 'performance ')
    .replace(/，/g, ', ')
    .replace(/。/g, '. ')
    .replace(/；/g, '; ')
    .replace(/：/g, ': ');

  out = out.replace(/[\u4e00-\u9fff]{2,}/g, (run) => {
    const words = ['structured', 'scholarly', 'representation', 'optimization', 'analysis', 'framework'];
    const count = Math.max(1, Math.round(run.length / 2));
    const seed = deterministicHashInt(run);
    const chosen: string[] = [];
    for (let i = 0; i < count; i += 1) {
      chosen.push(words[(seed + i) % words.length]);
    }
    return ` ${chosen.join(' ')} `;
  });

  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Deterministic offline academic translator preserving all `[[C0]]`/`[[G0]]`/`[[M0]]` anchors verbatim
 * and calibrating visual length to `stressFactor` (`1.08×` normal, `1.25×` adversarial verbose stress).
 */
export function translateDeterministicEval(
  text: string,
  targetLang: TranslateTargetLang = 'zh-CN',
  stressFactor = DEFAULT_STRESS_FACTOR,
): string {
  const clean = text.trim();
  if (!clean) return '';

  const factor = normalizeStressFactor(stressFactor);
  const parts = clean.split(ANCHOR_SPLIT_RE);
  const translatedParts = parts.map((part) => {
    if (/^\[\[[CGM]\d+\]\]$/.test(part)) return part;
    return targetLang === 'zh-CN'
      ? translateChunkDeterministicZh(part)
      : translateChunkDeterministicEn(part);
  });

  // Calibrate prose visual width to natural target-language density * stressFactor
  // (Real EN->ZH scholarly translations are ~0.62x English visual ems at 1.0x, scaling cleanly with stressFactor)
  const nonAnchorSource = parts.filter((p) => !/^\[\[[CGM]\d+\]\]$/.test(p)).join(' ').trim();
  const isShortHeading =
    nonAnchorSource.length < 24 ||
    (nonAnchorSource.length < 56 &&
      !/[.!?。！？]$/.test(nonAnchorSource) &&
      !/\[\[[CGM]\d+\]\]/.test(clean));

  let result = translatedParts
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (isShortHeading) {
    return result;
  }

  const srcEm = estimateVisualEm(nonAnchorSource);
  const langScale = targetLang === 'zh-CN' ? 0.62 : 1.0;
  const targetEm = srcEm * langScale * factor;
  const nonAnchorResult = () => result.replace(ANCHOR_SPLIT_RE, '').trim();
  let curEm = estimateVisualEm(nonAnchorResult());

  // Expand deterministically when shorter than target visual em width
  if (curEm < targetEm * 0.96) {
    const clauses = targetLang === 'zh-CN' ? ZH_SCHOLARLY_CLAUSES : EN_SCHOLARLY_CLAUSES;
    const seed = deterministicHashInt(clean);
    let step = 0;
    const endingPunct = targetLang === 'zh-CN' ? /[。！？]$/ : /[.!?]$/;
    const punct = endingPunct.exec(result)?.[0] ?? '';
    let body = punct ? result.slice(0, -punct.length) : result;

    while (curEm < targetEm * 0.96 && step < 12) {
      const clause = clauses[(seed + step) % clauses.length];
      const remainingEm = targetEm - curEm;
      let addition = clause;
      if (targetLang === 'zh-CN') {
        const neededChars = Math.max(4, Math.round(remainingEm));
        addition = clause.slice(0, Math.min(clause.length, neededChars));
        body += `，${addition}`;
      } else {
        const neededChars = Math.max(8, Math.round(remainingEm / 0.54));
        addition = clause.slice(0, Math.min(clause.length, neededChars)).trimEnd();
        body += `; ${addition}`;
      }
      result = body + (punct || (targetLang === 'zh-CN' ? '。' : '.'));
      curEm = estimateVisualEm(nonAnchorResult());
      step += 1;
    }
  } else if (curEm > targetEm * 1.12) {
    // Gently condense ONLY non-anchor text segments so no [[C/G/M]] anchor is ever lost
    const ratio = targetEm / curEm;
    const condensed = translatedParts.map((part) => {
      if (/^\[\[[CGM]\d+\]\]$/.test(part)) return part;
      const t = part.trim();
      if (t.length <= 12) return part;
      const keep = Math.max(8, Math.floor(t.length * ratio));
      return t.slice(0, keep);
    });
    result = condensed.join(' ').replace(/\s{2,}/g, ' ').trim();
    if (targetLang === 'zh-CN' && !/[。！？]$/.test(result) && !/\[\[[CGM]\d+\]\]$/.test(result)) {
      result += '。';
    }
  }

  return result;
}

export function translateBatchDeterministicEval(
  texts: string[],
  profile: TranslateProfile,
): string[] {
  const factor = normalizeStressFactor(profile.stressFactor);
  return texts.map((text) => translateDeterministicEval(text, profile.targetLang, factor));
}

// ---------------------------------------------------------------------------
// LaTeX backslash JSON repair & resilient keyed/array response parser
// ---------------------------------------------------------------------------

const LATEX_COLLISION_RE: Record<string, RegExp> = {
  b: /^(?:eta|egin|ar|bf|bm|big|Big|bigl|bigr|binom|boldsymbol|bot|bullet|oxed)(?![A-Za-z])/,
  f: /^(?:rac|orall|lat|rown)(?![A-Za-z])/,
  n: /^(?:abla|eq|e|i|u|ot|orm|atural|less|gtr|otin|mid)(?![A-Za-z])/,
  r: /^(?:ho|ight|angle|rceil|rfloor|m|ightarrow|ef|eal)(?![A-Za-z])/,
  t: /^(?:ext|heta|au|imes|ilde|o|op|riangle|extbf|extit|extrm|extstyle)(?![A-Za-z])/,
};

/**
 * Repairs unescaped LaTeX backslashes (`\alpha`, `\frac`, `\sqrt`, `\sum`, `\text`, `\beta`, etc.)
 * inside JSON string literals before calling `JSON.parse`, while preserving already-escaped `\\`
 * and legitimate JSON escapes (`\"`, `\/`, `\n`, `\r`, `\t`, `\uXXXX`).
 */
export function repairLatexJsonEscapes(raw: string): string {
  let out = '';
  let inString = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }

    if (ch !== '\\') {
      out += ch;
      continue;
    }

    // Inside a JSON string and encountered '\'
    if (i + 1 >= raw.length) {
      out += '\\\\';
      continue;
    }

    const next = raw[i + 1];
    if (next === '\\' || next === '"' || next === '/') {
      out += ch + next;
      i += 1;
      continue;
    }

    if (next === 'u') {
      const hex = raw.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += ch + next;
      } else {
        // e.g. \upsilon, \underline, \uparrow
        out += '\\\\' + next;
      }
      i += 1;
      continue;
    }

    const collisionRe = LATEX_COLLISION_RE[next];
    if (collisionRe) {
      const rest = raw.slice(i + 2, i + 20);
      if (collisionRe.test(rest)) {
        out += '\\\\' + next;
      } else {
        out += ch + next;
      }
      i += 1;
      continue;
    }

    // Any non-JSON escape like \alpha, \sqrt, \sum, \cdot, \lambda, \{, \}
    out += '\\\\' + next;
    i += 1;
  }

  return out;
}

function stripCodeFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function extractOuterJsonCandidate(cleaned: string): string | null {
  const firstObj = cleaned.indexOf('{');
  const lastObj = cleaned.lastIndexOf('}');
  const firstArr = cleaned.indexOf('[');
  const lastArr = cleaned.lastIndexOf(']');

  const objSpan =
    firstObj >= 0 && lastObj > firstObj ? { start: firstObj, end: lastObj + 1 } : null;
  const arrSpan =
    firstArr >= 0 && lastArr > firstArr ? { start: firstArr, end: lastArr + 1 } : null;

  if (objSpan && (!arrSpan || objSpan.start < arrSpan.start)) {
    return cleaned.slice(objSpan.start, objSpan.end);
  }
  if (arrSpan) {
    return cleaned.slice(arrSpan.start, arrSpan.end);
  }
  return null;
}

function tryParseJsonWithRepair(cleaned: string): unknown | undefined {
  const candidates = [cleaned];
  const outer = extractOuterJsonCandidate(cleaned);
  if (outer && outer !== cleaned) candidates.push(outer);

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Retry after repairing unescaped LaTeX backslashes
    }
    try {
      return JSON.parse(repairLatexJsonEscapes(candidate));
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

/**
 * Parses a batch LLM response supporting both keyed JSON objects (`{"0": "...", "1": "..."}`)
 * and backward-compatible JSON arrays (`["...", "..."]`), returning `null` for missing slots
 * so callers can salvage partial batches and retry only missing items.
 */
export function parseBatchResponse(content: string, expectedLength: number): Array<string | null> | null {
  const cleaned = stripCodeFences(content);
  if (!cleaned) return null;

  if (expectedLength === 1 && !/^[\[{]/.test(cleaned)) {
    return [cleaned];
  }

  const parsed = tryParseJsonWithRepair(cleaned);
  if (parsed === undefined) {
    if (expectedLength === 1) return [cleaned];
    return null;
  }

  if (Array.isArray(parsed)) {
    const out: Array<string | null> = Array.from({ length: expectedLength }, (_, idx) => {
      const val = parsed[idx];
      return typeof val === 'string' && val.trim() ? val.trim() : null;
    });
    return out;
  }

  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    const hasZero = Object.prototype.hasOwnProperty.call(record, '0');
    const oneBased =
      !hasZero &&
      expectedLength > 0 &&
      Object.prototype.hasOwnProperty.call(record, '1') &&
      Object.prototype.hasOwnProperty.call(record, String(expectedLength));

    return Array.from({ length: expectedLength }, (_, idx) => {
      const key = String(oneBased ? idx + 1 : idx);
      const val = record[key];
      return typeof val === 'string' && val.trim() ? val.trim() : null;
    });
  }

  return null;
}

// ---------------------------------------------------------------------------
// Backoff & HTTP request helpers with AbortSignal + cancelRequest propagation
// ---------------------------------------------------------------------------

function parseRetryAfterMs(replyBody: string, attempt: number): number {
  const jitter = ((attempt * 137 + 73) % 250) + 50;
  if (replyBody) {
    try {
      const parsed = JSON.parse(replyBody) as {
        retry_after?: number;
        retryAfter?: number;
        error?: { retry_after?: number; retryAfter?: number; message?: string };
      };
      const secs =
        parsed.retry_after ??
        parsed.retryAfter ??
        parsed.error?.retry_after ??
        parsed.error?.retryAfter;
      if (typeof secs === 'number' && Number.isFinite(secs) && secs > 0) {
        return Math.min(15_000, Math.round(secs * 1000) + jitter);
      }
      const msg = parsed.error?.message ?? '';
      const msgMatch = msg.match(/retry[- ]after[:\s]+(\d+(?:\.\d+)?)\s*(ms|s)?/i);
      if (msgMatch) {
        const val = Number(msgMatch[1]);
        const unit = (msgMatch[2] || 's').toLowerCase();
        if (Number.isFinite(val) && val > 0) {
          return Math.min(15_000, Math.round(unit === 'ms' ? val : val * 1000) + jitter);
        }
      }
    } catch {
      const match = replyBody.match(/retry[- ]after[:\s]+(\d+(?:\.\d+)?)\s*(ms|s)?/i);
      if (match) {
        const val = Number(match[1]);
        const unit = (match[2] || 's').toLowerCase();
        if (Number.isFinite(val) && val > 0) {
          return Math.min(15_000, Math.round(unit === 'ms' ? val : val * 1000) + jitter);
        }
      }
    }
  }
  const exponential = 500 * Math.pow(2, attempt);
  return Math.min(15_000, exponential + jitter);
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface TranslateBatchContext {
  paperTitle?: string;
  glossaryMap?: Record<string, GlossaryEntry>;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

async function requestLlmTranslationContent(
  texts: string[],
  profile: TranslateProfile,
  endpoint: string,
  headers: Record<string, string>,
  context?: TranslateBatchContext,
): Promise<string> {
  const signal = context?.signal;
  const sleepFn = context?.sleep ?? defaultSleep;
  const targetName = profile.targetLang === 'zh-CN' ? 'Simplified Chinese' : 'English';
  const glossaryNotes =
    profile.useGlossaryPrompt && context?.glossaryMap
      ? buildGlossaryAnchorLines(texts, context.glossaryMap)
      : '';

  const keyedPayload: Record<string, string> = {};
  texts.forEach((item, idx) => {
    keyedPayload[String(idx)] = item;
  });

  const systemParts = [
    `You are a precise academic paper translator. Translate each value in the input JSON object into fluent, scholarly ${targetName}.`,
    'Preserve ALL placeholder tokens such as [[C0]], [[G0]], [[M0]] verbatim — never translate, rename, reorder, drop, or alter their brackets.',
    'Preserve citation markers like [14], (Vaswani et al., 2017), Fig. 2, Table 1, Eq. (3), mathematical symbols, and inline variables verbatim.',
    'Return ONLY a valid JSON object with the exact same string keys ("0", "1", ...). Escape backslashes inside JSON strings. No markdown fences or commentary.',
  ];
  if (context?.paperTitle) {
    systemParts.push(`Paper title for domain context: ${context.paperTitle}`);
  }
  if (glossaryNotes) {
    systemParts.push(
      `Terminology defined in this paper (keep acronyms/terms consistent):\n${glossaryNotes}`,
    );
  }

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= MAX_RETRY_ATTEMPTS; attempt += 1) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const requestId = generateRequestId('tr');
    const onAbort = () => {
      void desktopAdapter.cancelRequest(requestId).catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const reply = await desktopAdapter.postJson(
        endpoint,
        headers,
        {
          model: profile.model.trim(),
          temperature: 0.1,
          messages: [
            { role: 'system', content: systemParts.join('\n') },
            { role: 'user', content: JSON.stringify(keyedPayload) },
          ],
        },
        {
          timeoutMs: 35_000,
          requestId,
          signal,
        },
      );

      if (signal?.aborted) {
        throw createAbortError();
      }

      if (!reply.ok) {
        if (RETRYABLE_HTTP_STATUSES.has(reply.status) && attempt < MAX_RETRY_ATTEMPTS) {
          const waitMs = parseRetryAfterMs(reply.body, attempt);
          await sleepFn(waitMs, signal);
          continue;
        }
        throw new Error(`Translation API returned HTTP ${reply.status}`);
      }

      let data: {
        choices?: Array<{ message?: { content?: string } }>;
        message?: { content?: string };
        response?: string;
      };
      try {
        data = JSON.parse(reply.body);
      } catch {
        throw new Error('Invalid JSON response from translation endpoint.');
      }

      const content =
        data?.choices?.[0]?.message?.content ?? data?.message?.content ?? data?.response;
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error('Empty translation response.');
      }
      return content;
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw createAbortError();
      }
      lastError = err instanceof Error ? err : new Error(String(err));
      throw lastError;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  throw lastError ?? new Error('Translation request failed.');
}

export async function translateBatchViaLlm(
  texts: string[],
  profile: TranslateProfile,
  context?: TranslateBatchContext,
): Promise<string[]> {
  if (texts.length === 0) return [];
  if (context?.signal?.aborted) {
    throw createAbortError();
  }

  const kind = resolveProviderKind(profile);
  if (kind === 'deterministic_eval') {
    return translateBatchDeterministicEval(texts, profile);
  }

  const baseUrl =
    profile.apiBaseUrl.trim() || (kind === 'ollama' ? DEFAULT_OLLAMA_BASE_URL : '');
  if (!baseUrl || !profile.model.trim()) {
    throw new Error('Please configure API endpoint and model first.');
  }
  const endpoint = buildCompletionsEndpoint(baseUrl);

  const headers: Record<string, string> = {};
  if (profile.apiKey.trim()) {
    headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
  }

  const content = await requestLlmTranslationContent(texts, profile, endpoint, headers, context);
  const parsed = parseBatchResponse(content, texts.length);

  if (parsed && parsed.every((item): item is string => typeof item === 'string' && Boolean(item))) {
    return parsed;
  }

  // Single-item batch failed parsing completely
  if (texts.length === 1) {
    throw new Error('Model did not return a valid translation.');
  }

  // Partial-batch salvage + per-item fallback retry for missing/malformed slots
  const salvaged: Array<string | null> = parsed ?? Array.from({ length: texts.length }, () => null);
  const finalResults: string[] = [];

  for (let i = 0; i < texts.length; i += 1) {
    const existing = salvaged[i];
    if (existing) {
      finalResults.push(existing);
      continue;
    }
    if (context?.signal?.aborted) {
      throw createAbortError();
    }
    const singleContent = await requestLlmTranslationContent(
      [texts[i]],
      profile,
      endpoint,
      headers,
      context,
    );
    const singleParsed = parseBatchResponse(singleContent, 1);
    const singleText = singleParsed?.[0];
    if (!singleText) {
      throw new Error(`Translation fallback failed for item ${i}.`);
    }
    finalResults.push(singleText);
  }

  return finalResults;
}

export async function testDesktopTranslation(profile: TranslateProfile): Promise<string> {
  const probe =
    profile.targetLang === 'en'
      ? ['本文提出了一种仅基于注意力机制的序列建模架构。']
      : ['We propose a simple network architecture based solely on attention mechanisms.'];
  const [out] = await translateBatchViaLlm(probe, profile);
  return out;
}
