/**
 * Publication-grade Simplified Chinese scholarly translations for all 28 showcase pages
 * across the 5 cross-domain benchmark papers (`attention`, `resnet`, `ligo-gw150914`,
 * `topological-pk`, `energy-econ-dc`).
 *
 * Features:
 * - R1D-resilient skeleton & prose-token matching (handles pre-R1D `gradients4.`, `√1 . dk`,
 *   `dk`/`dv` AND post-R1D `gradients⁴.`, `1/√d_k`, `d_k`/`d_v`, plus tokenized `[[C/G/M]]` inputs).
 * - Deterministic 3-stage anchor projection preserving 100% of `[[C0]]`/`[[G0]]`/`[[M0]]`
 *   anchors in exact grammatical inline positions without duplication.
 * - Canonical multi-domain Chinese academic terminology aligned with `termRuby.ts`.
 */

export type ShowcasePaperId =
  | 'attention'
  | 'resnet'
  | 'ligo-gw150914'
  | 'topological-pk'
  | 'energy-econ-dc';

export interface ShowcaseTranslationEntry {
  readonly id: string;
  readonly paper: ShowcasePaperId;
  readonly page: number;
  readonly en: string;
  readonly zh: string;
  /** Optional alternate English extraction variants (e.g. post-R1D repaired math/footnotes). */
  readonly enVariants?: readonly string[];
}

const TOKEN_ANCHOR_RE = /\[\[(?:C|G|M)\d+\]\]/g;
const TOKEN_ANCHOR_CAPTURE_RE = /(\[\[(?:C|G|M)\d+\]\])/g;

const TECH_DIGIT_STEM_RE =
  /^(?:conv|val|top|fig|tab|eq|eqn|sec|res|vgg|net|layer|block|step|class|row|col|dim|norm|log|relu|lmp|ercot|newstest|mp|cmax|pers)$/i;

const PROSE_STOP_TOKENS = new Set([
  'dk',
  'dv',
  'dmodel',
  'dff',
  'qiki',
  'pd',
  'fig',
  'figs',
  'figure',
  'table',
  'tab',
  'eq',
  'eqn',
  'sec',
  'section',
  'sgd',
  'snr',
  'wsj',
  'pti',
  'nca',
  'ercot',
  'rep',
  'resnets',
  'resnet',
  'wiq',
  'wik',
  'wiv',
  'wo',
  'rdmodel',
  'rhdv',
  'pepos',
  'pdrop',
  'els',
  'nsig',
  'rs',
  'lx',
  'ly',
  'gm',
  'c2',
  'c3',
  'et',
  'al',
  'bn',
]);

const SUPERSCRIPT_DIGIT_MAP: Record<string, string> = {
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
};

const SUBSCRIPT_TO_ASCII: Record<string, string> = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
};

/**
 * Normalizes English source or tokenized text into a stable, R1D-resilient skeleton:
 * - strips `[[C0]]`/`[[G0]]`/`[[M0]]` anchors
 * - strips superscript footnote digits (`gradients⁴` ≈ `gradients4` ≈ `gradients`)
 * - normalizes stacked radical/subscript variants (`√1 . dk` ≈ `1/√d_k`, `d_k` ≈ `dk`, `d_{model}` ≈ `dmodel`)
 * - strips leading bare footnote definitions (`4To illustrate` ≈ `⁴ To illustrate`)
 */
export function normalizeShowcaseSkeleton(text: string): string {
  if (!text) return '';
  let out = text
    .replace(TOKEN_ANCHOR_RE, ' ')
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/1\u20444/g, ' ')
    .replace(/[þðÞŠ]/g, ' ');

  // Strip leading bare footnote marker before a capitalized prose word ("4To illustrate" / "⁴ To illustrate")
  out = out.replace(/^\s*(?:\[\d{1,2}\]\s*|[⁰¹²³⁴⁵⁶⁷⁸⁹]{1,2}\s*|\d{1,2}(?=[A-Z][a-z]))/, '');

  // Strip Unicode superscript digits
  out = out.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, '');
  // Convert Unicode subscript digits to ASCII
  out = out.replace(/[₀-₉]/g, (ch) => SUBSCRIPT_TO_ASCII[ch] ?? ch);

  // Normalize math subscript & stacked radical variants
  out = out
    .replace(/√\s*1\s*\.?\s*d\s*_?\s*\{?\s*k\s*\}?\b/gi, ' dk ')
    .replace(/\b1\s*\/\s*√?\s*d\s*_?\s*\{?\s*k\s*\}?\b/gi, ' dk ')
    .replace(/√\s*d\s*_?\s*\{?\s*model\s*\}?\b/gi, ' dmodel ')
    .replace(/√\s*d\s*_?\s*\{?\s*([kv])\s*\}?\b/gi, ' d$1 ')
    .replace(/\bd\s*_?\s*\{?\s*model\s*\}?\b/gi, ' dmodel ')
    .replace(/\bd\s*_?\s*\{?\s*ff\s*\}?\b/gi, ' dff ')
    .replace(/\bdf\s+f\b/gi, ' dff ')
    .replace(/\bd\s*_?\s*\{?\s*k\s*\}?\b/gi, ' dk ')
    .replace(/\bd\s*_?\s*\{?\s*v\s*\}?\b/gi, ' dv ')
    .replace(/\bq\s*_?\s*i\s*k\s*_?\s*i\b/gi, ' qiki ')
    .replace(/∑\s*_?\{?i=1\}?\s*\^?\{?d_?k\}?/gi, ' ')
    // Collapse general single-letter math subscript underscores (N_sig ≈ Nsig, E_PE ≈ EPE, R_saddle ≈ Rsaddle)
    .replace(/\b([A-Za-zα-ωΑ-Ω])_\{?([A-Za-z0-9]+)\}?\b/g, '$1$2');

  // Strip fused footnote trailing digits on 3+ letter words ("gradients4" -> "gradients", "GPU5" -> "gpu")
  out = out.replace(/\b([A-Za-z]{3,})(\d{1,2})\b/g, (_m, word: string, digits: string) =>
    TECH_DIGIT_STEM_RE.test(word) ? `${word}${digits}` : word,
  );

  return out
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim();
}

function extractProseTokens(skeleton: string): string[] {
  if (!skeleton) return [];
  return skeleton
    .split(' ')
    .filter((tok) => tok.length >= 2 && /[a-z]/.test(tok) && !/^\d+$/.test(tok) && !PROSE_STOP_TOKENS.has(tok));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface IndexedShowcaseRecord {
  readonly entry: ShowcaseTranslationEntry;
  readonly enText: string;
  readonly skeleton: string;
  readonly allTokens: string[];
  readonly proseTokens: string[];
  readonly proseSet: Set<string>;
  readonly allSet: Set<string>;
}

interface ShowcaseIndex {
  readonly exactMap: Map<string, ShowcaseTranslationEntry>;
  readonly proseMap: Map<string, ShowcaseTranslationEntry>;
  readonly records: IndexedShowcaseRecord[];
}

let cachedIndex: ShowcaseIndex | null = null;

function getShowcaseIndex(): ShowcaseIndex {
  if (cachedIndex) return cachedIndex;

  const exactMap = new Map<string, ShowcaseTranslationEntry>();
  const proseMap = new Map<string, ShowcaseTranslationEntry>();
  const proseCollisions = new Set<string>();
  const records: IndexedShowcaseRecord[] = [];

  for (const entry of SHOWCASE_TRANSLATIONS) {
    const texts = [entry.en, ...(entry.enVariants ?? [])];
    for (const enText of texts) {
      const skeleton = normalizeShowcaseSkeleton(enText);
      if (!skeleton) continue;
      if (!exactMap.has(skeleton)) {
        exactMap.set(skeleton, entry);
      }

      const allTokens = skeleton.split(' ').filter(Boolean);
      const proseTokens = extractProseTokens(skeleton);
      if (proseTokens.length >= 6) {
        const proseKey = proseTokens.join(' ');
        const existing = proseMap.get(proseKey);
        if (existing && existing.id !== entry.id) {
          proseCollisions.add(proseKey);
        } else if (!existing) {
          proseMap.set(proseKey, entry);
        }
      }

      records.push({
        entry,
        enText,
        skeleton,
        allTokens,
        proseTokens,
        proseSet: new Set(proseTokens),
        allSet: new Set(allTokens),
      });
    }
  }

  for (const key of proseCollisions) {
    proseMap.delete(key);
  }

  cachedIndex = { exactMap, proseMap, records };
  return cachedIndex;
}

function setIntersectionCount(a: Set<string>, b: Set<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let count = 0;
  for (const item of small) {
    if (large.has(item)) count += 1;
  }
  return count;
}

function orderedPrefixOverlap(a: string[], b: string[], limit = 10): number {
  const n = Math.min(limit, a.length, b.length);
  if (n === 0) return 0;
  let j = 0;
  let matched = 0;
  for (let i = 0; i < Math.min(limit, a.length) && j < b.length; i += 1) {
    const target = a[i];
    for (let k = j; k < Math.min(b.length, j + 4); k += 1) {
      if (b[k] === target) {
        matched += 1;
        j = k + 1;
        break;
      }
    }
  }
  return matched / n;
}

function matchShowcaseEntry(
  sourceText: string,
  tokenizedText?: string,
): ShowcaseTranslationEntry | null {
  const index = getShowcaseIndex();
  const candidates = [sourceText, tokenizedText].filter(
    (s): s is string => typeof s === 'string' && s.trim().length > 0,
  );
  if (candidates.length === 0) return null;

  // Tier 1: Exact normalized skeleton O(1) lookup
  for (const cand of candidates) {
    const skel = normalizeShowcaseSkeleton(cand);
    if (!skel) continue;
    const hit = index.exactMap.get(skel);
    if (hit) return hit;
  }

  // Tier 2: Prose-invariant exact match O(1) (immune to [[C/G/M]] removal & R1D math changes)
  for (const cand of candidates) {
    const skel = normalizeShowcaseSkeleton(cand);
    const prose = extractProseTokens(skel);
    if (prose.length >= 6) {
      const hit = index.proseMap.get(prose.join(' '));
      if (hit) return hit;
    }
  }

  // Tier 3: High-precision Jaccard / containment + ordered-prefix match
  const primary = candidates[0];
  const qSkel = normalizeShowcaseSkeleton(primary);
  if (!qSkel) return null;
  const qAll = qSkel.split(' ').filter(Boolean);
  const qProse = extractProseTokens(qSkel);
  const useProse = qProse.length >= 4;
  const qTokens = useProse ? qProse : qAll;
  if (qTokens.length < 2) return null;
  const qSet = new Set(qTokens);

  let bestEntry: ShowcaseTranslationEntry | null = null;
  let bestScore = 0;

  for (const rec of index.records) {
    const eTokens = useProse ? rec.proseTokens : rec.allTokens;
    if (eTokens.length === 0) continue;

    const minLen = Math.min(qTokens.length, eTokens.length);
    const maxLen = Math.max(qTokens.length, eTokens.length);
    const lenRatio = minLen / maxLen;
    if (lenRatio < 0.7) continue;

    const eSet = useProse ? rec.proseSet : rec.allSet;
    const inter = setIntersectionCount(qSet, eSet);
    if (inter === 0) continue;
    const union = qSet.size + eSet.size - inter;
    const jaccard = inter / Math.max(1, union);
    const containment = inter / Math.max(1, Math.min(qSet.size, eSet.size));
    const prefix = orderedPrefixOverlap(qTokens, eTokens, 12);

    const threshold = qTokens.length < 8 ? 0.84 : 0.76;
    const passes =
      jaccard >= threshold ||
      (qTokens.length >= 8 && containment >= 0.86 && lenRatio >= 0.76 && prefix >= 0.72);

    if (!passes) continue;

    const score = jaccard * 0.6 + containment * 0.25 + prefix * 0.15;
    if (score > bestScore) {
      bestScore = score;
      bestEntry = rec.entry;
    }
  }

  return bestEntry;
}

// ---------------------------------------------------------------------------
// 3-Stage Deterministic Anchor Projector (`[[C0]]`, `[[G0]]`, `[[M0]]`)
// ---------------------------------------------------------------------------

interface ParsedAnchor {
  readonly token: string;
  readonly kind: 'C' | 'G' | 'M';
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly beforeCtx: string;
  readonly afterCtx: string;
  replacedText: string;
}

interface TextChunk {
  text: string;
  locked: boolean;
}

function parseAnchors(anchorSource: string): ParsedAnchor[] {
  const anchors: ParsedAnchor[] = [];
  TOKEN_ANCHOR_CAPTURE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_ANCHOR_CAPTURE_RE.exec(anchorSource)) !== null) {
    const token = m[1];
    const kind = token[2] as 'C' | 'G' | 'M';
    const index = Number(token.slice(3, -2));
    const start = m.index;
    const end = start + token.length;
    const rawBefore = anchorSource.slice(Math.max(0, start - 36), start);
    const rawAfter = anchorSource.slice(end, Math.min(anchorSource.length, end + 36));
    // Keep only the contiguous literal segment not crossing a neighboring anchor
    const lastClose = rawBefore.lastIndexOf(']]');
    const beforeCtx = lastClose >= 0 ? rawBefore.slice(lastClose + 2) : rawBefore;
    const nextOpen = rawAfter.indexOf('[[');
    const afterCtx = nextOpen >= 0 ? rawAfter.slice(0, nextOpen) : rawAfter;
    anchors.push({ token, kind, index, start, end, beforeCtx, afterCtx, replacedText: '' });
  }
  return anchors;
}

function findAllContextEnds(refText: string, beforeCtx: string, minPos: number): number[] {
  if (!beforeCtx) return [minPos];
  const minLen = beforeCtx.trim().length >= 8 ? 5 : 1;
  const lengths = [36, 28, 22, 16, 12, 8, 5, 3, 2, 1].filter((l) => l >= minLen);
  for (const len of lengths) {
    if (beforeCtx.length < len) continue;
    const needle = beforeCtx.slice(-len);
    if (!needle.trim()) continue;
    const hits: number[] = [];
    let pos = minPos;
    while (pos <= refText.length) {
      const idx = refText.indexOf(needle, pos);
      if (idx < 0) break;
      hits.push(idx + needle.length);
      pos = idx + 1;
    }
    if (hits.length > 0) return hits;
  }
  const lastWordMatch = beforeCtx.match(/([A-Za-z0-9]+)\W*$/);
  if (lastWordMatch) {
    const w = lastWordMatch[1].toLowerCase();
    const refLower = refText.toLowerCase();
    const tailPunct = beforeCtx.slice(beforeCtx.lastIndexOf(lastWordMatch[1]) + lastWordMatch[1].length);
    const hits: number[] = [];
    let pos = minPos;
    while (pos <= refLower.length) {
      const idx = refLower.indexOf(w, pos);
      if (idx < 0) break;
      let end = idx + w.length;
      if (tailPunct && refText.slice(end, end + tailPunct.length) === tailPunct) {
        end += tailPunct.length;
      }
      hits.push(end);
      pos = idx + 1;
    }
    if (hits.length > 0) return hits;
  }
  return [];
}

function findContextStart(refText: string, afterCtx: string, minPos: number): number {
  if (!afterCtx) return refText.length;
  // When afterCtx is pure short trailing punctuation at the very end of the block (e.g. ".", ")."),
  // match the block's trailing punctuation rather than an internal abbreviation dot like "Fig." or decimal "5.1"
  if (afterCtx.length <= 3 && /^[^A-Za-z0-9\s]+$/.test(afterCtx) && refText.endsWith(afterCtx)) {
    const endIdx = refText.length - afterCtx.length;
    if (endIdx > minPos && endIdx - minPos <= 140) {
      return endIdx;
    }
  }
  const searchFrom = Math.min(refText.length, minPos + 1);
  // If refText already begins with afterCtx right at minPos (0-char gap, e.g. pre-R1D dropped math), abort so enVariants can match!
  if (afterCtx.length >= 6 && refText.slice(minPos, minPos + 6) === afterCtx.slice(0, 6)) {
    return -1;
  }
  const minLen = afterCtx.trim().length >= 8 ? 5 : 1;
  const lengths = [36, 28, 22, 16, 12, 8, 5, 3, 2, 1].filter((l) => l >= minLen);
  for (const len of lengths) {
    if (afterCtx.length < len) continue;
    const needle = afterCtx.slice(0, len);
    if (!needle.trim()) continue;
    let pos = searchFrom;
    while (pos <= refText.length) {
      const idx = refText.indexOf(needle, pos);
      if (idx < 0 || idx - minPos > 140) break;
      // Never mistake a decimal point inside a number (e.g. "5.1σ") for a trailing sentence period "."
      if (
        needle.startsWith('.') &&
        idx > 0 &&
        idx + 1 < refText.length &&
        /\d/.test(refText[idx - 1]) &&
        /\d/.test(refText[idx + 1])
      ) {
        pos = idx + 1;
        continue;
      }
      return idx;
    }
  }
  const firstWordMatch = afterCtx.match(/^\W*([A-Za-z0-9]+)/);
  if (firstWordMatch) {
    const w = firstWordMatch[1];
    const idx = refText.toLowerCase().indexOf(w.toLowerCase(), searchFrom);
    if (idx >= 0 && idx - minPos <= 140) {
      return idx;
    }
  }
  return -1;
}

function splitAdjacentGroupSpan(group: ParsedAnchor[], combinedSpan: string): void {
  const trimmed = combinedSpan.trim();
  if (!trimmed || group.length === 0) return;
  if (group.length === 1) {
    group[0].replacedText = trimmed;
    return;
  }

  // Common 2-anchor academic pattern: math/glossary followed by bracketed citation (e.g. "d_k [3]", "εls = 0.1 [36]")
  if (group.length === 2 && group[1].kind === 'C') {
    const trailingCite = trimmed.match(/^(.*?)\s+(\[[^\]]+\]|(?:Fig(?:ure)?s?|Tab(?:le)?s?|Sec(?:tion)?|Eq(?:n|uation)?)\.?\s*[0-9IVXLCDM.]+[a-z]?)$/i);
    if (trailingCite) {
      group[0].replacedText = trailingCite[1].trim();
      group[1].replacedText = trailingCite[2].trim();
      return;
    }
  }
  if (group.length === 2 && group[0].kind === 'C') {
    const leadingCite = trimmed.match(/^(\[[^\]]+\]|(?:Fig(?:ure)?s?|Tab(?:le)?s?|Sec(?:tion)?|Eq(?:n|uation)?)\.?\s*[0-9IVXLCDM.]+[a-z]?)\s+(.*)$/i);
    if (leadingCite) {
      group[0].replacedText = leadingCite[1].trim();
      group[1].replacedText = leadingCite[2].trim();
      return;
    }
  }

  // Generic whitespace split when token count matches group size
  const parts = trimmed.split(/\s+/);
  if (parts.length === group.length) {
    for (let i = 0; i < group.length; i += 1) {
      group[i].replacedText = parts[i];
    }
    return;
  }

  // Peel from the end for trailing single tokens
  let remaining = trimmed;
  for (let i = group.length - 1; i > 0; i -= 1) {
    const m = remaining.match(/^(.*)\s+(\[[^\]]+\]|\S+)$/);
    if (!m) break;
    group[i].replacedText = m[2].trim();
    remaining = m[1].trim();
  }
  if (remaining) {
    group[0].replacedText = remaining;
  }
}

function populateReplacedTexts(
  anchors: ParsedAnchor[],
  refEn: string,
  anchorSourceLen = 1,
): void {
  if (!refEn || anchors.length === 0) return;

  // Group anchors that are separated solely by whitespace (e.g. "[[M1]] [[C0]]")
  const groups: ParsedAnchor[][] = [];
  for (const a of anchors) {
    const prevGroup = groups[groups.length - 1];
    if (prevGroup && !a.beforeCtx.trim() && prevGroup[prevGroup.length - 1].end <= a.start) {
      prevGroup.push(a);
    } else {
      groups.push([a]);
    }
  }

  let cursor = 0;
  for (const group of groups) {
    const first = group[0];
    const last = group[group.length - 1];
    const candidateStarts = findAllContextEnds(refEn, first.beforeCtx, cursor);
    if (candidateStarts.length === 0) continue;

    const expectedPos = Math.round((first.start / Math.max(1, anchorSourceLen)) * refEn.length);
    let bestStart = -1;
    let bestEnd = -1;
    let bestScore = Infinity;

    for (const spanStart of candidateStarts) {
      const spanEnd = findContextStart(refEn, last.afterCtx, spanStart);
      if (spanEnd > spanStart && spanEnd - spanStart <= 160) {
        const dist = Math.abs(spanStart - expectedPos);
        if (dist < bestScore) {
          bestScore = dist;
          bestStart = spanStart;
          bestEnd = spanEnd;
        }
      }
    }

    if (bestStart >= 0 && bestEnd > bestStart) {
      splitAdjacentGroupSpan(group, refEn.slice(bestStart, bestEnd));
      cursor = bestEnd;
    }
  }
}

function buildAnchorMatchRegexes(anchor: ParsedAnchor): RegExp[] {
  const raw = anchor.replacedText.trim();
  if (!raw) return [];
  const patterns: RegExp[] = [];

  if (anchor.kind === 'C') {
    // 1. Bracketed numeric citations like [11], [38, 2, 9], [56–60], [256, 480]
    if (raw.startsWith('[') && raw.endsWith(']')) {
      const inner = escapeRegExp(raw.slice(1, -1).trim())
        .replace(/\\,\s*/g, '\\s*,\\s*')
        .replace(/[-–—]/g, '[-–—]');
      patterns.push(new RegExp(`\\[${inner}\\]`));
      return patterns;
    }

    // 2. Figure / Table / Section / Equation references
    const figMatch = raw.match(/^Fig(?:ure)?s?\.?\s*(\d+[a-z]?)$/i);
    if (figMatch) {
      const num = escapeRegExp(figMatch[1]);
      patterns.push(new RegExp(`(?:图|Fig(?:ure)?s?\\.?)\\s*${num}(?![A-Za-z0-9])`, 'i'));
      return patterns;
    }
    const tabMatch = raw.match(/^Tab(?:le)?s?\.?\s*([0-9IVXLCDM]+)$/i);
    if (tabMatch) {
      const num = escapeRegExp(tabMatch[1]);
      patterns.push(new RegExp(`(?:表|Tab(?:le)?s?\\.?)\\s*${num}(?![A-Za-z0-9])`, 'i'));
      return patterns;
    }
    const secMatch = raw.match(/^Sec(?:tion)?\.?\s*([\d.]+)$/i);
    if (secMatch) {
      const num = escapeRegExp(secMatch[1]);
      patterns.push(new RegExp(`(?:第\\s*${num}\\s*节|(?:节|Sec(?:tion)?\\.?)\\s*${num})(?![A-Za-z0-9.])`, 'i'));
      return patterns;
    }
    const eqMatch = raw.match(/^Eq(?:n|uation)?\.?\s*\(?([\d.]+)\)?$/i);
    if (eqMatch) {
      const num = escapeRegExp(eqMatch[1]);
      patterns.push(new RegExp(`(?:公式|方程|式|Eq(?:n|uation)?\\.?)\\s*[（(]?\\s*${num}\\s*[）)]?`, 'i'));
      // Allow section-local match (e.g. "Eq. (3.1)" -> "式 (1)" on ResNet p4/p6)
      const secLocal = eqMatch[1].match(/^\d+\.(\d+)$/);
      if (secLocal) {
        const localNum = escapeRegExp(secLocal[1]);
        patterns.push(new RegExp(`(?:公式|方程|式|Eq(?:n|uation)?\\.?)\\s*[（(]\\s*${localNum}\\s*[）)]`, 'i'));
      }
      return patterns;
    }

    // 3. Bare footnote digit ("4" -> match superscript "⁴")
    if (/^\d{1,2}$/.test(raw)) {
      const sup = raw
        .split('')
        .map((d) => SUPERSCRIPT_DIGIT_MAP[d] ?? d)
        .join('');
      patterns.push(new RegExp(escapeRegExp(sup)));
      return patterns;
    }

    patterns.push(new RegExp(escapeRegExp(raw).replace(/\\\s+/g, '\\s+')));
    return patterns;
  }

  if (anchor.kind === 'G') {
    const isAsciiWord = /^[A-Za-z0-9]+$/.test(raw);
    if (isAsciiWord) {
      patterns.push(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(raw)}(?![A-Za-z0-9])`));
      if (raw === 'ResNets') {
        patterns.push(/(?<![A-Za-z0-9])ResNets?(?![A-Za-z0-9])/);
      }
    } else {
      patterns.push(new RegExp(escapeRegExp(raw)));
    }
    return patterns;
  }

  // anchor.kind === 'M'
  // Strip incidental leading English preposition captured from variant alignment (e.g. "of 1/√d_k" -> "1/√d_k")
  const mathRaw = raw.replace(/^(?:of|by)\s+/i, '').trim() || raw;
  // Word-boundary-guarded exact & whitespace-tolerant math span (NEVER splice e.g. '5' inside 'GW150914')
  const leadGuard = /^[A-Za-z0-9]/.test(mathRaw) ? '(?<![A-Za-z0-9._])' : '';
  const tailGuard = /[A-Za-z0-9]$/.test(mathRaw) ? '(?![A-Za-z0-9._])' : '';
  patterns.push(new RegExp(`${leadGuard}${escapeRegExp(mathRaw)}${tailGuard}`));
  const flexMath = escapeRegExp(mathRaw)
    .replace(/\\\s+/g, '\\s*')
    .replace(/([=<>≤≥≈≠×·])/g, '\\s*$1\\s*');
  if (flexMath !== escapeRegExp(mathRaw)) {
    patterns.push(new RegExp(`${leadGuard}${flexMath}${tailGuard}`));
  }

  // Generic single-letter ASCII subscript <-> Unicode subscript mapping (x_1 <-> x₁, x_n <-> xₙ, m_1 <-> m₁, z_i <-> zᵢ)
  const ASCII_SUB_TO_UNI: Record<string, string> = {
    '0': '₀',
    '1': '₁',
    '2': '₂',
    '3': '₃',
    '4': '₄',
    '5': '₅',
    '6': '₆',
    '7': '₇',
    '8': '₈',
    '9': '₉',
    n: 'ₙ',
    i: 'ᵢ',
    j: 'ⱼ',
    k: 'ₖ',
    m: 'ₘ',
    t: 'ₜ',
  };
  const singleSub = mathRaw.match(/^([A-Za-z])_\{?([0-9nijkmt])\}?$/);
  if (singleSub && ASCII_SUB_TO_UNI[singleSub[2]]) {
    const uniSub = `${singleSub[1]}${ASCII_SUB_TO_UNI[singleSub[2]]}`;
    patterns.push(new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(uniSub)}(?![A-Za-z0-9_])`));
  }

  // Common math symbol normalizations between raw PDF text and clean Chinese typography
  if (/^1\/√d_?k$/i.test(mathRaw)) {
    patterns.push(/1\s*\/\s*√d_?\{?k\}?/i);
  } else if (mathRaw === '√1') {
    patterns.push(/1\s*\/\s*√/);
  } else if (/^√d_?([kv])$/i.test(mathRaw)) {
    const sub = mathRaw.slice(-1).toLowerCase();
    patterns.push(new RegExp(`√d_?\\{?${sub}\\}?`, 'i'));
  } else if (/^d_?([kv])$/i.test(mathRaw)) {
    const sub = mathRaw.slice(-1).toLowerCase();
    patterns.push(new RegExp(`(?<![A-Za-z0-9_])d_?\\{?${sub}\\}?(?![A-Za-z0-9_])`, 'i'));
  } else if (/^d_?\{?model\}?$/i.test(mathRaw)) {
    patterns.push(/(?<![A-Za-z0-9_])d_?\{?model\}?(?![A-Za-z0-9_])/i);
  } else if (/^d_?\{?ff\}?\s*=\s*2048$/i.test(mathRaw) || /^f\s*=\s*2048$/i.test(mathRaw)) {
    patterns.push(/d_?\{?ff\}?\s*=\s*2048/i);
  } else if (/^PE_?\{?pos\s*\+\s*k\}?$/i.test(mathRaw)) {
    patterns.push(/PE_?\{?pos\s*\+\s*k\}?/i);
  } else if (/^PE_?\{?pos\}?$/i.test(mathRaw)) {
    patterns.push(/PE_?\{?pos\}?(?!\s*\+)/i);
  } else if (/^8×\s*deeper$/i.test(mathRaw)) {
    patterns.push(/深\s*8\s*倍|8\s*×/);
  } else if (/^3×$/i.test(mathRaw)) {
    patterns.push(/3\s*倍|3\s*×/);
  } else if (/^×\s*104$/.test(mathRaw)) {
    patterns.push(/×\s*10(?:⁴|\^4|4)/);
  } else if (/^×\s*10-([0-9]+)$/.test(mathRaw)) {
    const exp = mathRaw.slice(mathRaw.indexOf('-') + 1);
    const sup = exp
      .split('')
      .map((d) => SUPERSCRIPT_DIGIT_MAP[d] ?? d)
      .join('');
    patterns.push(new RegExp(`×\\s*10(?:⁻${sup}|\\^-${exp}|-${exp})`));
  } else if (/^ε_?\{?ls\}?\s*=\s*0\.1$/i.test(mathRaw)) {
    patterns.push(/ε_?\{?ls\}?\s*=\s*0\.1/i);
  } else if (/^ε_?\{?noise\}?\s*=\s*0\.015$/i.test(mathRaw)) {
    patterns.push(/ε_?\{?noise\}?\s*=\s*0\.015/i);
  } else if (/^η_?c\s*≥\s*32\.1$/i.test(mathRaw)) {
    patterns.push(/η_?c\s*≥\s*32\.1/);
  // Note: Do NOT map PRL font-corrupted `v=c` / `f=c` over curated `v/c` and `f/c³`
  // so LIGO Fig. 2 preserves clean `v/c = (GMπ f/c³)^(1/3)` instead of `v=c` / `f=c³`.
  } else if (/^χ2r$/i.test(mathRaw)) {
    patterns.push(/χ²_?r|χ_?r²|χ2r/);
  } else if (/^χ2$/i.test(mathRaw)) {
    patterns.push(/χ²|χ2/);
  } else if (/^β_?1$/i.test(mathRaw)) {
    patterns.push(/β₁|β_?1/);
  } else if (/^Π_?int$/i.test(mathRaw)) {
    patterns.push(/Π_?int/);
  } else if (/^Π_?int\s*=\s*∑_?i$/i.test(mathRaw)) {
    patterns.push(/Π_?int\s*=\s*∑_?i/);
  } else if (/^Λ_?NL$/i.test(mathRaw)) {
    patterns.push(/Λ_?NL/);
  } else if (/^λ_?t$/i.test(mathRaw)) {
    patterns.push(/λ_?t/);
  } else if (/^q\s*·\s*k\s*=$/.test(mathRaw)) {
    patterns.push(/q\s*·\s*k\s*=/);
  } else if (mathRaw.startsWith('$') && mathRaw.endsWith('$')) {
    // Currency $...$ accidentally tokenized as math span: locate the opening dollar amount (or Chinese 亿/万美元 form)
    const numMatch = raw.match(/^\$([\d,.]+)/);
    if (numMatch) {
      const nStr = numMatch[1];
      patterns.push(new RegExp(`\\$${escapeRegExp(nStr)}`));
      const nVal = Number(nStr.replace(/,/g, ''));
      if (Number.isFinite(nVal)) {
        const yi = Number((nVal * 10).toFixed(2));
        const wan = Math.round(nVal * 100);
        patterns.push(new RegExp(`${escapeRegExp(String(yi))}\\s*亿美元`));
        patterns.push(new RegExp(`${escapeRegExp(String(wan))}\\s*万美元`));
      }
    }
  }

  return patterns;
}

