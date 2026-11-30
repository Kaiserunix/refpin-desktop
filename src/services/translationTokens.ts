import type {
  GlossaryEntry,
  GlossaryMention,
  InlineCitation,
  RichSegment,
} from '../types/paper';
import { isLatinOrDigitWordChar } from './explanationContext';
import { annotateRubySegments, type AnnotateRubyOptions } from './termRuby';

export interface TokenizedBlock {
  tokenizedText: string;
  citations: InlineCitation[];
  glossaryMentions: GlossaryMention[];
  mathSpans: string[];
}

/** The complete anchors in this prefix can be restored with the current block's token table. */
export function extractSafeStreamingPrefix(accumulatedRaw: string): string {
  return accumulatedRaw.replace(/\[(?:\[(?:[MCG](?:\d+\]?)?|T(?::[^\]\n]*\]?)?)?)?$/u, '');
}

export function hasExactAnchors(source: string, translated: string): boolean {
  const canonical = /\[\[[MCG]\d+\]\]/g;
  const expected = source.match(canonical) ?? [];
  const actual = translated.match(canonical) ?? [];
  if (actual.length !== expected.length || actual.some((token, i) => token !== expected[i])) {
    return false;
  }
  return !/\[\[\s*[MCG](?=\s*\d|\]|\s*$)/i.test(translated.replace(canonical, ''));
}

interface TextSpan {
  start: number;
  end: number;
  token: string;
}

const WORD_EDGE_RE = /[A-Za-z0-9]/;

const ASCII_TO_SUPER_DIGIT: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '-': '⁻',
  '–': '⁻',
};

const SUPER_TO_ASCII_DIGIT: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
};

const NUMERIC_SUPERSCRIPT_CIT_RE =
  /^[0-9⁰¹²³⁴⁵⁶⁷⁸⁹]{1,3}(?:\s*[,–\-⁻]\s*[0-9⁰¹²³⁴⁵⁶⁷⁸⁹]{1,3})*$/;

const NON_FOOTNOTE_TECH_STEM_RE =
  /^(?:conv|val|layer|block|stage|fig|tab|eq|sec|ref|dim|top|deg|resnet|resnext|vgg|gpt|llama|qwen|bert|wmt|cifar|float|bfloat|fp|bf|uint|int|log|norm|exp|step|tier|phase|level|rank|type|part|case|node|zone|band|cell|port|bus|line|gen|unit|sub|aux|img|vec|mat|var|col|row|bit|sha|md|utf|http|tls|ipv|html|css|cuda|win|gw|lvt|p0|l|h)$/i;

function toUnicodeSuperscript(raw: string): string {
  return raw.replace(/[0-9\-–]/g, (ch) => ASCII_TO_SUPER_DIGIT[ch] ?? ch);
}

function fromUnicodeSuperscript(raw: string): string {
  return raw.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]/g, (ch) => SUPER_TO_ASCII_DIGIT[ch] ?? ch);
}

const ROMAN_TO_ARABIC: Record<string, string> = {
  I: '1',
  II: '2',
  III: '3',
  IV: '4',
  V: '5',
  VI: '6',
  VII: '7',
  VIII: '8',
  IX: '9',
  X: '10',
  XI: '11',
  XII: '12',
  XIII: '13',
  XIV: '14',
  XV: '15',
  XVI: '16',
  XVII: '17',
  XVIII: '18',
  XIX: '19',
  XX: '20',
};

const ARABIC_TO_ROMAN: Record<string, string> = Object.fromEntries(
  Object.entries(ROMAN_TO_ARABIC).map(([roman, arabic]) => [arabic, roman]),
);

/**
 * Tier-1 fuzzy bracket token matcher.
 * Accepts canonical `[[C0]]` as well as small-model mutations: `[C0]`, `【C0】`, `⟦C0⟧`, `(C0)`,
 * `（C0）`, `《C0》`, spaced brackets `[[ C 0 ]]`, and mismatched double/single brackets `[[C0]`.
 */
const FUZZY_TOKEN_RE =
  /\[\[T:([^|\]]{1,40})\|([^\]]{1,64})\]\]|(?:\[\s*\[|【\s*【|⟦|\[|【|《|\(|（)\s*([CGM])\s*(\d+)\s*(?:\]\s*\]|】\s*】|⟧|\]|】|》|\)|）)/g;

/**
 * High-precision inline math & symbol expression detector.
 * Matches:
 * 1. Delimited LaTeX `$...$` (strictly excluding currency spans like `$16.7 billion ... $24.1`) and `\(...\)`
 * 2. Big-O / asymptotic complexity (`O(n^2)`, `O(k · n · d)`, `Θ(n log n)`)
 * 3. Subscripted/superscripted symbols & equations (`d_{model}=512`, `d_k = 64`, `W_i^Q`, `QK^T`, `10^{-4}`)
 * 4. LaTeX command runs (`\alpha`, `\frac{1}{2}`, `\sqrt{d_k}`, `\sum_{i=1}^n`)
 * 5. Greek / mathematical Unicode operator expressions (`β₁ = 0.9`, `1/√d_k`, `α ∈ [0, 1]`, `ℝ^{d×d}`)
 * 6. Compact single-variable equations/inequalities (`h = 8`, `p < 0.001`, `N = 6`)
 * 7. Flattened subscript model dimensions (`dk`, `dv`, `dmodel`, `dff`)
 */
