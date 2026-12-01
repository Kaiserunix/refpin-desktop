import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import clsx from 'clsx';
import {
  AlertCircle,
  ArrowUpRight,
  BookMarked,
  BookOpen,
  BookOpenText,
  Check,
  Copy,
  Database,
  History,
  Lightbulb,
  Loader2,
  Lock,
  LockOpen,
  MapPin,
  Pin,
  RefreshCw,
  Settings,
  Sigma,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type {
  AcademicDomain,
  DomainCandidate,
  ExplainTargetRequest,
  PaperTermRecord,
  TermLookupPayload,
} from '../../domain/desktop';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { glossaryPinId } from '../../engine/backlinks';
import { getCachedPageLines, type CompactTextLine } from '../../engine/pageLinesCache';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import { streamExplainTarget } from '../../services/aiExplainer';
import { isProfileReadyForTranslation } from '../../services/desktopTranslator';
import { mentionsTerm } from '../../services/explanationContext';
import {
  formatOfflineIntuition,
  formatOfflineSummaryEn,
  getDomainLabel,
  lookupTermDefinition,
  type TermDefinitionRecord,
} from '../../services/termDefinitions';
import { splitTextWithInlineMath } from '../../services/translationTokens';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import { useTranslationStore } from '../../state/translationStore';
import type {
  GlossaryEntry,
  GlossaryMention,
  NormalizedRect,
  PinnedItem,
} from '../../types/paper';
import { InlineMath, normalizeMathSymbol } from '../reader/InlineMath';

export interface TermInspectorPaneProps {
  tabId?: string;
  glossaryMap?: Record<string, GlossaryEntry>;
  glossaryMentionsByPage?: Record<number, GlossaryMention[]>;
  backlinksMap?: Record<
    string,
    Array<{ pageNumber: number; rect: NormalizedRect; rawText?: string; citationId?: string }>
  >;
  paperHash?: string | null;
  paperTitle?: string;
  activeDomains?: DomainCandidate[];
  onRetranslateTerm?: (term: string) => void;
  onJump: (pageNumber: number, rect?: NormalizedRect) => void;
  onPinGlossary?: (entry: GlossaryEntry) => void;
  onPinTerm?: (entry: GlossaryEntry) => void;
  onOpenSettings?: () => void;
  onClose?: () => void;
}

export interface TermMentionItem {
  id: string;
  pageNumber: number;
  rect: NormalizedRect;
  snippet: string;
  source: 'glossary' | 'backlink' | 'translation' | 'lines';
}

const DOMAIN_LABEL_KEYS = {
  nlp: 'terms.domain.nlp',
  cv: 'terms.domain.cv',
  physics: 'terms.domain.physics',
  ee_power: 'terms.domain.ee_power',
  econ_finance: 'terms.domain.econ_finance',
  bio_pharma: 'terms.domain.bio_pharma',
  math: 'terms.domain.math',
  general: 'terms.domain.general',
} as const satisfies Record<AcademicDomain, `terms.domain.${AcademicDomain}`>;

const DEFAULT_PIN_RECT: NormalizedRect = { x: 0.08, y: 0.1, width: 0.24, height: 0.03 };
const EMPTY_GLOSSARY_MAP: Record<string, GlossaryEntry> = {};
const EMPTY_MENTIONS_BY_PAGE: Record<number, GlossaryMention[]> = {};
const EMPTY_BACKLINKS_MAP: Record<
  string,
  Array<{ pageNumber: number; rect: NormalizedRect; rawText?: string; citationId?: string }>
> = {};
const EMPTY_TERM_HISTORY: TermLookupPayload[] = [];
const EMPTY_PINNED_ITEMS: PinnedItem[] = [];
const EMPTY_PAPER_TERMS: PaperTermRecord[] = [];
const HAN_RE = /\p{Script=Han}/u;
const PURE_HAN_RE = /^[\p{Script=Han}]+$/u;
const SHORT_UPPER_ACRONYM_RE = /^[A-Z0-9]{1,3}$/;
const INITIAL_MENTIONS_LIMIT = 12;

function pickFirstNonHan(...candidates: Array<string | undefined>): string {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && !HAN_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return '';
}

type TermMarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'blockquote'; lines: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'paragraph'; text: string };

function normalizeFoldedText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ');
}

function matchesBoundarySafe(haystack: string, needle: string): boolean {
  const trimmed = needle.trim();
  if (!haystack || !trimmed) return false;
  if (PURE_HAN_RE.test(trimmed)) {
    return haystack.includes(trimmed);
  }
  if (trimmed.length === 1 || SHORT_UPPER_ACRONYM_RE.test(trimmed)) {
    return mentionsTerm(haystack, trimmed);
  }
  if (mentionsTerm(haystack, trimmed)) return true;
  if (mentionsTerm(haystack.toLowerCase(), trimmed.toLowerCase())) return true;
  if (trimmed.includes('_') || trimmed.includes('^') || trimmed.includes('{')) {
    const normalizedNeedle = normalizeMathSymbol(trimmed);
    if (normalizedNeedle) {
      if (normalizedNeedle !== trimmed && mentionsTerm(haystack, normalizedNeedle)) {
        return true;
      }
      if (haystack.includes('{')) {
        const unwrappedHaystack = haystack.replace(
          /([_^])\{([A-Za-z0-9α-ωΑ-Ω⊙]+)\}/g,
          '$1$2',
        );
        if (mentionsTerm(unwrappedHaystack, normalizedNeedle)) {
          return true;
        }
      }
    }
  }
  return false;
}

function renderTextWithMath(text: string): ReactNode {
  if (!text) return null;
  const parts = splitTextWithInlineMath(text);
  if (parts.length <= 1 && parts[0]?.kind === 'text') {
    return text;
  }
  return parts.map((part, idx) =>
    part.kind === 'math' ? (
      <InlineMath key={idx} text={part.text} />
    ) : (
      <Fragment key={idx}>{part.text}</Fragment>
    ),
  );
}

function buildSnippetAround(text: string, needles: string[], maxLen = 88): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;

  const lower = clean.toLowerCase();
  let matchIdx = -1;
  for (const needle of needles) {
    const trimmed = needle.trim();
    if (!trimmed) continue;
    const exactIdx = clean.indexOf(trimmed);
    if (exactIdx >= 0) {
      matchIdx = exactIdx;
      break;
    }
    if (trimmed.length > 1 && !SHORT_UPPER_ACRONYM_RE.test(trimmed)) {
      const ciIdx = lower.indexOf(trimmed.toLowerCase());
      if (ciIdx >= 0) {
        matchIdx = ciIdx;
        break;
      }
    }
  }

  if (matchIdx < 0) {
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const start = Math.max(0, Math.min(clean.length - maxLen, matchIdx - Math.floor(maxLen * 0.32)));
  const sliced = clean.slice(start, start + maxLen).trim();
  return `${start > 0 ? '…' : ''}${sliced}${start + maxLen < clean.length ? '…' : ''}`;
}

export function findInPaperGlossaryEntry(
  activeTerm: TermLookupPayload,
  glossaryMap: Record<string, GlossaryEntry>,
  def: TermDefinitionRecord | null,
): GlossaryEntry | null {
  const entries = Object.values(glossaryMap);
  if (activeTerm.glossaryEntry) {
    const exact = entries.find(
      (entry) =>
        entry.term.toLowerCase() === activeTerm.glossaryEntry!.term.toLowerCase() &&
        entry.definedPage === activeTerm.glossaryEntry!.definedPage,
    );
    return exact ?? activeTerm.glossaryEntry;
  }

  if (entries.length === 0) return null;

  const textCandidates = new Set<string>();
  const symbolCandidates = new Set<string>();

  const pushCandidate = (raw?: string) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    textCandidates.add(normalizeFoldedText(trimmed));
    const sym = normalizeMathSymbol(trimmed);
    if (sym) symbolCandidates.add(sym.toLowerCase());
  };

  pushCandidate(activeTerm.symbol);
  pushCandidate(activeTerm.en);
  pushCandidate(activeTerm.zh);
  if (def && !def.id.startsWith('glossary:')) {
    pushCandidate(def.en);
    pushCandidate(def.zh);
    for (const alias of def.aliases ?? []) {
      pushCandidate(alias);
    }
  }

  // Pass 1: exact case-insensitive match on term or normalized math symbol
  for (const entry of entries) {
    const termNorm = normalizeFoldedText(entry.term);
    const termSym = normalizeMathSymbol(entry.term).toLowerCase();
    if (textCandidates.has(termNorm) || (termSym && symbolCandidates.has(termSym))) {
      return entry;
    }
  }

  // Pass 2: exact match on expansion
  for (const entry of entries) {
    const expNorm = normalizeFoldedText(entry.expansion);
    if (expNorm && textCandidates.has(expNorm)) {
      return entry;
    }
  }

  // Pass 3: clean containment match for multi-word expansions (e.g. `Multi-Head Attention` vs `multi-head attention`)
  for (const entry of entries) {
    const expNorm = normalizeFoldedText(entry.expansion);
    if (!expNorm || expNorm.length < 4) continue;
    for (const candidate of textCandidates) {
      if (candidate.length >= 4 && (expNorm === candidate || expNorm.includes(candidate))) {
        return entry;
      }
    }
  }

  return null;
}