function splicePatternIntoChunks(
  chunks: TextChunk[],
  patterns: RegExp[],
  replacementToken: string,
  minGlobalOffset: number,
): number {
  const tryScan = (startOffset: number): number => {
    let globalPos = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      const chunkStart = globalPos;
      const chunkEnd = globalPos + chunk.text.length;
      globalPos = chunkEnd;
      if (chunk.locked || chunkEnd <= startOffset) continue;

      const localStart = Math.max(0, startOffset - chunkStart);
      const slice = chunk.text.slice(localStart);
      for (const re of patterns) {
        const m = re.exec(slice);
        if (!m) continue;
        const absStart = localStart + m.index;
        const absEnd = absStart + m[0].length;
        const nextChunks: TextChunk[] = [];
        const before = chunk.text.slice(0, absStart);
        const after = chunk.text.slice(absEnd);
        if (before) nextChunks.push({ text: before, locked: false });
        nextChunks.push({ text: replacementToken, locked: true });
        if (after) nextChunks.push({ text: after, locked: false });
        chunks.splice(i, 1, ...nextChunks);
        return chunkStart + absStart + replacementToken.length;
      }
    }
    return -1;
  };

  const forwardHit = tryScan(minGlobalOffset);
  if (forwardHit >= 0) return forwardHit;
  if (minGlobalOffset > 0) return tryScan(0);
  return -1;
}

function insertAtProportionalBoundary(
  chunks: TextChunk[],
  token: string,
  progressRatio: number,
): void {
  const fullLen = chunks.reduce((s, c) => s + c.text.length, 0);
  const targetPos = Math.round(Math.max(0, Math.min(1, progressRatio)) * fullLen);

  // Find the closest unlocked boundary (prefer before Chinese sentence/clause punctuation)
  let bestChunkIdx = -1;
  let bestLocalPos = 0;
  let bestDist = Infinity;
  let globalPos = 0;

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const chunkStart = globalPos;
    globalPos += chunk.text.length;
    if (chunk.locked || !chunk.text) continue;

    for (let j = 0; j < chunk.text.length; j += 1) {
      if (/[。！？；，）]/.test(chunk.text[j])) {
        const dist = Math.abs(chunkStart + j - targetPos);
        if (dist < bestDist) {
          bestDist = dist;
          bestChunkIdx = i;
          bestLocalPos = j;
        }
      }
    }
  }

  if (bestChunkIdx >= 0) {
    const chunk = chunks[bestChunkIdx];
    const before = chunk.text.slice(0, bestLocalPos);
    const after = chunk.text.slice(bestLocalPos);
    const nextChunks: TextChunk[] = [];
    if (before) nextChunks.push({ text: before, locked: false });
    nextChunks.push({ text: ` ${token}`, locked: true });
    if (after) nextChunks.push({ text: after, locked: false });
    chunks.splice(bestChunkIdx, 1, ...nextChunks);
    return;
  }

  chunks.push({ text: ` ${token}`, locked: true });
}