const NESTED_BRACE_GROUP = String.raw`\{(?:[^{}\n]|\{[^{}\n]{1,24}\}){1,40}\}`;

const INLINE_MATH_PATTERNS: RegExp[] = [
  // Delimited LaTeX: $...$ (never spans currency amounts like "$16.7 billion ... $") or \(...\)
  /\$(?!\s)(?!\d+(?:[.,]\d+)?(?:\s*(?:million|billion|trillion|thousand|k|m|b|t|%|\/[A-Za-z]+)|\s+[A-Za-z]{2,}|\$))(?:[^$\n]{0,118}[^\s$])\$|\\\([^)\n]{1,120}\\\)/gi,
  // Asymptotic complexity O(...), Θ(...), Ω(...) and named math/layer operators (LayerNorm(x + Sublayer(x)), Sublayer(x))
  /(?<![A-Za-z0-9_])(?:[OΘΩ]|LayerNorm|BatchNorm|Sublayer|MultiHead|FFN)\([^()\n]{1,64}(?:\([^()\n]{1,32}\)[^()\n]{0,32})?\)/g,
  // LaTeX commands with optional scripts/groups (1 level of nested braces)
  new RegExp(
    String.raw`\\(?:alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Phi|Psi|Omega|frac|sqrt|sum|prod|int|infty|partial|nabla|approx|leq|geq|neq|times|cdot|pm|to|rightarrow|leftarrow|in|subset|forall|exists|mathbb|mathcal|mathrm|mathbf|text|hat|bar|tilde|vec|norm)(?:${NESTED_BRACE_GROUP}|[_^](?:${NESTED_BRACE_GROUP}|[A-Za-z0-9+-]+))*(?:\s*(?:[=<>≤≥≈≠±×·+\-*/∈⊆⊂→↦])\s*[A-Za-z0-9\\α-ωΑ-Ωℝℤℕℂ_{}^()./+-]+)*`,
    'g',
  ),
  // Subscripted / superscripted variable or power expressions (including W_i^Q ∈ ℝ^{d_{model}×d_k}, W^O ∈ ℝ^{h d_v×d_{model}}, QK^T, d_k = d_model / h; never swallow hyphenated English adjectives like d_model-dimensional)
  new RegExp(
    String.raw`(?<![A-Za-z0-9_])(?:[A-Z]{1,2}|[a-zα-ωΑ-Ωℝℤℕℂ]|10)(?:_${NESTED_BRACE_GROUP}|_[A-Za-z0-9]+|\^${NESTED_BRACE_GROUP}|\^[A-Za-z0-9+-]+)+(?:[_^](?:${NESTED_BRACE_GROUP}|[A-Za-z0-9+-]+))*(?:\s*(?:[=<>≤≥≈≠±×·÷/+*∈⊆⊂→↦]|-(?![a-z]{2,}\b))\s*(?:[A-Za-zα-ωΑ-Ωℝℤℕℂ0-9]+(?:[_^](?:${NESTED_BRACE_GROUP}|[A-Za-z0-9+-]+))*|\([^()\n]{1,32}\)))*`,
    'g',
  ),
  // Expressions containing Greek math letters or mathematical Unicode operators (1/√d_k, √d_k, β₁ = 0.9, ℝ^{d_{model}×d_k})
  // Only attach numeric or single-variable mathematical prefixes (never preceding English prose words like "where ")
  new RegExp(
    String.raw`(?<![A-Za-z0-9_])(?:[0-9]+(?:\.[0-9]+)?(?:\s*[/·×*+-]\s*)?|[A-Za-z](?:[_^](?:${NESTED_BRACE_GROUP}|[A-Za-z0-9]+))?\s*(?=[∈∀∃≈≠≤≥±×÷·→←↔]))?[α-ωΑ-Ωℝℤℕℂ∈∀∃∑∏∫√∞≈≠≤≥±×÷·→←↔∂∇](?:${NESTED_BRACE_GROUP}|[A-Za-z0-9α-ωΑ-Ωℝℤℕℂ₀-₉⁰-⁹¹²³⁺⁻_{}^()./×·÷±=<>≤≥≈≠∈∀∃∑∏∫√∞→←↔∂∇+-]|\s+(?=[=<>≤≥≈≠±×÷·∈→←↔+\-*/]|[0-9α-ωΑ-Ωℝℤℕℂ√])|\s*(?<=[=<>≤≥≈≠±×÷·∈→←↔+\-*/])\s*){0,48}`,
    'g',
  ),
  // Compact single-letter mathematical assignment/comparison (e.g. "h = 8", "p < 0.001", "N = 6")
  /(?<![A-Za-z0-9_])[A-Za-z]\s*(?:[=<>≤≥≈≠])\s*[-+]?(?:\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|[A-Za-z](?:[_^](?:\{[^}\n]{1,24}\}|[A-Za-z0-9]+))?)(?:\s*[/·×*+-]\s*(?:\d+(?:\.\d+)?|[A-Za-z](?:[_^](?:\{[^}\n]{1,24}\}|[A-Za-z0-9]+))?))*/g,
  // Flattened subscript dimension variables extracted from PDFs (dk, dv, dmodel, dff)
  /(?<![A-Za-z0-9_])(?:d(?:model|ff|[kv]))(?![A-Za-z0-9_])/g,
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function overlapsAny(spans: TextSpan[], start: number, end: number): boolean {
  for (const s of spans) {
    if (start < s.end && end > s.start) return true;
  }
  return false;
}