function rectsOverlapOrNear(a: NormalizedRect, b: NormalizedRect): boolean {
  const aZero = a.width === 0 && a.height === 0 && a.x === 0 && a.y === 0;
  const bZero = b.width === 0 && b.height === 0 && b.x === 0 && b.y === 0;
  if (aZero || bZero) return false;

  const yClose = Math.abs(a.y - b.y) < 0.032;
  const xOverlap =
    a.x <= b.x + Math.max(b.width, 0.12) + 0.04 &&
    b.x <= a.x + Math.max(a.width, 0.12) + 0.04;
  if (yClose && xOverlap) return true;

  const aContainsB =
    b.y >= a.y - 0.012 &&
    b.y <= a.y + Math.max(a.height, 0.03) + 0.012 &&
    b.x >= a.x - 0.04 &&
    b.x <= a.x + Math.max(a.width, 0.2) + 0.04;
  if (aContainsB) return true;

  const bContainsA =
    a.y >= b.y - 0.012 &&
    a.y <= b.y + Math.max(b.height, 0.03) + 0.012 &&
    a.x >= b.x - 0.04 &&
    a.x <= b.x + Math.max(b.width, 0.2) + 0.04;
  return bContainsA;
}

function findLineSnippetNear(
  linesByPage: Record<number, CompactTextLine[]> | undefined,
  pageNumber: number,
  rect: NormalizedRect,
  needles: string[],
  fallback: string,
): string {
  const lines = linesByPage?.[pageNumber];
  if (!lines?.length) return fallback;
  let best: CompactTextLine | null = null;
  let bestDist = Infinity;
  for (const line of lines) {
    const dy = Math.abs(line.rect.y - rect.y);
    if (dy < bestDist) {
      bestDist = dy;
      best = line;
    }
  }
  if (best && bestDist <= 0.045 && best.text.trim().length > fallback.trim().length) {
    return buildSnippetAround(best.text, needles, 88);
  }
  return fallback;
}

export function collectTermMentions(params: {
  activeTerm: TermLookupPayload;
  matchedGlossary: GlossaryEntry | null;
  def: TermDefinitionRecord | null;
  glossaryMentionsByPage: Record<number, GlossaryMention[]>;
  backlinksMap: Record<
    string,
    Array<{ pageNumber: number; rect: NormalizedRect; rawText?: string; citationId?: string }>
  >;
  blocksByPage?: Record<number, TranslatedBlock[]>;
  cachedLinesByPage?: Record<number, CompactTextLine[]>;
  locale: 'zh' | 'en';
}): TermMentionItem[] {
  const {
    activeTerm,
    matchedGlossary,
    def,
    glossaryMentionsByPage,
    backlinksMap,
    blocksByPage,
    cachedLinesByPage,
    locale,
  } = params;

  const targetTermIds = new Set<string>();
  if (activeTerm.termId?.trim()) targetTermIds.add(activeTerm.termId.trim());
  if (def && !def.id.startsWith('glossary:')) targetTermIds.add(def.id);

  const glossaryTermsLower = new Set<string>();
  const addGlossaryKey = (raw?: string) => {
    const t = raw?.trim().toLowerCase();
    if (t) glossaryTermsLower.add(t);
  };
  addGlossaryKey(matchedGlossary?.term);
  addGlossaryKey(activeTerm.glossaryEntry?.term);
  addGlossaryKey(activeTerm.symbol);
  if (activeTerm.en.trim().length <= 12) addGlossaryKey(activeTerm.en);

  const symbolNormSet = new Set<string>();
  const addSymbolNorm = (raw?: string) => {
    const norm = normalizeMathSymbol(raw ?? '');
    if (norm) symbolNormSet.add(norm);
  };
  if (activeTerm.sourceKind === 'math' || def?.isSymbol) {
    addSymbolNorm(activeTerm.symbol);
    addSymbolNorm(activeTerm.en);
    if (def?.en) addSymbolNorm(def.en);
    for (const alias of def?.aliases ?? []) addSymbolNorm(alias);
  }

  const needlesSet = new Set<string>();
  const addNeedle = (raw?: string, allowSingle = false) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    if (trimmed.length === 1 && !allowSingle && !HAN_RE.test(trimmed)) return;
    needlesSet.add(trimmed);
  };

  const isMath = activeTerm.sourceKind === 'math' || Boolean(def?.isSymbol);
  addNeedle(activeTerm.zh, false);
  addNeedle(activeTerm.en, isMath);
  addNeedle(activeTerm.symbol, true);
  addNeedle(matchedGlossary?.term, true);
  if (matchedGlossary?.expansion && matchedGlossary.expansion.trim().length >= 3) {
    addNeedle(matchedGlossary.expansion, false);
  }
  if (def && !def.id.startsWith('glossary:')) {
    addNeedle(def.zh, false);
    addNeedle(def.en, Boolean(def.isSymbol));
    for (const alias of def.aliases ?? []) {
      if (alias.trim().length >= 2) addNeedle(alias, false);
    }
  }

  const needles = Array.from(needlesSet);
  const rawMentions: TermMentionItem[] = [];

  // 1. glossaryMentionsByPage
  for (const mentions of Object.values(glossaryMentionsByPage)) {
    for (const mention of mentions) {
      const termMatch = glossaryTermsLower.has(mention.term.trim().toLowerCase());
      const rawMatch = needles.some((n) => matchesBoundarySafe(mention.rawText, n));
      if (!termMatch && !rawMatch) continue;
      const snippet = findLineSnippetNear(
        cachedLinesByPage,
        mention.pageNumber,
        mention.rect,
        needles,
        mention.rawText || mention.term,
      );
      rawMentions.push({
        id: `gm:${mention.id}`,
        pageNumber: mention.pageNumber,
        rect: mention.rect,
        snippet,
        source: 'glossary',
      });
    }
  }

  // 2. backlinksMap (glossary pin keys `term-<name>`)
  const backlinkKeys = new Set<string>();
  for (const key of Object.keys(backlinksMap)) {
    if (!key.startsWith('term-')) continue;
    const rawTerm = key.slice('term-'.length);
    if (
      glossaryTermsLower.has(rawTerm.toLowerCase()) ||
      (matchedGlossary && key === glossaryPinId(matchedGlossary.term)) ||
      (activeTerm.symbol && key === glossaryPinId(activeTerm.symbol))
    ) {
      backlinkKeys.add(key);
    }
  }
  for (const key of backlinkKeys) {
    const links = backlinksMap[key] ?? [];
    for (let i = 0; i < links.length; i += 1) {
      const link = links[i];
      const fallback = link.rawText?.trim() || key.slice('term-'.length);
      const snippet = findLineSnippetNear(
        cachedLinesByPage,
        link.pageNumber,
        link.rect,
        needles,
        fallback,
      );
      rawMentions.push({
        id: `bl:${link.citationId ?? `${key}-${link.pageNumber}-${i}`}`,
        pageNumber: link.pageNumber,
        rect: link.rect,
        snippet,
        source: 'backlink',
      });
    }
  }

  // 3. useTranslationStore blocks (segments, translated, source text)
  if (blocksByPage) {
    for (const blocks of Object.values(blocksByPage)) {
      for (const block of blocks) {
        let matched = false;
        if (block.segments?.length) {
          for (const seg of block.segments) {
            if (seg.kind === 'ruby') {
              if (
                (seg.termId && targetTermIds.has(seg.termId)) ||
                needles.some(
                  (n) => matchesBoundarySafe(seg.text, n) || matchesBoundarySafe(seg.ruby, n),
                )
              ) {
                matched = true;
                break;
              }
            } else if (seg.kind === 'glossary') {
              if (
                (seg.termId && targetTermIds.has(seg.termId)) ||
                glossaryTermsLower.has(seg.term.toLowerCase()) ||
                needles.some(
                  (n) =>
                    matchesBoundarySafe(seg.label, n) ||
                    (seg.ruby ? matchesBoundarySafe(seg.ruby, n) : false),
                )
              ) {
                matched = true;
                break;
              }
            } else if (seg.kind === 'math') {
              const segSym = normalizeMathSymbol(seg.text);
              if (
                (segSym && symbolNormSet.has(segSym)) ||
                needles.some((n) => matchesBoundarySafe(seg.text, n))
              ) {
                matched = true;
                break;
              }
            }
          }
        }

        if (!matched && block.translated) {
          matched = needles.some((n) => matchesBoundarySafe(block.translated!, n));
        }
        if (!matched && block.text) {
          matched = needles.some((n) => matchesBoundarySafe(block.text, n));
        }

        if (matched) {
          const preferredText =
            locale === 'zh'
              ? block.translated?.trim() || block.text
              : block.text || block.translated?.trim() || '';
          const snippet = buildSnippetAround(preferredText, needles, 88);
          rawMentions.push({
            id: `tr:${block.pageNumber}:${block.id}`,
            pageNumber: block.pageNumber,
            rect: block.rect,
            snippet,
            source: 'translation',
          });
        }
      }
    }
  }

  // 4. getCachedPageLines fallback / enrichment
  if (cachedLinesByPage) {
    for (const lines of Object.values(cachedLinesByPage)) {
      for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx];
        if (!line.text.trim()) continue;
        if (!needles.some((n) => matchesBoundarySafe(line.text, n))) continue;
        rawMentions.push({
          id: `ln:${line.pageNumber}:${idx}`,
          pageNumber: line.pageNumber,
          rect: line.rect,
          snippet: buildSnippetAround(line.text, needles, 88),
          source: 'lines',
        });
      }
    }
  }

  // Deduplicate by pageNumber + overlapping/nearby rect (keeping richer snippet & tighter rect)
  const deduped: TermMentionItem[] = [];
  for (const item of rawMentions) {
    const existingIdx = deduped.findIndex(
      (prev) => prev.pageNumber === item.pageNumber && rectsOverlapOrNear(prev.rect, item.rect),
    );
    if (existingIdx < 0) {
      deduped.push(item);
      continue;
    }
    const existing = deduped[existingIdx];
    const shouldUpgradeSnippet =
      item.snippet.length > existing.snippet.length + 8 ||
      (existing.source === 'lines' && item.source === 'translation');
    if (shouldUpgradeSnippet) {
      deduped[existingIdx] = {
        ...existing,
        snippet: item.snippet,
      };
    }
  }

  deduped.sort(
    (a, b) => a.pageNumber - b.pageNumber || a.rect.y - b.rect.y || a.rect.x - b.rect.x,
  );
  return deduped;
}