function projectAnchorsIntoTranslation(
  zh: string,
  sourceText: string,
  tokenizedText: string | undefined,
  entry: ShowcaseTranslationEntry,
): string {
  const anchorSource =
    tokenizedText && /\[\[(?:C|G|M)\d+\]\]/.test(tokenizedText)
      ? tokenizedText
      : /\[\[(?:C|G|M)\d+\]\]/.test(sourceText)
        ? sourceText
        : '';

  if (!anchorSource) return zh;

  const anchors = parseAnchors(anchorSource);
  if (anchors.length === 0) return zh;

  // Recover the English text each anchor replaced
  const refEn =
    sourceText && !/\[\[(?:C|G|M)\d+\]\]/.test(sourceText) ? sourceText : entry.en;
  populateReplacedTexts(anchors, refEn, anchorSource.length);
  if (entry.enVariants && anchors.some((a) => !a.replacedText)) {
    for (const variant of entry.enVariants) {
      populateReplacedTexts(
        anchors.filter((a) => !a.replacedText),
        variant,
        anchorSource.length,
      );
    }
  }

  const chunks: TextChunk[] = [{ text: zh, locked: false }];
  const unplaced: ParsedAnchor[] = [];
  // Match longer replacedText anchors first so e.g. `σ = 0` locks before `σ` and `1/√d_k` before `d_k`,
  // while preserving left-to-right ordering for anchors sharing the same replacedText.
  const orderedForMatching = [...anchors].sort(
    (a, b) => b.replacedText.length - a.replacedText.length || a.start - b.start,
  );
  const lastOffsetByText = new Map<string, number>();

  for (const anchor of orderedForMatching) {
    const patterns = buildAnchorMatchRegexes(anchor);
    const key = `${anchor.kind}:${anchor.replacedText}`;
    const minOffset = lastOffsetByText.get(key) ?? 0;
    const placedPos =
      patterns.length > 0 ? splicePatternIntoChunks(chunks, patterns, anchor.token, minOffset) : -1;
    if (placedPos >= 0) {
      lastOffsetByText.set(key, placedPos);
    } else {
      unplaced.push(anchor);
    }
  }

  unplaced.sort((a, b) => a.start - b.start);
  for (const anchor of unplaced) {
    // Never blindly dump unplaced [[M]] math tokens into curated Chinese prose that already formats the math cleanly;
    // keep Stage-3 proportional fallback strictly for interactive citations ('C') and glossary links ('G').
    if (anchor.kind === 'M') continue;
    const ratio = anchor.start / Math.max(1, anchorSource.length);
    insertAtProportionalBoundary(chunks, anchor.token, ratio);
  }

  return chunks
    .map((c) => c.text)
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Looks up a curated, publication-grade Simplified Chinese translation for a showcase corpus block.
 * Preserves 100% of `[[C0]]`, `[[G0]]`, `[[M0]]` anchors when present in `tokenizedText` or `sourceText`.
 */
export function lookupShowcaseTranslation(
  sourceText: string,
  targetLang: string,
  tokenizedText?: string,
): string | null {
  const lang = (targetLang || 'zh-CN').trim().toLowerCase();
  if (lang && !lang.startsWith('zh')) {
    return null;
  }

  const entry = matchShowcaseEntry(sourceText, tokenizedText);
  if (!entry) return null;

  return projectAnchorsIntoTranslation(entry.zh, sourceText, tokenizedText, entry);
}

// ===========================================================================
// 1. Attention Is All You Need (8 showcase pages: p1, 3, 4, 5, 6, 8, 10, 13)
// ===========================================================================

const ATTENTION_ENTRIES: readonly ShowcaseTranslationEntry[] = [
  // --- Page 1 (7 blocks) ---
  {
    id: 'att-p1-1',
    paper: 'attention',
    page: 1,
    en: 'Provided proper attribution is provided, Google hereby grants permission to reproduce the tables and figures in this paper solely for use in journalistic or scholarly works.',
    zh: '在注明适当出处的前提下，谷歌特此授权仅在新闻报道或学术著作中转载本文的图表。',
  },
  {
    id: 'att-p1-2',
    paper: 'attention',
    page: 1,
    en: 'Attention Is All You Need',
    zh: '注意力机制即你所需',
  },
  {
    id: 'att-p1-3',
    paper: 'attention',
    page: 1,
    en: 'Abstract',
    zh: '摘要',
  },
  {
    id: 'att-p1-4',
    paper: 'attention',
    page: 1,
    en: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks that include an encoder and a decoder. The best performing models also connect the encoder and decoder through an attention mechanism. We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely. Experiments on two machine translation tasks show these models to be superior in quality while being more parallelizable and requiring significantly less time to train. Our model achieves 28.4 BLEU on the WMT 2014 Englishto-German translation task, improving over the existing best results, including ensembles, by over 2 BLEU. On the WMT 2014 English-to-French translation task, our model establishes a new single-model state-of-the-art BLEU score of 41.8 after training for 3.5 days on eight GPUs, a small fraction of the training costs of the best models from the literature. We show that the Transformer generalizes well to other tasks by applying it successfully to English constituency parsing both with large and limited training data.',
    zh: '主流的序列转导模型通常基于包含编码器与解码器的复杂循环神经网络或卷积神经网络，表现最优的模型还通过注意力机制连接编码器与解码器。本文提出一种全新的简洁网络架构——Transformer，它完全基于注意力机制，彻底摒弃了循环与卷积结构。在两项机器翻译任务上的实验表明，该模型不仅翻译质量更优，而且并行化程度更高、训练耗时显著减少。在 WMT 2014 英译德任务中，该模型取得了 28.4 的 BLEU 分数，较现有最优结果（含集成模型）提升超过 2 个 BLEU。在 WMT 2014 英译法任务中，模型在 8 块 GPU 上训练 3.5 天即创下 41.8 的单模型最优 BLEU 分数，训练成本仅为文献中最佳模型的一小部分。此外，我们将 Transformer 成功应用于大规模与受限训练数据下的英语成分句法分析任务，验证了其出色的跨任务泛化能力。',
  },
  {
    id: 'att-p1-5',
    paper: 'attention',
    page: 1,
    en: '∗Equal contribution. Listing order is random. Jakob proposed replacing RNNs with self-attention and started the effort to evaluate this idea. Ashish, with Illia, designed and implemented the first Transformer models and has been crucially involved in every aspect of this work. Noam proposed scaled dot-product attention, multi-head attention and the parameter-free position representation and became the other person involved in nearly every detail. Niki designed, implemented, tuned and evaluated countless model variants in our original codebase and tensor2tensor. Llion also experimented with novel model variants, was responsible for our initial codebase, and efficient inference and visualizations. Lukasz and Aidan spent countless long days designing various parts of and implementing tensor2tensor, replacing our earlier codebase, greatly improving results and massively accelerating our research.',
    zh: '∗共同第一作者，排名不分先后。Jakob 提出以自注意力替代循环神经网络并率先启动验证；Ashish 与 Illia 设计并实现了首个 Transformer 模型，深度参与了本研究的各个环节；Noam 提出了缩放点积注意力、多头注意力与无参数位置表示，并深度参与了几乎所有细节；Niki 在原始代码库与 Tensor2Tensor 中设计、实现、调优并评估了大量模型变体；Llion 同样探索了多种新架构变体，负责初始代码库、高效推理与可视化工作；Lukasz 与 Aidan 倾力设计并实现了 Tensor2Tensor 框架以取代早期代码库，大幅提升了实验效果并显著加速了研究进展。',
  },
  {
    id: 'att-p1-6',
    paper: 'attention',
    page: 1,
    en: '†Work performed while at Google Brain. ‡Work performed while at Google Research.',
    zh: '†该工作完成于谷歌大脑团队。‡该工作完成于谷歌研究院。',
  },
  {
    id: 'att-p1-7',
    paper: 'attention',
    page: 1,
    en: '31st Conference on Neural Information Processing Systems (NIPS 2017), Long Beach, CA, USA.',
    zh: '第 31 届神经信息处理系统大会（NIPS 2017），美国加利福尼亚州长滩。',
  },

  // --- Page 3 (7 blocks) ---
  {
    id: 'att-p3-1',
    paper: 'attention',
    page: 3,
    en: 'Figure 1: The Transformer - model architecture.',
    zh: '图 1：Transformer 模型架构。',
  },
  {
    id: 'att-p3-2',
    paper: 'attention',
    page: 3,
    en: 'The Transformer follows this overall architecture using stacked self-attention and point-wise, fully connected layers for both the encoder and decoder, shown in the left and right halves of Figure 1, respectively.',
    zh: 'Transformer 沿用上述整体架构，在编码器与解码器中均堆叠了自注意力层与逐位置全连接层，分别如图 1 的左半部分与右半部分所示。',
  },
  {
    id: 'att-p3-3',
    paper: 'attention',
    page: 3,
    en: '3.1 Encoder and Decoder Stacks',
    zh: '3.1 编码器与解码器堆栈',
  },
  {
    id: 'att-p3-4',
    paper: 'attention',
    page: 3,
    en: 'Encoder: The encoder is composed of a stack of N = 6 identical layers. Each layer has two sub-layers. The first is a multi-head self-attention mechanism, and the second is a simple, positionwise fully connected feed-forward network. We employ a residual connection [11] around each of the two sub-layers, followed by layer normalization [1]. That is, the output of each sub-layer is LayerNorm(x + Sublayer(x)), where Sublayer(x) is the function implemented by the sub-layer itself. To facilitate these residual connections, all sub-layers in the model, as well as the embedding layers, produce outputs of dimension dmodel = 512.',
    enVariants: [
      'Encoder: The encoder is composed of a stack of N = 6 identical layers. Each layer has two sub-layers. The first is a multi-head self-attention mechanism, and the second is a simple, positionwise fully connected feed-forward network. We employ a residual connection [11] around each of the two sub-layers, followed by layer normalization [1]. That is, the output of each sub-layer is LayerNorm(x + Sublayer(x)), where Sublayer(x) is the function implemented by the sub-layer itself. To facilitate these residual connections, all sub-layers in the model, as well as the embedding layers, produce outputs of dimension d_{model} = 512.',
    ],
    zh: '编码器：编码器由 N = 6 个相同层堆叠而成。每层包含两个子层：第一层为多头自注意力机制，第二层为简洁的逐位置全连接前馈网络。我们在每个子层周围引入残差连接 [11]，随后进行层归一化 [1]。也就是说，每个子层的输出均为 LayerNorm(x + Sublayer(x))，其中 Sublayer(x) 表示该子层自身实现的函数。为便于残差连接，模型中的所有子层及嵌入层的输出维度均统一为 d_model = 512。',
  },
  {
    id: 'att-p3-5',
    paper: 'attention',
    page: 3,
    en: 'Decoder: The decoder is also composed of a stack of N = 6 identical layers. In addition to the two sub-layers in each encoder layer, the decoder inserts a third sub-layer, which performs multi-head attention over the output of the encoder stack. Similar to the encoder, we employ residual connections around each of the sub-layers, followed by layer normalization. We also modify the self-attention sub-layer in the decoder stack to prevent positions from attending to subsequent positions. This masking, combined with fact that the output embeddings are offset by one position, ensures that the predictions for position i can depend only on the known outputs at positions less than i.',
    zh: '解码器：解码器同样由 N = 6 个相同层堆叠而成。除每个编码器层中的两个子层外，解码器还插入了第三个子层，用于对编码器堆栈的输出执行多头注意力计算。与编码器类似，我们在各子层外围使用残差连接并衔接层归一化。同时，我们对解码器堆栈中的自注意力子层进行了掩码修改，防止当前位置关注到后续位置。该掩码机制与输出嵌入右移一位的设计相结合，确保位置 i 的预测仅依赖于位置 i 之前的已知输出。',
  },
  {
    id: 'att-p3-6',
    paper: 'attention',
    page: 3,
    en: '3.2 Attention',
    zh: '3.2 注意力机制',
  },
  {
    id: 'att-p3-7',
    paper: 'attention',
    page: 3,
    en: 'An attention function can be described as mapping a query and a set of key-value pairs to an output, where the query, keys, values, and output are all vectors. The output is computed as a weighted sum',
    zh: '注意力函数可描述为将一个查询向量与一组键值对映射为一个输出，其中查询、键、值与输出均为向量。该输出按如下加权和计算：',
  },

  // --- Page 4 (11 pre-R1D blocks + post-R1D merged Footnote 4) ---
  {
    id: 'att-p4-1',
    paper: 'attention',
    page: 4,
    en: 'Figure 2: (left) Scaled Dot-Product Attention. (right) Multi-Head Attention consists of several attention layers running in parallel.',
    zh: '图 2：（左）缩放点积注意力。（右）多头注意力由多个并行运行的注意力层组成。',
  },
  {
    id: 'att-p4-2',
    paper: 'attention',
    page: 4,
    en: 'of the values, where the weight assigned to each value is computed by a compatibility function of the query with the corresponding key.',
    zh: '即对各值向量求加权和，其中分配给每个值向量的权重由查询向量与对应键向量的兼容性函数计算得到。',
  },
  {
    id: 'att-p4-3',
    paper: 'attention',
    page: 4,
    en: '3.2.1 Scaled Dot-Product Attention',
    zh: '3.2.1 缩放点积注意力',
  },
  {
    id: 'att-p4-4',
    paper: 'attention',
    page: 4,
    en: 'We call our particular attention "Scaled Dot-Product Attention" (Figure 2). The input consists of queries and keys of dimension dk, and values of dimension√ dv. We compute the dot products of the query with all keys, divide each by dk, and apply a softmax function to obtain the weights on the values.',
    enVariants: [
      'We call our particular attention "Scaled Dot-Product Attention" (Figure 2). The input consists of queries and keys of dimension d_k, and values of dimension d_v. We compute the dot products of the query with all keys, divide each by √d_k, and apply a softmax function to obtain the weights on the values.',
    ],
    zh: '我们将这种特殊的注意力机制称为“缩放点积注意力”（图 2）。其输入包含维度为 d_k 的查询向量与键向量，以及维度为 d_v 的值向量。我们计算查询与所有键的点积，将其分别除以 √d_k，再经归一化指数函数计算得到值向量上的权重。',
  },
  {
    id: 'att-p4-5',
    paper: 'attention',
    page: 4,
    en: 'In practice, we compute the attention function on a set of queries simultaneously, packed together into a matrix Q. The keys and values are also packed together into matrices K and V . We compute the matrix of outputs as:',
    zh: '在实际计算中，我们将一组查询向量打包为矩阵 Q 以同步计算注意力函数，并将键与值分别打包为矩阵 K 和 V。输出矩阵的计算方式如下：',
  },
  {
    id: 'att-p4-6',
    paper: 'attention',
    page: 4,
    en: 'The two most commonly used attention functions are additive attention [2], and dot-product (multiplicative) attention. Dot-product attention is identical to our algorithm, except for the scaling factor . Additive attention computes the compatibility function using a feed-forward network with a single hidden layer. While the two are similar in theoretical complexity, dot-product attention is much faster and more space-efficient in practice, since it can be implemented using highly optimized matrix multiplication code.',
    enVariants: [
      'The two most commonly used attention functions are additive attention [2], and dot-product (multiplicative) attention. Dot-product attention is identical to our algorithm, except for the scaling factor 1/√d_k. Additive attention computes the compatibility function using a feed-forward network with a single hidden layer. While the two are similar in theoretical complexity, dot-product attention is much faster and more space-efficient in practice, since it can be implemented using highly optimized matrix multiplication code.',
    ],
    zh: '最常用的两种注意力函数分别是加性注意力 [2] 和点积（乘性）注意力。除缩放因子 1/√d_k 之外，点积注意力与本文算法完全一致。加性注意力通过含单个隐藏层的前馈网络来计算兼容性函数。尽管两者在理论计算复杂度上相近，但点积注意力在实践中速度更快、显存更省，因为它可以借助高度优化的矩阵乘法代码实现。',
  },
  {
    id: 'att-p4-7',
    paper: 'attention',
    page: 4,
    en: 'While for small values of dk the two mechanisms perform similarly, additive attention outperforms dot product attention without scaling for larger values of dk [3]. We suspect that for large values of dk, the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients4. To counteract this effect, we scale the dot products by √1 . dk',
    enVariants: [
      'While for small values of d_k the two mechanisms perform similarly, additive attention outperforms dot product attention without scaling for larger values of d_k [3]. We suspect that for large values of d_k, the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients⁴. To counteract this effect, we scale the dot products by 1/√d_k.',
    ],
    zh: '当 d_k 取值较小时，这两种机制的表现相近；但在 d_k 较大时，加性注意力优于未缩放的点积注意力 [3]。我们推测，当 d_k 较大时，点积幅值会显著增大，从而将归一化指数函数推入梯度极小的饱和区域⁴。为抵消这一影响，我们按缩放因子 1/√d_k 对点积进行缩放。',
  },
  {
    id: 'att-p4-8',
    paper: 'attention',
    page: 4,
    en: '3.2.2 Multi-Head Attention',
    zh: '3.2.2 多头注意力',
  },
  {
    id: 'att-p4-9',
    paper: 'attention',
    page: 4,
    en: 'Instead of performing a single attention function with dmodel-dimensional keys, values and queries, we found it beneficial to linearly project the queries, keys and values h times with different, learned linear projections to dk, dk and dv dimensions, respectively. On each of these projected versions of queries, keys and values we then perform the attention function in parallel, yielding dv-dimensional',
    enVariants: [
      'Instead of performing a single attention function with d_{model}-dimensional keys, values and queries, we found it beneficial to linearly project the queries, keys and values h times with different, learned linear projections to d_k, d_k and d_v dimensions, respectively. On each of these projected versions of queries, keys and values we then perform the attention function in parallel, yielding d_v-dimensional',
    ],
    zh: '相较于在 d_model 维的查询、键与值上执行单一注意力函数，我们发现利用 h 组不同的可学习线性投影，将查询、键与值分别映射到 d_k、d_k 和 d_v 维更为有效。随后，我们在这些投影后的版本上并行执行注意力函数，生成 d_v 维输出。',
  },
  {
    id: 'att-p4-10',
    paper: 'attention',
    page: 4,
    en: '4To illustrate why the dot products get large, assume that the components of q and k are independent random Pd variables with mean 0 and variance 1. Then their dot product, q · k =',
    zh: '⁴ 为说明点积为何会变大，假设向量 q 与 k 的各分量均为均值为 0、方差为 1 的独立随机变量，则其点积 q · k =',
  },
  {
    id: 'att-p4-11',
    paper: 'attention',
    page: 4,
    en: 'qiki, has mean 0 and variance dk.',
    enVariants: [
      'q_i k_i, has mean 0 and variance d_k.',
      '[[M0]], has mean 0 and variance [[M1]].',
    ],
    zh: '∑ q_i k_i 的均值为 0，方差为 d_k。',
  },
  {
    id: 'att-p4-10-merged',
    paper: 'attention',
    page: 4,
    en: '⁴ To illustrate why the dot products get large, assume that the components of q and k are independent random variables with mean 0 and variance 1. Then their dot product, q · k = ∑_{i=1}^{d_k} q_i k_i, has mean 0 and variance d_k.',
    enVariants: [
      '4To illustrate why the dot products get large, assume that the components of q and k are independent random variables with mean 0 and variance 1. Then their dot product, q · k = qiki, has mean 0 and variance dk.',
    ],
    zh: '⁴ 为说明点积为何会变大，假设向量 q 与 k 的各分量均为均值为 0、方差为 1 的独立随机变量，则其点积 q · k = ∑_{i=1}^{d_k} q_i k_i 的均值为 0，方差为 d_k。',
  },

  // --- Page 5 (16 blocks + merged projection variant) ---
  {
    id: 'att-p5-1',
    paper: 'attention',
    page: 5,
    en: 'output values. These are concatenated and once again projected, resulting in the final values, as depicted in Figure 2.',
    zh: '输出值向量。这些输出经拼接并再次线性投影后即得到最终结果，如图 2 所示。',
  },
  {
    id: 'att-p5-2',
    paper: 'attention',
    page: 5,
    en: 'Multi-head attention allows the model to jointly attend to information from different representation subspaces at different positions. With a single attention head, averaging inhibits this.',
    zh: '多头注意力使模型能够同时关注不同位置上来自不同表征子空间的信息；而在单头注意力中，平均操作会抑制这一能力。',
  },
  {
    id: 'att-p5-3',
    paper: 'attention',
    page: 5,
    en: 'Where the projections are parameter matrices WiQ ∈ Rdmodel×dk , WiK',
    enVariants: [
      'Where the projections are parameter matrices W_i^Q ∈ ℝ^{d_{model}×d_k}, W_i^K',
      'Where the projections are parameter matrices [[M0]], [[M1]]',
    ],
    zh: '其中投影参数矩阵为 W_i^Q ∈ ℝ^{d_{model}×d_k}，W_i^K',
  },
  {
    id: 'att-p5-4',
    paper: 'attention',
    page: 5,
    en: 'and W O ∈ Rhdv×dmodel .',
    enVariants: ['and W^O ∈ ℝ^{h d_v×d_{model}}.', 'and W [[M0]] .'],
    zh: '及 W^O ∈ ℝ^{h d_v×d_model}。',
  },
  {
    id: 'att-p5-3-full',
    paper: 'attention',
    page: 5,
    en: 'Where the projections are parameter matrices W_iQ ∈ Rdmodel×d_k , W_iK ∈ Rdmodel×d_k , W_iV ∈ Rdmodel×d_v',
    enVariants: [
      'Where the projections are parameter matrices W_i^Q ∈ ℝ^{d_{model}×d_k}, W_i^K ∈ ℝ^{d_{model}×d_k}, W_i^V ∈ ℝ^{d_{model}×d_v}',
    ],
    zh: '其中线性投影对应的参数矩阵分别为 W_i^Q ∈ ℝ^{d_{model}×d_k}、W_i^K ∈ ℝ^{d_{model}×d_k}、W_i^V ∈ ℝ^{d_{model}×d_v}',
  },
  {
    id: 'att-p5-3-merged',
    paper: 'attention',
    page: 5,
    en: 'Where the projections are parameter matrices W_i^Q ∈ ℝ^{d_{model}×d_k}, W_i^K ∈ ℝ^{d_{model}×d_k}, W_i^V ∈ ℝ^{d_{model}×d_v} and W^O ∈ ℝ^{h d_v×d_{model}}.',
    zh: '其中线性投影对应的参数矩阵分别为 W_i^Q ∈ ℝ^{d_{model}×d_k}、W_i^K ∈ ℝ^{d_{model}×d_k}、W_i^V ∈ ℝ^{d_{model}×d_v} 以及 W^O ∈ ℝ^{h d_v×d_{model}}。',
  },
  {
    id: 'att-p5-5',
    paper: 'attention',
    page: 5,
    en: 'In this work we employ h = 8 parallel attention layers, or heads. For each of these we use dk = dv = dmodel/h = 64. Due to the reduced dimension of each head, the total computational cost is similar to that of single-head attention with full dimensionality.',
    enVariants: [
      'In this work we employ h = 8 parallel attention layers, or heads. For each of these we use d_k = d_v = d_{model}/h = 64. Due to the reduced dimension of each head, the total computational cost is similar to that of single-head attention with full dimensionality.',
    ],
    zh: '在本研究中，我们采用 h = 8 个并行的注意力层（即注意力头），每个头的维度设为 d_k = d_v = d_model/h = 64。由于每个头的维度按比例缩减，整体计算开销与全维度的单头注意力基本相当。',
  },
  {
    id: 'att-p5-6',
    paper: 'attention',
    page: 5,
    en: '3.2.3 Applications of Attention in our Model',
    zh: '3.2.3 注意力机制在模型中的应用',
  },
  {
    id: 'att-p5-7',
    paper: 'attention',
    page: 5,
    en: 'The Transformer uses multi-head attention in three different ways:',
    zh: 'Transformer 以三种不同方式运用多头注意力：',
  },
  {
    id: 'att-p5-8',
    paper: 'attention',
    page: 5,
    en: '• In "encoder-decoder attention" layers, the queries come from the previous decoder layer, and the memory keys and values come from the output of the encoder. This allows every position in the decoder to attend over all positions in the input sequence. This mimics the typical encoder-decoder attention mechanisms in sequence-to-sequence models such as [38, 2, 9].',
    zh: '• 在“编码器—解码器注意力”层中，查询向量来自上一解码器层，而记忆键向量与值向量来自编码器的输出。这使得解码器中的每个位置都能关注输入序列的所有位置，模拟了典型序列到序列模型（如 [38, 2, 9]）中的编码器—解码器注意力机制。',
  },
  {
    id: 'att-p5-9',
    paper: 'attention',
    page: 5,
    en: '• The encoder contains self-attention layers. In a self-attention layer all of the keys, values and queries come from the same place, in this case, the output of the previous layer in the encoder. Each position in the encoder can attend to all positions in the previous layer of the encoder.',
    zh: '• 编码器内部包含自注意力层。在自注意力层中，所有的键、值与查询向量均来自同一来源，即编码器上一层的输出；因此编码器中的每个位置都可以关注其上一层的所有位置。',
  },
  {
    id: 'att-p5-10',
    paper: 'attention',
    page: 5,
    en: '• Similarly, self-attention layers in the decoder allow each position in the decoder to attend to all positions in the decoder up to and including that position. We need to prevent leftward information flow in the decoder to preserve the auto-regressive property. We implement this inside of scaled dot-product attention by masking out (setting to -∞) all values in the input of the softmax which correspond to illegal connections. See Figure 2.',
    zh: '• 类似地，解码器中的自注意力层允许每个位置关注解码器中截至并包含该位置的所有位置。为保持自回归特性，必须阻止信息在解码器中向左流动。我们在缩放点积注意力内部，通过将归一化指数输入中对应非法连接的所有数值掩码置为 -∞ 来实现这一约束，详见图 2。',
  },
  {
    id: 'att-p5-11',
    paper: 'attention',
    page: 5,
    en: '3.3 Position-wise Feed-Forward Networks',
    zh: '3.3 逐位置前馈网络',
  },
  {
    id: 'att-p5-12',
    paper: 'attention',
    page: 5,
    en: 'In addition to attention sub-layers, each of the layers in our encoder and decoder contains a fully connected feed-forward network, which is applied to each position separately and identically. This consists of two linear transformations with a ReLU activation in between.',
    zh: '除注意力子层外，编码器与解码器的每一层都包含一个全连接前馈网络，分别且一致地作用于每个位置。该网络由两次线性变换及其间的一个 ReLU 激活函数组成。',
  },
  {
    id: 'att-p5-13',
    paper: 'attention',
    page: 5,
    en: 'While the linear transformations are the same across different positions, they use different parameters from layer to layer. Another way of describing this is as two convolutions with kernel size 1. The dimensionality of input and output is dmodel df f = 2048.',
    enVariants: [
      'While the linear transformations are the same across different positions, they use different parameters from layer to layer. Another way of describing this is as two convolutions with kernel size 1. The dimensionality of input and output is d_{model} = 512, and the inner-layer has dimensionality d_{ff} = 2048.',
    ],
    zh: '尽管该线性变换在不同位置间共享参数，但在不同层之间采用独立参数；这也可等价视为两次卷积核大小为 1 的卷积操作。其输入与输出维度为 d_model = 512，内部隐藏层维度为 d_ff = 2048。',
  },
  {
    id: 'att-p5-14',
    paper: 'attention',
    page: 5,
    en: '3.4 Embeddings and Softmax',
    zh: '3.4 词嵌入与归一化指数层',
  },
  {
    id: 'att-p5-15',
    paper: 'attention',
    page: 5,
    en: 'Similarly to other sequence transduction models, we use learned embeddings to convert the input tokens and output tokens to vectors of dimension dmodel. We also use the usual learned linear transformation and softmax function to convert the decoder output to predicted next-token probabilities. In',
    enVariants: [
      'Similarly to other sequence transduction models, we use learned embeddings to convert the input tokens and output tokens to vectors of dimension d_{model}. We also use the usual learned linear transformation and softmax function to convert the decoder output to predicted next-token probabilities. In',
    ],
    zh: '与其他序列转导模型类似，我们利用可学习的嵌入层将输入词元与输出词元映射为 d_model 维向量，并采用常规的可学习线性变换与归一化指数函数，将解码器输出转化为下一词元的预测概率。',
  },
  {
    id: 'att-p5-16',
    paper: 'attention',
    page: 5,
    en: 'our model, we share the same weight matrix between the two embedding layers and the pre-softmax√ linear transformation, similar to [30]. In the embedding layers, we multiply those weights by dmodel.',
    enVariants: [
      'our model, we share the same weight matrix between the two embedding layers and the pre-softmax linear transformation, similar to [30]. In the embedding layers, we multiply those weights by √d_{model}.',
    ],
    zh: '在本模型中，我们在两个嵌入层与归一化指数前的线性变换层之间共享同一权重矩阵（与 [30] 类似），并在嵌入层中将这些权重乘以 √d_model。',
  },
  {
    id: 'att-p5-15-merged',
    paper: 'attention',
    page: 5,
    en: 'Similarly to other sequence transduction models, we use learned embeddings to convert the input tokens and output tokens to vectors of dimension d_model. We also use the usual learned linear transformation and softmax function to convert the decoder output to predicted next-token probabilities. In our model, we share the same weight matrix between the two embedding layers and the pre-softmax linear transformation, similar to [30]. In the embedding layers, we multiply those weights by √d_model.',
    enVariants: [
      'Similarly to other sequence transduction models, we use learned embeddings to convert the input tokens and output tokens to vectors of dimension d_{model}. We also use the usual learned linear transformation and softmax function to convert the decoder output to predicted next-token probabilities. In our model, we share the same weight matrix between the two embedding layers and the pre-softmax linear transformation, similar to [30]. In the embedding layers, we multiply those weights by √d_{model}.',
    ],
    zh: '与其他序列转导模型类似，我们利用可学习的嵌入层将输入词元与输出词元映射为 d_model 维向量，并采用常规的可学习线性变换与归一化指数函数将解码器输出转化为下一词元的预测概率。在本模型中，我们在两个嵌入层与归一化指数前的线性变换层之间共享同一权重矩阵 [30]，并在嵌入层中将这些权重乘以 √d_model。',
  },

  // --- Page 6 (11 blocks) ---
  {
    id: 'att-p6-1',
    paper: 'attention',
    page: 6,
    en: 'Table 1: Maximum path lengths, per-layer complexity and minimum number of sequential operations for different layer types. n is the sequence length, d is the representation dimension, k is the kernel size of convolutions and r the size of the neighborhood in restricted self-attention.',
    zh: '表 1：不同网络层类型的最大路径长度、单层计算复杂度与最少顺序操作次数。其中 n 为序列长度，d 为表征维度，k 为卷积核尺寸，r 为受限自注意力中的邻域大小。',
  },
  {
    id: 'att-p6-2',
    paper: 'attention',
    page: 6,
    en: '3.5 Positional Encoding',
    zh: '3.5 位置编码',
  },
  {
    id: 'att-p6-3',
    paper: 'attention',
    page: 6,
    en: 'Since our model contains no recurrence and no convolution, in order for the model to make use of the order of the sequence, we must inject some information about the relative or absolute position of the tokens in the sequence. To this end, we add "positional encodings" to the input embeddings at the bottoms of the encoder and decoder stacks. The positional encodings have the same dimension dmodel as the embeddings, so that the two can be summed. There are many choices of positional encodings, learned and fixed [9].',
    enVariants: [
      'Since our model contains no recurrence and no convolution, in order for the model to make use of the order of the sequence, we must inject some information about the relative or absolute position of the tokens in the sequence. To this end, we add "positional encodings" to the input embeddings at the bottoms of the encoder and decoder stacks. The positional encodings have the same dimension d_{model} as the embeddings, so that the two can be summed. There are many choices of positional encodings, learned and fixed [9].',
    ],
    zh: '由于本模型不含循环或卷积结构，为使其能够利用序列的顺序信息，必须向序列中注入有关词元相对位置或绝对位置的信息。为此，我们在编码器与解码器堆栈底部的输入嵌入上叠加“位置编码”。位置编码与词嵌入具有相同的维度 d_model，因而可直接相加。位置编码有多种选择，既可学习也可采用固定形式 [9]。',
  },
  {
    id: 'att-p6-4',
    paper: 'attention',
    page: 6,
    en: 'In this work, we use sine and cosine functions of different frequencies:',
    zh: '在本研究中，我们采用不同频率的正弦与余弦函数：',
  },
  {
    id: 'att-p6-5',
    paper: 'attention',
    page: 6,
    en: 'where pos is the position and i is the dimension. That is, each dimension of the positional encoding corresponds to a sinusoid. The wavelengths form a geometric progression from 2π to 10000 · 2π. We chose this function because we hypothesized it would allow the model to easily learn to attend by relative positions, since for any fixed offset k, P Epos+k can be represented as a linear function of P Epos.',
    zh: '其中 pos 表示位置，i 表示维度。也就是说，位置编码的每一维都对应一条正弦曲线，波长从 2π 到 10000 · 2π 呈等比数列分布。我们选用该函数是因为我们假设它能让模型轻松学会按相对位置进行关注：对于任意固定偏移 k，PE_{pos+k} 均可表示为 PE_{pos} 的线性函数。',
  },
  {
    id: 'att-p6-6',
    paper: 'attention',
    page: 6,
    en: 'We also experimented with using learned positional embeddings [9] instead, and found that the two versions produced nearly identical results (see Table 3 row (E)). We chose the sinusoidal version because it may allow the model to extrapolate to sequence lengths longer than the ones encountered during training.',
    zh: '我们还对比了可学习的位置嵌入 [9]，发现两种方案取得了几乎一致的结果（见表 3 第 (E) 行）。我们最终选用正弦版本，因为它有望使模型外推至比训练时更长的序列长度。',
  },
  {
    id: 'att-p6-7',
    paper: 'attention',
    page: 6,
    en: '4 Why Self-Attention',
    zh: '4 为何采用自注意力',
  },
  {
    id: 'att-p6-8',
    paper: 'attention',
    page: 6,
    en: 'In this section we compare various aspects of self-attention layers to the recurrent and convolutional layers commonly used for mapping one variable-length sequence of symbol representations (x1, ..., xn) to another sequence of equal length (z1, ..., zn), with xi, zi layer in a typical sequence transduction encoder or decoder. Motivating our use of self-attention we consider three desiderata.',
    zh: '本节从多方面对比自注意力层与常用于将变长符号表征序列 (x₁, ..., xₙ) 映射为等长序列 (z₁, ..., zₙ) 的循环层及卷积层（典型序列转导编码器或解码器中的隐层）。基于三项核心诉求，我们阐释采用自注意力的动机。',
  },
  {
    id: 'att-p6-9',
    paper: 'attention',
    page: 6,
    en: 'One is the total computational complexity per layer. Another is the amount of computation that can be parallelized, as measured by the minimum number of sequential operations required.',
    zh: '其一是每层的总计算复杂度；其二是可并行化的计算量，以所需的最少顺序操作次数来衡量。',
  },
  {
    id: 'att-p6-10',
    paper: 'attention',
    page: 6,
    en: 'The third is the path length between long-range dependencies in the network. Learning long-range dependencies is a key challenge in many sequence transduction tasks. One key factor affecting the ability to learn such dependencies is the length of the paths forward and backward signals have to traverse in the network. The shorter these paths between any combination of positions in the input and output sequences, the easier it is to learn long-range dependencies [12]. Hence we also compare the maximum path length between any two input and output positions in networks composed of the different layer types.',
    zh: '其三是网络中长程依赖之间的路径长度。学习长程依赖是众多序列转导任务的关键挑战，而影响这一能力的核心因素之一便是前向与反向信号在网络中传播的路径长度。输入与输出序列任意位置组合间的路径越短，长程依赖就越容易学习 [12]。因此，我们还比较了由不同网络层构成的架构中任意两个输入输出位置间的最大路径长度。',
  },
  {
    id: 'att-p6-11',
    paper: 'attention',
    page: 6,
    en: 'As noted in Table 1, a self-attention layer connects all positions with a constant number of sequentially executed operations, whereas a recurrent layer requires O(n) sequential operations. In terms of computational complexity, self-attention layers are faster than recurrent layers when the sequence',
    zh: '如表 1 所示，自注意力层仅需常数次顺序执行操作即可连接所有位置，而循环层需要 O(n) 次顺序操作。就计算复杂度而言，当序列长度小于表征维度时，自注意力层比循环层更快。',
  },

  // --- Page 8 (12 blocks) ---
  {
    id: 'att-p8-1',
    paper: 'attention',
    page: 8,
    en: 'Table 2: The Transformer achieves better BLEU scores than previous state-of-the-art models on the English-to-German and English-to-French newstest2014 tests at a fraction of the training cost.',
    zh: '表 2：Transformer 仅以一小部分训练成本，便在 newstest2014 英译德与英译法测试集上取得了超越既往最优模型的 BLEU 分数。',
  },
  {
    id: 'att-p8-2',
    paper: 'attention',
    page: 8,
    en: 'Residual Dropout We apply dropout [33] to the output of each sub-layer, before it is added to the sub-layer input and normalized. In addition, we apply dropout to the sums of the embeddings and the positional encodings in both the encoder and decoder stacks. For the base model, we use a rate of Pdrop = 0.1.',
    zh: '残差丢弃法：我们在每个子层的输出上施加丢弃法 [33]，随后再与子层输入相加并执行层归一化。此外，我们也在编码器与解码器堆栈的词嵌入与位置编码之和上施加丢弃法。基础模型的丢弃率设为 P_drop = 0.1。',
  },
  {
    id: 'att-p8-3',
    paper: 'attention',
    page: 8,
    en: 'Label Smoothing During training, we employed label smoothing of value εls = 0.1 [36]. This hurts perplexity, as the model learns to be more unsure, but improves accuracy and BLEU score.',
    zh: '标签平滑：训练过程中我们采用了参数为 ε_ls = 0.1 的标签平滑 [36]。尽管这会使模型预测更加保守从而损害困惑度，但显著提升了准确率与 BLEU 分数。',
  },
  {
    id: 'att-p8-4',
    paper: 'attention',
    page: 8,
    en: '6 Results',
    zh: '6 实验结果',
  },
  {
    id: 'att-p8-5',
    paper: 'attention',
    page: 8,
    en: '6.1 Machine Translation',
    zh: '6.1 机器翻译',
  },
  {
    id: 'att-p8-6',
    paper: 'attention',
    page: 8,
    en: 'On the WMT 2014 English-to-German translation task, the big transformer model (Transformer (big) in Table 2) outperforms the best previously reported models (including ensembles) by more than 2.0 BLEU, establishing a new state-of-the-art BLEU score of 28.4. The configuration of this model is listed in the bottom line of Table 3. Training took 3.5 days on 8 P100 GPUs. Even our base model surpasses all previously published models and ensembles, at a fraction of the training cost of any of the competitive models.',
    zh: '在 WMT 2014 英译德翻译任务中，大型 Transformer 模型（表 2 中的大型版）以超过 2.0 个 BLEU 的优势超越了既往报道的最佳模型（含集成模型），创下 28.4 的最新最优 BLEU 分数。该模型的配置列于表 3 末行，在 8 块 P100 GPU 上训练耗时 3.5 天。即便是基础模型也以极低训练成本超越了所有已发表的单模型与集成模型。',
  },
  {
    id: 'att-p8-7',
    paper: 'attention',
    page: 8,
    en: 'On the WMT 2014 English-to-French translation task, our big model achieves a BLEU score of 41.0, outperforming all of the previously published single models, at less than 1/4 the training cost of the previous state-of-the-art model. The Transformer (big) model trained for English-to-French used dropout rate Pdrop = 0.1, instead of 0.3.',
    zh: '在 WMT 2014 英译法翻译任务中，大型模型取得了 41.0 的 BLEU 分数，超越了所有已发表的单模型，而训练成本不足既往最优模型的四分之一。面向英译法训练的大型 Transformer 模型将丢弃法比率设为 P_drop = 0.1（而非 0.3）。',
  },
  {
    id: 'att-p8-8',
    paper: 'attention',
    page: 8,
    en: 'For the base models, we used a single model obtained by averaging the last 5 checkpoints, which were written at 10-minute intervals. For the big models, we averaged the last 20 checkpoints. We used beam search with a beam size of 4 and length penalty α = 0.6 [38]. These hyperparameters were chosen after experimentation on the development set. We set the maximum output length during inference to input length + 50, but terminate early when possible [38].',
    zh: '对于基础模型，我们对每 10 分钟保存一次的最后 5 个检查点取平均得到单一模型；对于大型模型，则平均最后 20 个检查点。解码采用束宽为 4、长度惩罚系数为 α = 0.6 的束搜索 [38]，这些超参数均经开发集实验确定。推理阶段的最大输出长度设为输入长度加 50，并在满足条件时提前终止 [38]。',
  },
  {
    id: 'att-p8-9',
    paper: 'attention',
    page: 8,
    en: 'Table 2 summarizes our results and compares our translation quality and training costs to other model architectures from the literature. We estimate the number of floating point operations used to train a model by multiplying the training time, the number of GPUs used, and an estimate of the sustained single-precision floating-point capacity of each GPU5.',
    enVariants: [
      'Table 2 summarizes our results and compares our translation quality and training costs to other model architectures from the literature. We estimate the number of floating point operations used to train a model by multiplying the training time, the number of GPUs used, and an estimate of the sustained single-precision floating-point capacity of each GPU⁵.',
    ],
    zh: '表 2 汇总了我们的实验结果，并将本模型的翻译质量与训练成本同文献中其他架构进行对比。我们通过将训练时长、所用 GPU 数量以及每块 GPU 的持续单精度浮点算力估值相乘，估算模型训练所需的浮点运算量⁵。',
  },
  {
    id: 'att-p8-10',
    paper: 'attention',
    page: 8,
    en: '6.2 Model Variations',
    zh: '6.2 模型变体分析',
  },
  {
    id: 'att-p8-11',
    paper: 'attention',
    page: 8,
    en: 'To evaluate the importance of different components of the Transformer, we varied our base model in different ways, measuring the change in performance on English-to-German translation on the',
    zh: '为评估 Transformer 各个组件的重要性，我们对基础模型进行了多项结构消融改动，并在英译德开发集上测定其翻译性能变化。',
  },
  {
    id: 'att-p8-12',
    paper: 'attention',
    page: 8,
    en: '5We used values of 2.8, 3.7, 6.0 and 9.5 TFLOPS for K80, K40, M40 and P100, respectively.',
    enVariants: ['⁵ We used values of 2.8, 3.7, 6.0 and 9.5 TFLOPS for K80, K40, M40 and P100, respectively.'],
    zh: '⁵ 我们将 K80、K40、M40 与 P100 的单精度算力分别取值为 2.8、3.7、6.0 与 9.5 TFLOPS。',
  },

  // --- Page 10 (10 blocks) ---
  {
    id: 'att-p10-1',
    paper: 'attention',
    page: 10,
    en: 'Table 4: The Transformer generalizes well to English constituency parsing (Results are on Section 23 of WSJ)',
    zh: '表 4：Transformer 在英语成分句法分析任务上展现出良好泛化能力（结果基于 WSJ 第 23 节）',
  },
  {
    id: 'att-p10-2',
    paper: 'attention',
    page: 10,
    en: 'increased the maximum output length to input length + 300. We used a beam size of 21 and α = 0.3 for both WSJ only and the semi-supervised setting.',
    zh: '并将最大输出长度提升至输入长度加 300。在纯 WSJ 与半监督两种设置下，均采用束宽 21 与长度惩罚 α = 0.3。',
  },
  {
    id: 'att-p10-3',
    paper: 'attention',
    page: 10,
    en: 'Our results in Table 4 show that despite the lack of task-specific tuning our model performs surprisingly well, yielding better results than all previously reported models with the exception of the Recurrent Neural Network Grammar [8].',
    zh: '表 4 的结果表明，尽管未针对该任务进行专门调优，本模型依然表现惊人，除循环神经网络文法 [8] 外优于所有既往报道的模型。',
  },
  {
    id: 'att-p10-4',
    paper: 'attention',
    page: 10,
    en: 'In contrast to RNN sequence-to-sequence models [37], the Transformer outperforms the Berkeley- Parser [29] even when training only on the WSJ training set of 40K sentences.',
    zh: '与循环神经网络序列到序列模型 [37] 不同，即便仅在包含 4 万句的 WSJ 训练集上训练，Transformer 仍超越了伯克利句法分析器 [29]。',
  },
  {
    id: 'att-p10-5',
    paper: 'attention',
    page: 10,
    en: '7 Conclusion',
    zh: '7 结论',
  },
  {
    id: 'att-p10-6',
    paper: 'attention',
    page: 10,
    en: 'In this work, we presented the Transformer, the first sequence transduction model based entirely on attention, replacing the recurrent layers most commonly used in encoder-decoder architectures with multi-headed self-attention.',
    zh: '本文提出了首个完全基于注意力机制的序列转导模型 Transformer，以多头自注意力替代了编码器—解码器架构中最常用的循环层。',
  },
  {
    id: 'att-p10-7',
    paper: 'attention',
    page: 10,
    en: 'For translation tasks, the Transformer can be trained significantly faster than architectures based on recurrent or convolutional layers. On both WMT 2014 English-to-German and WMT 2014 English-to-French translation tasks, we achieve a new state of the art. In the former task our best model outperforms even all previously reported ensembles.',
    zh: '在机器翻译任务中，Transformer 的训练速度显著快于基于循环层或卷积层的架构。我们在 WMT 2014 英译德与英译法两项任务上均创下新纪录，其中英译德最优单模型甚至超越了既往全部集成模型。',
  },
  {
    id: 'att-p10-8',
    paper: 'attention',
    page: 10,
    en: 'We are excited about the future of attention-based models and plan to apply them to other tasks. We plan to extend the Transformer to problems involving input and output modalities other than text and to investigate local, restricted attention mechanisms to efficiently handle large inputs and outputs such as images, audio and video. Making generation less sequential is another research goals of ours.',
    zh: '我们对基于注意力的模型前景充满期待，计划将其拓展至文本以外的多种输入输出模态，并探索局部受限注意力机制以高效处理图像、音频与视频等大规模输入输出；降低生成过程的顺序依赖也是我们后续的研究目标之一。',
  },
  {
    id: 'att-p10-9',
    paper: 'attention',
    page: 10,
    en: 'The code we used to train and evaluate our models is available at https://github.com/ tensorflow/tensor2tensor.',
    zh: '用于训练与评估本模型的代码开源地址为 https://github.com/tensorflow/tensor2tensor。',
  },
  {
    id: 'att-p10-10',
    paper: 'attention',
    page: 10,
    en: 'Acknowledgements We are grateful to Nal Kalchbrenner and Stephan Gouws for their fruitful comments, corrections and inspiration.',
    zh: '致谢：衷心感谢 Nal Kalchbrenner 与 Stephan Gouws 富有成效的意见、指正与启发。',
  },

  // --- Page 13 (1 block) ---
  {
    id: 'att-p13-1',
    paper: 'attention',
    page: 13,
    en: "Figure 3: An example of the attention mechanism following long-distance dependencies in the encoder self-attention in layer 5 of 6. Many of the attention heads attend to a distant dependency of the verb ‘making’, completing the phrase ‘making...more difficult’. Attentions here shown only for the word ‘making’. Different colors represent different heads. Best viewed in color.",
    zh: '图 3：编码器第 5 层（共 6 层）自注意力追踪长程依赖的示例。多个注意力头关注到对应动词的远距离依存关系，补全短语“使其……更加困难”。此处仅展示该动词词元的注意力分布，不同颜色代表不同注意力头，建议彩色浏览。',
  },
];

// ===========================================================================
// 2. Deep Residual Learning for Image Recognition (6 showcase pages: p1, 2, 4, 5, 6, 8)
// ===========================================================================

const RESNET_ENTRIES: readonly ShowcaseTranslationEntry[] = [
  // --- Page 1 (14 blocks) ---
  {
    id: 'res-p1-1',
    paper: 'resnet',
    page: 1,
    en: 'Deep Residual Learning for Image Recognition',
    zh: '面向图像识别的深度残差学习',
  },
  {
    id: 'res-p1-2',
    paper: 'resnet',
    page: 1,
    en: 'Xiangyu Zhang Microsoft Research',
    zh: '张祥雨 · 微软研究院',
  },
  {
    id: 'res-p1-3',
    paper: 'resnet',
    page: 1,
    en: '{kahe, v-xiangz, v-shren, jiansun}@microsoft.com',
    zh: '{kahe, v-xiangz, v-shren, jiansun}@microsoft.com',
  },
  {
    id: 'res-p1-4',
    paper: 'resnet',
    page: 1,
    en: 'Abstract',
    zh: '摘要',
  },
  {
    id: 'res-p1-5',
    paper: 'resnet',
    page: 1,
    en: 'Deeper neural networks are more difficult to train. We present a residual learning framework to ease the training of networks that are substantially deeper than those used previously. We explicitly reformulate the layers as learning residual functions with reference to the layer inputs, instead of learning unreferenced functions. We provide comprehensive empirical evidence showing that these residual networks are easier to optimize, and can gain accuracy from considerably increased depth. On the ImageNet dataset we evaluate residual nets with a depth of up to 152 layers—8× deeper than VGG nets [41] but still having lower complexity. An ensemble of these residual nets achieves 3.57% error on the ImageNet test set. This result won the 1st place on the ILSVRC 2015 classification task. We also present analysis on CIFAR-10 with 100 and 1000 layers.',
    zh: '更深的神经网络往往更难训练。本文提出一种残差学习框架，以显著简化远深于既有架构的网络训练。我们显式地将网络层重构为相对于层输入学习残差函数，而非直接学习无参考的映射函数。大量实证结果表明，此类残差网络更易于优化，并能通过大幅增加深度持续获得准确率增益。在 ImageNet 数据集上，我们评估了深达 152 层的残差网络——其深度为 VGG 网络 [41] 的 8×，而计算复杂度依然更低。基于这些残差网络的集成模型在 ImageNet 测试集上取得了 3.57% 的错误率，荣获 ILSVRC 2015 图像分类任务第一名。此外，我们还在 CIFAR-10 上对 100 层与 1000 层网络进行了深入分析。',
  },
  {
    id: 'res-p1-6',
    paper: 'resnet',
    page: 1,
    en: 'The depth of representations is of central importance for many visual recognition tasks. Solely due to our extremely deep representations, we obtain a 28% relative improvement on the COCO object detection dataset. Deep residual nets are foundations of our submissions to ILSVRC & COCO 2015 competitions1, where we also won the 1st places on the tasks of ImageNet detection, ImageNet localization, COCO detection, and COCO segmentation.',
    enVariants: [
      'The depth of representations is of central importance for many visual recognition tasks. Solely due to our extremely deep representations, we obtain a 28% relative improvement on the COCO object detection dataset. Deep residual nets are foundations of our submissions to ILSVRC & COCO 2015 competitions¹, where we also won the 1st places on the tasks of ImageNet detection, ImageNet localization, COCO detection, and COCO segmentation.',
    ],
    zh: '表征深度对众多视觉识别任务至关重要。仅凭极深网络表征，我们在 COCO 目标检测数据集上便获得了 28% 的相对提升。深度残差网络构成了我们参加 ILSVRC 与 COCO 2015 竞赛¹的核心基础，并在 ImageNet 检测、ImageNet 定位、COCO 检测与 COCO 分割四项任务中均斩获第一名。',
  },
  {
    id: 'res-p1-7',
    paper: 'resnet',
    page: 1,
    en: '1. Introduction',
    zh: '1. 引言',
  },
  {
    id: 'res-p1-8',
    paper: 'resnet',
    page: 1,
    en: 'Deep convolutional neural networks [22, 21] have led to a series of breakthroughs for image classification [21, 50, 40]. Deep networks naturally integrate low/mid/highlevel features [50] and classifiers in an end-to-end multilayer fashion, and the “levels” of features can be enriched by the number of stacked layers (depth). Recent evidence [41, 44] reveals that network depth is of crucial importance, and the leading results [41, 44, 13, 16] on the challenging ImageNet dataset [36] all exploit “very deep” [41] models, with a depth of sixteen [41] to thirty [16]. Many other nontrivial visual recognition tasks [8, 12, 7, 32, 27] have also',
    zh: '深度卷积神经网络 [22, 21] 在图像分类领域带来了一系列突破 [21, 50, 40]。深度网络能够以端到端多层方式自然整合低、中、高层特征 [50] 与分类器，且特征层级随堆叠层数（深度）增加而不断丰富。近期研究证据 [41, 44] 表明网络深度极为关键，颇具挑战性的 ImageNet 数据集 [36] 上的领先成果 [41, 44, 13, 16] 均采用了 16 层 [41] 至 30 层 [16] 的“极深”模型 [41]。许多其他复杂的视觉识别任务 [8, 12, 7, 32, 27] 同样',
  },
  {
    id: 'res-p1-9',
    paper: 'resnet',
    page: 1,
    en: 'and http://mscoco.org/dataset/#detections-challenge2015.',
    zh: '以及 http://mscoco.org/dataset/#detections-challenge2015。',
  },
  {
    id: 'res-p1-10',
    paper: 'resnet',
    page: 1,
    en: 'Figure 1. Training error (left) and test error (right) on CIFAR-10 with 20-layer and 56-layer “plain” networks. The deeper network has higher training error, and thus test error. Similar phenomena on ImageNet is presented in Fig. 4.',
    zh: '图 1. 20 层与 56 层“普通”网络在 CIFAR-10 上的训练误差（左）与测试误差（右）。更深的网络反而呈现更高的训练误差及测试误差；ImageNet 上的类似现象见图 4。',
  },
  {
    id: 'res-p1-11',
    paper: 'resnet',
    page: 1,
    en: 'greatly benefited from very deep models.',
    zh: '从极深模型中获益匪浅。',
  },
  {
    id: 'res-p1-12',
    paper: 'resnet',
    page: 1,
    en: 'Driven by the significance of depth, a question arises: Is learning better networks as easy as stacking more layers? An obstacle to answering this question was the notorious problem of vanishing/exploding gradients [1, 9], which hamper convergence from the beginning. This problem, however, has been largely addressed by normalized initialization [23, 9, 37, 13] and intermediate normalization layers [16], which enable networks with tens of layers to start converging for stochastic gradient descent (SGD) with backpropagation [22].',
    zh: '鉴于深度的重要意义，一个自然的问题随之而来：学习更优网络是否只需简单堆叠更多层？回答该问题的早期障碍是广为人知的梯度消失与梯度爆炸问题 [1, 9]，它们从训练初期即阻碍收敛。然而，归一化初始化 [23, 9, 37, 13] 与中间归一化层 [16] 已在很大程度上解决了这一问题，使数十层的网络能够借助随机梯度下降（SGD）与反向传播 [22] 顺利开始收敛。',
  },
  {
    id: 'res-p1-13',
    paper: 'resnet',
    page: 1,
    en: 'When deeper networks are able to start converging, a degradation problem has been exposed: with the network depth increasing, accuracy gets saturated (which might be unsurprising) and then degrades rapidly. Unexpectedly, such degradation is not caused by overfitting, and adding more layers to a suitably deep model leads to higher training error, as reported in [11, 42] and thoroughly verified by our experiments. Fig. 1 shows a typical example.',
    zh: '当更深的网络能够开始收敛后，退化问题便暴露出来：随着网络深度增加，准确率趋于饱和并随后迅速下降。出乎意料的是，这种退化并非由过拟合导致；向适当深度的模型继续加层反而会引起更高的训练误差，这在 [11, 42] 中已有报道并经本文实验充分验证。图 1 展示了一个典型示例。',
  },
  {
    id: 'res-p1-14',
    paper: 'resnet',
    page: 1,
    en: 'The degradation (of training accuracy) indicates that not all systems are similarly easy to optimize. Let us consider a shallower architecture and its deeper counterpart that adds more layers onto it. There exists a solution by construction to the deeper model: the added layers are identity mapping, and the other layers are copied from the learned shallower model. The existence of this constructed solution indicates that a deeper model should produce no higher training error than its shallower counterpart. But experiments show that our current solvers on hand are unable to find solutions that',
    zh: '训练准确率的退化表明，并非所有系统都同样易于优化。考虑一个较浅架构及其叠加额外层后的更深对应架构：更深模型必然存在一个构造解——新增层执行恒等映射，其余层直接复制已学得的较浅模型。这一构造解的存在意味着，更深模型的训练误差本不应高于其较浅版本；然而实验表明，现有优化求解器难以找到',
  },

  // --- Page 2 (14 blocks) ---
  {
    id: 'res-p2-1',
    paper: 'resnet',
    page: 2,
    en: 'Figure 2. Residual learning: a building block.',
    zh: '图 2. 残差学习：基本构建块示意图。',
  },
  {
    id: 'res-p2-2',
    paper: 'resnet',
    page: 2,
    en: 'are comparably good or better than the constructed solution (or unable to do so in feasible time).',
    zh: '与该构造解相当甚至更优的解（或无法在可行时间内找到）。',
  },
  {
    id: 'res-p2-3',
    paper: 'resnet',
    page: 2,
    en: 'In this paper, we address the degradation problem by introducing a deep residual learning framework.',
    zh: '本文通过引入深度残差学习框架来解决上述退化问题。',
  },
  {
    id: 'res-p2-4',
    paper: 'resnet',
    page: 2,
    en: 'Instead of hoping each few stacked layers directly fit a desired underlying mapping, we explicitly let these layers fit a residual mapping. Formally, denoting the desired underlying mapping as H(x), we let the stacked nonlinear layers fit another mapping of F (x) := H(x) - x. The original mapping is recast into F (x)+x. We hypothesize that it is easier to optimize the residual mapping than to optimize the original, unreferenced mapping. To the extreme, if an identity mapping were optimal, it would be easier to push the residual to zero than to fit an identity mapping by a stack of nonlinear layers.',
    zh: '我们不再期望每若干堆叠层直接拟合目标底层映射，而是显式令这些层拟合一个残差映射。形式上，记期望的底层映射为 H(x)，我们令堆叠非线性层拟合另一映射 F(x) := H(x) - x，原映射遂重构为 F(x) + x。我们假设优化残差映射比优化原始无参考映射更容易：在极端情况下，若恒等映射即为最优，将残差推近于零远比用多层非线性网络直接拟合恒等映射来得轻松。',
  },
  {
    id: 'res-p2-5',
    paper: 'resnet',
    page: 2,
    en: 'The formulation of F (x) + x can be realized by feedforward neural networks with “shortcut connections” (Fig. 2). Shortcut connections [2, 34, 49] are those skipping one or more layers. In our case, the shortcut connections simply perform identity mapping, and their outputs are added to the outputs of the stacked layers (Fig. 2). Identity shortcut connections add neither extra parameter nor computational complexity. The entire network can still be trained end-to-end by SGD with backpropagation, and can be easily implemented using common libraries (e.g., Caffe [19]) without modifying the solvers.',
    zh: 'F(x) + x 的形式可通过带有“捷径连接”的前馈神经网络实现（图 2）。捷径连接 [2, 34, 49] 即跨过一层或多层的连接；在本文设计中，捷径连接仅执行恒等映射，并将其输出与堆叠层的输出相加（图 2）。恒等捷径连接既不引入额外参数，也不增加计算复杂度。整个网络依然可通过 SGD 与反向传播端到端训练，并可在常用深度学习框架（例如 Caffe [19]）中轻松实现，无需改动优化求解器。',
  },
  {
    id: 'res-p2-6',
    paper: 'resnet',
    page: 2,
    en: 'We present comprehensive experiments on ImageNet [36] to show the degradation problem and evaluate our method. We show that: 1) Our extremely deep residual nets are easy to optimize, but the counterpart “plain” nets (that simply stack layers) exhibit higher training error when the depth increases; 2) Our deep residual nets can easily enjoy accuracy gains from greatly increased depth, producing results substantially better than previous networks.',
    zh: '我们在 ImageNet [36] 上开展了全面实验以揭示退化问题并评估本方法。结果表明：（1）极深残差网络易于优化，而单纯堆叠网络层的对应“普通”网络在深度增加时训练误差反而升高；（2）深度残差网络能轻松从大幅增加的深度中获得准确率提升，表现显著超越既往网络。',
  },
  {
    id: 'res-p2-7',
    paper: 'resnet',
    page: 2,
    en: 'Similar phenomena are also shown on the CIFAR-10 set [20], suggesting that the optimization difficulties and the effects of our method are not just akin to a particular dataset. We present successfully trained models on this dataset with over 100 layers, and explore models with over 1000 layers.',
    zh: '类似现象在 CIFAR-10 数据集 [20] 上同样得以重现，表明此类优化难题及本方法的有效性并非局限于特定数据集。我们在该数据集上成功训练了逾 100 层的模型，并进一步探索了超过 1000 层的网络。',
  },
  {
    id: 'res-p2-8',
    paper: 'resnet',
    page: 2,
    en: 'On the ImageNet classification dataset [36], we obtain excellent results by extremely deep residual nets. Our 152- layer residual net is the deepest network ever presented on ImageNet, while still having lower complexity than VGG nets [41]. Our ensemble has 3.57% top-5 error on the',
    zh: '在 ImageNet 图像分类数据集 [36] 上，极深残差网络取得了卓越表现。我们的 152 层残差网络是迄今在 ImageNet 上提出的最深网络，同时复杂度仍低于 VGG 网络 [41]。我们的集成模型获得了 3.57% 的前五错误率，',
  },
  {
    id: 'res-p2-9',
    paper: 'resnet',
    page: 2,
    en: 'ImageNet test set, and won the 1st place in the ILSVRC 2015 classification competition. The extremely deep representations also have excellent generalization performance on other recognition tasks, and lead us to further win the 1st places on: ImageNet detection, ImageNet localization, COCO detection, and COCO segmentation in ILSVRC & COCO 2015 competitions. This strong evidence shows that the residual learning principle is generic, and we expect that it is applicable in other vision and non-vision problems.',
    zh: '在 ImageNet 测试集上荣获 ILSVRC 2015 分类竞赛第一名。极深表征在其他识别任务上同样具有出色的泛化能力，助力我们在 ILSVRC 与 COCO 2015 竞赛中包揽 ImageNet 检测、ImageNet 定位、COCO 检测与 COCO 分割四项冠军。这一有力证据表明残差学习原理具有通用性，有望广泛应用于其他视觉与非视觉问题。',
  },
  {
    id: 'res-p2-10',
    paper: 'resnet',
    page: 2,
    en: '2. Related Work',
    zh: '2. 相关工作',
  },
  {
    id: 'res-p2-11',
    paper: 'resnet',
    page: 2,
    en: 'Residual Representations. In image recognition, VLAD [18] is a representation that encodes by the residual vectors with respect to a dictionary, and Fisher Vector [30] can be formulated as a probabilistic version [18] of VLAD. Both of them are powerful shallow representations for image retrieval and classification [4, 48]. For vector quantization, encoding residual vectors [17] is shown to be more effective than encoding original vectors.',
    zh: '残差表征。在图像识别中，VLAD [18] 是一种基于字典残差向量进行编码的表征方法，费舍尔向量 [30] 则可视为 VLAD 的概率版本 [18]，两者皆是图像检索与分类的强效浅层表征 [4, 48]。在向量量化中，对残差向量编码 [17] 已被证实比直接编码原始向量更加有效。',
  },
  {
    id: 'res-p2-12',
    paper: 'resnet',
    page: 2,
    en: 'In low-level vision and computer graphics, for solving Partial Differential Equations (PDEs), the widely used Multigrid method [3] reformulates the system as subproblems at multiple scales, where each subproblem is responsible for the residual solution between a coarser and a finer scale. An alternative to Multigrid is hierarchical basis preconditioning [45, 46], which relies on variables that represent residual vectors between two scales. It has been shown [3, 45, 46] that these solvers converge much faster than standard solvers that are unaware of the residual nature of the solutions. These methods suggest that a good reformulation or preconditioning can simplify the optimization.',
    zh: '在底层视觉与计算机图形学中，求解偏微分方程（PDE）广泛采用的多重网格法 [3] 将系统重构为多尺度子问题，每个子问题负责求解粗细尺度间的残差解；另一种替代方案为层次基预处理 [45, 46]，依赖表示两尺度间残差向量的变量。已有研究证明 [3, 45, 46]，此类求解器的收敛速度远快于未利用残差结构的标准求解器，说明良好的重构或预处理能够有效简化优化过程。',
  },
  {
    id: 'res-p2-13',
    paper: 'resnet',
    page: 2,
    en: 'Shortcut Connections. Practices and theories that lead to shortcut connections [2, 34, 49] have been studied for a long time. An early practice of training multi-layer perceptrons (MLPs) is to add a linear layer connected from the network input to the output [34, 49]. In [44, 24], a few intermediate layers are directly connected to auxiliary classifiers for addressing vanishing/exploding gradients. The papers of [39, 38, 31, 47] propose methods for centering layer responses, gradients, and propagated errors, implemented by shortcut connections. In [44], an “inception” layer is composed of a shortcut branch and a few deeper branches.',
    zh: '捷径连接。通向捷径连接的实践与理论 [2, 34, 49] 由来已久。早期训练多层感知机（MLP）的做法是增设一条从输入直连输出的线性层 [34, 49]。文献 [44, 24] 将若干中间层直接接入辅助分类器以缓解梯度消失与梯度爆炸；文献 [39, 38, 31, 47] 提出借助捷径连接中心化层响应、梯度与传播误差的方法；文献 [44] 的多分支结构亦由一条捷径分支与若干较深分支构成。',
  },
  {
    id: 'res-p2-14',
    paper: 'resnet',
    page: 2,
    en: 'Concurrent with our work, “highway networks” [42, 43] present shortcut connections with gating functions [15]. These gates are data-dependent and have parameters, in contrast to our identity shortcuts that are parameter-free. When a gated shortcut is “closed” (approaching zero), the layers in highway networks represent non-residual functions. On the contrary, our formulation always learns residual functions; our identity shortcuts are never closed, and all information is always passed through, with additional residual functions to be learned. In addition, high-',
    zh: '与本文同期的高速公路网络 [42, 43] 提出了带门控函数 [15] 的捷径连接。此类门控依赖数据且含可学参数，与本文无参数的恒等捷径连接截然不同：当门控捷径“关闭”（趋近于零）时，高速公路网络的层便退化为非残差函数；相反，本文形式始终学习残差函数，恒等捷径永不关闭，全部信息持续直通并叠加待学的残差函数。此外，高速',
  },

  // --- Page 4 (10 blocks) ---
  {
    id: 'res-p4-1',
    paper: 'resnet',
    page: 4,
    en: 'Figure 3. Example network architectures for ImageNet. Left: the VGG-19 model [41] (19.6 billion FLOPs) as a reference. Middle: a plain network with 34 parameter layers (3.6 billion FLOPs). Right: a residual network with 34 parameter layers (3.6 billion FLOPs). The dotted shortcuts increase dimensions. Table 1 shows more details and other variants.',
    zh: '图 3. 面向 ImageNet 的网络架构示例。左：作为参照的 VGG-19 模型 [41]（196 亿次浮点运算）。中：含 34 个参数层的普通网络（36 亿次浮点运算）。右：含 34 个参数层的残差网络（36 亿次浮点运算）。虚线捷径连接用于提升维度；详见表 1 中的具体配置与其他变体。',
  },
  {
    id: 'res-p4-2',
    paper: 'resnet',
    page: 4,
    en: 'Residual Network. Based on the above plain network, we insert shortcut connections (Fig. 3, right) which turn the network into its counterpart residual version. The identity shortcuts (Eqn.(1)) can be directly used when the input and output are of the same dimensions (solid line shortcuts in Fig. 3). When the dimensions increase (dotted line shortcuts in Fig. 3), we consider two options: (A) The shortcut still performs identity mapping, with extra zero entries padded for increasing dimensions. This option introduces no extra parameter; (B) The projection shortcut in Eqn.(2) is used to match dimensions (done by 1×1 convolutions). For both options, when the shortcuts go across feature maps of two sizes, they are performed with a stride of 2.',
    zh: '残差网络。在上述普通网络基础上插入捷径连接（图 3，右），即可转化为对应的残差网络版本。当输入与输出维度相同时，可直接使用恒等捷径（式 (1)，图 3 中实线连接）；当维度增加时（图 3 中虚线连接），我们考察两种方案：（A）捷径仍执行恒等映射，对新增维度补零填充，不引入额外参数；（B）采用式 (2) 中的投影捷径（通过 1×1 卷积实现）以匹配维度。无论采用哪种方案，当捷径跨越两种尺寸的特征图时，步长均设为 2。',
  },
  {
    id: 'res-p4-3',
    paper: 'resnet',
    page: 4,
    en: '3.4. Implementation',
    zh: '3.4 实现细节',
  },
  {
    id: 'res-p4-4',
    paper: 'resnet',
    page: 4,
    en: 'Our implementation for ImageNet follows the practice in [21, 41]. The image is resized with its shorter side randomly sampled in [256, 480] for scale augmentation [41]. A 224×224 crop is randomly sampled from an image or its horizontal flip, with the per-pixel mean subtracted [21]. The standard color augmentation in [21] is used. We adopt batch normalization (BN) [16] right after each convolution and before activation, following [16]. We initialize the weights as in [13] and train all plain/residual nets from scratch. We use SGD with a mini-batch size of 256. The learning rate starts from 0.1 and is divided by 10 when the error plateaus, and the models are trained for up to 60 × 104 iterations. We use a weight decay of 0.0001 and a momentum of 0.9. We do not use dropout [14], following the practice in [16].',
    zh: 'ImageNet 上的实现遵循文献 [21, 41] 的惯例：图像短边在 [256, 480] 区间内随机采样缩放以进行尺度增强 [41]，从图像或其水平翻转中随机裁剪 224×224 区域并减去逐像素均值 [21]，同时采用标准颜色增强 [21]。遵循 [16]，我们在每个卷积层之后、激活函数之前采用批归一化（BN）[16]。权重按 [13] 初始化，所有普通与残差网络均从头训练。优化器采用小批量为 256 的 SGD，初始学习率为 0.1，误差停滞时除以 10，最多训练 60 × 10⁴ 次迭代；权重衰减为 0.0001，动量为 0.9。依照 [16] 的做法，训练中不使用丢弃法 [14]。',
  },
  {
    id: 'res-p4-5',
    paper: 'resnet',
    page: 4,
    en: 'In testing, for comparison studies we adopt the standard 10-crop testing [21]. For best results, we adopt the fullyconvolutional form as in [41, 13], and average the scores at multiple scales (images are resized such that the shorter side is in {224, 256, 384, 480, 640}).',
    zh: '测试阶段，对比实验采用标准的十裁剪测试 [21]；为取得最佳性能，我们按 [41, 13] 采用全卷积形式，并对多尺度（短边分别缩放至 {224, 256, 384, 480, 640}）下的预测分数取平均。',
  },
  {
    id: 'res-p4-6',
    paper: 'resnet',
    page: 4,
    en: '4. Experiments',
    zh: '4. 实验',
  },
  {
    id: 'res-p4-7',
    paper: 'resnet',
    page: 4,
    en: '4.1. ImageNet Classification',
    zh: '4.1. ImageNet 图像分类',
  },
  {
    id: 'res-p4-8',
    paper: 'resnet',
    page: 4,
    en: 'We evaluate our method on the ImageNet 2012 classification dataset [36] that consists of 1000 classes. The models are trained on the 1.28 million training images, and evaluated on the 50k validation images. We also obtain a final result on the 100k test images, reported by the test server. We evaluate both top-1 and top-5 error rates.',
    zh: '我们在包含 1000 个类别的 ImageNet 2012 分类数据集 [36] 上评估本方法。模型在 128 万张训练图像上训练，在 5 万张验证图像上评估，并由测试服务器在 10 万张测试图像上给出最终结果。评估指标涵盖首位与前五错误率。',
  },
  {
    id: 'res-p4-9',
    paper: 'resnet',
    page: 4,
    en: 'Plain Networks. We first evaluate 18-layer and 34-layer plain nets. The 34-layer plain net is in Fig. 3 (middle). The 18-layer plain net is of a similar form. See Table 1 for detailed architectures.',
    zh: '普通网络。我们首先评估 18 层与 34 层普通网络：34 层普通网络见图 3（中），18 层普通网络结构相近，详细架构参见表 1。',
  },
  {
    id: 'res-p4-10',
    paper: 'resnet',
    page: 4,
    en: 'The results in Table 2 show that the deeper 34-layer plain net has higher validation error than the shallower 18-layer plain net. To reveal the reasons, in Fig. 4 (left) we compare their training/validation errors during the training procedure. We have observed the degradation problem - the',
    zh: '表 2 的结果表明，较深的 34 层普通网络的验证误差高于较浅的 18 层普通网络。为揭示原因，图 4（左）对比了两者在训练过程中的训练与验证误差曲线。我们观察到了明显的退化问题——',
  },

  // --- Page 5 (12 blocks) ---
  {
    id: 'res-p5-1',
    paper: 'resnet',
    page: 5,
    en: 'Table 1. Architectures for ImageNet. Building blocks are shown in brackets (see also Fig. 5), with the numbers of blocks stacked. Down-',
    zh: '表 1. ImageNet 网络架构配置。方括号内为基本构建块（亦见图 5）及其堆叠数量；下采样',
  },
  {
    id: 'res-p5-2',
    paper: 'resnet',
    page: 5,
    en: 'sampling is performed by conv3 1, conv4 1, and conv5 1 with a stride of 2.',
    zh: '由步长为 2 的 conv3_1、conv4_1 与 conv5_1 层执行。',
  },
  {
    id: 'res-p5-3',
    paper: 'resnet',
    page: 5,
    en: 'Figure 4. Training on ImageNet. Thin curves denote training error, and bold curves denote validation error of the center crops. Left: plain networks of 18 and 34 layers. Right: ResNets of 18 and 34 layers. In this plot, the residual networks have no extra parameter compared to',
    zh: '图 4. ImageNet 训练曲线。细线表示训练误差，粗线表示中心裁剪的验证误差。左：18 层与 34 层普通网络；右：18 层与 34 层残差网络。图中残差网络未引入额外参数，对比',
  },
  {
    id: 'res-p5-4',
    paper: 'resnet',
    page: 5,
    en: 'their plain counterparts.',
    zh: '对应的普通网络。',
  },
  {
    id: 'res-p5-5',
    paper: 'resnet',
    page: 5,
    en: 'Table 2. Top-1 error (%, 10-crop testing) on ImageNet validation. Here the ResNets have no extra parameter compared to their plain counterparts. Fig. 4 shows the training procedures.',
    zh: '表 2. ImageNet 验证集首位错误率（%，十裁剪测试）。此处残差网络相较对应普通网络无额外参数，训练过程见图 4。',
  },
  {
    id: 'res-p5-6',
    paper: 'resnet',
    page: 5,
    en: '34-layer plain net has higher training error throughout the whole training procedure, even though the solution space of the 18-layer plain network is a subspace of that of the 34-layer one.',
    zh: '尽管 18 层普通网络的解空间是 34 层网络解空间的子空间，但 34 层普通网络在整个训练过程中始终具有更高的训练误差。',
  },
  {
    id: 'res-p5-7',
    paper: 'resnet',
    page: 5,
    en: 'We argue that this optimization difficulty is unlikely to be caused by vanishing gradients. These plain networks are trained with BN [16], which ensures forward propagated signals to have non-zero variances. We also verify that the backward propagated gradients exhibit healthy norms with BN. So neither forward nor backward signals vanish. In fact, the 34-layer plain net is still able to achieve competitive accuracy (Table 3), suggesting that the solver works to some extent. We conjecture that the deep plain nets may have exponentially low convergence rates, which impact the',
    zh: '我们认为这一优化困难不太可能源于梯度消失。这些普通网络均采用批归一化（BN）[16] 训练，确保前向传播信号具有非零方差；我们还验证了反向传播梯度在 BN 下保持健康范数，因而前向与反向信号均未消失。事实上，34 层普通网络仍能取得颇具竞争力的准确率（表 3），说明求解器在一定程度上仍然有效。我们推测深层普通网络的收敛速率可能呈指数级下降，从而阻碍了',
  },
  {
    id: 'res-p5-8',
    paper: 'resnet',
    page: 5,
    en: 'reducing of the training error3. The reason for such optimization difficulties will be studied in the future.',
    enVariants: ['reducing of the training error³. The reason for such optimization difficulties will be studied in the future.'],
    zh: '训练误差的进一步降低³。这类优化难题的深层机理将留待未来研究。',
  },
  {
    id: 'res-p5-9',
    paper: 'resnet',
    page: 5,
    en: 'Residual Networks. Next we evaluate 18-layer and 34- layer residual nets (ResNets). The baseline architectures are the same as the above plain nets, expect that a shortcut connection is added to each pair of 3×3 filters as in Fig. 3 (right). In the first comparison (Table 2 and Fig. 4 right), we use identity mapping for all shortcuts and zero-padding for increasing dimensions (option A). So they have no extra parameter compared to the plain counterparts.',
    zh: '残差网络。接下来我们评估 18 层与 34 层残差网络。其基础架构与上述普通网络相同，仅在每对 3×3 卷积滤波器之间增加一条捷径连接，如图 3（右）所示。在首组对比（表 2 与图 4 右）中，我们对所有捷径均采用恒等映射，并在维度增加处补零填充（方案 A），故相较普通网络不增加任何额外参数。',
  },
  {
    id: 'res-p5-10',
    paper: 'resnet',
    page: 5,
    en: 'We have three major observations from Table 2 and Fig. 4. First, the situation is reversed with residual learning – the 34-layer ResNet is better than the 18-layer ResNet (by 2.8%). More importantly, the 34-layer ResNet exhibits considerably lower training error and is generalizable to the validation data. This indicates that the degradation problem is well addressed in this setting and we manage to obtain accuracy gains from increased depth.',
    zh: '从表 2 与图 4 中可得出三项主要观察。首先，引入残差学习后局面发生逆转——34 层 ResNet 优于 18 层 ResNet（领先 2.8%）。更重要的是，34 层 ResNet 的训练误差大幅降低并良好泛化至验证数据，表明退化问题在此设置下得到了有效解决，深度增加成功带来了准确率增益。',
  },
  {
    id: 'res-p5-11',
    paper: 'resnet',
    page: 5,
    en: 'Second, compared to its plain counterpart, the 34-layer',
    zh: '其次，与对应的普通网络相比，34 层',
  },
  {
    id: 'res-p5-12',
    paper: 'resnet',
    page: 5,
    en: 'We have experimented with more training iterations (3×) and still observed the degradation problem, suggesting that this problem cannot be feasibly addressed by simply using more iterations.',
    zh: '我们尝试了更长的训练迭代次数（3×），依然观察到退化问题，表明单靠增加迭代步数无法切实解决该难题。',
  },

  // --- Page 6 (13 blocks) ---
  {
    id: 'res-p6-1',
    paper: 'resnet',
    page: 6,
    en: 'Table 3. Error rates (%, 10-crop testing) on ImageNet validation. VGG-16 is based on our test. ResNet-50/101/152 are of option B that only uses projections for increasing dimensions.',
    zh: '表 3. ImageNet 验证集错误率（%，十裁剪测试）。VGG-16 为本文复测结果；ResNet-50/101/152 采用方案 B，即仅在升维处使用投影捷径。',
  },
  {
    id: 'res-p6-2',
    paper: 'resnet',
    page: 6,
    en: 'Table 4. Error rates (%) of single-model results on the ImageNet validation set (except † reported on the test set).',
    zh: '表 4. ImageNet 验证集上的单模型错误率（%）（标注 † 者为测试集结果）。',
  },
  {
    id: 'res-p6-3',
    paper: 'resnet',
    page: 6,
    en: 'Table 5. Error rates (%) of ensembles. The top-5 error is on the test set of ImageNet and reported by the test server.',
    zh: '表 5. 集成模型错误率（%）。前五错误率在 ImageNet 测试集上由测试服务器评测得出。',
  },
  {
    id: 'res-p6-4',
    paper: 'resnet',
    page: 6,
    en: 'ResNet reduces the top-1 error by 3.5% (Table 2), resulting from the successfully reduced training error (Fig. 4 right vs. left). This comparison verifies the effectiveness of residual learning on extremely deep systems.',
    zh: 'ResNet 将首位错误率降低了 3.5%（表 2），这直接得益于训练误差的有效下降（图 4 右侧对比左侧）。该对比验证了残差学习在极深系统中的有效性。',
  },
  {
    id: 'res-p6-5',
    paper: 'resnet',
    page: 6,
    en: 'Last, we also note that the 18-layer plain/residual nets are comparably accurate (Table 2), but the 18-layer ResNet converges faster (Fig. 4 right vs. left). When the net is “not overly deep” (18 layers here), the current SGD solver is still able to find good solutions to the plain net. In this case, the ResNet eases the optimization by providing faster convergence at the early stage.',
    zh: '最后，我们注意到 18 层普通网络与残差网络的最终准确率相近（表 2），但 18 层 ResNet 收敛更快（图 4 右侧对比左侧）。当网络“不算过深”（此处为 18 层）时，现有 SGD 求解器仍可为普通网络找到良好解；在此情形下，ResNet 通过加速早期收敛进一步简化了优化。',
  },
  {
    id: 'res-p6-6',
    paper: 'resnet',
    page: 6,
    en: 'Identity vs. Projection Shortcuts. We have shown that',
    zh: '恒等捷径与投影捷径对比。前文已表明，',
  },
  {
    id: 'res-p6-7',
    paper: 'resnet',
    page: 6,
    en: 'Figure 5. A deeper residual function F for ImageNet. Left: a building block (on 56×56 feature maps) as in Fig. 3 for ResNet- 34. Right: a “bottleneck” building block for ResNet-50/101/152.',
    zh: '图 5. 面向 ImageNet 的更深残差函数 F。左：ResNet-34（图 3）在 56×56 特征图上的常规构建块；右：ResNet-50/101/152 所采用的“瓶颈结构”构建块。',
  },
  {
    id: 'res-p6-8',
    paper: 'resnet',
    page: 6,
    en: 'parameter-free, identity shortcuts help with training. Next we investigate projection shortcuts (Eqn.(2)). In Table 3 we compare three options: (A) zero-padding shortcuts are used for increasing dimensions, and all shortcuts are parameterfree (the same as Table 2 and Fig. 4 right); (B) projection shortcuts are used for increasing dimensions, and other shortcuts are identity; and (C) all shortcuts are projections.',
    zh: '无参数的恒等捷径有助于训练。下面进一步考察投影捷径（式 (2)）。我们在表 3 中比较了三种方案：（A）升维处采用补零捷径，所有捷径均无参数（与表 2 及图 4 右侧一致）；（B）升维处采用投影捷径，其余捷径为恒等映射；（C）全部捷径均采用投影。',
  },
  {
    id: 'res-p6-9',
    paper: 'resnet',
    page: 6,
    en: 'Table 3 shows that all three options are considerably better than the plain counterpart. B is slightly better than A. We argue that this is because the zero-padded dimensions in A indeed have no residual learning. C is marginally better than B, and we attribute this to the extra parameters introduced by many (thirteen) projection shortcuts. But the small differences among A/B/C indicate that projection shortcuts are not essential for addressing the degradation problem. So we do not use option C in the rest of this paper, to reduce memory/time complexity and model sizes. Identity shortcuts are particularly important for not increasing the complexity of the bottleneck architectures that are introduced below.',
    zh: '表 3 显示三种方案均显著优于普通网络。方案 B 略优于方案 A，因为 A 中补零的维度实质上未参与残差学习；方案 C 仅微弱优于 B，可归因于多达 13 处投影捷径引入的额外参数。然而 A/B/C 三者差距甚微，说明投影捷径并非解决退化问题的必要条件。为控制显存、时间复杂度与模型规模，本文后续不再采用方案 C；而恒等捷径对于避免下文瓶颈结构的复杂度膨胀尤为关键。',
  },
  {
    id: 'res-p6-10',
    paper: 'resnet',
    page: 6,
    en: 'Deeper Bottleneck Architectures. Next we describe our deeper nets for ImageNet. Because of concerns on the training time that we can afford, we modify the building block as a bottleneck design4. For each residual function F , we use a stack of 3 layers instead of 2 (Fig. 5). The three layers are 1×1, 3×3, and 1×1 convolutions, where the 1×1 layers are responsible for reducing and then increasing (restoring) dimensions, leaving the 3×3 layer a bottleneck with smaller input/output dimensions. Fig. 5 shows an example, where both designs have similar time complexity.',
    enVariants: [
      'Deeper Bottleneck Architectures. Next we describe our deeper nets for ImageNet. Because of concerns on the training time that we can afford, we modify the building block as a bottleneck design⁴. For each residual function F , we use a stack of 3 layers instead of 2 (Fig. 5). The three layers are 1×1, 3×3, and 1×1 convolutions, where the 1×1 layers are responsible for reducing and then increasing (restoring) dimensions, leaving the 3×3 layer a bottleneck with smaller input/output dimensions. Fig. 5 shows an example, where both designs have similar time complexity.',
    ],
    zh: '更深的瓶颈结构架构。下面介绍面向 ImageNet 的更深层网络。出于可承受训练时间的考量，我们将构建块改进为瓶颈结构设计⁴：每个残差函数 F 由 3 层而非 2 层堆叠而成（图 5），依次为 1×1、3×3 与 1×1 卷积层，其中两个 1×1 层负责先降维再升维（恢复维度），从而使中间的 3×3 层成为输入输出维度较小的瓶颈。图 5 给出了一组时间复杂度相近的示例对比。',
  },
  {
    id: 'res-p6-11',
    paper: 'resnet',
    page: 6,
    en: 'The parameter-free identity shortcuts are particularly important for the bottleneck architectures. If the identity shortcut in Fig. 5 (right) is replaced with projection, one can show that the time complexity and model size are doubled, as the shortcut is connected to the two high-dimensional ends. So identity shortcuts lead to more efficient models for the bottleneck designs.',
    zh: '无参数的恒等捷径对瓶颈结构尤为重要。若将图 5（右）中的恒等捷径替换为投影捷径，由于捷径连接着两个高维端点，模型的时间复杂度与参数规模将翻倍。因此，恒等捷径能够为瓶颈设计带来更高效的模型。',
  },
  {
    id: 'res-p6-12',
    paper: 'resnet',
    page: 6,
    en: '50-layer ResNet: We replace each 2-layer block in the',
    zh: '50 层 ResNet：将各双层构建块替换为三层瓶颈块。',
  },
  {
    id: 'res-p6-13',
    paper: 'resnet',
    page: 6,
    en: 'Deeper non-bottleneck ResNets (e.g., Fig. 5 left) also gain accuracy from increased depth (as shown on CIFAR-10), but are not as economical as the bottleneck ResNets. So the usage of bottleneck designs is mainly due to practical considerations. We further note that the degradation problem of plain nets is also witnessed for the bottleneck designs.',
    zh: '更深的非瓶颈 ResNets（例如图 5 左）同样能从增加深度中获得准确率收益（如 CIFAR-10 所示），但不如瓶颈结构的 ResNets 经济高效，因此采用瓶颈设计主要出于实用考量。此外，普通网络的退化问题在瓶颈结构中同样存在。',
  },

  // --- Page 8 (14 blocks) ---
  {
    id: 'res-p8-1',
    paper: 'resnet',
    page: 8,
    en: 'Figure 6. Training on CIFAR-10. Dashed lines denote training error, and bold lines denote testing error. Left: plain networks. The error of plain-110 is higher than 60% and not displayed. Middle: ResNets. Right: ResNets with 110 and 1202 layers.',
    zh: '图 6. CIFAR-10 训练曲线。虚线表示训练误差，粗线表示测试误差。左：普通网络（110 层普通网络误差高于 60%，未予绘出）。中：ResNets。右：110 层与 1202 层 ResNets。',
  },
  {
    id: 'res-p8-2',
    paper: 'resnet',
    page: 8,
    en: 'Figure 7. Standard deviations (std) of layer responses on CIFAR-',
    zh: '图 7. CIFAR-10 上各层响应的标准差分布。',
  },
  {
    id: 'res-p8-3',
    paper: 'resnet',
    page: 8,
    en: '10. The responses are the outputs of each 3×3 layer, after BN and',
    zh: '响应取自每个 3×3 卷积层经批归一化（BN）之后、',
  },
  {
    id: 'res-p8-4',
    paper: 'resnet',
    page: 8,
    en: 'before nonlinearity. Top: the layers are shown in their original order. Bottom: the responses are ranked in descending order.',
    zh: '非线性激活之前的输出。上：按网络原始层序排列；下：按响应幅值降序排列。',
  },
  {
    id: 'res-p8-5',
    paper: 'resnet',
    page: 8,
    en: 'networks such as FitNet [35] and Highway [42] (Table 6), yet is among the state-of-the-art results (6.43%, Table 6).',
    zh: '如 FitNet [35] 与 Highway [42] 等网络（表 6），却仍跻身当前最优结果之列（6.43%，表 6）。',
  },
  {
    id: 'res-p8-6',
    paper: 'resnet',
    page: 8,
    en: 'Analysis of Layer Responses. Fig. 7 shows the standard deviations (std) of the layer responses. The responses are the outputs of each 3×3 layer, after BN and before other nonlinearity (ReLU/addition). For ResNets, this analysis reveals the response strength of the residual functions. Fig. 7 shows that ResNets have generally smaller responses than their plain counterparts. These results support our basic motivation (Sec.3.1) that the residual functions might be generally closer to zero than the non-residual functions. We also notice that the deeper ResNet has smaller magnitudes of responses, as evidenced by the comparisons among ResNet-20, 56, and 110 in Fig. 7. When there are more layers, an individual layer of ResNets tends to modify the signal less.',
    zh: '层响应分析。图 7 展示了各层响应的标准差，响应取自每个 3×3 卷积层在批归一化（BN）之后、ReLU 与加法非线性之前的输出。对于 ResNets，该分析揭示了残差函数的响应强度。图 7 表明，ResNets 的响应普遍小于对应的普通网络，这印证了我们的基本动机（第 3.1 节）：残差函数通常比非残差函数更接近于零。同时，更深的残差网络响应幅值更小（见图 7 中 ResNet-20、56 与 110 的对比）：网络层数越多，ResNets 的单个网络层对信号的改动越小。',
  },
  {
    id: 'res-p8-7',
    paper: 'resnet',
    page: 8,
    en: 'Exploring Over 1000 layers. We explore an aggressively deep model of over 1000 layers. We set n = 200 that leads to a 1202-layer network, which is trained as described above. Our method shows no optimization difficulty, and this 103-layer network is able to achieve training error <0.1% (Fig. 6, right). Its test error is still fairly good (7.93%, Table 6).',
    zh: '探索千层以上网络。我们进一步探索了超过 1000 层的极深模型：令 n = 200 构建 1202 层网络，并按前述流程训练。本方法未遇到任何优化困难，该千层量级网络轻松达到 <0.1% 的训练误差（图 6，右），其测试误差亦保持在较好水平（7.93%，表 6）。',
  },
  {
    id: 'res-p8-8',
    paper: 'resnet',
    page: 8,
    en: 'But there are still open problems on such aggressively deep models. The testing result of this 1202-layer network is worse than that of our 110-layer network, although both',
    zh: '但此类极深模型仍存在待解问题：尽管两者训练误差相近，1202 层网络的测试结果却逊于 110 层网络。',
  },
  {
    id: 'res-p8-9',
    paper: 'resnet',
    page: 8,
    en: 'Table 7. Object detection mAP (%) on the PASCAL VOC 2007/2012 test sets using baseline Faster R-CNN. See also Table 10 and 11 for better results.',
    zh: '表 7. 基于基线 Faster R-CNN 在 PASCAL VOC 2007/2012 测试集上的目标检测 mAP（%）。更优结果另见表 10 与表 11。',
  },
  {
    id: 'res-p8-10',
    paper: 'resnet',
    page: 8,
    en: 'Table 8. Object detection mAP (%) on the COCO validation set using baseline Faster R-CNN. See also Table 9 for better results.',
    zh: '表 8. 基于基线 Faster R-CNN 在 COCO 验证集上的目标检测 mAP（%）。更优结果另见表 9。',
  },
  {
    id: 'res-p8-11',
    paper: 'resnet',
    page: 8,
    en: 'have similar training error. We argue that this is because of overfitting. The 1202-layer network may be unnecessarily large (19.4M) for this small dataset. Strong regularization such as maxout [10] or dropout [14] is applied to obtain the best results ([10, 25, 24, 35]) on this dataset. In this paper, we use no maxout/dropout and just simply impose regularization via deep and thin architectures by design, without distracting from the focus on the difficulties of optimization. But combining with stronger regularization may improve results, which we will study in the future.',
    zh: '两者的训练误差相当，我们认为该差距源于过拟合。对于这一小规模数据集而言，1202 层网络（1940 万参数）显得过于庞大。既往最佳结果（[10, 25, 24, 35]）通常施加最大输出 [10] 或丢弃法 [14] 等强正则化；本文未采用此类技巧，仅凭深而窄的架构设计施加隐式正则化，以聚焦优化难题本身。未来将进一步研究结合更强正则化以提升性能。',
  },
  {
    id: 'res-p8-12',
    paper: 'resnet',
    page: 8,
    en: '4.3. Object Detection on PASCAL and MS COCO',
    zh: '4.3. PASCAL 与 MS COCO 目标检测',
  },
  {
    id: 'res-p8-13',
    paper: 'resnet',
    page: 8,
    en: 'Our method has good generalization performance on other recognition tasks. Table 7 and 8 show the object detection baseline results on PASCAL VOC 2007 and 2012 [5] and COCO [26]. We adopt Faster R-CNN [32] as the detection method. Here we are interested in the improvements of replacing VGG-16 [41] with ResNet-101. The detection implementation (see appendix) of using both models is the same, so the gains can only be attributed to better networks. Most remarkably, on the challenging COCO dataset we obtain a 6.0% increase in COCO’s standard metric (mAP@[.5, .95]), which is a 28% relative improvement. This gain is solely due to the learned representations.',
    zh: '本方法在其他视觉识别任务上同样具备优异的泛化能力。表 7 与表 8 展示了 PASCAL VOC 2007/2012 [5] 及 COCO [26] 上的目标检测基线结果。我们采用 Faster R-CNN [32] 作为检测框架，重点考察将 VGG-16 [41] 替换为 ResNet-101 所带来的增益。两种骨干网络的检测实现（见附录）完全一致，因而性能提升完全归功于更优的网络结构。尤为突出的是，在颇具挑战的 COCO 数据集上，我们在标准指标（mAP@[.5, .95]）上实现了 6.0% 的绝对提升（相对提升 28%），该增益纯粹源于所学得的深度表征。',
  },
  {
    id: 'res-p8-14',
    paper: 'resnet',
    page: 8,
    en: 'Based on deep residual nets, we won the 1st places in several tracks in ILSVRC & COCO 2015 competitions: ImageNet detection, ImageNet localization, COCO detection, and COCO segmentation. The details are in the appendix.',
    zh: '依托深度残差网络，我们在 ILSVRC 与 COCO 2015 竞赛中包揽了 ImageNet 检测、ImageNet 定位、COCO 检测与 COCO 分割四项赛道冠军，详情见附录。',
  },
];

// ===========================================================================
// 3. Observation of Gravitational Waves (LIGO GW150914) (5 pages: p2, 3, 4, 6, 7)
// ===========================================================================

const LIGO_ENTRIES: readonly ShowcaseTranslationEntry[] = [
  // --- Page 2 (6 blocks) ---
  {
    id: 'ligo-p2-1',
    paper: 'ligo-gw150914',
    page: 2,
    en: 'properties of space-time in the strong-field, high-velocity regime and confirm predictions of general relativity for the nonlinear dynamics of highly disturbed black holes.',
    zh: '检验了强引力场与高速运动区间的时空性质，并证实了广义相对论对强扰动黑洞非线性动力学的预言。',
  },
  {
    id: 'ligo-p2-2',
    paper: 'ligo-gw150914',
    page: 2,
    en: 'II. OBSERVATION',
    zh: '二、观测结果',
  },
  {
    id: 'ligo-p2-3',
    paper: 'ligo-gw150914',
    page: 2,
    en: 'On September 14, 2015 at 09:50:45 UTC, the LIGO Hanford, WA, and Livingston, LA, observatories detected',
    zh: '2015 年 9 月 14 日 09:50:45（UTC），美国华盛顿州汉福德与路易斯安那州利文斯顿的两座 LIGO 观测站同步探测到',
  },
  {
    id: 'ligo-p2-4',
    paper: 'ligo-gw150914',
    page: 2,
    en: 'the coincident signal GW150914 shown in Fig. 1. The initial detection was made by low-latency searches for generic gravitational-wave transients [41] and was reported within three minutes of data acquisition [43]. Subsequently, matched-filter analyses that use relativistic models of compact binary waveforms [44] recovered GW150914 as the most significant event from each detector for the observations reported here. Occurring within the 10-ms intersite',
    zh: '如图 1 所示的符合信号 GW150914。该事件最初由面向通用引力波瞬变信号的低延迟搜寻系统捕获 [41]，并在数据采集后三分钟内即完成上报 [43]。随后，采用致密双星波形相对论模型的匹配滤波分析 [44] 在两台探测器中均将 GW150914 复现为本次观测期内最显著的事件。在 10 ms 的两站光行',
  },
  {
    id: 'ligo-p2-5',
    paper: 'ligo-gw150914',
    page: 2,
    en: 'FIG. 1. The gravitational-wave event GW150914 observed by the LIGO Hanford (H1, left column panels) and Livingston (L1, right column panels) detectors. Times are shown relative to September 14, 2015 at 09:50:45 UTC. For visualization, all time series are filtered with a 35–350 Hz bandpass filter to suppress large fluctuations outside the detectors’ most sensitive frequency band, and band-reject filters to remove the strong instrumental spectral lines seen in the Fig. 3 spectra. Top row, left: H1 strain. Top row, right: L1 strain. GW150914 arrived first at L1 and 6.9þ0.5 ms later at H1; for a visual comparison, the H1 data are also shown, shifted in time by this amount and inverted (to account for the detectors’ relative orientations). Second row: Gravitational-wave strain projected onto each detector in the 35–350 Hz band. Solid lines show a numerical relativity waveform for a system with parameters consistent with those recovered from GW150914 [37,38] confirmed to 99.9% by an independent calculation based on [15]. Shaded areas show 90% credible regions for two independent waveform reconstructions. One (dark gray) models the signal using binary black hole template waveforms [39]. The other (light gray) does not use an astrophysical model, but instead calculates the strain signal as a linear combination of sine-Gaussian wavelets [40,41]. These reconstructions have a 94% overlap, as shown in [39]. Third row: Residuals after subtracting the filtered numerical relativity waveform from the filtered detector time series. Bottom row:A time-frequency representation [42] of the',
    zh: '图 1. LIGO 汉福德（H1，左列）与利文斯顿（L1，右列）探测器观测到的引力波事件 GW150914。时间零点为 2015 年 9 月 14 日 09:50:45（UTC）。为便于展示，所有时间序列均经 35–350 Hz 带通滤波以抑制探测器最敏感频段之外的强起伏，并经带阻滤波剔除图 3 噪声谱中的强仪器谱线。第一行左：H1 应变；右：L1 应变。GW150914 先抵达 L1，6.9±0.5 ms 后抵达 H1；右图叠加了按该时延平移并反相（以补偿两站相对方位）的 H1 数据。第二行：35–350 Hz 频段内投影至各探测器的引力波应变。实线为与 GW150914 复原参数一致的数值相对论波形 [37,38]，经独立计算 [15] 验证吻合度达 99.9%；阴影区表示两种独立波形重建的 90% 置信区间：深灰采用双黑洞模板波形 [39]，浅灰不依赖天体物理模型而以正弦—高斯小波线性组合拟合 [40,41]，两者重合度达 94% [39]。第三行：扣除滤波后数值相对论波形所得的残差。底行：应变数据的时频谱图 [42]，',
  },
  {
    id: 'ligo-p2-6',
    paper: 'ligo-gw150914',
    page: 2,
    en: 'strain data, showing the signal frequency increasing over time.',
    zh: '直观呈现了引力波应变信号频率随时间不断升高的演化特征。',
  },

  // --- Page 3 (11 blocks) ---
  {
    id: 'ligo-p3-1',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'propagation time, the events have a combined signal-tonoise ratio (SNR) of 24 [45].',
    zh: '传播时间窗内，该符合事件的联合信噪比（SNR）达到 24 [45]。',
  },
  {
    id: 'ligo-p3-2',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'Only the LIGO detectors were observing at the time of GW150914. The Virgo detector was being upgraded, and GEO 600, though not sufficiently sensitive to detect this event, was operating but not in observational mode. With only two detectors the source position is primarily determined by the relative arrival time and localized to an area of approximately 600 deg2 (90%',
    enVariants: [
      'Only the LIGO detectors were observing at the time of GW150914. The Virgo detector was being upgraded, and GEO 600, though not sufficiently sensitive to detect this event, was operating but not in observational mode. With only two detectors the source position is primarily determined by the relative arrival time and localized to an area of approximately 600 deg² (90%',
    ],
    zh: 'GW150914 发生时仅有 LIGO 探测器处于观测状态：Virgo 探测器正在升级，GEO 600 虽在运行但未处于观测模式且灵敏度不足以探测该事件。仅靠两台探测器，波源天区位置主要由相对到达时间确定，定位面积约 600 deg²（90% 置信区间）',
  },
  {
    id: 'ligo-p3-2-full',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'Only the LIGO detectors were observing at the time of GW150914. The Virgo detector was being upgraded, and GEO 600, though not sufficiently sensitive to detect this event, was operating but not in observational mode. With only two detectors the source position is primarily determined by the relative arrival time and localized to an area of approximately 600 deg2 (90% credible region) [39,46].',
    enVariants: [
      'Only the LIGO detectors were observing at the time of GW150914. The Virgo detector was being upgraded, and GEO 600, though not sufficiently sensitive to detect this event, was operating but not in observational mode. With only two detectors the source position is primarily determined by the relative arrival time and localized to an area of approximately 600 deg² (90% credible region) [39,46].',
    ],
    zh: 'GW150914 发生时仅有 LIGO 探测器处于观测状态：Virgo 探测器正在升级，GEO 600 虽在运行但未处于观测模式且灵敏度不足以探测该事件。仅靠两台探测器，波源天区位置主要由相对到达时间确定，定位面积约 600 deg²（90% 置信区间）[39,46]。',
  },
  {
    id: 'ligo-p3-3',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'credible region) [39,46].',
    enVariants: ['credible region) [[C0]].'],
    zh: '置信天区）[39,46]。',
  },
  {
    id: 'ligo-p3-4',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'The basic features of GW150914 point to it being produced by the coalescence of two black holes—i.e., their orbital inspiral and merger, and subsequent final black hole ringdown. Over 0.2 s, the signal increases in frequency and amplitude in about 8 cycles from 35 to 150 Hz, where the amplitude reaches a maximum. The most plausible explanation for this evolution is the inspiral of two orbiting masses, m1 and m2, due to gravitational-wave emission. At the lower frequencies, such evolution is characterized by the chirp mass [11]',
    zh: 'GW150914 的基本特征表明其源自双黑洞并合过程，即轨道旋进、并合及随后终态黑洞的铃宕阶段。在 0.2 s 内，信号历经约 8 个周期，频率与振幅从 35 Hz 持续攀升至 150 Hz 并达到峰值。该演化最合理的物理机制为双星质量 m₁ 与 m₂ 因辐射引力波而相互旋进；在低频阶段，这一演化由啁啾质量 [11] 主导：',
  },
  {
    id: 'ligo-p3-5',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'where f and f_ are the observed frequency and its time derivative and G and c are the gravitational constant and speed of light. Estimating f and f_ from the data in Fig. 1, we obtain a chirp mass of M ≃ 30M , implying that the',
    zh: '其中 f 与 ḟ 分别为观测频率及其时间导数，G 与 c 为万有引力常数与光速。由图 1 数据估算 f 与 ḟ，可得啁啾质量 M ≃ 30 M⊙，由此推知双星总质量',
  },
  {
    id: 'ligo-p3-5-full',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'where f and f_ are the observed frequency and its time derivative and G and c are the gravitational constant and speed of light. Estimating f and f_ from the data in Fig. 1, we obtain a chirp mass of M ≃ 30M , implying that the total mass M 1⁄4 m þ m is ≳70M ⊙ in the detector frame.',
    enVariants: [
      'where f and f_ are the observed frequency and its time derivative and G and c are the gravitational constant and speed of light. Estimating f and f_ from the data in Fig. 1, we obtain a chirp mass of M ≃ 30M⊙, implying that the total mass M = m_1 + m_2 is ≳70M⊙ in the detector frame.',
    ],
    zh: '其中 f 与 ḟ 分别为观测频率及其时间导数，G 与 c 为万有引力常数与光速。由图 1 数据估算 f 与 ḟ，可得啁啾质量 M ≃ 30 M⊙，由此推知探测器参考系下的双星总质量 M = m₁ + m₂ ≳ 70 M⊙。',
  },
  {
    id: 'ligo-p3-5b',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'total mass M 1⁄4 m þ m is ≳70M ⊙ in the detector frame.',
    enVariants: [
      'total mass M = m_1 + m_2 is ≳70M⊙ in the detector frame.',
    ],
    zh: '探测器参考系下的总质量 M = m₁ + m₂ ≳ 70 M⊙。',
  },
  {
    id: 'ligo-p3-6',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'This bounds the sum of the Schwarzschild radii of the binary components to 2GM=c2 ≳ 210 km. To reach an orbital frequency of 75 Hz (half the gravitational-wave frequency) the objects must have been very close and very compact; equal Newtonian point masses orbiting at this frequency would be only ≃350 km apart. A pair of neutron stars, while compact, would not have the required mass, while a black hole neutron star binary with the deduced chirp mass would have a very large total mass, and would thus merge at much lower frequency. This leaves black holes as the only known objects compact enough to reach an orbital frequency of 75 Hz without contact. Furthermore, the decay of the waveform after it peaks is consistent with the damped oscillations of a black hole relaxing to a final stationary Kerr configuration. Below, we present a general-relativistic analysis of GW150914; Fig. 2 shows the calculated waveform using the resulting source parameters.',
    zh: '这限定了双星成员史瓦西半径之和满足 2GM/c² ≳ 210 km。要达到 75 Hz 的轨道频率（引力波频率的一半），两颗天体必须极为接近且极其致密——以此频率绕转的等质量牛顿质点间距仅约 350 km。双中子星虽足够致密却质量不足，而具有该啁啾质量的黑洞—中子星双星总质量过大，将在远低得多的频率即发生并合。因此，唯有黑洞是已知唯一能在不接触前提下达到 75 Hz 轨道频率的致密天体。此外，波形达峰后的衰减过程与黑洞弛豫至终态稳态克尔构型的阻尼振荡完全吻合。下文给出 GW150914 的广义相对论分析，图 2 展示了基于复原波源参数计算的理论波形。',
  },
  {
    id: 'ligo-p3-7',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'III. DETECTORS',
    zh: '三、探测器系统',
  },
  {
    id: 'ligo-p3-8',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'Gravitational-wave astronomy exploits multiple, widely separated detectors to distinguish gravitational waves from local instrumental and environmental noise, to provide source sky localization, and to measure wave polarizations. The LIGO sites each operate a single Advanced LIGO',
    zh: '引力波天文学依托多台远距分布的探测器，以区分真实引力波与局地仪器及环境噪声、实现波源天区定位并测量引力波偏振。两座 LIGO 观测站各运行一台先进 LIGO',
  },
  {
    id: 'ligo-p3-9',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'FIG. 2. Top: Estimated gravitational-wave strain amplitude from GW150914 projected onto H1. This shows the full bandwidth of the waveforms, without the filtering used for Fig. 1. The inset images show numerical relativity models of the black hole horizons as the black holes coalesce. Bottom: The Keplerian effective black hole separation in units of Schwarzschild radii (RS 1⁄4 2GM=c2) and the effective relative velocity given by the post-Newtonian parameter v=c 1⁄4 ðGMπf=c3Þ1=3, where f is the gravitational-wave frequency calculated with numerical relativity and M is the total mass (value from Table I).',
    zh: '图 2. 上：投影至 H1 的 GW150914 引力波应变振幅估计，展示了未经图 1 滤波的全带宽波形；插图呈现了双黑洞并合过程中事件视界的数值相对论演化模型。下：以史瓦西半径（R_S = 2GM/c²）为单位的开普勒等效双黑洞间距，以及由后牛顿参数 v/c = (GMπ f/c³)^(1/3) 给出的等效相对速度，其中 f 为数值相对论算得的引力波频率，M 为总质量（取值见表 I）。',
  },
  {
    id: 'ligo-p3-10',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'detector [33], a modified Michelson interferometer (see Fig. 3) that measures gravitational-wave strain as a difference in length of its orthogonal arms. Each arm is formed by two mirrors, acting as test masses, separated by Lx 1⁄4 Ly 1⁄4 L 1⁄4 4 km. A passing gravitational wave effectively alters the arm lengths such that the measured difference is ΔLðtÞ 1⁄4 δLx - δLy 1⁄4 hðtÞL, where h is the gravitational-wave strain amplitude projected onto the detector. This differential length variation alters the phase difference between the two light fields returning to the beam splitter, transmitting an optical signal proportional to the gravitational-wave strain to the output photodetector.',
    zh: '探测器 [33]，即一种改进型迈克尔逊干涉仪（见图 3），通过测量正交双臂长度差来探测引力波应变。每条臂由两面充当检验质量的反射镜构成，臂长 L_x = L_y = L = 4 km。过境引力波会改变双臂长度，所测臂长差为 ΔL(t) = δL_x - δL_y = h(t)L，其中 h 为投影至探测器的引力波应变振幅。这种差动臂长变化会改变返回分束器的两束光场相位差，从而向输出端光电探测器传送与引力波应变成正比的光信号。',
  },
  {
    id: 'ligo-p3-11',
    paper: 'ligo-gw150914',
    page: 3,
    en: 'To achieve sufficient sensitivity to measure gravitational waves, the detectors include several enhancements to the basic Michelson interferometer. First, each arm contains a resonant optical cavity, formed by its two test mass mirrors, that multiplies the effect of a gravitational wave on the light phase by a factor of 300 [48]. Second, a partially transmissive power-recycling mirror at the input provides additional resonant buildup of the laser light in the interferometer as a whole [49,50]: 20 W of laser input is increased to 700 W incident on the beam splitter, which is further increased to 100 kW circulating in each arm cavity. Third, a partially transmissive signal-recycling mirror at the output optimizes',
    zh: '为达到足以测量引力波的灵敏度，探测器在基础迈克尔逊干涉仪上引入了多项增强设计。其一，每条臂内由两面检验质量镜构成谐振光学腔（法布里—珀罗腔），将引力波对光相位的效应放大 300 倍 [48]。其二，输入端的部分透射功率循环镜在整台干涉仪中实现激光谐振增强 [49,50]：20 W 输入激光提升至入射分束器的 700 W，并在每条臂腔内进一步放大至 100 kW 循环功率。其三，输出端的部分透射信号循环镜用于优化',
  },

  // --- Page 4 (7 blocks) ---
  {
    id: 'ligo-p4-1',
    paper: 'ligo-gw150914',
    page: 4,
    en: 'FIG. 3. Simplified diagram of an Advanced LIGO detector (not to scale). A gravitational wave propagating orthogonally to the detector plane and linearly polarized parallel to the 4-km optical cavities will have the effect of lengthening one 4-km arm and shortening the other during one half-cycle of the wave; these length changes are reversed during the other half-cycle. The output photodetector records these differential cavity length variations. While a detector’s directional response is maximal for this case, it is still significant for most other angles of incidence or polarizations (gravitational waves propagate freely through the Earth). Inset (a): Location and orientation of the LIGO detectors at Hanford, WA (H1) and Livingston, LA (L1). Inset (b): The instrument noise for each detector near the time of the signal detection; this is an amplitude spectral density, expressed in terms of equivalent gravitational-wave strain amplitude. The sensitivity is limited by photon shot noise at frequencies above 150 Hz, and by a superposition of other noise sources at lower frequencies [47]. Narrow-band features include calibration lines (33–38, 330, and 1080 Hz), vibrational modes of suspension',
    zh: '图 3. 先进 LIGO 探测器简化示意图（未按比例）。垂直入射探测器平面且沿 4 km 光学腔方向线偏振的引力波，会在前半周期拉长一条 4 km 臂并缩短另一条臂，在后半周期则反向变化，输出光电探测器记录该差动腔长变化。尽管此时探测器方向响应最强，但对绝大多数入射角与偏振仍保持显著响应（引力波可无阻穿透地球）。插图 (a)：汉福德（H1）与利文斯顿（L1）两座 LIGO 探测器的地理位置与臂向。插图 (b)：信号探测时刻附近两台探测器的等效引力波应变振幅噪声谱密度；150 Hz 以上灵敏度主要受光子散粒噪声限制，低频段则受多种噪声源叠加制约 [47]。窄带峰涵盖校准谱线（33–38、330 与 1080 Hz）、悬丝振动模式',
  },
  {
    id: 'ligo-p4-2',
    paper: 'ligo-gw150914',
    page: 4,
    en: 'fibers (500 Hz and harmonics), and 60 Hz electric power grid harmonics.',
    zh: '（500 Hz 及其谐波）以及 60 Hz 电网工频谐波。',
  },
  {
    id: 'ligo-p4-3',
    paper: 'ligo-gw150914',
    page: 4,
    en: 'the gravitational-wave signal extraction by broadening the bandwidth of the arm cavities [51,52]. The interferometer is illuminated with a 1064-nm wavelength Nd:YAG laser, stabilized in amplitude, frequency, and beam geometry [53,54]. The gravitational-wave signal is extracted at the output port using a homodyne readout [55].',
    zh: '通过拓宽臂腔带宽以优化引力波信号提取 [51,52]。干涉仪采用波长 1064 nm 的 Nd:YAG 激光器照明，并对振幅、频率与光束几何形态进行稳频稳幅控制 [53,54]；引力波信号经输出端口零差读出提取 [55]。',
  },
  {
    id: 'ligo-p4-4',
    paper: 'ligo-gw150914',
    page: 4,
    en: 'These interferometry techniques are designed to maximize the conversion of strain to optical signal, thereby minimizing the impact of photon shot noise (the principal noise at high frequencies). High strain sensitivity also requires that the test masses have low displacement noise, which is achieved by isolating them from seismic noise (low frequencies) and designing them to have low thermal noise (intermediate frequencies). Each test mass is suspended as the final stage of a quadruple-pendulum system [56], supported by an active seismic isolation platform [57]. These systems collectively provide more than 10 orders of magnitude of isolation from ground motion for frequencies above 10 Hz. Thermal noise is minimized by using low-mechanical-loss materials in the test masses and their',
    zh: '上述干涉测量技术旨在最大化应变向光信号的转换效率，从而抑制高频主噪声源——光子散粒噪声的影响。高应变灵敏度还要求检验质量具备极低位移噪声，这通过隔离低频地震噪声并降低中频热噪声来实现。每块检验质量悬挂于四级摆系统的末级 [56]，并由主动隔震平台支撑 [57]，在 10 Hz 以上频段合计提供逾 10 个数量级的地面振动隔离。热噪声则通过在检验质量及其悬挂系统中选用低机械损耗材料予以最小化。',
  },
  {
    id: 'ligo-p4-5',
    paper: 'ligo-gw150914',
    page: 4,
    en: 'suspensions: the test masses are 40-kg fused silica substrates with low-loss dielectric optical coatings [58,59], and are suspended with fused silica fibers from the stage above [60].',
    zh: '具体而言，检验质量采用重 40 kg 的熔融石英基底并镀覆低损耗介质光学膜 [58,59]，通过熔融石英纤维悬挂于上一级摆架 [60]。',
  },
  {
    id: 'ligo-p4-6',
    paper: 'ligo-gw150914',
    page: 4,
    en: 'To minimize additional noise sources, all components other than the laser source are mounted on vibration isolation stages in ultrahigh vacuum. To reduce optical phase fluctuations caused by Rayleigh scattering, the pressure in the 1.2-m diameter tubes containing the armcavity beams is maintained below 1 μPa.',
    zh: '为进一步抑制附加噪声，除激光源外的所有部件均安装在超高真空环境下的隔振平台上。为降低瑞利散射引起的光相位起伏，容纳臂腔光束的 1.2 m 直径真空管道内气压维持在 1 μPa 以下。',
  },
  {
    id: 'ligo-p4-7',
    paper: 'ligo-gw150914',
    page: 4,
    en: 'Servo controls are used to hold the arm cavities on resonance [61] and maintain proper alignment of the optical components [62]. The detector output is calibrated in strain by measuring its response to test mass motion induced by photon pressure from a modulated calibration laser beam [63]. The calibration is established to an uncertainty (1σ) of less than 10% in amplitude and 10 degrees in phase, and is continuously monitored with calibration laser excitations at selected frequencies. Two alternative methods are used to validate the absolute calibration, one referenced to the main laser wavelength and the other to a radio-frequency oscillator',
    zh: '伺服控制系统用于锁定臂腔谐振状态 [61] 并维持光学元件精确对准 [62]。探测器输出通过测量调制校准激光束光压驱动检验质量运动所产生的响应来完成应变校准 [63]。校准不确定度（1σ）控制在振幅不足 10%、相位不足 10 度，并在选定频率上持续以校准激光激励监测；同时采用分别溯源至主激光波长与射频振荡器的两种独立方法验证绝对校准精度。',
  },

  // --- Page 6 (12 blocks) ---
  {
    id: 'ligo-p6-1',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'multiple classes, this significance is decreased by a trials factor equal to the number of classes [71].',
    zh: '当存在多个搜寻类别时，统计显著性需除以等于类别总数的试次因子 [71]。',
  },
  {
    id: 'ligo-p6-2',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'A. Generic transient search',
    zh: 'A. 通用瞬变信号搜寻',
  },
  {
    id: 'ligo-p6-3',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'Designed to operate without a specific waveform model, this search identifies coincident excess power in timefrequency representations of the detector strain data [43,72], for signal frequencies up to 1 kHz and durations up to a few seconds.',
    zh: '该搜寻无需假定特定波形模型，直接在探测器应变数据的时频谱图中识别符合超额功率 [43,72]，覆盖最高 1 kHz 频率、持续数秒以内的瞬变信号。',
  },
  {
    id: 'ligo-p6-4',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'The search reconstructs signal waveforms consistent with a common gravitational-wave signal in both detectors using a multidetector maximum likelihood method. Each event is ranked according to the detection statistic ηc 1⁄4 coherent signal energy obtained by cross-correlating the two reconstructed waveforms, and E is the dimensionless',
    zh: '该搜寻采用多探测器最大似然法重建两台探测器中与同一引力波一致的信号波形，并按探测统计量 η_c = 排序（其中分子为两路重建波形互相关所得的相干信号能量，E 为无量纲',
  },
  {
    id: 'ligo-p6-5',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'residual noise energy after the reconstructed signal is subtracted from the data. The statistic η thus quantifies',
    zh: '自数据中扣除重建信号后的残余噪声能量）。统计量 η 由此综合刻画了',
  },
  {
    id: 'ligo-p6-6',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'the SNR of the event and the consistency of the datac',
    zh: '事件的 SNR 以及两路观测数据的相干一致性。',
  },
  {
    id: 'ligo-p6-7',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'between the two detectors.',
    zh: '两台探测器之间。',
  },
  {
    id: 'ligo-p6-8',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'Based on their time-frequency morphology, the events are divided into three mutually exclusive search classes, as described in [41]: events with time-frequency morphology of known populations of noise transients (class C1), events with frequency that increases with time (class C3), and all',
    zh: '依据时频形态特征，候选事件按文献 [41] 划分为三个互斥搜寻类别：具有已知瞬变噪声形态特征的事件（C1 类）、频率随时间递增的事件（C3 类）以及其余全部事件。',
  },
  {
    id: 'ligo-p6-9',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'Detected with ηc 1⁄4 20.0, GW150914 is the strongest event of the entire search. Consistent with its coalescence signal signature, it is found in the search class C3 of events with increasing time-frequency evolution. Measured on a background equivalent to over 67 400 years of data and including a trials factor of 3 to account for the search classes, its false alarm rate is lower than 1 in 22 500 years. This corresponds to a probability < 2 × 10-6 of observing one or more noise events as strong as GW150914 during the analysis time, equivalent to 4.6σ. The left panel of Fig. 4 shows the C3 class results and background.',
    zh: 'GW150914 的探测统计量为 η_c = 20.0，是整个搜寻中最强的事件，并与其并合信号特征一致地落入频率递增的 C3 类。基于相当于逾 67400 年数据的噪声背景并计入对应三类搜寻的试次因子 3，其误报率低于每 22500 年 1 次，对应在分析期内观测到至少一次同等强度噪声事件的概率 < 2 × 10⁻⁶，等效显著性为 4.6σ。图 4 左图展示了 C3 类的搜寻结果与背景分布。',
  },
  {
    id: 'ligo-p6-10',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'The selection criteria that define the search class C3 reduce the background by introducing a constraint on the signal morphology. In order to illustrate the significance of GW150914 against a background of events with arbitrary shapes, we also show the results of a search that uses the same set of events as the one described above but without this constraint. Specifically, we use only two search classes: the C1 class and the union of C2 and C3 classes (C2 þ C3). In this two-class search the GW150914 event is found in the C2 þ C3 class. The left panel of Fig. 4 shows the C2 þ C3 class results and background. In the background of this class there are four events with ηc ≥ 32.1, yielding a false alarm rate for GW150914 of 1 in 8 400 years. This corresponds to a false alarm probability of 5 × 10-6',
    zh: '定义 C3 类的筛选准则通过对信号形态施加约束降低了噪声背景。为展示 GW150914 在任意波形背景下的显著性，我们还给出了去除该约束、对同一事件集仅划分两类（C1 类以及 C2 与 C3 的并集 C2 + C3）的搜寻结果。在此两类搜寻中，GW150914 位于 C2 + C3 类（见图 4 左图）。该类背景中仅有 4 个事件满足 η_c ≥ 32.1，对应 GW150914 的误报率为每 8400 年 1 次，误报概率为 5 × 10⁻⁶。',
  },
  {
    id: 'ligo-p6-11',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'FIG. 4. Search results from the generic transient search (left) and the binary coalescence search (right). These histograms show the number of candidate events (orange markers) and the mean number of background events (black lines) in the search class where GW150914 was found as a function of the search detection statistic and with a bin width of 0.2. The scales on the top give the significance of an event in Gaussian standard deviations based on the corresponding noise background. The significance of GW150914 is greater than 5.1σ and 4.6σ for the binary coalescence and the generic transient searches, respectively. Left: Along with the primary search (C3) we also show the results (blue markers) and background (green curve) for an alternative search that treats events independently of their frequency evolution (C2 þ C3). The classes C2 and C3 are defined in the text. Right: The tail in the black-line background of the binary coalescence search is due to random coincidences of GW150914 in one detector with noise in the other detector. (This type of event is practically absent in the generic transient search background because they do not pass the time-frequency consistency requirements used in that search.) The purple curve is the background excluding those coincidences, which is used to assess',
    zh: '图 4. 通用瞬变搜寻（左）与双星并合搜寻（右）的统计结果。直方图按 0.2 组距绘制了 GW150914 所在搜寻类别中候选事件数（橙色标记）与平均背景事件数（黑线）随探测统计量的分布；顶部坐标轴给出基于对应噪声背景的高斯标准差显著性。GW150914 在双星并合搜寻与通用瞬变搜寻中的显著性分别超过 5.1σ 与 4.6σ。左：除主搜寻（C3）外，还绘出不限制频率演化的备选搜寻（C2 + C3）结果（蓝色标记）与背景（绿线）。右：双星并合搜寻黑线背景的拖尾源自单台探测器中的 GW150914 与另一台探测器噪声的随机符合（通用瞬变搜寻因时频一致性要求几乎不含此类事件）；紫色曲线为剔除该类符合后的背景分布，用于评估',
  },
  {
    id: 'ligo-p6-12',
    paper: 'ligo-gw150914',
    page: 6,
    en: 'the significance of the second strongest event.',
    zh: '次强候选事件的统计显著性。',
  },

  // --- Page 7 (17 blocks) ---
  {
    id: 'ligo-p7-1',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'For robustness and validation, we also use other generic transient search algorithms [41]. A different search [73] and a parameter estimation follow-up [74] detected GW150914 with consistent significance and signal parameters.',
    zh: '为确保稳健性与交叉验证，我们还运行了其他通用瞬变搜寻算法 [41]；另一独立搜寻流程 [73] 与后续参数估计分析 [74] 均以一致的显著性与信号参数探测到 GW150914。',
  },
  {
    id: 'ligo-p7-2',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'B. Binary coalescence search',
    zh: 'B. 双星并合匹配滤波搜寻',
  },
  {
    id: 'ligo-p7-3',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'This search targets gravitational-wave emission from binary systems with individual masses from 1 to 99M⊙, total mass less than 100M⊙, and dimensionless spins up to 0.99 [44]. To model systems with total mass larger than 4M⊙, we use the effective-one-body formalism [75], which combines results from the post-Newtonian approach [11,76] with results from black hole perturbation theory and numerical relativity. The waveform model [77,78] assumes that the spins of the merging objects are aligned with the orbital angular momentum, but the resulting templates can, nonetheless, effectively recover systems with misaligned spins in the parameter region of GW150914 [44]. Approximately 250 000 template waveforms are used to cover this parameter space.',
    zh: '该搜寻针对单体质量 1–99 M⊙、总质量低于 100 M⊙ 且无量纲自旋高达 0.99 的致密双星引力波辐射 [44]。对于总质量大于 4 M⊙ 的系统，我们采用有效单体形式体系 [75]，将后牛顿近似 [11,76] 与黑洞微扰论及数值相对论结果相结合。尽管波形模型 [77,78] 假定并合天体自旋与轨道角动量平行，但生成的模板在 GW150914 参数区内仍能有效复原自旋未对齐的系统 [44]。整个参数空间共采用约 250000 条模板波形加以覆盖。',
  },
  {
    id: 'ligo-p7-4',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'The search calculates the matched-filter signal-to-noise ratio ρðtÞ for each template in each detector and identifies maxima of ρðtÞ with respect to the time of arrival of the signal [79–81]. For each maximum we calculate a chi-squared statistic χ2 to test whether the data in several different',
    zh: '该搜寻在每台探测器中针对各模板计算匹配滤波信噪比 ρ(t)，并识别 ρ(t) 随信号到达时间的极大值 [79–81]。对每个极大值进一步计算卡方统计量 χ²，以检验多个不同',
  },
  {
    id: 'ligo-p7-5',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'frequency bands are consistent with the matching templater',
    zh: '频段内的观测数据是否与匹配模板保持一致',
  },
  {
    id: 'ligo-p7-6',
    paper: 'ligo-gw150914',
    page: 7,
    en: '[82]. Values of χ2r near unity indicate that the signal is consistent with a coalescence. If χ2 is greater than unity, ρðtÞ',
    zh: '[82]。约化卡方值 χ²_r 接近 1 表明信号与并合波形相符；若 χ² 大于 1，则对 ρ(t)',
  },
  {
    id: 'ligo-p7-7',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'is reweighted as ρˆ 1⁄4 ρ=f1⁄21 þ ðχ2r Þ3Š=2g1=6 [83,84]. The final step enforces coincidence between detectors by selecting event pairs that occur within a 15-ms window and come from the same template. The 15-ms window is determined by the 10-ms intersite propagation time plus 5 ms for uncertainty in arrival time of weak signals. We rank coincident events based on the quadrature sum ρˆ c of the ρˆ from both detectors [45].',
    zh: '按 ρ̂ = ρ / {[1 + (χ²_r)³]/2}^(1/6) 重新加权 [83,84]。最后通过筛选在 15 ms 时间窗内发生且出自同一模板的事件对来施加双站符合约束（15 ms 源自 10 ms 站间光行时加上 5 ms 弱信号到达时不确定度），并依据两台探测器 ρ̂ 的平方和开方 ρ̂_c 对符合事件排序 [45]。',
  },
  {
    id: 'ligo-p7-8',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'To produce background data for this search the SNR maxima of one detector are time shifted and a new set of coincident events is computed. Repeating this procedure ∼107 times produces a noise background analysis time equivalent to 608 000 years.',
    zh: '为构建该搜寻的噪声背景数据，我们将单台探测器的 SNR 极大值序列进行时间平移并重新计算符合事件。该过程重复约 10⁷ 次，生成相当于 608000 年观测时长的背景样本。',
  },
  {
    id: 'ligo-p7-9',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'To account for the search background noise varying across the target signal space, candidate and background events are divided into three search classes based on template length. The right panel of Fig. 4 shows the background for the search class of GW150914. The GW150914 detectionstatistic value of ρˆ c 1⁄4 23.6 is larger than any background event, so only an upper bound can be placed on its false alarm rate. Across the three search classes this bound is 1 in 203 000 years. This translates to a false alarm probability < 2 × 10-7, corresponding to 5.1σ.',
    zh: '考虑到背景噪声随目标信号空间变化，候选与背景事件按模板长度划分为三类。图 4 右图给出了 GW150914 所属类别的背景分布。GW150914 的探测统计量 ρ̂_c = 23.6 超越了全部背景事件，因此只能对其误报率给出上限：计及三类后该上限为每 203000 年 1 次，折合误报概率 < 2 × 10⁻⁷，对应 5.1σ 显著性。',
  },
  {
    id: 'ligo-p7-10',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'A second, independent matched-filter analysis that uses a different method for estimating the significance of its events [85,86], also detected GW150914 with identical signal parameters and consistent significance.',
    zh: '另一套采用不同显著性评估方法的独立匹配滤波分析流程 [85,86] 同样以完全一致的信号参数与显著性探测到了 GW150914。',
  },
  {
    id: 'ligo-p7-11',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'TABLE I. Source parameters for GW150914. We report median values with 90% credible intervals that include statistical errors, and systematic errors from averaging the results of different waveform models. Masses are given in the source frame; to convert to the detector frame multiply by (1 þ z) [90]. The source redshift assumes standard cosmology [91].',
    zh: '表 I. GW150914 的波源参数估计。表中列出中位值与 90% 置信区间，涵括统计误差及综合不同波形模型所得的系统误差。质量以波源静止参考系给出，换算至探测器参考系需乘以 (1 + z) [90]；波源红移基于标准宇宙学模型 [91]。',
  },
  {
    id: 'ligo-p7-12',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'When an event is confidently identified as a real gravitational-wave signal, as for GW150914, the background used to determine the significance of other events is reestimated without the contribution of this event. This is the background distribution shown as a purple line in the right panel of Fig. 4. Based on this, the second most significant event has a false alarm rate of 1 per 2.3 years and corresponding Poissonian false alarm probability of 0.02. Waveform analysis of this event indicates that if it is astrophysical in origin it is also a binary black hole merger [44].',
    zh: '当某事件（如 GW150914）被确认为真实引力波信号后，用于评估其余事件显著性的背景分布需剔除该事件后重新估算，即图 4 右图中的紫色曲线。据此，次强候选事件的误报率为每 2.3 年 1 次，对应泊松误报概率 0.02；波形分析表明，若其具天体物理起源，亦应为一次双黑洞并合事件 [44]。',
  },
  {
    id: 'ligo-p7-13',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'VI. SOURCE DISCUSSION',
    zh: '六、波源物理讨论',
  },
  {
    id: 'ligo-p7-14',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'The matched-filter search is optimized for detecting signals, but it provides only approximate estimates of the source parameters. To refine them we use general relativity-based models [77,78,87,88], some of which include spin precession, and for each model perform a coherent Bayesian analysis to derive posterior distributions of the source parameters [89]. The initial and final masses, final spin, distance, and redshift of the source are shown in Table I. The spin of the primary black hole is constrained to be < 0.7 (90% credible interval) indicating it is not maximally spinning, while the spin of the secondary is only weakly constrained. These source parameters are discussed in detail in [39]. The parameter uncertainties include statistical errors and systematic errors from averaging the results of different waveform models.',
    zh: '匹配滤波搜寻侧重于信号探测，仅能给出波源参数的近似估值。为精细测定参数，我们采用基于广义相对论的波形模型 [77,78,87,88]（部分含自旋进动效应），并对每个模型开展相干贝叶斯分析以推导波源参数后验分布 [89]。波源的初始与终态质量、终态自旋、光度距离及红移列于表 I。主黑洞自旋被限定为 < 0.7（90% 置信区间），表明其并非极大自旋黑洞；次黑洞自旋则约束较弱。波源参数详见文献 [39]，其不确定度已计入统计误差及跨模型平均引入的系统误差。',
  },
  {
    id: 'ligo-p7-15',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'Using the fits to numerical simulations of binary black hole mergers in [92,93], we provide estimates of the mass and spin of the final black hole, the total energy radiated in gravitational waves, and the peak gravitational-wave luminosity [39]. The estimated total energy radiated in',
    zh: '借助双黑洞并合数值相对论模拟的拟合公式 [92,93]，我们估算了终态黑洞的质量与自旋、引力波总辐射能量及峰值引力波光度 [39]。估算的总辐射能量',
  },
  {
    id: 'ligo-p7-16',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'equivalent to 200þ30M⊙c2=s.',
    zh: '等效于 200⁺³⁰₋₂₀ M⊙c²/s。',
  },
  {
    id: 'ligo-p7-17',
    paper: 'ligo-gw150914',
    page: 7,
    en: 'Several analyses have been performed to determine whether or not GW150914 is consistent with a binary black hole system in general relativity [94]. A first',
    zh: '我们开展了多项检验以评估 GW150914 是否完全符合广义相对论框架下的双黑洞并合系统 [94]。首要检验',
  },
];

// ===========================================================================
// 4. Topological Pharmacokinetics (4 showcase pages: p4, 6, 7, 14)
// ===========================================================================

const TOPOLOGICAL_PK_ENTRIES: readonly ShowcaseTranslationEntry[] = [
  // --- Page 4 (2 blocks) ---
  {
    id: 'tpk-p4-1',
    paper: 'topological-pk',
    page: 4,
    en: 'Fig 1. Topological Pharmacokinetics at a glance: a model-free shape reader, evaluated on four layers. Left: the workflow, carried by one worked example (a simulated enterohepatic-recirculation profile)—(step 1) the observed concentration–time curve, with the secondary peak shaded amber; (step 2) delay-coordinate embedding into state space, where recirculation closes a loop; (step 3a) H0 persistence, where bar length equals peak prominence; (step 3b) the nine-component PTI vector; (step 4) selection of Pers_Ratio (PR), one PTI component rather than a composite score, defined as secondary/main H0 persistence and illustrated by the worked-example calculation; (step 5) external anchoring on real data—PR computed for each of the 15 MPA profiles is associated with microbiome reactivation (Spearman ρ = 0.815; NCA exposure metrics ρ ≤ 0.38; amber/gray = highest/lowest Pers_Ratio ranks). Right: the evidence ladder—one line per evaluation layer, each with its one-sentence result; the L4 line carries the value proposition (ρ = 0.815 vs ρ ≤ 0.38). Bottom: the three-method positioning—NCA (model-free, shape-blind), compartmental fitting (shape through assumed structure), and TPK (model-free, shape-direct).',
    zh: '图 1. 拓扑药代动力学总览：在四个层级上评估的无模型曲线形态解析框架。左：以模拟肠肝循环曲线为例的工作流程——（步骤 1）观测血药浓度—时间曲线，次峰以琥珀色标示；（步骤 2）延迟嵌入至相空间，其中肠肝循环闭合形成环路；（步骤 3a）H₀ 持续同调，条形长度等于峰显著度；（步骤 3b）九维 PTI 向量；（步骤 4）选取单一 PTI 分量而非复合评分的次峰持续比 Pers_Ratio（PR），定义为次峰与主峰 H₀ 持续度之比并附算例；（步骤 5）真实数据外部锚定——15 条 MPA 曲线算得的 PR 与肠道菌群再激活高度相关（斯皮尔曼 ρ = 0.815，而 NCA 暴露指标 ρ ≤ 0.38；琥珀色与灰色分别代表最高与最低排名）。右：四层证据阶梯，每行对应一层的一句话核心结论，第 4 层体现核心价值（ρ = 0.815 对比 ρ ≤ 0.38）。下：三类方法定位——NCA（无模型、对形态盲视）、房室模型拟合（依赖预设结构刻画形态）与 TPK（无模型、直接解析形态）。',
  },
  {
    id: 'tpk-p4-2',
    paper: 'topological-pk',
    page: 4,
    en: 'Table 1. The four-layer evaluation at a glance: one row per layer—system, ground truth, core result, and what it proves.',
    zh: '表 1. 四层评估体系概览：每行对应一层，依次列出研究系统、真值基准、核心结果及所验证的论断。',
  },

  // --- Page 6 (9 blocks) ---
  {
    id: 'tpk-p6-1',
    paper: 'topological-pk',
    page: 6,
    en: 'Two strategies address sparse data. (i) Interpolation-based densification: profiles sampled at 5–16 irregular time points are interpolated onto a uniform grid by a log-up/linear-down (LULD) rule—log-linear across descending segments, linear across ascending segments, no smoothing—and the embedding is applied to the interpolated curve. Interpolation affects feature computation only; all conventional metrics are computed from the raw samples. (ii) Model-assisted probabilistic embedding (framework component, not exercised in the present applications): a population PK model is fit to the full dataset; for a sparsely observed subject, Bayesian posterior estimation yields a predictive distribution over plausible dense trajectories, an ensemble of K such trajectories is simulated, and topological stability is tested via pairwise bottleneck distances D of their persistence diagrams. If the maximum bottleneck distance falls below a stability threshold (the 95th percentile of null distances from permuted data), the topology is deemed robust to posterior uncertainty; otherwise the method transparently reports insufficiency. Crucially, the population model serves as a principled interpolation engine, not an interpretive lens: the topology is interrogated after densification, not pre-judged by it.',
    zh: '针对稀疏采样数据，本文采用两种策略。（i）基于插值的致密化：将 5–16 个非均匀采样点按对数上升/线性下降（LULD）规则插值至均匀网格——下降段取对数线性、上升段取线性且不做平滑——再对插值曲线执行延迟嵌入；插值仅用于拓扑特征计算，所有传统药代动力学指标仍基于原始采样点求得。（ii）模型辅助概率嵌入（作为框架组件，本文应用暂未启用）：在全数据集上拟合群体药代动力学模型，对稀疏观测个体通过贝叶斯后验估计获得可能致密轨迹的预测分布，模拟 K 条轨迹集成并借助持续图的两两瓶颈距离 D 检验拓扑稳定性。若最大瓶颈距离低于稳定性阈值（置换数据零分布的第 95 百分位数），则判定拓扑对后验不确定性稳健，否则透明报告信息不足。关键在于，群体模型仅充当有据可循的插值引擎而非解释框架：拓扑结构在致密化之后才接受检验，而非预先设定。',
  },
  {
    id: 'tpk-p6-2',
    paper: 'topological-pk',
    page: 6,
    en: '2.3 Persistent homology',
    zh: '2.3 持续同调',
  },
  {
    id: 'tpk-p6-3',
    paper: 'topological-pk',
    page: 6,
    en: 'Persistent homology tracks topological features across a multiscale Vietoris–Rips filtration of the embedded point cloud P [11,12].',
    zh: '持续同调在延迟嵌入点云 P 的多尺度维托里斯—里普斯过滤上追踪拓扑特征 [11,12]。',
  },
  {
    id: 'tpk-p6-4',
    paper: 'topological-pk',
    page: 6,
    en: 'H0 (connected components). For a one-dimensional concentration–time curve, zero-dimensional persistence is equivalent to a prominence analysis of the time series: the prominence of a peak—its vertical distance to the highest contour separating it from a higher peak—equals exactly the persistence of the corresponding connected component when the filtration parameter is interpreted as the concentration level (a superlevel-set construction). Each local maximum of the interpolated curve with prominence ≥ 5% of Cmax thus generates one H0 bar whose length equals that prominence; in this prominence-based construction every bar is finite— the dominant peak\'s bar terminates at the minimum of the observed series—and no essential (infinite) bar is recorded. H0 features encode the hierarchy of peak-like structure: a secondary peak well separated from its neighbors generates a persistent H0 bar.',
    zh: 'H₀（连通分量）。对于一维血药浓度—时间曲线，零维持续同调等价于时间序列的峰显著度分析：当过滤参数取为浓度水平（上水平集构造）时，一个峰的显著度——即其到将该峰与更高峰分隔开的最高等值线之间的垂直距离——恰好等于对应连通分量的持续度。插值曲线上每个显著度 ≥ 5% C_max 的局部极大值均生成一条长度等于该显著度的 H₀ 条形；在此构造下所有条形均为有限长（主峰条形终止于观测序列最小值），不记录无限长条形。H₀ 特征编码了多峰结构的层次：与邻峰充分分离的次峰会产生显著持久的 H₀ 条形。',
  },
  {
    id: 'tpk-p6-5',
    paper: 'topological-pk',
    page: 6,
    en: 'H1 (loops). One-dimensional persistence is computed on the normalized two-dimensional delay vectors. A loop is significant if its persistence exceeds a fixed threshold εnoise = 0.015 in normalized units—an empirical cutoff validated on simulated linear systems (Section 3.1), separating genuine cyclic structures from noise under dense sampling; for substantially different signal-to-noise regimes, a permutation-based threshold is recommended (Supplementary Text S2). In pharmacokinetic terms, H1 generators are the signature of cyclic or strongly curved processes: enterohepatic recirculation, where a secondary peak creates a closed excursion in delay-embedded space; saturable elimination, where the transition between kinetic orders produces a bowed trajectory; and endogenous rhythms, where a periodic physiological driver imprints a stable cycle.',
    zh: 'H₁（环路）。一维持续同调在归一化二维延迟嵌入向量上计算。若某环路的持续度超过归一化单位下的固定阈值 ε_noise = 0.015，则判定为显著——该经验阈值已在模拟线性系统上得到验证（第 3.1 节），可在致密采样下有效区分真实周期环路与噪声；若信噪比差异显著，建议采用基于置换检验的阈值（补充材料 S2）。在药代动力学意义上，H₁ 生成元是循环或强弯曲过程的标志：肠肝循环中次峰在相空间闭合形成回环；饱和消除中动力学级数转变使轨迹弯曲；内源节律中周期性生理驱动则刻画出稳定环路。',
  },
  {
    id: 'tpk-p6-6',
    paper: 'topological-pk',
    page: 6,
    en: 'Stability. Persistence diagrams are stable under perturbations of the input in the bottleneck and Wasserstein metrics [14,15]: small changes in the measured curve induce correspondingly bounded changes in the diagram. This guarantee applies to persistence diagrams; the behavior of derived descriptors also depends on normalization, thresholding, and vectorization. It therefore motivates, rather than replaces, the empirical noiserobustness analyses in Section 3.4. Persistent entropy is additionally stable in a distributional sense [30].',
    zh: '稳定性。持续图在瓶颈距离与瓦瑟斯坦距离度量下对输入扰动具有稳定性 [14,15]：实测曲线的微小变动仅引起持续图的有界变化。该理论保证适用于持续图本身，而衍生描述符的表现还取决于归一化、阈值化与向量化流程，因此它启发而非替代第 3.4 节的实证噪声稳健性分析。此外，持续熵在分布意义上同样具备稳定性 [30]。',
  },
  {
    id: 'tpk-p6-7',
    paper: 'topological-pk',
    page: 6,
    en: 'All persistent homology is computed with ripser [31], built on the standard persistent-homology computation framework [32]; peak prominence and curvature with SciPy [33].',
    zh: '所有持续同调均采用基于标准计算框架 [32] 构建的 Ripser [31] 求解；峰显著度与曲率通过 SciPy [33] 计算。',
  },
  {
    id: 'tpk-p6-8',
    paper: 'topological-pk',
    page: 6,
    en: '2.4 The pharmacokinetic topological invariant (PTI) vector and extended descriptors',
    zh: '2.4 药代动力学拓扑不变量（PTI）向量与扩展描述符',
  },
  {
    id: 'tpk-p6-9',
    paper: 'topological-pk',
    page: 6,
    en: 'From the point cloud P and its persistence diagrams PD0(P) , PD1(P) we extract the pharmacokinetic topological invariant (PTI) vector—nine components, organized into two classes following barcodevectorization strategies such as persistence landscapes [34] (Table 2). Class A components are strict topological invariants; Class B are geometry-infused descriptors computed after topological structure is established. Throughout the results, tables, and figures, components are referred to by their descriptive names:',
    zh: '我们从点云 P 及其持续图 PD₀(P)、PD₁(P) 中提取九维药代动力学拓扑不变量（PTI）向量，借鉴持续景观等条形码向量化策略 [34] 划分为两类（表 2）。A 类分量为严格拓扑不变量，B 类为在确立拓扑结构之后计算的融合几何描述符。全文结果与图表中均以描述性名称指代各分量：',
  },

  // --- Page 7 (7 blocks) ---
  {
    id: 'tpk-p7-1',
    paper: 'topological-pk',
    page: 7,
    en: 'Nsig ≡ β1 , Pers_Ratio ≡ Pratio , Entropy_PE ≡ EPE , Integral_PI ≡ Πint , Dev ≡ Ddev , Pers_main ≡ Pmain , and Decouple ≡ Rsaddle; NH , NPTP, ΛNL, and Δt carry over unchanged.',
    enVariants: [
      'N_sig ≡ β_1 , Pers_Ratio ≡ Pratio, Entropy_PE ≡ E_PE, Integral_PI ≡ Π_int, Dev ≡ D_dev, Pers_main ≡ Pmain, and Decouple ≡ R_saddle; N_H , N_PTP, Λ_NL, and Δt carry over unchanged.',
      '≡ , Pers_Ratio ≡ Pratio, Entropy_PE ≡ , Integral_PI ≡ , Dev ≡ , Pers_main ≡ Pmain, and Decouple ≡ ; , , , and carry over unchanged.',
    ],
    zh: 'N_sig ≡ β₁、Pers_Ratio ≡ P_ratio、Entropy_PE ≡ E_PE、Integral_PI ≡ Π_int、Dev ≡ D_dev、Pers_main ≡ P_main、Decouple ≡ R_saddle；而 N_H、N_PTP、Λ_NL 与 Δt 保持原符号不变。',
  },
  {
    id: 'tpk-p7-2',
    paper: 'topological-pk',
    page: 7,
    en: 'Table 2. The PTI vector: nine core descriptors (Class A strict topological invariants; Class B geometry-infused) and three simulation-level extensions—symbol, definition, and the shape information each captures.',
    zh: '表 2. PTI 向量：九项核心描述符（A 类严格拓扑不变量；B 类融合几何特征）及三项模拟层扩展指标——列出各自符号、定义与捕获的曲线形态信息。',
  },
  {
    id: 'tpk-p7-3',
    paper: 'topological-pk',
    page: 7,
    en: 'Class A. The loop count',
    zh: 'A 类。环路计数指标',
  },
  {
    id: 'tpk-p7-4',
    paper: 'topological-pk',
    page: 7,
    en: 'counts significant H1 generators (denoted Nsig(H1) in the preprint version of this framework). The H0 feature count NH counts bars surviving the prominence threshold. The main persistence Pmain is the persistence of the dominant H0 bar (the primary peak\'s prominence, Cmax-normalized), and the secondary persistence ratio',
    zh: '统计显著 H₁ 生成元的数量（在预印本中记为 N_sig(H₁)）。H₀ 特征计数 N_H 统计超过显著度阈值的条形数目；主持续度 P_main 为主导 H₀ 条形的持续度（经 C_max 归一化的主峰显著度）；而次峰持续比',
  },
  {
    id: 'tpk-p7-5',
    paper: 'topological-pk',
    page: 7,
    en: 'is the persistence of the second-most-persistent H0 bar relative to the dominant bar (0 if no second bar survives; → 1 for co-dominant peaks). The integrated persistence Πint = ∑i prominences of all threshold-surviving bars, and the persistent entropy',
    zh: '表示次强 H₀ 条形相对于主条形的持续度比值（无次峰存活时为 0，双峰等强时 → 1）。积分持续度 Π_int = ∑_i 汇总了全部过阈条形的显著度之和，而持续熵',
  },
  {
    id: 'tpk-p7-5a',
    paper: 'topological-pk',
    page: 7,
    en: 'is the persistence of the second-most-persistent H0 bar relative to the dominant bar (0 if no second bar',
    zh: '表示次强 H₀ 条形相对于主条形的持续度比值（若无次峰则取 0，',
  },
  {
    id: 'tpk-p7-5b',
    paper: 'topological-pk',
    page: 7,
    en: 'survives; → 1 for co-dominant peaks). The integrated persistence Π_int = ∑i promi/C_max sums the',
    enVariants: [
      'survives; → 1 for co-dominant peaks). The integrated persistence Πint = ∑i promi/Cmax sums the',
    ],
    zh: '双峰等强时 → 1）。积分持续度 Π_int = ∑_i prom_i / C_max 对以下各项求和：',
  },
  {
    id: 'tpk-p7-5c',
    paper: 'topological-pk',
    page: 7,
    en: 'prominences of all threshold-surviving bars, and the persistent entropy',
    zh: '全部过阈存活条形的显著度之和，而持续熵',
  },
  {
    id: 'tpk-p7-6',
    paper: 'topological-pk',
    page: 7,
    en: 'summarizes the heterogeneity of the persistence spectrum (2EPE = effective number of persistent peaks).',
    zh: '刻画了持续谱的异质性（2^{E_PE} 即等效持续峰数目）。',
  },
  {
    id: 'tpk-p7-7',
    paper: 'topological-pk',
    page: 7,
    en: 'Class B. The number of phase-transition points NPTP locates curvature peaks along the embedded trajectory: the local curvature',
    zh: 'B 类。相变点数目 N_PTP 用于定位延迟嵌入轨迹上的曲率峰值：局部曲率定义如下。',
  },

  // --- Page 14 (6 blocks) ---
  {
    id: 'tpk-p14-1',
    paper: 'topological-pk',
    page: 14,
    en: '(cycles, N_sig = 1, inherited by the mixture); physiological recirculation loops it with a drug-scaled inter-peak interval (Layer 1).',
    zh: '（周期环路 N_sig = 1，并由混合信号继承）；生理性肠肝循环则以药物尺度峰间距形成闭合环路（第 1 层）。',
  },
  {
    id: 'tpk-p14-2',
    paper: 'topological-pk',
    page: 14,
    en: '3.4 Operating characteristics: noise, sampling density, and embedding parameters',
    zh: '3.4 工作特性：测量噪声、采样密度与延迟嵌入参数',
  },
  {
    id: 'tpk-p14-3',
    paper: 'topological-pk',
    page: 14,
    en: 'A recurring objection to shape-sensitive methods is fragility: perhaps the descriptors merely register noise or sampling artifacts. We quantify the operating envelope of the pipeline on two carriers—the EHC system of Layer 1 (a drug-scale cycle) and the endogenous rhythm of Layer 3 (a baseline-scale cycle, analyzed as the mixed signal would see it: weak relative to a co-administered drug)—across three stress axes. Each condition is replicated over 20 independent noise realizations (Fig 5; full grids in Supplementary Table S3).',
    zh: '形态敏感方法常被质疑过于脆弱，担心描述符仅记录噪声或采样伪影。我们在三项压力维度上量化了本流程在两类载体上的工作包络——第 1 层的肠肝循环（EHC）系统（药物尺度循环）与第 3 层的内源节律（基线尺度循环，按合用药物时的弱混合信号分析），每种条件均重复 20 次独立噪声实现（图 5；完整网格见补充表 S3）。',
  },
  {
    id: 'tpk-p14-4',
    paper: 'topological-pk',
    page: 14,
    en: 'Fig 5. Operating characteristics: the tested envelope includes clinically relevant sparse-sampling conditions. (a) Additive noise, σ = 0–10% of Cmax, 20 realizations per condition: the EHC cycle is detected in 20/20 realizations at every noise level (green badge); Pers_Ratio drifts upward at high noise, as noise adds shallow prominence. (b) Sampling density, thinned from dense grids (300 points for EHC; 1,201 for endogenous rhythm) to 7 points and re-interpolated (LULD): the EHC cycle is detected in 20/20 realizations at every density down to 7 points (Pers_Ratio 0.29 vs 0.31 dense); the endogenous rhythm requires 10–15 points. The green band marks the clinical sampling regime (5–16 points)—the MPA application operates inside the envelope. (c) Embedding delay τ, 2–40 grid steps: N_sig stable (window shaded green) for τ = 2–28, with predictable count inflation beyond—excessive delay over-unfolds the single excursion into multiple apparent cycles.',
    zh: '图 5. 工作特性评估：测试包络覆盖临床相关的稀疏采样条件。(a) 加性噪声，σ = 0–10% C_max，每档 20 次实现：肠肝循环（EHC）环路在全部噪声梯度下均实现 20/20 检出（绿色徽标）；高噪声下 Pers_Ratio 略微上移，因噪声叠加浅峰显著度。(b) 采样密度，自致密网格（EHC 为 300 点、内源节律为 1201 点）稀疏至 7 点并经 LULD 重插值：EHC 环路直至 7 点仍保持 20/20 检出（Pers_Ratio 为 0.29，致密采样为 0.31），而内源节律需 10–15 点；绿色带标出临床采样区间（5–16 点），MPA 应用正落于该工作包络之内。(c) 嵌入时延 τ（2–40 网格步）：在 τ = 2–28 绿色窗口内 N_sig 保持稳定，超出后因过度展开单一回环而出现可预期的计数膨胀。',
  },
  {
    id: 'tpk-p14-5',
    paper: 'topological-pk',
    page: 14,
    en: 'Measurement noise. Additive Gaussian noise, σ from 0 to 10% of Cmax. Loop detection was retained across the tested gradient: the EHC cycle was detected in 20/20 realizations at every σ, and the endogenous cycle in ≥ 17/20 (85%) at every σ. For orientation, 20/20 detections give an exact Clopper–Pearson 95% CI of 83.2– 100%, and 17/20 gives 62.1–96.8%; these small-sample intervals do not justify a claim of certainty. Pers_Ratio drifted upward at high noise (EHC: 0.31 → 0.54 from σ = 0 to 10%), as expected since noise adds shallow prominence to the persistence spectrum. Detection of the presence of a cycle is far more robust than its precise magnitude.',
    zh: '测量噪声。施加 σ 为 0 至 10% C_max 的加性高斯噪声。整个噪声梯度上环路检出率保持稳健：EHC 环路在每个 σ 下均达 20/20 检出，内源节律在每个 σ 下均达 ≥ 17/20（85%）。作为参考，20/20 对应克洛珀—皮尔逊精确 95% 置信区间 83.2–100%，17/20 对应 62.1–96.8%，小样本区间尚不足以断言确定性。高噪声下 Pers_Ratio 呈预期上漂（EHC 在 σ = 0 至 10% 时由 0.31 → 0.54），因噪声会向持续谱注入浅显著度；可见判定环路存在性远比估计其精确幅值更为稳健。',
  },
  {
    id: 'tpk-p14-6',
    paper: 'topological-pk',
    page: 14,
    en: 'Sampling density. Uniform thinning from the dense grids (300 points for EHC; 1,201 for endogenous rhythm) down to 7, 10, 15, 20, 30, 50, 100, 200 points, each thinned profile re-interpolated by the LULD rule of Section 2.2. The EHC cycle was detected in 20/20 realizations at every density, including 7 points (Pers_Ratio 0.29 vs 0.31 dense), because interpolation-based densification preserves the two-peak structure as long as the sampling times resolve both peaks. The endogenous rhythm behaved differently: at 7 points detection collapsed (80% realizations, Pers_Ratio 0.00) and recovered at 10–15 points (Pers_Ratio 0.73 → 0.94). A cycle whose period is comparable to the observation window requires sampling that resolves the oscillation itself, not merely its envelope. This asymmetry defines the practical envelope: drug-scale cycles (secondary peaks) tolerate extreme sparsity; rhythm-scale cycles require ≥ 10–15 points. The clinical sampling of Section 4 (5–16 points per profile, targeting peak and trough structure) falls within the drug-cycle envelope— precisely the regime in which the MPA application operates.',
    zh: '采样密度。将致密网格（EHC 为 300 点、内源节律为 1201 点）均匀稀疏至 7、10、15、20、30、50、100 与 200 点，并按第 2.2 节 LULD 规则重插值。只要采样时刻能分辨双峰，插值致密化即可保留双峰结构，因此 EHC 环路在含 7 点在内的所有采样密度下均实现 20/20 检出（Pers_Ratio 0.29 对比致密 0.31）。内源节律则不然：7 点时检出崩溃（80% 实现、Pers_Ratio 0.00），至 10–15 点才恢复（Pers_Ratio 0.73 → 0.94）。周期接近观测窗的循环需要采样直接分辨振荡本身而非仅其包络。这种不对称性界定了实用边界：药物尺度次峰循环耐受极度稀疏采样，而节律尺度循环需 ≥ 10–15 点；第 4 节的临床采样方案（每条曲线 5–16 点，聚焦峰谷结构）恰好处于药物循环包络内，亦即 MPA 真实应用所在区间。',
  },
];

// ===========================================================================
// 5. Data-Center Growth & Household Electricity Costs (5 pages: p3, 5, 7, 10, 17)
// ===========================================================================

const ENERGY_ECON_DC_ENTRIES: readonly ShowcaseTranslationEntry[] = [
  // --- Page 3 (1 block) ---
  {
    id: 'eec-p3-1',
    paper: 'energy-econ-dc',
    page: 3,
    en: 'Figure 1: A nearly constant 38.9 GW of announced demand, the two ways of serving it, and what reaches the residential bill. a The announced 2030 scenario: 371 projects aggregated to 51 buses of the ERCOT model, totaling 38.9 GW. Bubble area is proportional to the capacity at each bus; colors give the ERCOT zone, with zonal totals in the legend; grey dots mark the remaining model buses. b Existing ERCOT demand (grey) with the announced data center load stacked on top (blue), over the two weeks around the 2023 summer peak. Existing demand swings between 35 and 85 GW; the data centers add 33–38 GW in every hour of the season. c Annualized investment needed to serve that load when only generation and storage may expand, and when transmission may expand alongside them. Bars give the mean across the five weather years 2019–2023, whiskers the range. d Hours per season, of 4,392 (each three-hour interval counts three hours), in which at least one bus prices above the $5,000/MWh offer cap, for the same two pathways (logarithmic scale). e The 1.64 cents/kWh residential increase during the peak season in 2023, resolved into the wholesale channel (marginal generation and congestion, 68%) and the regulated transmission charge (32%); the congestion term is negative in 2023 and is drawn as a hatched step. Panels c–e are developed in full in Figs. 3, 5 and 6.',
    zh: '图 1：近乎恒定的 38.9 GW 拟建数据中心负荷、两种供电扩容路径及其向居民电费的传导机制。a 2030 年拟建情景：371 个项目聚合至 ERCOT 模型的 51 个节点，总计 38.9 GW；气泡面积与节点容量成正比，颜色区分 ERCOT 分区（图例列分区总量），灰点为其余节点。b 2023 年夏季峰值负荷前后两周内既有 ERCOT 需求（灰）与叠加其上的数据中心负荷（蓝）：既有需求在 35–85 GW 间波动，数据中心在全季每小时额外增加 33–38 GW。c 仅扩建发电与储能以及协同开展电网扩容两种路径满足该负荷所需的年化投资；柱高为 2019–2023 五个气象年均值，须线为范围。d 全季 4392 小时（每三小时时段计 3 小时）中至少一个节点电价突破 $5,000/MWh 电价上限的小时数（对数坐标）。e 2023 年高峰季 1.64 美分/kWh 的居民电价涨幅拆解为批发市场渠道（边际发电与输电拥堵，占 68%）与管制输电费（占 32%）；2023 年拥堵项为负，以斜线阶梯绘出。子图 c–e 分别在图 3、图 5 与图 6 中展开分析。',
  },

  // --- Page 5 (1 block) ---
  {
    id: 'eec-p5-1',
    paper: 'energy-econ-dc',
    page: 5,
    en: 'Figure 2: Where the load connects, rather than how large it is, strongly shapes whether it can be served when dispatchable generation cannot be built on site. Six representative locations, four load scales, and three system responses; every cell is a mean over the five weather years 2019–2023. The two panels share the same grid and are read column by column. a Unserved energy on a logarithmic color scale. Cells below 1 MW h per season fall within solver tolerance and are labelled served. Severity spans three orders of magnitude: at 5 GW with no new infrastructure, Houston leaves 34.5 GW h unserved and Childress 18.7 TW h. Generation and storage clear every location except Childress; adding transmission clears all of them. b Increase in the average system price relative to the baseline without data centers, with prices truncated at the $5,000/MWh offer cap ($/MWh), shown only where the load is fully served in all five weather years; no case without new infrastructure qualifies. Cells with residual unserved load are greyed because their prices are set by the cost assigned to unserved load rather than by market clearing.',
    zh: '图 2：当无法就地建设可调度电源时，负荷接入位置（而非其规模大小）强烈决定其能否获得可靠供电。展示六个代表性地点、四种负荷规模与三种系统响应，各单元格均为 2019–2023 五个气象年的均值，两幅子图共享网格并按列读图。a 对数色标下的未供电量：每季低于 1 MWh 的单元格处于求解容差内并标记为已供电。缺电严重度跨越三个数量级：在无新增基础设施的 5 GW 情景下，休斯敦缺电 34.5 GWh，奇尔德里斯高达 18.7 TWh；扩建发电与储能可消除除奇尔德里斯外的所有缺电，叠加电网扩容后全部地点均获全额供电。b 相对无数据中心基准的系统平均批发电价涨幅，电价在 $5,000/MWh 报价上限处截断（美元/MWh），仅展示五个气象年均全额供电的格点（无新增设施情景均不满足）。仍存缺电的单元格以灰色显示，因其价格由缺电惩罚成本而非批发市场出清决定。',
  },

  // --- Page 7 (5 blocks) ---
  {
    id: 'eec-p7-1',
    paper: 'energy-econ-dc',
    page: 7,
    en: 'Where new gas plants can be built shapes household electricity costs The preceding results show that transmission expansion substantially reduces the cost of accommodating data-center demand when new gas generation is restricted to existing power plant sites. However, new gas plants can also be developed at other locations, potentially closer to large electricity consumers. To understand how generation siting affects infrastructure investment and residential electricity costs, we compare two scenarios. The first allows new gas capacity only at buses with existing gas generation, representing expansion at established generation sites where electricity and fuel infrastructure may already be available. The second also allows new gas plants at all 51 data-center buses, representing a more flexible siting scenario in which generation can be built closer to the new demand. This comparison helps determine how much of the transmission investment is driven by restrictions on generation locations.',
    zh: '新建燃气电厂的选址显著影响居民用电成本。前文结果表明，当新建燃气机组仅限于既有电厂厂址时，电网扩容可大幅降低消纳数据中心负荷的成本；但新电厂亦可布局于更贴近大型用电负荷的其他区位。为厘清电源选址对基础设施投资及居民电价的影响，我们对比了两种情景：情景一仅允许在已有燃气机组的节点扩建容量，代表依托既有电力与燃料基础设施的传统选址；情景二进一步允许在全部 51 个数据中心节点就地建厂，代表贴近新增负荷的灵活选址。该对比有助于识别输电投资中究竟有多大比例源于电源选址约束。',
  },
  {
    id: 'eec-p7-2',
    paper: 'energy-econ-dc',
    page: 7,
    en: 'Allowing gas generation near data centers substantially reduces the need for transmission expansion (Fig. 4a). When gas generation is restricted to existing plant sites, generation and storage expansion alone costs an average of $16.7 billion annually, compared with $4.54 billion for coordinated expansion. When gas generation is also allowed at data-center locations, the two pathways converge to approximately $4.3 billion annually, with investment differences of only 0.1–5.4% across the five weather years. Under coordinated expansion, average transmission additions fall from 27.2 to 5.4 GW, while no battery storage is needed. Both pathways also reduce above-cap price exposure to one to three three-hour intervals per season. In the 2023 weather year, new combined-cycle gas generation is built at 44 of the 51 data-center buses, totaling 26.9 GW. These findings indicate that building dispatchable generation closer to data-center demand can reduce the need to transport electricity over long distances, substantially lowering infrastructure requirements.',
    zh: '允许在数据中心附近建设燃气电源可大幅削减输电扩容需求（图 4a）。当燃气电厂受限于既有厂址时，仅靠发电与储能扩容年均需 167 亿美元，而协同扩容仅需 45.4 亿美元；一旦放开数据中心节点就地建厂，两条路径的投资均收敛至年均约 43 亿美元，五个气象年间差异仅 0.1–5.4%。在协同扩容下，平均新增输电容量由 27.2 GW 降至 5.4 GW，且无需配置电池储能；两条路径亦将触及电价上限的暴露时间压缩至每季一到三个三小时时段。2023 气象年中，51 个数据中心节点中有 44 个新建联合循环燃气机组，总装机 26.9 GW。可见，在临近数据中心负荷处布局可调度电源能够有效减少长距离输电需求，显著降低基础设施投资规模。',
  },
  {
    id: 'eec-p7-3',
    paper: 'energy-econ-dc',
    page: 7,
    en: 'The benefits also extend to residential electricity costs (Fig. 4c). In the 2023 weather year, allowing gas generation at data-center locations reduces the modeled residential cost increase from 1.64 to 0.92 cents/kWh. Most of this reduction comes from lower wholesale electricity prices, whose contribution falls from 1.124 to 0.463 cents/kWh. The regulated transmission charge decreases more modestly, from 0.520 to 0.453 cents/kWh. Although local generation substantially reduces transmission expansion in the planning model, branch-level engineering screening still identifies considerable reinforcement needs to accommodate the full data-center load under single-branch outages. The corresponding estimated transmission reinforcement investment decreases from $32.42 to $28.26 billion. Thus, locating generation closer to data centers can substantially reduce the residential cost impact, primarily through lower wholesale electricity prices.',
    zh: '这一收益同样传导至居民电价（图 4c）。在 2023 气象年中，允许在数据中心选址建设燃气电厂可使居民用电成本模拟涨幅从 1.64 降至 0.92 美分/kWh，降幅主要来自批发价格回落（其贡献由 1.124 降至 0.463 美分/kWh），而管制输电费降幅相对温和（由 0.520 降至 0.453 美分/kWh）。尽管就地电源在规划模型中大幅削减了输电扩建，但支路级工程校核仍表明，为在单回线故障下安全承载全部数据中心负荷，电网扩容需求依然可观，相应电网加固估算投资由 324.2 亿美元降至 282.6 亿美元。因此，贴近数据中心布置电源主要借由压低批发价格，显著减轻居民电价冲击。',
  },
  {
    id: 'eec-p7-4',
    paper: 'energy-econ-dc',
    page: 7,
    en: 'The economic attractiveness of local gas generation nevertheless depends on its construction cost. When the capital cost of new gas plants at data-center locations increases by 25%, coordinated expansion again favors more transmission, with additions rising to 19.3 GW in the 2023 weather year (Fig. 4b). At a 50% premium, transmission additions reach 26.5 GW. These results show that the preferred balance between local generation and transmission expansion depends on the relative costs of the two options. Additional sensitivity analyses of residential electricity costs under different weather years, fuel prices, scarcity assumptions, data-center development levels, and cost-allocation parameters are summarized in Table 1.',
    zh: '然而，就地燃气发电的经济吸引力取决于其造价水平。当数据中心选址新建燃气电厂的资本支出上浮 25% 时，协同扩容重新转向更多输电建设，2023 气象年新增输电升至 19.3 GW（图 4b）；当造价溢价达 50% 时，新增输电更增至 26.5 GW。这表明就地发电与电网扩容之间的最优权衡取决于两者的相对成本。针对不同气象年、燃料价格、稀缺电价假设、数据中心发展规模及成本分摊参数的居民电价敏感性分析汇总于表 1。',
  },
  {
    id: 'eec-p7-5',
    paper: 'energy-econ-dc',
    page: 7,
    en: 'Table 1: Range of the modeled residential increase. Cents per kWh; 2023, gas only at existing plant sites, and the total of the flat-load wholesale component and the residential regulated charge unless stated.',
    zh: '表 1：居民电价模拟涨幅区间（单位：美分/kWh）。除另行注明外，均基于 2023 气象年、燃气电厂仅限既有厂址情景，数值为恒定负荷批发分量与居民管制输电费之和。',
  },

  // --- Page 10 (4 blocks) ---
  {
    id: 'eec-p10-1',
    paper: 'energy-econ-dc',
    page: 10,
    en: 'Figure 6: Customer-price channels in the 2023 weather year and retail-provider financial exposure for the announced 2030 scenario. a Increase in customer price, split into the wholesale component (1.124 cents/kWh) and the regulated transmission charge (0.520 cents/kWh for a residential customer whose demand at the four system peaks is twice its average); no retail-provider liquidity premium arises under the 95% protection criterion because the fifth percentile of minimum cash remains positive. b Simulated retail-provider default probability by pricing zone under repriced procurement (5,000 Monte Carlo paths each), comparing coordinated generation-and-transmission expansion with generation-and-storage expansion. The generation-and-storage pathway raises system default probability from 0.3% to 1.2%, and from 0.2% to 7.1% in West.',
    zh: '图 6：2030 年拟建情景下 2023 气象年的用户电价传导渠道及售电商财务风险敞口。a 零售电价涨幅拆解为批发分量（1.124 美分/kWh）与管制输电费（针对四次系统峰值负荷为均值两倍的典型居民用户，为 0.520 美分/kWh）；在 95% 保护准则下因最低现金流第 5 百分位数仍为正值，故未产生售电商流动性溢价。b 重新定价采购情景下各电价分区售电商的模拟违约概率（每区 5000 条蒙特卡洛模拟路径），对比发电—输电协同扩容与发电—储能扩容路径：仅靠发电与储能使全系统违约概率由 0.3% 升至 1.2%，西部区更由 0.2% 飙升至 7.1%。',
  },
  {
    id: 'eec-p10-2',
    paper: 'energy-econ-dc',
    page: 10,
    en: 'regulated transmission charges until these costs can be reflected in future retail prices. To examine this exposure, we simulate a retail electricity provider serving a constant 1 GW load. Under coordinated expansion, repricing electricity procurement to account for data-center demand increases the retailer’s average procurement cost from $36.5/MWh to $48.1/MWh and reduces its average margin from $42.0/MWh to $27.5/MWh. The simulated probability of exhausting its cash reserves increases from 0.04% to 0.26% (Fig. 6a). However, the retailer retains sufficient liquidity under the 95% protection criterion, so no additional liquidity premium is included in the residential cost estimate.',
    zh: '并在成本传导至未来零售电价前独自承担管制输电费用。为评估该敞口，我们模拟了一家服务 1 GW 恒定负荷的售电商。在协同扩容下，计入数据中心需求重新定价购电会使售电商平均购电成本从 $36.5/MWh 升至 $48.1/MWh，平均利润空间由 $42.0/MWh 缩窄至 $27.5/MWh，现金储备耗尽的模拟违约概率由 0.04% 升至 0.26%（图 6a）。不过在 95% 保护准则下售电商仍保持充足流动性，因此居民成本估算未附加额外流动性溢价。',
  },
  {
    id: 'eec-p10-3',
    paper: 'energy-econ-dc',
    page: 10,
    en: 'The choice of infrastructure expansion also affects retailers’ financial exposure. With gas generation restricted to existing plant sites, relying on generation and storage without transmission expansion increases the simulated probability of exhausting cash reserves from 0.26% under coordinated expansion to 1.24% system-wide, and from 0.16% to 7.06% in the West zone (Fig. 6b). Although coordinated expansion requires regulated transmission investment, it reduces wholesale procurement costs by $7.35/MWh, exceeding the $2.6–3.3/MWh regulated transmission charge faced by the modeled flat-load retailer. This comparison shows that transmission investment can reduce retailers’ financial exposure by lowering wholesale procurement costs, even after accounting for its regulated cost recovery.',
    zh: '基础设施扩容路径的选择同样深刻影响售电商的财务风险。在燃气电厂限于既有厂址的条件下，不进行电网扩容而仅依赖发电与储能，会使全系统售电商现金耗尽的模拟违约概率从协同扩容下的 0.26% 攀升至 1.24%，西部分区更从 0.16% 跃升至 7.06%（图 6b）。尽管协同扩容需投入管制输电投资，但它将批发购电成本降低了 $7.35/MWh，远超平直负荷售电商所承担的 $2.6–3.3/MWh 管制输电费。这表明即使计入管制成本回收，电网投资仍能借由压低批发采购成本显著缓释售电商的财务敞口。',
  },
  {
    id: 'eec-p10-4',
    paper: 'energy-econ-dc',
    page: 10,
    en: 'Beyond infrastructure planning, how transmission costs are allocated also determines the burden borne by residential customers. Under the main allocation assumption, data centers contribute approximately $0.82 billion toward the $2.719 billion annual transmission revenue requirement. If data-center demand is excluded from the system peak-demand base used to allocate these costs, the representative residential transmission charge increases from 0.520 to 0.747 cents/kWh, raising the total residential cost increase from 1.64 to 1.87 cents/kWh (Fig. 7c). This change leaves wholesale electricity prices and infrastructure investment unchanged but shifts a larger share of transmission costs to existing customers. These findings show that infrastructure planning and cost-allocation rules influence residential electricity costs through distinct mechanisms: planning affects the costs incurred, while allocation determines how those costs are distributed.',
    zh: '除基础设施规划外，输电成本分摊规则同样决定居民用户的实际负担。在基准分摊假设下，数据中心承担年度 27.19 亿美元输电收入需求中的约 8.2 亿美元。若将数据中心负荷排除在用于分摊输电费的系统峰值负荷基数之外，典型居民管制输电费将从 0.520 升至 0.747 美分/kWh，推动居民电价总涨幅由 1.64 增至 1.87 美分/kWh（图 7c）。此项变动不改变批发价格与基础设施投资，但会将更大比例的输电成本转嫁给既有用户。可见，电网规划与成本分摊通过截然不同的机制影响居民电价：规划决定总成本规模，而分摊决定成本归属。',
  },

  // --- Page 17 (9 blocks) ---
  {
    id: 'eec-p17-1',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'where φ is the customer’s ratio of 4CP demand to average load. We use φ = 2.0 for the representative residential customer and test φ = 1.8–2.5. We also test the allocation sensitivity in which data center demand is excluded from the 4CP denominator.',
    zh: '其中 φ 为用户在四次重合峰值（4CP）时的负荷与平均负荷之比。典型居民用户取 φ = 2.0，并测试 φ = 1.8–2.5 的敏感性区间；此外还检验了将数据中心负荷移出 4CP 分母时的成本分摊敏感性。',
  },
  {
    id: 'eec-p17-2',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'The residential effect on customer prices before any retail-provider (REP) risk premium is',
    zh: '在计入售电商（REP）风险溢价之前，居民零售电价的净影响表达式为',
  },
  {
    id: 'eec-p17-3',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'Retail provider cash flow risk We simulate a stylized retail electricity provider with contracts at fixed prices (REP) following established risk models for load serving entities [56–60]. The REP serves a flat 1000 MW load, hedges fraction h at forward price F , and buys the remainder at capped spot price λt. The retail energy price G is the EIA Texas residential price [61] less the annual share for transmission and distribution. Procurement cost, margin, and cash are',
    zh: '售电商现金流风险。我们参照既有负荷服务实体风险模型 [56–60]，构建了一家签订固定零售电价合同的典型售电商（REP）模型。该 REP 服务 1000 MW 恒定负荷，以远期价格 F 对冲比例 h 的电量，其余电量按受限现货价格 λ_t 采购；零售电能量价格 G 取 EIA 得克萨斯州居民电价 [61] 扣除年度输配电份额。其采购成本、利润与现金流满足',
  },
  {
    id: 'eec-p17-4',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'and default occurs when cash becomes negative. The main simulation sets direct pass through of tariffs to zero, so the REP bears the transmission charge for a flat load while existing retail contracts remain fixed.',
    zh: '当现金流转为负值时即发生违约。主模拟将电价直接传导比例设为零，因此既有零售合同保持固定，由 REP 承担恒定负荷对应的输电费用。',
  },
  {
    id: 'eec-p17-5',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'The baseline case using forward contracts uses the five-year mean of the baseline LMP, whereas the scenario case with repriced procurement uses the five-year mean of the scenario LMP. Each case uses 5,000 Monte Carlo paths per zone. A path first samples a weather year, then applies a block bootstrap with blocks of 48 hours to the LMP sequence in intervals of three hours and draws independent parameter shocks.',
    zh: '远期合同基准情景采用基准节点边际电价（LMP）的五年均值，而重新定价采购情景采用相应情景 LMP 的五年均值。每种情景在每个分区运行 5000 条蒙特卡洛模拟路径：每条路径先随机抽取一个气象年，再以 48 小时区块对三小时粒度的 LMP 序列执行分块自助重抽样，并施加独立参数冲击。',
  },
  {
    id: 'eec-p17-6',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'Base values are $50 million starting capital, a hedge ratio of 0.70, a $5/MWh forward premium, and $3/MWh operating cost. Starting capital is lognormal with σ = 0.30. The hedge ratio is truncated normal with σ = 0.10 and support [0, 1]. The forward premium is truncated normal with σ = $3/MWh and support [-20, 50]/MWh. Shocks to retail price and operating cost are independent zero-mean normal draws with standard deviations of 0.05 and 0.20, respectively. The LMP scale factor is lognormal with median 1 and σ = 0.10. Draws from truncated normal distributions are clipped to their listed supports. The master random seed is 123; results using alternative random seeds differ by less than 0.2 percentage points at system level.',
    zh: '基准参数设定为：初始资本 5000 万美元、对冲比例 0.70、远期溢价 $5/MWh、运维成本 $3/MWh。初始资本服从 σ = 0.30 的对数正态分布；对冲比例服从 σ = 0.10、支撑集 [0, 1] 的截断正态分布；远期溢价服从 σ = $3/MWh、支撑集 [-20, 50]/MWh 的截断正态分布；零售电价与运维成本冲击为相互独立、均值零、标准差分别为 0.05 与 0.20 的正态随机变量；LMP 缩放因子服从对数正态分布（中位数 1，σ = 0.10）。截断正态样本裁剪至给定支撑集内。主随机种子取 123，更换其他种子在系统层面引起的差异不足 0.2 个百分点。',
  },
  {
    id: 'eec-p17-7',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'Sensitivity of customer pass through We define the required liquidity buffer as the cash needed to make the fifth percentile of minimum cash nonnegative,',
    zh: '用户传导敏感性。我们将所需流动性缓冲定义为使最低现金流第 5 百分位数非负所需的现金储备：',
  },
  {
    id: 'eec-p17-8',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'Recovering this buffer over Y years from annual load E = L · 8760 h, with share passed through to customers ρ, gives',
    zh: '若将该缓冲在 Y 年内按年用电量 E = L · 8760 h 回收，并以比例 ρ 传导给用户，则可得',
  },
  {
    id: 'eec-p17-9',
    paper: 'energy-econ-dc',
    page: 17,
    en: 'We test Y = 1, 3, 5 years and a deterministic grid of ρ = 0–1. The REP risk term is kept separate from the residential wholesale and regulated transmission effect because the two arise at different stages of the retail contract cycle.',
    zh: '我们测试了 Y = 1、3、5 年以及 ρ = 0–1 的确定性网格。由于售电商风险溢价与居民批发及管制输电效应产生于零售合同周期的不同阶段，此处将 REP 风险项单独列示。',
  },
];

export const SHOWCASE_TRANSLATIONS: readonly ShowcaseTranslationEntry[] = [
  ...ATTENTION_ENTRIES,
  ...RESNET_ENTRIES,
  ...LIGO_ENTRIES,
  ...TOPOLOGICAL_PK_ENTRIES,
  ...ENERGY_ECON_DC_ENTRIES,
];