function findCitationSpanInText(
  text: string,
  rawText: string,
  claimed: TextSpan[],
  citationKind?: InlineCitation['kind'],
): { start: number; end: number } | null {
  const clean = rawText.trim();
  if (!clean) return null;

  const startsWithWord = WORD_EDGE_RE.test(clean[0]);
  const endsWithWord = WORD_EDGE_RE.test(clean[clean.length - 1]);

  // Allow PDF line-wrap whitespace variations inside multi-word citations like "Fig. 2" or "(Vaswani et al., 2017)"
  const flexiblePattern = escapeRegex(clean).replace(/\\\s+/g, '\\s+').replace(/\\ /g, '\\s+');
  const regex = new RegExp(flexiblePattern, 'g');

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (overlapsAny(claimed, start, end)) continue;
    if (startsWithWord && start > 0 && WORD_EDGE_RE.test(text[start - 1])) continue;
    if (endsWithWord && end < text.length && WORD_EDGE_RE.test(text[end])) continue;
    return { start, end };
  }

  // Fallback: normalize spaces around dots/brackets (e.g. "Fig.2" vs "Fig. 2")
  const compactPattern = escapeRegex(clean)
    .replace(/\\\.\\ /g, '\\.\\s*')
    .replace(/\\\s+/g, '\\s*');
  if (compactPattern !== flexiblePattern) {
    const compactRe = new RegExp(compactPattern, 'g');
    while ((match = compactRe.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (overlapsAny(claimed, start, end)) continue;
      if (startsWithWord && start > 0 && WORD_EDGE_RE.test(text[start - 1])) continue;
      if (endsWithWord && end < text.length && WORD_EDGE_RE.test(text[end])) continue;
      return { start, end };
    }
  }

  // Superscript numeric / footnote citation fallback:
  // Matches BOTH Unicode superscripts ("Evidence¹⁴", "gradients⁴.") and attached ASCII digits ("Evidence14", "gradients4.")
  // while protecting technical alphanumeric stems like "conv3", "layer1", "val1", "fig1", "top5".
  if (NUMERIC_SUPERSCRIPT_CIT_RE.test(clean)) {
    const asciiDigits = fromUnicodeSuperscript(clean);
    const superDigits = toUnicodeSuperscript(asciiDigits);

    // 1) Unicode superscript match (e.g., "gradients⁴.", "Evidence¹⁴")
    const superPattern = escapeRegex(superDigits).replace(/\\\s+/g, '\\s*');
    const superRe = new RegExp(`(?<![⁰¹²³⁴⁵⁶⁷⁸⁹])${superPattern}(?![⁰¹²³⁴⁵⁶⁷⁸⁹])`, 'g');
    while ((match = superRe.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (overlapsAny(claimed, start, end)) continue;
      return { start, end };
    }

    // 2) Attached ASCII superscript match after prose word or punctuation (e.g., "Evidence14", "gradients4.")
    if (citationKind === undefined || citationKind === 'reference') {
      const asciiPattern = escapeRegex(asciiDigits).replace(/\\\s+/g, '\\s*');
      const attachedRe = new RegExp(`${asciiPattern}(?![A-Za-z0-9])`, 'g');
      while ((match = attachedRe.exec(text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        if (overlapsAny(claimed, start, end)) continue;
        if (start === 0) continue;
        const prevChar = text[start - 1];
        if (/[.,;:!?)}\]]/.test(prevChar)) {
          return { start, end };
        }
        if (/[a-z]/.test(prevChar)) {
          const prefixSlice = text.slice(Math.max(0, start - 24), start);
          const stemMatch = prefixSlice.match(/([A-Za-z]+)$/);
          const stem = stemMatch?.[1] ?? '';
          if (stem.length >= 3 && !NON_FOOTNOTE_TECH_STEM_RE.test(stem)) {
            return { start, end };
          }
        }
      }
    }
  }

  return null;
}