/**
 * Pure-React inline markdown tokenizer supporting bold, italic, inline code,
 * and `$...$` math spans rendered via `<InlineMath />`.
 */
function renderInlineTermMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(`[^`\n]+`|\*\*[^\s*\n](?:[^*\n]*[^\s*\n])?\*\*|__[^\s_\n](?:[^_\n]*[^\s_\n])?__|\$[^\s$\n](?:[^$\n]*[^\s$\n])?\$|\*[^\s*\n](?:[^*\n]*[^\s*\n])?\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-1 py-0.5 font-mono text-[0.9em] text-paper-ink"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(
        <strong key={key++} className="font-semibold text-paper-ink">
          {renderInlineTermMarkdown(token.slice(2, -2))}
        </strong>,
      );
    } else if (token.startsWith('$') && token.endsWith('$')) {
      nodes.push(
        <span
          key={key++}
          className="mx-0.5 inline-block rounded bg-[var(--amber-soft)] px-1 py-0.5 text-paper-goldtext"
        >
          <InlineMath text={token.slice(1, -1)} />
        </span>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseTermMarkdownBlocks(raw: string): TermMarkdownBlock[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: TermMarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines });
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        /^#{1,4}\s+/.test(next) ||
        next.startsWith('>') ||
        /^[-*•]\s+/.test(next) ||
        /^\d+[.)]\s+/.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function TermMarkdownView({ content }: { content: string }) {
  const blocks = useMemo(() => parseTermMarkdownBlocks(content), [content]);

  return (
    <div className="space-y-2 text-[12.5px] leading-[1.7] text-[var(--paper-ink-2)]">
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'heading':
            return (
              <h4
                key={idx}
                className={clsx(
                  'font-semibold tracking-tight text-paper-ink',
                  block.level <= 2 ? 'pt-1 text-[13px]' : 'text-xs',
                )}
              >
                {renderInlineTermMarkdown(block.text)}
              </h4>
            );
          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-paper-gold py-0.5 pl-3 text-[11.5px] leading-relaxed text-[var(--paper-ink-2)]"
              >
                {block.lines.map((line, lIdx) => (
                  <p key={lIdx}>{renderInlineTermMarkdown(line)}</p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={idx} className="list-disc space-y-1 pl-4">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderInlineTermMarkdown(item)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={idx} className="list-decimal space-y-1 pl-4">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderInlineTermMarkdown(item)}</li>
                ))}
              </ol>
            );
          case 'paragraph': {
            const subLines = block.text.split('\n');
            return (
              <p key={idx}>
                {subLines.map((line, lIdx) => (
                  <Fragment key={lIdx}>
                    {lIdx > 0 && <br />}
                    {renderInlineTermMarkdown(line)}
                  </Fragment>
                ))}
              </p>
            );
          }
        }
      })}
    </div>
  );
}

function buildPayloadFromGlossaryEntry(entry: GlossaryEntry): TermLookupPayload {
  const def = lookupTermDefinition({
    en: entry.expansion || entry.term,
    symbol: entry.kind === 'symbol' ? entry.term : undefined,
    glossaryEntry: entry,
  });
  const isCurated = Boolean(def && !def.id.startsWith('glossary:'));
  return {
    key: `gloss:${entry.term}`,
    sourceKind: entry.kind === 'symbol' ? 'math' : 'glossary',
    termId: isCurated ? def!.id : undefined,
    zh: isCurated ? def!.zh : entry.term,
    en: entry.expansion || entry.term,
    symbol: entry.term,
    glossaryEntry: entry,
    sourcePage: entry.definedPage,
    sourceRect: entry.definedRect,
    sourceBlockText: entry.contextSentence,
  };
}

export function TermInspectorPane({
  tabId,
  glossaryMap,
  glossaryMentionsByPage,
  backlinksMap,
  paperHash,
  paperTitle,
  activeDomains,
  onRetranslateTerm,
  onJump,
  onPinGlossary,
  onPinTerm,
  onOpenSettings,
  onClose,
}: TermInspectorPaneProps) {
  const { t, locale } = useI18n();
  const langShort: 'zh' | 'en' = locale === 'en' ? 'en' : 'zh';
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const resolvedTabId = tabId ?? activeTabId;

  const tab = useTabsStore((s) =>
    resolvedTabId ? s.tabs.find((item) => item.id === resolvedTabId) : undefined,
  );
  const blocksByPage = useTranslationStore((s) =>
    resolvedTabId ? s.byTab[resolvedTabId]?.blocksByPage : undefined,
  );
  const profile = usePreferencesStore((s) => s.translateProfile);
  const showToast = useOverlayStore((s) => s.showToast);
  const setTranslateSettingsOpen = useOverlayStore((s) => s.setTranslateSettingsOpen);

  const effectiveGlossaryMap = useMemo(
    () => glossaryMap ?? tab?.glossaryMap ?? EMPTY_GLOSSARY_MAP,
    [glossaryMap, tab?.glossaryMap],
  );
  const effectiveMentionsByPage = useMemo(
    () => glossaryMentionsByPage ?? tab?.glossaryMentionsByPage ?? EMPTY_MENTIONS_BY_PAGE,
    [glossaryMentionsByPage, tab?.glossaryMentionsByPage],
  );
  const effectiveBacklinksMap = useMemo(
    () => backlinksMap ?? tab?.backlinksMap ?? EMPTY_BACKLINKS_MAP,
    [backlinksMap, tab?.backlinksMap],
  );
  const effectivePaperHash = paperHash ?? tab?.paperHash ?? 'local';
  const effectivePaperTitle = paperTitle ?? tab?.fileName.replace(/\.pdf$/i, '') ?? '';

  const activeTerm = tab?.activeTermLookup ?? null;
  const termHistory = tab?.termHistory ?? EMPTY_TERM_HISTORY;
  const pinnedItems = tab?.pinnedItems ?? EMPTY_PINNED_ITEMS;
  const paperTerms = tab?.paperTerms ?? EMPTY_PAPER_TERMS;

  const [copiedTerm, setCopiedTerm] = useState(false);
  const [copiedAi, setCopiedAi] = useState(false);
  const [mentionsExpanded, setMentionsExpanded] = useState(false);
  const [lockDraft, setLockDraft] = useState('');
  const [lockEditorOpen, setLockEditorOpen] = useState(false);

  const [aiMarkdown, setAiMarkdown] = useState('');
  const [aiStreaming, setAiStreaming] = useState(false);
  const [aiCached, setAiCached] = useState(false);
  const [aiStopped, setAiStopped] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);
  const copyTermTimerRef = useRef<number>();
  const copyAiTimerRef = useRef<number>();

  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
      window.clearTimeout(copyTermTimerRef.current);
      window.clearTimeout(copyAiTimerRef.current);
    },
    [],
  );

  // Avoid letting a bare acronym symbol hijack lookup when a distinct in-paper expansion is present
  const lookupSymbolArg =
    activeTerm &&
    activeTerm.sourceKind === 'glossary' &&
    activeTerm.en.trim() &&
    activeTerm.symbol?.trim() &&
    activeTerm.en.trim().toLowerCase() !== activeTerm.symbol.trim().toLowerCase()
      ? undefined
      : activeTerm?.symbol;

  // Layer 3 preliminary lookup (independent of glossaryMap so Layer 2 can leverage aliases too)
  const baseDef = useMemo(() => {
    if (!activeTerm) return null;
    return lookupTermDefinition({
      termId: activeTerm.termId,
      zh: activeTerm.zh,
      en: activeTerm.en,
      symbol: lookupSymbolArg,
      glossaryEntry: activeTerm.glossaryEntry,
    });
  }, [activeTerm, lookupSymbolArg]);

  // Layer 2: in-paper contextual glossary definition
  const matchedGlossary = useMemo(() => {
    if (!activeTerm) return null;
    return findInPaperGlossaryEntry(activeTerm, effectiveGlossaryMap, baseDef);
  }, [activeTerm, effectiveGlossaryMap, baseDef]);

  // Layer 3 final lookup (includes matched in-paper glossary entry fallback)
  const offlineDef = useMemo(() => {
    if (!activeTerm) return null;
    if (baseDef && !baseDef.id.startsWith('glossary:')) return baseDef;
    return (
      lookupTermDefinition({
        termId: activeTerm.termId,
        zh: activeTerm.zh,
        en: activeTerm.en,
        symbol: lookupSymbolArg,
        glossaryEntry: matchedGlossary ?? activeTerm.glossaryEntry,
      }) ?? baseDef
    );
  }, [activeTerm, baseDef, lookupSymbolArg, matchedGlossary]);

  const offlineSummaryText = useMemo(() => {
    if (!offlineDef) return '';
    return langShort === 'en'
      ? formatOfflineSummaryEn(offlineDef, matchedGlossary)
      : offlineDef.summaryZh;
  }, [offlineDef, langShort, matchedGlossary]);

  const offlineIntuitionText = useMemo(() => {
    if (!offlineDef) return undefined;
    return formatOfflineIntuition(offlineDef, langShort);
  }, [offlineDef, langShort]);

  const canonicalLockTerm = useMemo(() => {
    if (!activeTerm) return '';
    return (
      activeTerm.en?.trim() ||
      activeTerm.symbol?.trim() ||
      matchedGlossary?.term?.trim() ||
      activeTerm.zh?.trim() ||
      ''
    );
  }, [activeTerm, matchedGlossary]);

  const existingLockedTerm = useMemo(() => {
    if (!canonicalLockTerm) return null;
    const targetLower = canonicalLockTerm.toLowerCase();
    return (
      paperTerms.find(
        (item) => item.locked && item.term.trim().toLowerCase() === targetLower,
      ) ?? null
    );
  }, [paperTerms, canonicalLockTerm]);

  useEffect(() => {
    if (!activeTerm) {
      setLockDraft('');
      setLockEditorOpen(false);
      return;
    }
    setLockDraft(existingLockedTerm?.translation || activeTerm.zh || offlineDef?.zh || '');
    setLockEditorOpen(false);
  }, [activeTerm?.key, existingLockedTerm?.translation, activeTerm?.zh, offlineDef?.zh]);

  const [saveToDomainMemory, setSaveToDomainMemory] = useState(true);
  const activeDomain: AcademicDomain = activeDomains?.[0]?.domain ?? 'general';
  const activeDomainLabel = t(DOMAIN_LABEL_KEYS[activeDomain]);

  const handleSaveLockedTerm = useCallback(() => {
    if (!resolvedTabId || !canonicalLockTerm) return;
    const trimmed = lockDraft.trim();
    if (!trimmed) return;
    useTabsStore.getState().upsertPaperTermLocal(resolvedTabId, {
      paperHash: effectivePaperHash,
      term: canonicalLockTerm,
      translation: trimmed,
      locked: true,
      updatedAt: Date.now(),
    });
    if (desktopAdapter.isDesktop() && saveToDomainMemory) {
      void desktopAdapter
        .upsertDomainTerm({
          domain: activeDomain,
          srcLang: 'en',
          dstLang: profile.targetLang,
          term: canonicalLockTerm,
          translation: trimmed,
          locked: true,
        })
        .catch(() => {});
    }
    setLockEditorOpen(false);
    showToast(
      desktopAdapter.isDesktop() && saveToDomainMemory
        ? t('terms.domainMemorySaved', {
            term: canonicalLockTerm,
            translation: trimmed,
            domain: activeDomainLabel,
          })
        : t('terms.lockSaved', { term: canonicalLockTerm, translation: trimmed }),
    );
    onRetranslateTerm?.(canonicalLockTerm);
  }, [
    resolvedTabId,
    canonicalLockTerm,
    lockDraft,
    effectivePaperHash,
    saveToDomainMemory,
    activeDomain,
    activeDomainLabel,
    profile.targetLang,
    showToast,
    t,
    onRetranslateTerm,
  ]);

  const handleUnlockTerm = useCallback(() => {
    if (!resolvedTabId || !canonicalLockTerm) return;
    useTabsStore.getState().deletePaperTermLocal(resolvedTabId, canonicalLockTerm);
    setLockEditorOpen(false);
    showToast(t('terms.unlockedToast', { term: canonicalLockTerm }));
  }, [resolvedTabId, canonicalLockTerm, showToast, t]);

  // Layer 5: full-paper mentions & backlinks
  const cachedLinesByPage = tab?.pdfDoc ? getCachedPageLines(tab.pdfDoc) : undefined;
  const mentions = useMemo(() => {
    if (!activeTerm) return [];
    return collectTermMentions({
      activeTerm,
      matchedGlossary,
      def: offlineDef,
      glossaryMentionsByPage: effectiveMentionsByPage,
      backlinksMap: effectiveBacklinksMap,
      blocksByPage,
      cachedLinesByPage,
      locale: langShort,
    });
  }, [
    activeTerm,
    matchedGlossary,
    offlineDef,
    effectiveMentionsByPage,
    effectiveBacklinksMap,
    blocksByPage,
    cachedLinesByPage,
    langShort,
  ]);

  const topGlossaryChips = useMemo(
    () =>
      Object.values(effectiveGlossaryMap)
        .sort((a, b) => a.definedPage - b.definedPage || a.definedRect.y - b.definedRect.y)
        .slice(0, 12),
    [effectiveGlossaryMap],
  );

  // Abort in-flight AI stream & reset transient state when inspected term or block changes
  const activeIdentity = activeTerm
    ? `${activeTerm.key}::${activeTerm.sourcePage}::${activeTerm.sourceBlockId ?? ''}::${(activeTerm.sourceBlockText ?? '').slice(0, 64)}`
    : '';

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    runSeqRef.current += 1;
    setAiMarkdown('');
    setAiStreaming(false);
    setAiCached(false);
    setAiStopped(false);
    setAiError(null);
    setMentionsExpanded(false);
    setCopiedTerm(false);
    setCopiedAi(false);
  }, [activeIdentity]);

  const aiConfigured = isProfileReadyForTranslation(profile);

  const handleOpenSettings = useCallback(() => {
    if (onOpenSettings) onOpenSettings();
    else setTranslateSettingsOpen(true);
  }, [onOpenSettings, setTranslateSettingsOpen]);

  const handleSelectHistory = useCallback(
    (item: TermLookupPayload) => {
      if (!resolvedTabId) return;
      useTabsStore.getState().inspectTerm(resolvedTabId, item);
    },
    [resolvedTabId],
  );

  const handleSelectGlossaryChip = useCallback(
    (entry: GlossaryEntry) => {
      if (!resolvedTabId) return;
      useTabsStore.getState().inspectTerm(resolvedTabId, buildPayloadFromGlossaryEntry(entry));
    },
    [resolvedTabId],
  );

  const glossaryEntryForPin = useMemo<GlossaryEntry | null>(() => {
    if (!activeTerm) return null;
    if (matchedGlossary) return matchedGlossary;

    const isMath = activeTerm.sourceKind === 'math' || Boolean(offlineDef?.isSymbol);
    const termName = isMath
      ? activeTerm.symbol || activeTerm.en || activeTerm.zh
      : langShort === 'en'
        ? pickFirstNonHan(activeTerm.en, offlineDef?.en, activeTerm.symbol, activeTerm.zh) ||
          activeTerm.en ||
          offlineDef?.en ||
          activeTerm.zh ||
          activeTerm.key
        : activeTerm.zh || activeTerm.en || activeTerm.symbol || activeTerm.key;
    const expansion =
      langShort === 'en'
        ? pickFirstNonHan(
            activeTerm.en && activeTerm.en !== termName ? activeTerm.en : undefined,
            offlineDef?.en && offlineDef.en !== termName ? offlineDef.en : undefined,
          ) || termName
        : (activeTerm.en && activeTerm.en !== termName
            ? activeTerm.en
            : offlineDef?.zh && offlineDef.zh !== termName
              ? offlineDef.zh
              : offlineDef?.en) || termName;
    const contextSentence =
      langShort === 'en'
        ? offlineSummaryText || activeTerm.sourceBlockText || ''
        : offlineDef?.summaryZh ||
          activeTerm.translatedBlockText ||
          activeTerm.sourceBlockText ||
          '';

    return {
      term: termName,
      expansion,
      contextSentence,
      definedPage: activeTerm.sourcePage > 0 ? activeTerm.sourcePage : 1,
      definedRect: activeTerm.sourceRect ?? DEFAULT_PIN_RECT,
      kind: isMath ? 'symbol' : 'acronym',
    };
  }, [activeTerm, matchedGlossary, offlineDef, langShort, offlineSummaryText]);

  const isPinned = useMemo(() => {
    if (!glossaryEntryForPin) return false;
    const pinId = glossaryPinId(glossaryEntryForPin.term);
    return pinnedItems.some((item) => item.id === pinId);
  }, [glossaryEntryForPin, pinnedItems]);

  const handlePinTerm = useCallback(() => {
    if (!glossaryEntryForPin) return;
    if (onPinTerm) {
      onPinTerm(glossaryEntryForPin);
      return;
    }
    if (onPinGlossary) {
      onPinGlossary(glossaryEntryForPin);
      return;
    }
    if (!resolvedTabId) return;
    const added = useTabsStore.getState().pinGlossary(resolvedTabId, glossaryEntryForPin);
    showToast(
      added
        ? { key: 'dock.pinnedTerm', params: { term: glossaryEntryForPin.term } }
        : { key: 'dock.alreadyPinnedTerm', params: { term: glossaryEntryForPin.term } },
    );
  }, [glossaryEntryForPin, onPinTerm, onPinGlossary, resolvedTabId, showToast]);

  const handleCopyTerm = useCallback(async () => {
    if (!activeTerm) return;
    const parts: string[] = [];
    const primaryLabel =
      activeTerm.sourceKind === 'math'
        ? activeTerm.symbol || activeTerm.en || activeTerm.zh
        : langShort === 'en'
          ? pickFirstNonHan(
              matchedGlossary?.term,
              activeTerm.symbol,
              activeTerm.en,
              offlineDef?.en,
              activeTerm.zh,
            ) ||
            activeTerm.en ||
            offlineDef?.en ||
            activeTerm.zh
          : activeTerm.zh || offlineDef?.zh || activeTerm.en;
    const secondaryLabel =
      activeTerm.sourceKind === 'math'
        ? langShort === 'en'
          ? pickFirstNonHan(
              matchedGlossary?.expansion,
              activeTerm.en !== primaryLabel ? activeTerm.en : undefined,
            )
          : offlineDef?.zh || (activeTerm.zh !== primaryLabel ? activeTerm.zh : '')
        : langShort === 'en'
          ? [matchedGlossary?.expansion, activeTerm.en, offlineDef?.en]
              .map((v) => v?.trim() ?? '')
              .find(
                (v) =>
                  v.length > 0 &&
                  !HAN_RE.test(v) &&
                  v.toLowerCase() !== primaryLabel.toLowerCase(),
              ) ?? ''
          : activeTerm.en || offlineDef?.en || '';

    parts.push(
      secondaryLabel && secondaryLabel.toLowerCase() !== primaryLabel.toLowerCase()
        ? `${primaryLabel} (${secondaryLabel})`
        : primaryLabel,
    );
    if (matchedGlossary) {
      parts.push(
        `${t('terms.inPaperDef')} (p.${matchedGlossary.definedPage}): ${matchedGlossary.term} = ${matchedGlossary.expansion}`,
      );
      if (matchedGlossary.contextSentence) {
        parts.push(matchedGlossary.contextSentence);
      }
    }
    if (offlineSummaryText) {
      parts.push(offlineSummaryText);
    }
    if (offlineIntuitionText) {
      parts.push(`${t('terms.intuitionLabel')}: ${offlineIntuitionText}`);
    }
    if (offlineDef?.formulaHint) {
      parts.push(`${t('terms.formulaLabel')}: ${offlineDef.formulaHint}`);
    }
    if (aiMarkdown.trim()) {
      parts.push(`\n${aiMarkdown.trim()}`);
    }

    try {
      await navigator.clipboard.writeText(parts.join('\n'));
      setCopiedTerm(true);
      window.clearTimeout(copyTermTimerRef.current);
      copyTermTimerRef.current = window.setTimeout(() => setCopiedTerm(false), 1800);
    } catch {
      showToast({ key: 'copy.failed' });
    }
  }, [
    activeTerm,
    langShort,
    offlineDef,
    offlineSummaryText,
    offlineIntuitionText,
    matchedGlossary,
    aiMarkdown,
    t,
    showToast,
  ]);

  const handleRunAiExplain = useCallback(
    async (bypassCache = false) => {
      if (!activeTerm) return;
      if (!aiConfigured) {
        handleOpenSettings();
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const runSeq = ++runSeqRef.current;

      setAiMarkdown('');
      setAiCached(false);
      setAiStopped(false);
      setAiError(null);
      setAiStreaming(true);

      const haystack = [
        activeTerm.zh,
        activeTerm.en,
        activeTerm.symbol ?? '',
        activeTerm.sourceBlockText ?? '',
        activeTerm.translatedBlockText ?? '',
      ]
        .filter(Boolean)
        .join('\n');

      const relatedGlossary: GlossaryEntry[] = [];
      if (matchedGlossary) relatedGlossary.push(matchedGlossary);
      for (const entry of Object.values(effectiveGlossaryMap)) {
        if (relatedGlossary.length >= 8) break;
        if (entry === matchedGlossary) continue;
        if (entry.term && mentionsTerm(haystack, entry.term)) {
          relatedGlossary.push(entry);
        }
      }

      const displayZh = activeTerm.zh || offlineDef?.zh || '';
      const displayEn = activeTerm.en || activeTerm.symbol || offlineDef?.en || '';
      const title =
        displayZh && displayEn && displayZh.toLowerCase() !== displayEn.toLowerCase()
          ? `${displayZh} (${displayEn})`
          : displayZh || displayEn || activeTerm.key;

      const request: ExplainTargetRequest = {
        kind: 'term',
        title,
        text:
          activeTerm.sourceBlockText ||
          activeTerm.translatedBlockText ||
          matchedGlossary?.contextSentence ||
          offlineDef?.summaryZh ||
          displayEn ||
          displayZh,
        pageNumber: activeTerm.sourcePage > 0 ? activeTerm.sourcePage : 1,
        anchorRect: activeTerm.sourceRect,
        assetKey: activeTerm.termId ?? activeTerm.key,
        paperHash: effectivePaperHash,
        paperTitle: effectivePaperTitle,
        termEn: displayEn || undefined,
        termZh: displayZh || undefined,
        sourceBlockText: activeTerm.sourceBlockText,
        translatedBlockText: activeTerm.translatedBlockText,
        contextLines: matchedGlossary?.contextSentence
          ? [matchedGlossary.contextSentence]
          : undefined,
        glossaryTerms: relatedGlossary.length > 0 ? relatedGlossary : undefined,
      };

      try {
        const result = await streamExplainTarget(request, {
          profile,
          bypassCache,
          signal: controller.signal,
          onChunk: (_delta, fullText) => {
            if (controller.signal.aborted || runSeq !== runSeqRef.current) return;
            setAiMarkdown(fullText);
          },
        });
        if (controller.signal.aborted || runSeq !== runSeqRef.current) return;
        if (result.markdown) {
          setAiMarkdown(result.markdown);
        }
        setAiCached(result.cached);
        setAiStreaming(false);
      } catch (err) {
        if (runSeq !== runSeqRef.current) return;
        const isAbort =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError');
        if (isAbort) {
          setAiStopped(true);
          setAiStreaming(false);
          return;
        }
        const rawMessage = err instanceof Error ? err.message : String(err);
        const safeMessage = profile.apiKey.trim()
          ? rawMessage.split(profile.apiKey.trim()).join('[REDACTED]')
          : rawMessage;
        setAiError(safeMessage);
        setAiStreaming(false);
      }
    },
    [
      activeTerm,
      aiConfigured,
      handleOpenSettings,
      matchedGlossary,
      effectiveGlossaryMap,
      offlineDef,
      effectivePaperHash,
      effectivePaperTitle,
      profile,
    ],
  );

  const handleStopAi = useCallback(() => {
    if (!aiStreaming) return;
    abortRef.current?.abort();
    abortRef.current = null;
    setAiStreaming(false);
    setAiStopped(true);
  }, [aiStreaming]);

  const handleCopyAi = useCallback(async () => {
    if (!aiMarkdown.trim()) return;
    try {
      await navigator.clipboard.writeText(aiMarkdown);
      setCopiedAi(true);
      window.clearTimeout(copyAiTimerRef.current);
      copyAiTimerRef.current = window.setTimeout(() => setCopiedAi(false), 1600);
      showToast({ key: 'explain.copied' });
    } catch {
      showToast({ key: 'copy.failed' });
    }
  }, [aiMarkdown, showToast]);

  const renderHistoryBar = () => {
    if (termHistory.length === 0) return null;
    return (
      <section
        aria-label={t('terms.historyLabel')}
        data-term-layer="history"
        className="space-y-1.5"
      >
        <div className="flex items-center gap-1.5 text-[10.5px] font-medium tracking-[0.04em] text-paper-muted">
          <History className="h-3 w-3 shrink-0" />
          <span>{t('terms.historyLabel')}</span>
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {termHistory.map((item) => {
            const isCurrent = activeTerm?.key === item.key;
            const mathLabel = item.symbol || item.en || item.zh;
            const textLabel =
              langShort === 'en'
                ? pickFirstNonHan(
                    item.glossaryEntry?.term,
                    item.symbol,
                    !HAN_RE.test(item.zh) ? item.zh : undefined,
                    item.en,
                  ) ||
                  item.glossaryEntry?.term ||
                  item.symbol ||
                  item.en ||
                  item.zh ||
                  item.key
                : item.zh || item.en || item.symbol || item.key;
            return (
              <button
                key={item.key}
                type="button"
                data-term-history-key={item.key}
                aria-current={isCurrent ? 'true' : undefined}
                onClick={() => handleSelectHistory(item)}
                className={clsx(
                  'shrink-0 rounded-md border px-2.5 py-0.5 text-[11px] transition-colors',
                  isCurrent
                    ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] font-medium text-paper-goldtext'
                    : 'border-[color:var(--hairline)] bg-transparent text-paper-muted hover:border-[color:var(--hairline-strong)] hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                )}
              >
                {item.sourceKind === 'math' ? <InlineMath text={mathLabel} /> : textLabel}
              </button>
            );
          })}
        </div>
      </section>
    );
  };

  // Empty state (no active term selected yet)
  if (!activeTerm) {
    return (
      <div
        data-term-inspector="true"
        data-term-state="empty"
        className="flex h-full flex-col gap-4 px-5 py-5 pb-9"
      >
        {onClose && (
          <div className="flex items-center justify-between text-[11px] text-paper-muted">
            <span className="font-medium tracking-[0.04em]">{t('dock.tabTerms')}</span>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {renderHistoryBar()}

        <div className="flex flex-1 flex-col items-center justify-center px-2 py-8 text-center">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--amber-soft)] text-paper-gold">
            <BookOpenText className="h-[18px] w-[18px]" />
          </span>
          <p className="mt-3.5 text-[13px] font-semibold tracking-tight text-paper-ink">
            {t('terms.emptyTitle')}
          </p>
          <p className="mt-1.5 max-w-[260px] text-[12px] leading-[1.68] text-paper-muted">
            {t('terms.emptyHint')}
          </p>

          {topGlossaryChips.length > 0 && (
            <div className="mt-6 w-full border-t border-[color:var(--hairline)] pt-4 text-left">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-[0.04em] text-paper-muted">
                  {t('glossary.title')}
                </span>
                <span className="font-mono text-[10.5px] text-paper-muted">
                  {topGlossaryChips.length}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {topGlossaryChips.map((entry) => (
                  <button
                    key={`${entry.term}-${entry.definedPage}`}
                    type="button"
                    data-glossary-quick-chip={entry.term}
                    onClick={() => handleSelectGlossaryChip(entry)}
                    title={`${entry.term}: ${entry.expansion}`}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-[color:var(--hairline)] bg-transparent px-2.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)] hover:bg-[var(--amber-soft)] hover:text-paper-goldtext"
                  >
                    {entry.kind === 'symbol' ? (
                      <InlineMath text={entry.term} />
                    ) : (
                      <span className="truncate">{entry.term}</span>
                    )}
                    <span className="shrink-0 font-mono text-[10px] text-paper-muted">
                      p.{entry.definedPage}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const isMathTerm = activeTerm.sourceKind === 'math';
  const mathTitle = activeTerm.symbol || activeTerm.en || activeTerm.zh;
  const primaryZhTitle = activeTerm.zh || offlineDef?.zh || activeTerm.en || activeTerm.key;
  const primaryEnTitle =
    pickFirstNonHan(
      matchedGlossary?.term,
      activeTerm.symbol,
      !HAN_RE.test(activeTerm.zh) ? activeTerm.zh : undefined,
      activeTerm.en,
      offlineDef?.en,
    ) ||
    matchedGlossary?.term ||
    activeTerm.en ||
    offlineDef?.en ||
    activeTerm.zh ||
    activeTerm.key;
  const primaryHeadingTitle = langShort === 'en' ? primaryEnTitle : primaryZhTitle;
  const displayedHeadingText = isMathTerm ? mathTitle : primaryHeadingTitle;
  const secondaryEnSubtitle = isMathTerm
    ? langShort === 'en'
      ? (() => {
          const cand = pickFirstNonHan(
            matchedGlossary?.expansion,
            activeTerm.en && normalizeMathSymbol(activeTerm.en) !== normalizeMathSymbol(mathTitle)
              ? activeTerm.en
              : undefined,
          );
          return cand && normalizeMathSymbol(cand) !== normalizeMathSymbol(mathTitle) ? cand : '';
        })()
      : offlineDef?.zh && offlineDef.zh !== mathTitle
        ? offlineDef.zh
        : activeTerm.zh && activeTerm.zh !== mathTitle
          ? activeTerm.zh
          : ''
    : langShort === 'en'
      ? [matchedGlossary?.expansion, activeTerm.en, offlineDef?.en]
          .map((v) => v?.trim() ?? '')
          .find(
            (v) =>
              v.length > 0 &&
              !HAN_RE.test(v) &&
              v.toLowerCase() !== primaryHeadingTitle.toLowerCase(),
          ) ?? ''
      : activeTerm.en || offlineDef?.en || '';
  const mathEnglishHint =
    isMathTerm &&
    langShort === 'zh' &&
    activeTerm.en &&
    normalizeMathSymbol(activeTerm.en) !== normalizeMathSymbol(mathTitle)
      ? activeTerm.en
      : '';

  const domain = offlineDef?.domain ?? (isMathTerm ? 'math' : 'general');
  const domainLabel = getDomainLabel(domain, langShort);

  const symbolOrAcronymPill = (() => {
    const candidate = matchedGlossary?.term || activeTerm.symbol || (offlineDef?.isSymbol ? offlineDef.en : '');
    if (!candidate) return '';
    if (isMathTerm && normalizeMathSymbol(candidate) === normalizeMathSymbol(mathTitle)) {
      return '';
    }
    if (!isMathTerm && candidate.toLowerCase() === primaryHeadingTitle.toLowerCase()) {
      return '';
    }
    return candidate;
  })();

  const hasContextSnippet = Boolean(
    activeTerm.translatedBlockText?.trim() || activeTerm.sourceBlockText?.trim(),
  );
  const primaryContextSnippet =
    langShort === 'zh'
      ? activeTerm.translatedBlockText?.trim() || activeTerm.sourceBlockText?.trim() || ''
      : activeTerm.sourceBlockText?.trim() || activeTerm.translatedBlockText?.trim() || '';
  const secondaryContextSnippet =
    langShort === 'zh' &&
    activeTerm.translatedBlockText?.trim() &&
    activeTerm.sourceBlockText?.trim() &&
    activeTerm.sourceBlockText.trim() !== activeTerm.translatedBlockText.trim()
      ? activeTerm.sourceBlockText.trim()
      : '';

  const visibleMentions = mentionsExpanded
    ? mentions
    : mentions.slice(0, INITIAL_MENTIONS_LIMIT);
  const remainingMentions = Math.max(0, mentions.length - visibleMentions.length);

  return (
    <div
      data-term-inspector="true"
      data-term-state="active"
      data-term-key={activeTerm.key}
      className="space-y-5 px-5 py-5 pb-10"
    >
      {/* History Trail */}
      {renderHistoryBar()}

      {/* Layer 1 — Editorial Header + Inline Term Lock Row */}
      <section data-term-layer="header">
        {/* Top Meta: domain · p.X ↗ + optional close button */}
        <div className="flex items-center justify-between gap-2 text-[11px] text-paper-muted">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span data-term-domain={domain} className="truncate font-medium text-paper-muted">
              {domainLabel}
            </span>
            {symbolOrAcronymPill && (
              <>
                <span aria-hidden="true" className="text-[var(--paper-faint)]">
                  ·
                </span>
                <span className="font-mono text-[11px] text-paper-ink">
                  {matchedGlossary?.kind === 'symbol' || offlineDef?.isSymbol ? (
                    <InlineMath text={symbolOrAcronymPill} />
                  ) : (
                    symbolOrAcronymPill
                  )}
                </span>
              </>
            )}
            {activeTerm.sourcePage > 0 && (
              <>
                <span aria-hidden="true" className="text-[var(--paper-faint)]">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => onJump(activeTerm.sourcePage, activeTerm.sourceRect)}
                  title={t('pin.jumpHint')}
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[11px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-goldtext"
                >
                  p.{activeTerm.sourcePage}
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              </>
            )}
          </div>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              className="shrink-0 rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Crisp 21px Editorial Term Title + Mono Subtitle */}
        <div className="mt-2.5">
          <h2 className="text-[21px] font-semibold leading-tight tracking-[-0.015em] text-paper-ink">
            {isMathTerm ? (
              <InlineMath
                text={mathTitle}
                className="text-[22px] font-semibold text-paper-ink"
              />
            ) : (
              primaryHeadingTitle
            )}
          </h2>
          {secondaryEnSubtitle &&
            secondaryEnSubtitle.toLowerCase() !== displayedHeadingText.toLowerCase() && (
              <p className="mt-1 font-mono text-xs leading-snug text-paper-muted">
                {secondaryEnSubtitle}
              </p>
            )}
          {mathEnglishHint && (
            <p className="mt-0.5 font-mono text-[11px] text-paper-muted">{mathEnglishHint}</p>
          )}
        </div>

        {/* Quiet Borderless Inline Actions */}
        <div className="mt-3 flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => void handleCopyTerm()}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            {copiedTerm ? (
              <Check className="h-3 w-3 text-paper-gold" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {copiedTerm ? t('common.copied') : t('terms.copyTerm')}
          </button>

          <button
            type="button"
            onClick={handlePinTerm}
            className={clsx(
              'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
              isPinned
                ? 'bg-[var(--amber-soft)] text-paper-goldtext'
                : 'text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-goldtext',
            )}
          >
            <Pin className="h-3 w-3" />
            {isPinned ? t('pin.pinned') : t('terms.pinTerm')}
          </button>
        </div>

        {/* Hairline-framed inline Per-Paper Term Translation Lock Row */}
        {canonicalLockTerm && (
          <div className="mt-3.5 border-y border-[color:var(--hairline)] py-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-[var(--paper-ink-2)]">
                <Lock className="h-3 w-3 shrink-0 text-paper-muted" />
                <span>{t('terms.lockTitle')}</span>
              </span>
              <button
                type="button"
                data-term-lock-toggle="true"
                onClick={() => setLockEditorOpen((prev) => !prev)}
                className={clsx(
                  'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] font-medium transition-colors',
                  lockEditorOpen
                    ? 'text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-ink'
                    : existingLockedTerm
                      ? 'text-paper-goldtext hover:bg-[var(--amber-soft)]'
                      : 'text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                )}
              >
                <span>
                  {lockEditorOpen
                    ? t('common.cancel')
                    : existingLockedTerm
                      ? locale === 'en'
                        ? t('common.edit')
                        : '修改'
                      : t('terms.lockSave')}
                </span>
              </button>
            </div>

            {(existingLockedTerm || lockEditorOpen) && (
              <div data-term-lock-panel="true" className="mt-2 pt-2 border-t border-[color:var(--hairline)]">
                {lockEditorOpen ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={lockDraft}
                        onChange={(e) => setLockDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSaveLockedTerm();
                          }
                        }}
                        placeholder={t('terms.lockPlaceholder')}
                        aria-label={t('terms.lockTitle')}
                        className="min-w-0 flex-1 rounded-md border border-[color:var(--hairline-strong)] bg-paper-card/80 px-2.5 py-1 text-xs text-paper-ink outline-none transition-colors focus:border-[color:var(--amber-line)]"
                      />
                      <button
                        type="button"
                        onClick={handleSaveLockedTerm}
                        className="shrink-0 rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                      >
                        {t('common.save')}
                      </button>
                    </div>
                    {desktopAdapter.isDesktop() && (
                      <label className="flex cursor-pointer items-center gap-1.5 text-[10.5px] text-[var(--paper-ink-2)]">
                        <input
                          type="checkbox"
                          checked={saveToDomainMemory}
                          onChange={(e) => setSaveToDomainMemory(e.target.checked)}
                          className="h-3 w-3 accent-paper-gold"
                        />
                        <span>{t('terms.saveToDomainMemory', { domain: activeDomainLabel })}</span>
                      </label>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[10.5px] leading-relaxed text-paper-muted">
                        {t('terms.lockHint')}
                      </p>
                      {existingLockedTerm && (
                        <button
                          type="button"
                          onClick={handleUnlockTerm}
                          className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-paper-muted hover:text-paper-ink"
                        >
                          <LockOpen className="h-2.5 w-2.5" />
                          {t('terms.unlock')}
                        </button>
                      )}
                    </div>
                  </div>
                ) : existingLockedTerm ? (
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1.5 text-[11.5px]">
                    <span className="min-w-0 break-words leading-snug text-paper-muted">
                      <span className="font-mono text-[11px] text-[var(--paper-ink-2)]">
                        {existingLockedTerm.term}
                      </span>{' '}
                      →{' '}
                      <span className="font-medium text-paper-goldtext">
                        {existingLockedTerm.translation}
                      </span>
                    </span>
                    <div className="ml-auto flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={handleUnlockTerm}
                        className="inline-flex items-center gap-0.5 whitespace-nowrap text-[10.5px] text-paper-muted transition-colors hover:text-paper-ink"
                      >
                        <LockOpen className="h-2.5 w-2.5" />
                        {t('terms.unlock')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setLockEditorOpen(true)}
                        className="whitespace-nowrap text-[10.5px] font-medium text-paper-goldtext hover:underline"
                      >
                        {t('common.edit')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Layer 2 — In-Paper Contextual Definition */}
      {matchedGlossary ? (
        <section data-term-layer="in-paper" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.04em] text-paper-muted">
              <BookMarked className="h-3 w-3 text-paper-gold" />
              <span>{t('terms.inPaperDef')}</span>
            </h4>
            <button
              type="button"
              onClick={() => onJump(matchedGlossary.definedPage, matchedGlossary.definedRect)}
              className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-paper-goldtext transition-colors hover:bg-[var(--amber-soft)]"
            >
              {t('terms.jumpToDef', { page: matchedGlossary.definedPage })}
              <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="text-[12.5px] font-medium leading-snug text-paper-ink">
              <span className="mr-1.5 inline-block rounded bg-[var(--hover-wash)] px-1.5 py-0.5 font-mono text-[11px] text-paper-goldtext">
                {matchedGlossary.kind === 'symbol' ? (
                  <InlineMath text={matchedGlossary.term} />
                ) : (
                  matchedGlossary.term
                )}
              </span>
              <span className="align-middle">{matchedGlossary.expansion}</span>
            </div>
            {matchedGlossary.contextSentence && (
              <p className="border-l-2 border-[color:var(--hairline-strong)] pl-3 font-serif text-[12px] leading-[1.7] text-[var(--paper-ink-2)]">
                {renderTextWithMath(matchedGlossary.contextSentence)}
              </p>
            )}
          </div>
        </section>
      ) : (
        <section
          data-term-layer="in-paper"
          className="flex items-center gap-1.5 text-[11.5px] text-paper-muted"
        >
          <BookMarked className="h-3 w-3 shrink-0 opacity-70" />
          <span className="truncate">{t('terms.noInPaperDef')}</span>
        </section>
      )}

      {/* Layer 3 — Instant Offline Academic Dictionary (Zero Latency) */}
      {offlineDef && (
        <section
          data-term-layer="dictionary"
          className="space-y-3.5 border-t border-[color:var(--hairline)] pt-4"
        >
          <div className="space-y-1.5">
            <h4 className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.04em] text-paper-muted">
              <BookOpen className="h-3 w-3 text-paper-gold" />
              <span>{t('terms.offlineDef')}</span>
            </h4>
            <p className="text-[12.5px] leading-[1.72] text-[var(--paper-ink-2)]">
              {renderTextWithMath(offlineSummaryText)}
            </p>
          </div>

          {offlineIntuitionText && (
            <div className="border-l-2 border-paper-gold py-0.5 pl-3">
              <h4 className="inline-flex items-center gap-1 text-[11px] font-semibold tracking-[0.04em] text-paper-goldtext">
                <Lightbulb className="h-3 w-3 shrink-0" />
                <span>{t('terms.intuitionLabel')}</span>
              </h4>
              <p className="mt-1 text-[12.5px] leading-[1.7] text-[var(--paper-ink-2)]">
                {renderTextWithMath(offlineIntuitionText)}
              </p>
            </div>
          )}

          {offlineDef.formulaHint && (
            <div className="rounded-lg bg-[var(--hover-wash)] px-3 py-2.5">
              <div className="mb-1 flex items-center gap-1 text-[10.5px] font-medium text-paper-muted">
                <Sigma className="h-3 w-3 shrink-0 text-paper-gold" />
                <span>{t('terms.formulaLabel')}</span>
              </div>
              <div className="overflow-x-auto text-[13px] text-paper-ink">
                <InlineMath text={offlineDef.formulaHint} />
              </div>
            </div>
          )}
        </section>
      )}

      {/* Layer 4 — On-Demand Streaming AI Contextual Explanation */}
      <section
        data-term-layer="ai"
        className="space-y-2.5 border-t border-[color:var(--hairline)] pt-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h4 className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold tracking-[0.04em] text-paper-muted">
            <Sparkles className="h-3 w-3 shrink-0 text-paper-gold" />
            <span className="truncate">{t('terms.aiContextTitle')}</span>
          </h4>
          <div className="flex shrink-0 items-center gap-1.5">
            {aiCached && (
              <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap font-mono text-[10px] text-paper-muted">
                <Database className="h-2.5 w-2.5 text-paper-gold" />
                {t('explain.cached')}
              </span>
            )}
            {aiConfigured && (profile.providerKind === 'deterministic_eval' || profile.model) && (
              <span className="max-w-[104px] truncate font-mono text-[10px] text-paper-muted">
                {profile.providerKind === 'deterministic_eval'
                  ? t('translate.providerEval')
                  : profile.model}
              </span>
            )}
          </div>
        </div>

        {hasContextSnippet && (
          <div className="border-l-2 border-[color:var(--hairline-strong)] pl-3">
            <p className="text-[10px] font-medium tracking-[0.04em] text-paper-muted">
              {t('terms.contextSnippet')}
            </p>
            <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--paper-ink-2)]">
              {renderTextWithMath(primaryContextSnippet)}
            </p>
            {secondaryContextSnippet && (
              <p className="mt-1 line-clamp-1 border-t border-[color:var(--hairline)] pt-1 text-[10.5px] leading-relaxed text-paper-muted">
                {renderTextWithMath(secondaryContextSnippet)}
              </p>
            )}
          </div>
        )}

        {!aiConfigured ? (
          <div className="space-y-2.5 rounded-lg bg-[var(--hover-wash)] p-3 text-center">
            <p className="text-[11.5px] leading-relaxed text-[var(--paper-ink-2)]">
              {t('explain.noConfig')}
            </p>
            <button
              type="button"
              onClick={handleOpenSettings}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-3 py-1.5 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
            >
              <Settings className="h-3.5 w-3.5" />
              {t('translate.settings')}
            </button>
          </div>
        ) : (
          <>
            {!aiMarkdown && !aiStreaming && !aiError && (
              <button
                type="button"
                data-term-ai-trigger="true"
                onClick={() => void handleRunAiExplain(false)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[color:var(--hairline-strong)] bg-[var(--hover-wash)] px-3 py-2 text-xs font-medium text-paper-ink transition-colors hover:border-[color:var(--amber-line)] hover:bg-[var(--amber-soft)] hover:text-paper-goldtext"
              >
                <Sparkles className="h-3.5 w-3.5 text-paper-gold" />
                {t('terms.aiExplainBtn')}
              </button>
            )}

            {aiStreaming && !aiMarkdown && (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--hover-wash)] px-3 py-2 text-xs text-paper-muted">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-paper-gold" />
                  {t('explain.running')}
                </span>
                <button
                  type="button"
                  onClick={handleStopAi}
                  className="inline-flex items-center gap-1 rounded-md border border-[color:var(--hairline-strong)] px-2 py-0.5 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  {t('explain.stop')}
                </button>
              </div>
            )}

            {aiError && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-[11.5px] text-paper-ink"
              >
                <div className="flex items-start gap-1.5">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
                  <p className="leading-relaxed">{t('explain.failed', { reason: aiError })}</p>
                </div>
                <div className="mt-2.5 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleRunAiExplain(true)}
                    className="inline-flex items-center gap-1 rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {t('explain.regenerate')}
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenSettings}
                    className="inline-flex items-center gap-1 rounded-md border border-[color:var(--hairline-strong)] px-2.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                  >
                    <Settings className="h-3 w-3" />
                    {t('translate.settings')}
                  </button>
                </div>
              </div>
            )}

            {aiMarkdown && (
              <div className="space-y-2.5 pt-0.5">
                <TermMarkdownView content={aiMarkdown} />

                {aiStreaming && (
                  <div className="flex items-center justify-between pt-1 text-[11px] text-paper-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
                      {t('explain.running')}
                    </span>
                    <button
                      type="button"
                      onClick={handleStopAi}
                      className="inline-flex items-center gap-1 rounded-md border border-[color:var(--hairline-strong)] px-2 py-0.5 text-[10.5px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      {t('explain.stop')}
                    </button>
                  </div>
                )}

                {aiStopped && !aiStreaming && (
                  <p className="text-[10.5px] text-paper-muted">{t('explain.stopped')}</p>
                )}

                {!aiStreaming && (
                  <div className="flex items-center justify-between gap-2 border-t border-[color:var(--hairline)] pt-2">
                    <span className="truncate text-[10px] text-paper-muted">
                      {t('explain.disclaimer')}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleCopyAi()}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                      >
                        {copiedAi ? (
                          <Check className="h-3 w-3 text-paper-gold" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedAi ? t('common.copied') : t('explain.copy')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRunAiExplain(true)}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                      >
                        <RefreshCw className="h-3 w-3" />
                        {t('explain.regenerate')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* Layer 5 — Full-Paper Mentions & Backlinks */}
      <section
        data-term-layer="mentions"
        className="space-y-2 border-t border-[color:var(--hairline)] pt-4"
      >
        <div className="flex items-center justify-between gap-1.5">
          <h4 className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold tracking-[0.04em] text-paper-muted">
            <MapPin className="h-3 w-3 shrink-0 text-paper-gold" />
            <span className="truncate">{t('terms.mentionsTitle', { count: mentions.length })}</span>
          </h4>
          {mentions.length > INITIAL_MENTIONS_LIMIT && (
            <button
              type="button"
              onClick={() => setMentionsExpanded((v) => !v)}
              className="shrink-0 whitespace-nowrap text-[10.5px] font-medium text-paper-goldtext hover:underline"
            >
              {mentionsExpanded
                ? t('backlinks.collapse')
                : t('terms.mentionsMore', { count: remainingMentions })}
            </button>
          )}
        </div>

        {mentions.length > 0 && (
          <div className="divide-y divide-[color:var(--hairline)]">
            {visibleMentions.map((mention) => (
              <button
                key={mention.id}
                type="button"
                data-term-mention-page={mention.pageNumber}
                onClick={() => onJump(mention.pageNumber, mention.rect)}
                className="group flex w-full items-start gap-2.5 rounded-md px-1.5 py-2 text-left transition-colors hover:bg-[var(--hover-wash)]"
              >
                <span className="mt-0.5 shrink-0 font-mono text-[10.5px] font-medium text-paper-goldtext">
                  p.{mention.pageNumber}
                </span>
                <span className="min-w-0 flex-1 line-clamp-2 text-[11.5px] leading-snug text-[var(--paper-ink-2)] group-hover:text-paper-ink">
                  {mention.snippet}
                </span>
                <ArrowUpRight className="mt-0.5 h-3 w-3 shrink-0 text-paper-muted opacity-0 transition-opacity group-hover:text-paper-gold group-hover:opacity-100" />
              </button>
            ))}
          </div>
        )}
      </section>

      {/* One-Click Canvas Pin Action */}
      <div className="border-t border-[color:var(--hairline)] pt-4">
        <button
          type="button"
          data-term-pin-canvas="true"
          onClick={handlePinTerm}
          className={clsx(
            'inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors',
            isPinned
              ? 'border-[color:var(--hairline-strong)] bg-[var(--hover-wash)] text-paper-muted hover:text-paper-ink'
              : 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] text-paper-goldtext hover:bg-[rgb(var(--paper-gold-rgb)/18%)]',
          )}
        >
          <Pin className="h-3.5 w-3.5" />
          <span>{isPinned ? t('pin.pinned') : t('canvas.pinTermCta')}</span>
        </button>
      </div>
    </div>
  );
}