function findGlossarySpanInText(
  text: string,
  term: string,
  claimed: TextSpan[],
): { start: number; end: number } | null {
  if (!term || !text.includes(term)) return null;
  const isHan = /^\p{Script=Han}+$/u.test(term);

  let pos = text.indexOf(term);
  while (pos >= 0) {
    const end = pos + term.length;
    const before = pos > 0 ? text[pos - 1] : '';
    const after = end < text.length ? text[end] : '';
    const boundaryOk =
      isHan || (!isLatinOrDigitWordChar(before) && !isLatinOrDigitWordChar(after));
    if (boundaryOk && !overlapsAny(claimed, pos, end)) {
      return { start: pos, end };
    }
    pos = text.indexOf(term, pos + 1);
  }
  return null;
}

function trimTrailingPunctuation(raw: string): string {
  let out = raw.trimEnd();
  // Trim trailing sentence punctuation that doesn't belong to the math expression
  while (out.length > 0 && /[,;:.!?]$/.test(out)) {
    out = out.slice(0, -1).trimEnd();
  }
  // Trim unbalanced trailing closing brackets
  while (out.endsWith(')')) {
    const opens = (out.match(/\(/g) || []).length;
    const closes = (out.match(/\)/g) || []).length;
    if (closes > opens) {
      out = out.slice(0, -1).trimEnd();
    } else {
      break;
    }
  }
  while (out.endsWith(']')) {
    const opens = (out.match(/\[/g) || []).length;
    const closes = (out.match(/\]/g) || []).length;
    if (closes > opens) {
      out = out.slice(0, -1).trimEnd();
    } else {
      break;
    }
  }
  return out;
}

function looksLikeValidMathSpan(candidate: string): boolean {
  if (!candidate) return false;
  // Preserve standalone Greek / math set symbols (e.g. α, λ, ℝ, ∞)
  if (candidate.length === 1) {
    return /^[α-ωΑ-Ωℝℤℕℂ∞∂∇]$/.test(candidate);
  }
  // Flattened subscript model dimensions from PDF extraction (dk, dv, dmodel, dff)
  if (/^d(?:model|ff|[kv])$/.test(candidate)) {
    return true;
  }
  // Strict validation for $...$ LaTeX spans so two currency amounts ("$16.7 billion ... $") never trap prose
  if (candidate.startsWith('$') && candidate.endsWith('$')) {
    const inner = candidate.slice(1, -1);
    if (!inner || /^\s|\s$/.test(inner)) return false;
    if (
      /^\d+(?:[.,]\d+)?(?:\s*(?:million|billion|trillion|thousand|k|m|b|t|%|\/[A-Za-z]+)|\s+[A-Za-z]{2,}|$)/i.test(
        inner,
      )
    ) {
      return false;
    }
    const strippedTextCmd = inner.replace(/\\text\{[^}]*\}/g, '');
    if (/[a-z]{3,}\s+[a-z]{3,}/i.test(strippedTextCmd)) return false;
    return /^[A-Za-z]$|[=<>≤≥≈≠^_\\α-ωΑ-Ωℝℤℕℂ∈∀∃∑∏∫√∞±×÷·→←↔∂∇₀-₉⁰-⁹¹²³+\-*/]/.test(inner);
  }
  // Avoid matching standalone English/punctuation artifacts or pure numbers
  if (/^\d+(?:[.,]\d+)?$/.test(candidate)) return false;
  // Avoid matching plain hyphenated words with no math symbols
  if (/^[A-Za-z]+(?:-[A-Za-z]+)+$/.test(candidate)) return false;
  // Avoid capturing stray single math unicode char with nothing meaningful if it's just punctuation
  if (/^[·×÷±−-]$/.test(candidate)) return false;
  // Must contain at least one mathematical indicator
  return /[=<>≤≥≈≠^_\\$α-ωΑ-Ωℝℤℕℂ∈∀∃∑∏∫√∞±×÷·→←↔∂∇₀-₉⁰-⁹¹²³]|[OΘΩ]\(/.test(candidate);
}

function collectMathSpans(text: string, claimed: TextSpan[]): Array<{ start: number; end: number; text: string }> {
  const candidates: Array<{ start: number; end: number; text: string }> = [];

  for (const pattern of INLINE_MATH_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const raw = match[0];
      const leadingSpaces = raw.length - raw.trimStart().length;
      const start = match.index + leadingSpaces;
      const trimmed = trimTrailingPunctuation(raw.trimStart());
      if (!trimmed || !looksLikeValidMathSpan(trimmed)) continue;
      const end = start + trimmed.length;
      if (overlapsAny(claimed, start, end)) continue;
      candidates.push({ start, end, text: trimmed });
    }
  }

  // Prefer earlier start, then longer match; drop overlaps
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const accepted: Array<{ start: number; end: number; text: string }> = [];
  for (const cand of candidates) {
    if (accepted.some((prev) => cand.start < prev.end && cand.end > prev.start)) continue;
    accepted.push(cand);
  }
  return accepted;
}

/**
 * Splits a plain string into alternating `'text'` and `'math'` runs using the
 * shared inline-math detector (reused by post-restoration math promotion and TermInspectorPane).
 */
export function splitTextWithInlineMath(
  text: string,
): Array<{ kind: 'text' | 'math'; text: string }> {
  if (!text) return [];
  const spans = collectMathSpans(text, []);
  if (spans.length === 0) {
    return [{ kind: 'text', text }];
  }
  const out: Array<{ kind: 'text' | 'math'; text: string }> = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      out.push({ kind: 'text', text: text.slice(cursor, span.start) });
    }
    out.push({ kind: 'math', text: span.text });
    cursor = span.end;
  }
  if (cursor < text.length) {
    out.push({ kind: 'text', text: text.slice(cursor) });
  }
  return out;
}

/**
 * Outbound ASCII token anchor encoder.
 * Replaces every inline citation (`[[C0]]..[[Ck]]`), boundary-safe glossary mention (`[[G0]]..[[Gk]]`),
 * and inline math/symbol expression (`[[M0]]..[[Mk]]`) with unique per-occurrence ASCII anchors.
 */
export function tokenizeBlockText(
  text: string,
  citations: InlineCitation[] = [],
  glossaryMentions: GlossaryMention[] = [],
): TokenizedBlock {
  if (!text) {
    return {
      tokenizedText: '',
      citations: [...citations],
      glossaryMentions: [],
      mathSpans: [],
    };
  }

  const claimed: TextSpan[] = [];
  const keptCitations: InlineCitation[] = [...citations];

  // 1. Match EVERY InlineCitation occurrence with its unique index (0 dedup drops!).
  // Match longer rawText citations first only when resolving potential prefix collisions,
  // while keeping original index `i` for token numbering [[Ci]].
  const citationOrder = keptCitations
    .map((cit, index) => ({ cit, index, len: (cit.rawText ?? '').trim().length }))
    .sort((a, b) => b.len - a.len || a.index - b.index);

  const citationSpansByIdx = new Map<number, { start: number; end: number }>();
  for (const { cit, index } of citationOrder) {
    const span = findCitationSpanInText(text, cit.rawText, claimed, cit.kind);
    if (span) {
      citationSpansByIdx.set(index, span);
      claimed.push({ start: span.start, end: span.end, token: `[[C${index}]]` });
    }
  }

  // Re-order citations of identical rawText left-to-right so [[C0]] precedes [[C1]] in text
  const byRawText = new Map<string, number[]>();
  keptCitations.forEach((cit, idx) => {
    const key = cit.rawText.trim();
    const list = byRawText.get(key) ?? [];
    list.push(idx);
    byRawText.set(key, list);
  });
  for (const indices of byRawText.values()) {
    if (indices.length < 2) continue;
    const matchedIndices = indices.filter((i) => citationSpansByIdx.has(i));
    if (matchedIndices.length < 2) continue;
    const sortedSpans = matchedIndices
      .map((i) => citationSpansByIdx.get(i)!)
      .sort((a, b) => a.start - b.start);
    matchedIndices.sort((a, b) => a - b);
    matchedIndices.forEach((idx, k) => {
      const span = sortedSpans[k];
      citationSpansByIdx.set(idx, span);
      const entry = claimed.find((c) => c.start === span.start && c.end === span.end);
      if (entry) entry.token = `[[C${idx}]]`;
    });
  }

  // 2. Match GlossaryMentions using strict boundary-safe matching
  const matchedGlossary: GlossaryMention[] = [];
  for (const mention of glossaryMentions) {
    const needle = (mention.rawText || mention.term || '').trim();
    if (!needle) continue;
    const span = findGlossarySpanInText(text, needle, claimed);
    if (!span) continue;
    const idx = matchedGlossary.length;
    matchedGlossary.push(mention);
    claimed.push({ start: span.start, end: span.end, token: `[[G${idx}]]` });
  }

  // 3. Detect inline math / symbol expressions on remaining unclaimed regions
  const mathCandidates = collectMathSpans(text, claimed);
  const mathSpans: string[] = [];
  for (const cand of mathCandidates) {
    const idx = mathSpans.length;
    mathSpans.push(cand.text);
    claimed.push({ start: cand.start, end: cand.end, token: `[[M${idx}]]` });
  }

  // 4. Splice tokens into text in reverse offset order (or forward scan)
  claimed.sort((a, b) => a.start - b.start);
  let tokenizedText = '';
  let cursor = 0;
  for (const span of claimed) {
    if (span.start < cursor) continue;
    tokenizedText += text.slice(cursor, span.start) + span.token;
    cursor = span.end;
  }
  tokenizedText += text.slice(cursor);

  return {
    tokenizedText,
    citations: keptCitations,
    glossaryMentions: matchedGlossary,
    mathSpans,
  };
}

function buildLocalizedCitationRegexes(citation: InlineCitation): RegExp[] {
  const raw = citation.rawText.trim();
  if (!raw) return [];

  const patterns: RegExp[] = [];
  const startsWord = WORD_EDGE_RE.test(raw[0]);
  const endsWord = WORD_EDGE_RE.test(raw[raw.length - 1]);
  const prefix = startsWord ? '(?<![A-Za-z0-9])' : '';
  const suffix = endsWord ? '(?![A-Za-z0-9])' : '';

  // 1. Exact / whitespace-tolerant rawText
  patterns.push(
    new RegExp(`${prefix}${escapeRegex(raw).replace(/\\\s+/g, '\\s+').replace(/\\ /g, '\\s+')}${suffix}`),
  );

  // 2. Fullwidth bracket variant for numeric/author references: [14] -> 【14】, (Vaswani...) -> （Vaswani...）
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const inner = escapeRegex(raw.slice(1, -1).trim()).replace(/\\\s+/g, '\\s*');
    patterns.push(new RegExp(`(?:\\[|【)\\s*${inner}\\s*(?:\\]|】)`));
  } else if (raw.startsWith('(') && raw.endsWith(')')) {
    const inner = escapeRegex(raw.slice(1, -1).trim()).replace(/\\\s+/g, '\\s+');
    patterns.push(new RegExp(`(?:\\(|（)\\s*${inner}\\s*(?:\\)|）)`));
  } else if (NUMERIC_SUPERSCRIPT_CIT_RE.test(raw)) {
    const asciiDigits = fromUnicodeSuperscript(raw);
    const superDigits = toUnicodeSuperscript(asciiDigits);
    patterns.push(
      new RegExp(`(?<![⁰¹²³⁴⁵⁶⁷⁸⁹])${escapeRegex(superDigits).replace(/\\\s+/g, '\\s*')}(?![⁰¹²³⁴⁵⁶⁷⁸⁹])`),
    );
    patterns.push(
      new RegExp(`(?:\\[|【)\\s*${escapeRegex(asciiDigits).replace(/\\\s+/g, '\\s*')}\\s*(?:\\]|】)`),
    );
    patterns.push(
      new RegExp(`(?<=[\\u4e00-\\u9fff.,;:!?。，；：])${escapeRegex(asciiDigits)}(?![A-Za-z0-9])`),
    );
  }

  // 3. Localized EN <-> ZH asset references (Fig. 2 <-> 图 2, Table I <-> 表 1 / 表 I, Eq. (3) <-> 式 (3))
  const assetMatch = raw.match(
    /^(?:(Fig(?:ure)?s?|图)|(Tab(?:le)?s?|表)|(Eq(?:uation)?s?|式|公式|方程)|(Alg(?:orithm)?s?|算法)|(Sec(?:tion)?s?|§|节)|(Theorem|Lemma|Proposition|定理|引理|命题))\.?\s*[（(]?\s*([A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)?)\s*[）)]?/i,
  );
  if (assetMatch) {
    const [, isFig, isTab, isEq, isAlg, isSec, isThm, numToken] = assetMatch;
    const upperNum = numToken.toUpperCase();
    const numAlts = new Set<string>([numToken]);
    if (ROMAN_TO_ARABIC[upperNum]) numAlts.add(ROMAN_TO_ARABIC[upperNum]);
    if (ARABIC_TO_ROMAN[upperNum]) numAlts.add(ARABIC_TO_ROMAN[upperNum]);
    const numGroup = [...numAlts].map(escapeRegex).join('|');

    if (isFig) {
      patterns.push(new RegExp(`(?:图|Fig(?:ure)?\\.?)\\s*(?:${numGroup})(?![A-Za-z0-9])`, 'i'));
    } else if (isTab) {
      patterns.push(new RegExp(`(?:表|Tab(?:le)?\\.?)\\s*(?:${numGroup})(?![A-Za-z0-9])`, 'i'));
    } else if (isEq) {
      patterns.push(
        new RegExp(
          `(?:(?:公式|方程|式|Eq(?:uation)?\\.?)\\s*[（(]?\\s*(?:${numGroup})\\s*[）)]?)`,
          'i',
        ),
      );
    } else if (isAlg) {
      patterns.push(new RegExp(`(?:算法|Alg(?:orithm)?\\.?)\\s*(?:${numGroup})(?![A-Za-z0-9])`, 'i'));
    } else if (isSec) {
      patterns.push(
        new RegExp(
          `(?:第\\s*(?:${numGroup})\\s*节|(?:节|Sec(?:tion)?\\.?|§)\\s*(?:${numGroup}))(?![A-Za-z0-9])`,
          'i',
        ),
      );
    } else if (isThm) {
      patterns.push(
        new RegExp(`(?:定理|引理|命题|Theorem|Lemma|Proposition)\\s*(?:${numGroup})(?![A-Za-z0-9])`, 'i'),
      );
    }
  }

  return patterns;
}

function spliceFirstMatchInTextSegments(
  segments: RichSegment[],
  finder: (text: string) => { start: number; end: number; matched: string } | null,
  makeSegment: (matched: string) => RichSegment,
): boolean {
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg.kind !== 'text' || !seg.text) continue;
    const hit = finder(seg.text);
    if (!hit) continue;

    const replacement: RichSegment[] = [];
    const before = seg.text.slice(0, hit.start);
    const after = seg.text.slice(hit.end);
    if (before) replacement.push({ kind: 'text', text: before });
    replacement.push(makeSegment(hit.matched));
    if (after) replacement.push({ kind: 'text', text: after });

    segments.splice(i, 1, ...replacement);
    return true;
  }
  return false;
}

function normalizeSegments(segments: RichSegment[]): RichSegment[] {
  const merged: RichSegment[] = [];
  for (const seg of segments) {
    if (seg.kind === 'text') {
      if (!seg.text) continue;
      const prev = merged[merged.length - 1];
      if (prev && prev.kind === 'text') {
        prev.text += seg.text;
      } else {
        merged.push({ kind: 'text', text: seg.text });
      }
    } else {
      merged.push(seg);
    }
  }
  return merged;
}

export function segmentsToPlainText(segments: RichSegment[]): string {
  return segments
    .map((seg) =>
      seg.kind === 'text' || seg.kind === 'math' || seg.kind === 'ruby' ? seg.text : seg.label,
    )
    .join('');
}

/**
 * Inbound 3-Tier Fuzzy Parser:
 * - Tier 1: Parse canonical `[[C0]]` and fuzzy bracket variants (`[C0]`, `【C0】`, `⟦C0⟧`, `(C0)`).
 * - Tier 2: Localized span fallback in plain text segments for tokens stripped by small models.
 * - Tier 3: Trailing chip guarantee for any still-missing InlineCitation occurrence (100% recall, 0 dedup drops).
 */
export function restoreTranslatedSegments(
  translatedText: string,
  tokenized: TokenizedBlock,
  glossaryMap?: Record<string, GlossaryEntry>,
  rubyOpts?: AnnotateRubyOptions,
): { text: string; segments: RichSegment[] } {
  const raw = translatedText ?? '';
  if (!raw && tokenized.citations.length === 0) {
    return { text: '', segments: [] };
  }

  const segments: RichSegment[] = [];
  const usedCitations = new Set<number>();
  const usedGlossary = new Set<number>();
  const usedMath = new Set<number>();

  // --- Tier 1: Canonical & fuzzy bracket restoration (+ optional [[T:中文|English]] ruby tags) ---
  FUZZY_TOKEN_RE.lastIndex = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = FUZZY_TOKEN_RE.exec(raw)) !== null) {
    // Handle explicit [[T:中文|English]] ruby tag if emitted by an LLM
    if (match[1] !== undefined && match[2] !== undefined) {
      const zhBase = match[1].trim();
      const enRuby = match[2].trim();
      if (match.index > cursor) {
        segments.push({ kind: 'text', text: raw.slice(cursor, match.index) });
      }
      if (
        rubyOpts?.mode !== 'off' &&
        /\p{Script=Han}/u.test(zhBase) &&
        /[A-Za-z]/.test(enRuby)
      ) {
        segments.push({ kind: 'ruby', text: zhBase, ruby: enRuby });
      } else {
        segments.push({ kind: 'text', text: zhBase });
      }
      cursor = match.index + match[0].length;
      continue;
    }

    const kindCode = match[3];
    const index = Number(match[4]);
    let resolved: RichSegment | null = null;

    if (kindCode === 'C' && index >= 0 && index < tokenized.citations.length) {
      let targetIdx = index;
      // If a small model mistakenly repeated [[C0]] instead of [[C1]] for duplicate rawText citations,
      // bind the repeated token to the next unused identical-rawText occurrence.
      if (usedCitations.has(targetIdx)) {
        const expectedRaw = tokenized.citations[targetIdx].rawText.trim();
        const nextUnused = tokenized.citations.findIndex(
          (c, i) => !usedCitations.has(i) && c.rawText.trim() === expectedRaw,
        );
        if (nextUnused >= 0) targetIdx = nextUnused;
      }
      const citation = tokenized.citations[targetIdx];
      resolved = { kind: 'citation', citation, label: citation.rawText };
      usedCitations.add(targetIdx);
    } else if (kindCode === 'G' && index >= 0 && index < tokenized.glossaryMentions.length) {
      const mention = tokenized.glossaryMentions[index];
      const entry = glossaryMap?.[mention.term];
      resolved = {
        kind: 'glossary',
        term: mention.term,
        label: mention.rawText || mention.term,
        entry,
        mention,
      };
      usedGlossary.add(index);
    } else if (kindCode === 'M' && index >= 0 && index < tokenized.mathSpans.length) {
      resolved = { kind: 'math', text: tokenized.mathSpans[index] };
      usedMath.add(index);
    }

    if (!resolved) {
      // Out-of-bounds token like "(M1)" in normal prose — leave untouched as literal text
      continue;
    }

    if (match.index > cursor) {
      segments.push({ kind: 'text', text: raw.slice(cursor, match.index) });
    }
    segments.push(resolved);
    cursor = match.index + match[0].length;
  }

  if (cursor < raw.length) {
    segments.push({ kind: 'text', text: raw.slice(cursor) });
  }

  // --- Tier 2: Localized span fallback for stripped tokens ---
  // 2a. Missing citations
  for (let i = 0; i < tokenized.citations.length; i += 1) {
    if (usedCitations.has(i)) continue;
    const citation = tokenized.citations[i];
    const regexes = buildLocalizedCitationRegexes(citation);
    const matched = spliceFirstMatchInTextSegments(
      segments,
      (text) => {
        for (const re of regexes) {
          const hit = re.exec(text);
          if (hit) {
            return { start: hit.index, end: hit.index + hit[0].length, matched: hit[0] };
          }
        }
        return null;
      },
      (matchedLabel) => ({ kind: 'citation', citation, label: matchedLabel }),
    );
    if (matched) usedCitations.add(i);
  }

  // 2b. Missing glossary mentions (boundary-safe!)
  for (let i = 0; i < tokenized.glossaryMentions.length; i += 1) {
    if (usedGlossary.has(i)) continue;
    const mention = tokenized.glossaryMentions[i];
    const needles = [mention.rawText, mention.term].filter(
      (v, idx, arr): v is string => Boolean(v && v.trim()) && arr.indexOf(v) === idx,
    );
    const entry = glossaryMap?.[mention.term];
    const matched = spliceFirstMatchInTextSegments(
      segments,
      (text) => {
        for (const needle of needles) {
          const isHan = /^\p{Script=Han}+$/u.test(needle);
          let pos = text.indexOf(needle);
          while (pos >= 0) {
            const end = pos + needle.length;
            const before = pos > 0 ? text[pos - 1] : '';
            const after = end < text.length ? text[end] : '';
            if (isHan || (!isLatinOrDigitWordChar(before) && !isLatinOrDigitWordChar(after))) {
              return { start: pos, end, matched: needle };
            }
            pos = text.indexOf(needle, pos + 1);
          }
        }
        return null;
      },
      (matchedLabel) => ({
        kind: 'glossary',
        term: mention.term,
        label: matchedLabel,
        entry,
        mention,
      }),
    );
    if (matched) usedGlossary.add(i);
  }

  // 2c. Missing math spans
  for (let i = 0; i < tokenized.mathSpans.length; i += 1) {
    if (usedMath.has(i)) continue;
    const mathText = tokenized.mathSpans[i];
    const flexPattern = new RegExp(
      escapeRegex(mathText)
        .replace(/\\\s+/g, '\\s*')
        .replace(/\\ /g, '\\s*')
        .replace(/([=<>≤≥≈≠])/g, '\\s*$1\\s*'),
    );
    const matched = spliceFirstMatchInTextSegments(
      segments,
      (text) => {
        const direct = text.indexOf(mathText);
        if (direct >= 0) {
          return { start: direct, end: direct + mathText.length, matched: mathText };
        }
        const hit = flexPattern.exec(text);
        if (hit) {
          return { start: hit.index, end: hit.index + hit[0].length, matched: hit[0] };
        }
        return null;
      },
      (matchedMath) => ({ kind: 'math', text: matchedMath }),
    );
    if (matched) usedMath.add(i);
  }

  // --- Tier 3: Trailing chip guarantee for 100.0% citation recall & 0 dedup drops ---
  for (let i = 0; i < tokenized.citations.length; i += 1) {
    if (usedCitations.has(i)) continue;
    const citation = tokenized.citations[i];
    const last = segments[segments.length - 1];
    const needsSpace =
      last !== undefined &&
      !(last.kind === 'text' && /\s$/.test(last.text));
    if (needsSpace) {
      segments.push({ kind: 'text', text: ' ' });
    }
    segments.push({ kind: 'citation', citation, label: citation.rawText });
    usedCitations.add(i);
  }

  // --- Tier 2d: Post-pass to promote any untokenized inline math left in plain text segments
  // (e.g. LLM-normalized `W_i^Q ∈ ℝ^{d_{model}×d_k}` differing from raw PDF-extracted `W_iQ ∈ Rdmodel×d_k`) ---
  const mathPromotedSegments: RichSegment[] = [];
  for (const seg of segments) {
    if (seg.kind !== 'text' || !seg.text) {
      mathPromotedSegments.push(seg);
      continue;
    }
    const parts = splitTextWithInlineMath(seg.text);
    for (const part of parts) {
      if (part.kind === 'math') {
        mathPromotedSegments.push({ kind: 'math', text: part.text });
      } else if (part.text) {
        mathPromotedSegments.push({ kind: 'text', text: part.text });
      }
    }
  }

  const normalized = normalizeSegments(mathPromotedSegments);
  const finalSegments = rubyOpts
    ? annotateRubySegments(normalized, { glossaryMap, ...rubyOpts })
    : normalized;
  return {
    text: segmentsToPlainText(finalSegments),
    segments: finalSegments,
  };
}
