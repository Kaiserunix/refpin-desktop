import { useCallback, useEffect, useMemo, useRef } from 'react';
import { extractPdfOutline } from '../engine/outlineParser';
import type { TranslationProgress } from '../state/translationStore';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  extractPdfPageBlocks,
  type ExtractPageBlocksOptions,
  type PdfParagraphBlock,
  type TranslatedBlock,
} from '../engine/pdfParagraphs';
import type {
  GlossaryEntry,
  GlossaryMention,
  InlineCitation,
  NormalizedRect,
  PageLayoutZones,
  PaperAsset,
  RefRange,
  RichSegment,
} from '../types/paper';
import type {
  PaperTermRecord,
  RubyTermMode,
  TranslateProfile,
  TranslateViewMode,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import { t } from '../i18n/core';
import { usePreferencesStore } from '../state/preferencesStore';
import {
  EMPTY_TAB_TRANSLATION_STATE,
  useTranslationStore,
} from '../state/translationStore';
import {
  hashBlockText, runSectionTranslation, matchesTranslationTerm, type SectionTranslationBlock,
  isAbortError,
  isProfileReadyForTranslation,
  providerCacheKey,
  translateBatchViaLlm,
} from './desktopTranslator';
import { annotateRubySegments } from './termRuby';
import {
  restoreTranslatedSegments,
  tokenizeBlockText,
  type TokenizedBlock,
} from './translationTokens';

export interface DesktopTranslationController {
  blocksByPage: Record<number, TranslatedBlock[]>;
  streamingBlocks?: Record<string, string>;
  pipelinePhase?: 'idle' | 'terms' | 'streaming' | 'polishing' | 'done';
  donePages: number;
  running: boolean;
  error: string | null;
  retryBlock: (pageNumber: number, blockId: string) => Promise<void>;
  clearCacheAndRetranslate: () => Promise<void>;
  resume: () => void;
  stop: () => void;
}

export interface UseDesktopTranslationParams {
  tabId?: string;
  pdfDoc: PDFDocumentProxy | null;
  paperHash: string | null;
  paperTitle: string;
  arxivCategory?: string;
  abstractText?: string;
  numPages: number;
  currentPage: number;
  mode: TranslateViewMode;
  profile: TranslateProfile;
  glossaryMap: Record<string, GlossaryEntry>;
  paperTerms?: PaperTermRecord[];
  assetsMap?: Record<string, PaperAsset>;
  refRange?: RefRange | null;
  docIsTwoCol?: boolean;
  zonesByPage?: Record<number, PageLayoutZones>;
  citationsByPage?: Record<number, InlineCitation[]>;
  glossaryMentionsByPage?: Record<number, GlossaryMention[]>;
  allowOfflineFallback?: boolean;
  onMissingConfig?: () => void;
}

const BATCH_SIZE = 4;
const RECT_TOLERANCE = 0.008;
const OFFLINE_EVAL_BASE_URL = 'http://127.0.0.1/eval';
const OFFLINE_EVAL_MODEL = 'deterministic-eval-v1';

function buildOfflineFallbackProfile(profile: TranslateProfile): TranslateProfile {
  return {
    ...profile,
    providerKind: 'deterministic_eval',
    apiBaseUrl: OFFLINE_EVAL_BASE_URL,
    model: OFFLINE_EVAL_MODEL,
    stressFactor: profile.stressFactor ?? 1.08,
  };
}

function rectContainsOrOverlaps(blockRect: NormalizedRect, itemRect: NormalizedRect): boolean {
  const cx = itemRect.x + itemRect.width / 2;
  const cy = itemRect.y + itemRect.height / 2;
  const left = blockRect.x - RECT_TOLERANCE;
  const top = blockRect.y - RECT_TOLERANCE;
  const right = blockRect.x + blockRect.width + RECT_TOLERANCE;
  const bottom = blockRect.y + blockRect.height + RECT_TOLERANCE;
  if (cx >= left && cx <= right && cy >= top && cy <= bottom) {
    return true;
  }
  const interX = Math.min(blockRect.x + blockRect.width, itemRect.x + itemRect.width) -
    Math.max(blockRect.x, itemRect.x);
  const interY = Math.min(blockRect.y + blockRect.height, itemRect.y + itemRect.height) -
    Math.max(blockRect.y, itemRect.y);
  return interX > 0 && interY > 0;
}

function rectArea(r: NormalizedRect): number {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

function rectIntersectionArea(a: NormalizedRect, b: NormalizedRect): number {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return ix * iy;
}

function rectIoU(a: NormalizedRect, b: NormalizedRect): number {
  const inter = rectIntersectionArea(a, b);
  if (inter <= 0) return 0;
  const union = rectArea(a) + rectArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

function rectContainment(a: NormalizedRect, b: NormalizedRect): number {
  const inter = rectIntersectionArea(a, b);
  if (inter <= 0) return 0;
  const minArea = Math.min(rectArea(a), rectArea(b));
  return minArea > 0 ? inter / minArea : 0;
}

function normalizeMatchText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function textOverlapRatio(a: string, b: string): number {
  const na = normalizeMatchText(a);
  const nb = normalizeMatchText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const shorter = na.length <= nb.length ? na : nb;
  const longer = na.length <= nb.length ? nb : na;
  if (longer.includes(shorter)) return shorter.length / longer.length;
  const tokensA = new Set(na.toLowerCase().split(/\s+/).filter((tok) => tok.length >= 2));
  const tokensB = new Set(nb.toLowerCase().split(/\s+/).filter((tok) => tok.length >= 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let common = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) common += 1;
  }
  return common / Math.min(tokensA.size, tokensB.size);
}

/**
 * Preserves existing translated content and segments across parseSig reconciliation when
 * layoutZones slightly alter block boundaries/hashes on already-translated pages.
 */
export function reconcileTranslatedBlocks(
  nextBlocks: TranslatedBlock[],
  prevBlocks: TranslatedBlock[] | undefined,
): TranslatedBlock[] {
  if (!prevBlocks?.length || nextBlocks.length === 0) return nextBlocks;

  const candidates = prevBlocks
    .map((block, index) => ({
      block,
      index,
      plainHash: hashBlockText(block.text),
      normText: normalizeMatchText(block.text),
    }))
    .filter((entry) => Boolean(entry.block.translated) && !entry.block.error);

  if (candidates.length === 0) return nextBlocks;

  const used = new Set<number>();

  // Reserve candidates that correspond to blocks already satisfied by SQLite cache hits
  for (const block of nextBlocks) {
    if (!block.translated) continue;
    const bHash = hashBlockText(block.text);
    const bNorm = normalizeMatchText(block.text);
    let bestIdx = -1;
    let bestScore = -1;
    for (const cand of candidates) {
      if (used.has(cand.index)) continue;
      if (cand.plainHash === bHash || (bNorm.length > 0 && cand.normText === bNorm)) {
        const score = (cand.block.id === block.id ? 2 : 0) + rectIoU(cand.block.rect, block.rect);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = cand.index;
        }
      }
    }
    if (bestIdx >= 0) used.add(bestIdx);
  }

  return nextBlocks.map((block) => {
    if (block.translated) return block;

    const bHash = hashBlockText(block.text);
    const bNorm = normalizeMatchText(block.text);

    // 1. Exact plainHash / normalized sourceText match
    let matched: (typeof candidates)[number] | null = null;
    let bestScore = -1;
    for (const cand of candidates) {
      if (used.has(cand.index)) continue;
      if (cand.plainHash === bHash || (bNorm.length > 0 && cand.normText === bNorm)) {
        const score = (cand.block.id === block.id ? 2 : 0) + rectIoU(cand.block.rect, block.rect);
        if (score > bestScore) {
          bestScore = score;
          matched = cand;
        }
      }
    }

    // 2. Exact block ID match with overlapping rect or matching source text
    if (!matched) {
      for (const cand of candidates) {
        if (used.has(cand.index)) continue;
        if (cand.block.id !== block.id) continue;
        const iou = rectIoU(cand.block.rect, block.rect);
        const contain = rectContainment(cand.block.rect, block.rect);
        const textSim = textOverlapRatio(cand.block.text, block.text);
        if (iou >= 0.35 || contain >= 0.5 || textSim >= 0.45) {
          matched = cand;
          break;
        }
      }
    }

    // 3. High-IoU overlapping rect match (or strong containment + text overlap)
    if (!matched) {
      let bestGeoScore = 0;
      for (const cand of candidates) {
        if (used.has(cand.index)) continue;
        const iou = rectIoU(cand.block.rect, block.rect);
        const contain = rectContainment(cand.block.rect, block.rect);
        const textSim = textOverlapRatio(cand.block.text, block.text);
        const qualified = iou >= 0.45 || (contain >= 0.7 && textSim >= 0.35);
        if (!qualified) continue;
        const score = iou * 2 + contain * 0.5 + textSim * 0.5;
        if (score > bestGeoScore) {
          bestGeoScore = score;
          matched = cand;
        }
      }
    }

    if (!matched) return block;
    used.add(matched.index);
    return {
      ...block,
      translated: matched.block.translated,
      segments: matched.block.segments,
      error: undefined,
    };
  });
}

function sortReadingOrder<T extends { rect: NormalizedRect }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const dy = a.rect.y - b.rect.y;
    if (Math.abs(dy) > 0.008) return dy;
    return a.rect.x - b.rect.x;
  });
}

function collectBlockCitations(
  blockRect: NormalizedRect,
  pageCitations: InlineCitation[] | undefined,
): InlineCitation[] {
  if (!pageCitations?.length) return [];
  return sortReadingOrder(pageCitations.filter((c) => rectContainsOrOverlaps(blockRect, c.rect)));
}

function collectBlockGlossaryMentions(
  blockRect: NormalizedRect,
  pageMentions: GlossaryMention[] | undefined,
): GlossaryMention[] {
  if (!pageMentions?.length) return [];
  return sortReadingOrder(pageMentions.filter((m) => rectContainsOrOverlaps(blockRect, m.rect)));
}

function segmentsStructurallyEqual(
  a: RichSegment[] | undefined,
  b: RichSegment[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const sa = a[i];
    const sb = b[i];
    if (sa.kind !== sb.kind) return false;
    if (sa.kind === 'text' && sb.kind === 'text') {
      if (sa.text !== sb.text) return false;
    } else if (sa.kind === 'math' && sb.kind === 'math') {
      if (sa.text !== sb.text) return false;
    } else if (sa.kind === 'ruby' && sb.kind === 'ruby') {
      if (
        sa.text !== sb.text ||
        sa.ruby !== sb.ruby ||
        sa.termId !== sb.termId ||
        sa.displayStyle !== sb.displayStyle ||
        sa.entry !== sb.entry
      ) {
        return false;
      }
    } else if (sa.kind === 'citation' && sb.kind === 'citation') {
      if (sa.label !== sb.label || sa.citation.id !== sb.citation.id) return false;
    } else if (sa.kind === 'glossary' && sb.kind === 'glossary') {
      if (
        sa.term !== sb.term ||
        sa.label !== sb.label ||
        sa.ruby !== sb.ruby ||
        sa.termId !== sb.termId ||
        sa.displayStyle !== sb.displayStyle ||
        sa.entry !== sb.entry
      ) {
        return false;
      }
    }
  }
  return true;
}

interface PreparedBlock {
  block: TranslatedBlock;
  tokenized: TokenizedBlock;
  tokenHash: string;
  plainHash: string;
}

export function useDesktopTranslation(
  params: UseDesktopTranslationParams,
): DesktopTranslationController & TranslationProgress & { retranslateBlocksForTerm: (term: string) => Promise<void> } {
  const {
    tabId,
    pdfDoc,
    paperHash,
    paperTitle,
    numPages,
    currentPage,
    mode,
    profile,
    glossaryMap,
    paperTerms,
    assetsMap,
    refRange,
    docIsTwoCol,
    zonesByPage,
    citationsByPage,
    glossaryMentionsByPage,
    allowOfflineFallback = false,
    onMissingConfig,
  } = params;

  const resolvedTabId = tabId ?? paperHash ?? 'default';

  const tabState = useTranslationStore(
    (s) => s.byTab[resolvedTabId] ?? EMPTY_TAB_TRANSLATION_STATE,
  );
  const hasStoredLlmApiKey = usePreferencesStore((s) => s.credentialStatus.llmApiKey);

  const fastModel = usePreferencesStore(s => s.schedulerConfig?.fastModel.trim());
  const profileConfigured = isProfileReadyForTranslation(profile, hasStoredLlmApiKey);
  const effectiveProfile = useMemo<TranslateProfile>(
    () =>
      !profileConfigured && allowOfflineFallback
        ? buildOfflineFallbackProfile(profile)
        : fastModel && profile.providerKind !== 'deterministic_eval' ? { ...profile, model: fastModel } : profile,
    [profileConfigured, allowOfflineFallback, profile, fastModel],
  );

  const metadataRef = useRef(params);
  metadataRef.current = params;
  const requests = useRef(new Map<string, ReadonlySet<number>>());
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const rawProfileRef = useRef(profile);
  rawProfileRef.current = profile;
  const profileConfiguredRef = useRef(profileConfigured);
  profileConfiguredRef.current = profileConfigured;
  const profileRef = useRef(effectiveProfile);
  profileRef.current = effectiveProfile;
  const allowOfflineFallbackRef = useRef(allowOfflineFallback);
  allowOfflineFallbackRef.current = allowOfflineFallback;
  const glossaryRef = useRef(glossaryMap);
  glossaryRef.current = glossaryMap;
  const paperTermsRef = useRef(paperTerms);
  paperTermsRef.current = paperTerms;
  const refRangeRef = useRef(refRange);
  refRangeRef.current = refRange;
  const docIsTwoColRef = useRef(docIsTwoCol);
  docIsTwoColRef.current = docIsTwoCol;
  const zonesByPageRef = useRef(zonesByPage);
  zonesByPageRef.current = zonesByPage;
  const citationsByPageRef = useRef(citationsByPage);
  citationsByPageRef.current = citationsByPage;
  const glossaryMentionsByPageRef = useRef(glossaryMentionsByPage);
  glossaryMentionsByPageRef.current = glossaryMentionsByPage;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const onMissingConfigRef = useRef(onMissingConfig);
  onMissingConfigRef.current = onMissingConfig;

  const sqliteCacheRef = useRef<Map<string, string>>(new Map());
  const sqliteHydratedSigRef = useRef<string>('');
  const tokenizedCacheRef = useRef<Map<string, TokenizedBlock>>(new Map());
  const doneSetRef = useRef<Set<number>>(new Set());
  const visitedSetRef = useRef<Set<number>>(new Set());
  const runTokenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastParseSigRef = useRef<string>('');

  const rubyTermMode: RubyTermMode = effectiveProfile.rubyTermMode ?? 'smart';
  const cacheProviderKey = providerCacheKey(effectiveProfile);

  // Keep profile.rubyTermMode strictly OUT of profileSig so toggling ruby mode triggers
  // 0 LLM calls and 0 SQLite cache invalidations.
  const profileSig = useMemo(
    () =>
      JSON.stringify([
        paperHash ?? '',
        cacheProviderKey,
        effectiveProfile.model,
        effectiveProfile.targetLang,
      ]),
    [paperHash, cacheProviderKey, effectiveProfile.model, effectiveProfile.targetLang],
  );

  const parseSig = useMemo(() => {
    const assetCount = assetsMap ? Object.keys(assetsMap).length : 0;
    const citationPages = citationsByPage ? Object.keys(citationsByPage).length : 0;
    const mentionPages = glossaryMentionsByPage ? Object.keys(glossaryMentionsByPage).length : 0;
    const zoneSig = zonesByPage
      ? Object.entries(zonesByPage)
          .map(([p, z]) => `${p}:${z.zones.length}:${z.figureRects.length}`)
          .join(',')
      : '';
    const refTag = refRange ? `${refRange.startPage}:${refRange.endPage}` : '';
    return `${assetCount}|${citationPages}|${mentionPages}|${zoneSig}|${docIsTwoCol ? 1 : 0}|${refTag}`;
  }, [assetsMap, citationsByPage, glossaryMentionsByPage, zonesByPage, docIsTwoCol, refRange]);

  const stop = useCallback(() => {
    runTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    useTranslationStore.getState().patchTabState(resolvedTabId, { running: false, streamingBlocks: {}, pipelinePhase: 'idle' });
  }, [resolvedTabId]);

  // Track active page per tab in store
  useEffect(() => {
    useTranslationStore.getState().setActivePage(resolvedTabId, currentPage);
    for (const [requestId, pages] of requests.current) {
      void desktopAdapter.schedulerSetPriority(requestId, pages.has(currentPage) ? 220 : 80).catch(() => {});
    }
  }, [resolvedTabId, currentPage]);

  // Abort active requests on unmount WITHOUT wiping tab-scoped Zustand state
  useEffect(() => {
    return () => {
      runTokenRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      useTranslationStore.getState().patchTabState(resolvedTabId, { running: false, streamingBlocks: {}, pipelinePhase: 'idle' });
    };
  }, [resolvedTabId]);

  // Preserve tab translation state across tab switches; reset only when paper or profile changes
  useEffect(() => {
    const store = useTranslationStore.getState();
    const existing = store.getTabState(resolvedTabId);

    if (!pdfDoc || !paperHash) {
      stop();
      doneSetRef.current = new Set();
      visitedSetRef.current = new Set();
      return;
    }

    if (existing.profileSig && existing.profileSig !== profileSig) {
      stop();
      sqliteCacheRef.current = new Map();
      sqliteHydratedSigRef.current = '';
      tokenizedCacheRef.current = new Map();
      doneSetRef.current = new Set();
      visitedSetRef.current = new Set();
      store.resetTabCache(resolvedTabId, profileSig);
      return;
    }

    // Same tab + same paper/profile: hydrate local refs from persisted Zustand store
    const restoredDone = new Set<number>(existing.donePageNumbers);
    for (const [pageStr, pageBlocks] of Object.entries(existing.blocksByPage)) {
      const p = Number(pageStr);
      if (pageBlocks.length > 0 && pageBlocks.every((b) => Boolean(b.translated) && !b.error)) {
        restoredDone.add(p);
      }
    }
    doneSetRef.current = restoredDone;
    visitedSetRef.current = new Set();
    if (!existing.profileSig) {
      store.patchTabState(resolvedTabId, { profileSig });
    }
  }, [resolvedTabId, pdfDoc, paperHash, profileSig, stop]);

  const prepareBlock = useCallback(
    (rawBlock: PdfParagraphBlock, pageNumber: number): PreparedBlock => {
      const blockCitations = collectBlockCitations(
        rawBlock.rect,
        citationsByPageRef.current?.[pageNumber],
      );
      const blockGlossary = collectBlockGlossaryMentions(
        rawBlock.rect,
        glossaryMentionsByPageRef.current?.[pageNumber],
      );
      const tokenized = tokenizeBlockText(rawBlock.text, blockCitations, blockGlossary);
      tokenizedCacheRef.current.set(rawBlock.id, tokenized);

      const tokenHash = hashBlockText(tokenized.tokenizedText);
      const plainHash = hashBlockText(rawBlock.text);

      // Prefer anchored v2 cache hit; gracefully fall back to plain-text cache hit (0 wasted LLM calls!)
      const cachedRaw =
        sqliteCacheRef.current.get(tokenHash) ?? sqliteCacheRef.current.get(plainHash);

      if (cachedRaw) {
        const restored = restoreTranslatedSegments(cachedRaw, tokenized, glossaryRef.current, {
          mode: profileRef.current.rubyTermMode ?? 'smart',
          glossaryMap: glossaryRef.current,
          sourceText: rawBlock.text,
          isHeading: rawBlock.isHeading,
        });
        return {
          block: {
            ...rawBlock,
            translated: restored.text,
            segments: restored.segments,
            error: undefined,
          },
          tokenized,
          tokenHash,
          plainHash,
        };
      }

      return {
        block: { ...rawBlock },
        tokenized,
        tokenHash,
        plainHash,
      };
    },
    [],
  );

  const ensureSqliteHydrated = useCallback(
    async (cfg: TranslateProfile, pKey: string, token: number) => {
      if (!paperHash) return;
      const sig = `${paperHash}|${pKey}|${cfg.model}|${cfg.targetLang}`;
      if (sqliteHydratedSigRef.current === sig) return;
      try {
        const cached = await desktopAdapter.getTranslations(
          paperHash,
          pKey,
          cfg.model,
          cfg.targetLang,
        );
        if (token !== runTokenRef.current) return;
        const fresh = new Map<string, string>();
        for (const [k, v] of Object.entries(cached)) {
          fresh.set(k, v);
        }
        sqliteCacheRef.current = fresh;
        sqliteHydratedSigRef.current = sig;
      } catch {
        // Continue without SQLite cache
      }
    },
    [paperHash],
  );

  const runLoop = useCallback(async (force?: (block: SectionTranslationBlock) => boolean) => {
    if (!pdfDoc || !paperHash || numPages <= 0) return;
    const rawReady = profileConfiguredRef.current || isProfileReadyForTranslation(rawProfileRef.current);

    // In Bilingual (`split`) mode when unconfigured, let BilingualSidePane display its
    // inline cold-start setup card without ambushing the user with a blocking modal or error hairline.
    if (!rawReady && modeRef.current === 'split') {
      const existing = useTranslationStore.getState().getTabState(resolvedTabId);
      const hasBlocksOnCurrent = (existing.blocksByPage[currentPageRef.current]?.length ?? 0) > 0;
      if (!hasBlocksOnCurrent || !allowOfflineFallbackRef.current) {
        useTranslationStore.getState().patchTabState(resolvedTabId, {
          running: false,
          error: null,
        });
        return;
      }
    }

    const cfg = profileRef.current;

    if (!isProfileReadyForTranslation(cfg)) {
      useTranslationStore.getState().patchTabState(resolvedTabId, {
        running: false,
        error: modeRef.current === 'split' ? null : t('translate.missingConfigPrompt'),
      });
      if (modeRef.current !== 'split') {
        onMissingConfigRef.current?.();
      }
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const token = ++runTokenRef.current;

    const store = useTranslationStore.getState();
    store.patchTabState(resolvedTabId, {
      running: true,
      error: null,
      profileSig,
    });

    if (desktopAdapter.isDesktop() && cfg.providerKind !== 'deterministic_eval') {
      const { signal } = controller;
      const patch = (progress: Partial<TranslationProgress>) => {
        if (!signal.aborted) store.patchTabState(resolvedTabId, progress);
      };
      patch({ pipelinePhase: 'terms', streamingBlocks: {}, activeDomains: [], draftCount: 0, polishedCount: 0 });
      const blocks: SectionTranslationBlock[] = [];
      const stages = new Map<string, 'draft' | 'polished'>();
      const remaining = new Map<number, number>();
      const counts = { draft: 0, polished: 0 };
      try {
        const [outline, metadata] = await Promise.all([
          extractPdfOutline(pdfDoc, signal),
          pdfDoc.getMetadata?.().catch(() => null),
        ]);
        const pdfTitle = (metadata?.info as { Title?: string } | undefined)?.Title;
        for (let page = 1; page <= numPages; page++) {
          const paragraphs = await extractPdfPageBlocks(pdfDoc, page, signal, {
            docIsTwoCol: docIsTwoColRef.current, refRange: refRangeRef.current,
            layoutZones: zonesByPageRef.current?.[page], zonesByPage: zonesByPageRef.current,
          });
          signal.throwIfAborted();
          remaining.set(page, paragraphs.length);
          const pageBlocks = paragraphs.map(b => {
            const { tokenized } = prepareBlock(b, page);
            const blockHash = hashBlockText(JSON.stringify([b.id, b.text, tokenized.tokenizedText]));
            blocks.push({ ...b, tokenized, blockHash });
            return { ...b, blockHash };
          });
          const previous = store.getTabState(resolvedTabId).blocksByPage[page] ?? [];
          store.setPageBlocks(resolvedTabId, page, pageBlocks.map(b => previous.find(old => old.blockHash === b.blockHash) ?? b));
          if (!paragraphs.length) {
            doneSetRef.current.add(page);
            store.markPageDone(resolvedTabId, page);
          }
        }
        const restore = (b: SectionTranslationBlock, text: string) =>
          restoreTranslatedSegments(text, b.tokenized, glossaryRef.current, {
            mode: profileRef.current.rubyTermMode ?? 'smart', glossaryMap: glossaryRef.current,
            sourceText: b.text, isHeading: b.isHeading,
          });
        await runSectionTranslation({
          blocks, outline, profile: cfg, paperHash, title: typeof pdfTitle === 'string' && pdfTitle.trim() ? pdfTitle : paperTitle, generation: token, signal,
          abstractText: metadataRef.current.abstractText, arxivCategory: metadataRef.current.arxivCategory,
          currentPage: () => currentPageRef.current, restore, force,
          onPhase: pipelinePhase => patch({ pipelinePhase }),
          onDomains: activeDomains => patch({ activeDomains }),
          trackRequest(id, pages) {
            requests.current.set(id, pages);
            return () => { requests.current.delete(id); };
          },
          onPreview(hash, text) {
            if (signal.aborted) return;
            const streamingBlocks = { ...store.getTabState(resolvedTabId).streamingBlocks };
            if (text === null) delete streamingBlocks[hash];
            else streamingBlocks[hash] = text;
            patch({ streamingBlocks });
          },
          onCommit(block, record) {
            const previous = stages.get(block.blockHash);
            if (previous) counts[previous]--;
            counts[record.stage]++;
            stages.set(block.blockHash, record.stage);
            const restored = restore(block, record.encodedText ?? record.translatedText);
            store.updateBlock(resolvedTabId, block.pageNumber, block.id, b => ({
              ...b, translated: restored.text, segments: restored.segments, error: undefined,
            }));
            if (!previous) {
              const left = remaining.get(block.pageNumber)! - 1;
              remaining.set(block.pageNumber, left);
              if (left === 0) {
                doneSetRef.current.add(block.pageNumber);
                store.markPageDone(resolvedTabId, block.pageNumber);
              }
            }
            patch({ polishedCount: counts.polished, draftCount: counts.draft });
          },
        });
        patch({ pipelinePhase: 'done' });
      } catch (error) {
        if (!signal.aborted) store.patchTabState(resolvedTabId, { pipelinePhase: 'idle',
          error: error instanceof Error ? error.message : String(error) });
      } finally {
        if (!signal.aborted) store.patchTabState(resolvedTabId, { running: false, streamingBlocks: {} });
      }
      return;
    }

    const pKey = providerCacheKey(cfg);
    await ensureSqliteHydrated(cfg, pKey, token);
    if (token !== runTokenRef.current || controller.signal.aborted) return;

    const pickNextPage = (): number | null => {
      const cur = currentPageRef.current;
      const priority = [cur, cur + 1, cur - 1, cur + 2].filter(
        (p) =>
          p >= 1 &&
          p <= numPages &&
          !doneSetRef.current.has(p) &&
          !visitedSetRef.current.has(p),
      );
      if (priority.length > 0) return priority[0];
      for (let p = 1; p <= numPages; p += 1) {
        if (!doneSetRef.current.has(p) && !visitedSetRef.current.has(p)) return p;
      }
      return null;
    };

    const translatePage = async (pageNumber: number) => {
      visitedSetRef.current.add(pageNumber);

      const extractOpts: ExtractPageBlocksOptions = {
        docIsTwoCol: docIsTwoColRef.current,
        refRange: refRangeRef.current,
        layoutZones: zonesByPageRef.current?.[pageNumber],
        zonesByPage: zonesByPageRef.current,
      };

      const extracted = await extractPdfPageBlocks(
        pdfDoc,
        pageNumber,
        controller.signal,
        extractOpts,
      );
      if (token !== runTokenRef.current || controller.signal.aborted) return;

      const prepared = extracted.map((rawBlock) => prepareBlock(rawBlock, pageNumber));
      const blocks = prepared.map((p) => p.block);

      useTranslationStore.getState().setPageBlocks(resolvedTabId, pageNumber, [...blocks]);

      const pending = prepared.filter((p) => !p.block.translated);
      if (pending.length === 0) {
        doneSetRef.current.add(pageNumber);
        useTranslationStore.getState().markPageDone(resolvedTabId, pageNumber);
        return;
      }

      const batches: PreparedBlock[][] = [];
      for (let i = 0; i < pending.length; i += BATCH_SIZE) {
        batches.push(pending.slice(i, i + BATCH_SIZE));
      }

      const concurrency = Math.max(1, Math.min(5, cfg.concurrency || 3));
      let cursor = 0;
      let pageHadError = false;

      const worker = async () => {
        while (token === runTokenRef.current && !controller.signal.aborted) {
          const idx = cursor++;
          if (idx >= batches.length) return;
          const batch = batches[idx];
          try {
            const results = await translateBatchViaLlm(
              batch.map((item) => item.tokenized.tokenizedText),
              cfg,
              {
                paperHash,
                paperTitle,
                glossaryMap: glossaryRef.current,
                lockedTerms: paperTermsRef.current,
                sourceTexts: batch.map((item) => item.block.text),
                signal: controller.signal,
              },
            );
            if (token !== runTokenRef.current || controller.signal.aborted) return;

            const toPersist = batch.map((item, i) => ({
              blockHash: item.tokenHash, translatedText: results[i] || item.tokenized.tokenizedText,
            }));
            await desktopAdapter.putTranslations(paperHash, pKey, cfg.model, cfg.targetLang, toPersist);
            if (token !== runTokenRef.current || controller.signal.aborted) return;
            const activeRubyMode: RubyTermMode = profileRef.current.rubyTermMode ?? 'smart';
            batch.forEach((item, i) => {
              const rawTranslated = results[i] || item.tokenized.tokenizedText;
              const restored = restoreTranslatedSegments(
                rawTranslated,
                item.tokenized,
                glossaryRef.current,
                {
                  mode: activeRubyMode,
                  glossaryMap: glossaryRef.current,
                  sourceText: item.block.text,
                  isHeading: item.block.isHeading,
                },
              );
              item.block.translated = restored.text;
              item.block.segments = restored.segments;
              item.block.error = undefined;

              sqliteCacheRef.current.set(item.tokenHash, rawTranslated);
            });

            const snapshot = blocks.map((b) => ({ ...b }));
            useTranslationStore.getState().setPageBlocks(resolvedTabId, pageNumber, snapshot);
          } catch (batchErr) {
            if (isAbortError(batchErr) || controller.signal.aborted || token !== runTokenRef.current) {
              return;
            }
            pageHadError = true;
            const errMsg = batchErr instanceof Error ? batchErr.message : String(batchErr);
            // Isolate failure to the affected blocks so remaining batches & pages continue!
            for (const item of batch) {
              item.block.error = errMsg;
            }
            const snapshot = blocks.map((b) => ({ ...b }));
            useTranslationStore.getState().setPageBlocks(resolvedTabId, pageNumber, snapshot);
            useTranslationStore.getState().patchTabState(resolvedTabId, { error: errMsg });
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, batches.length) }, () => worker()),
      );

      if (token === runTokenRef.current && !controller.signal.aborted && !pageHadError) {
        doneSetRef.current.add(pageNumber);
        useTranslationStore.getState().markPageDone(resolvedTabId, pageNumber);
      }
    };

    try {
      while (token === runTokenRef.current && !controller.signal.aborted) {
        const nextPage = pickNextPage();
        if (nextPage === null) break;
        try {
          await translatePage(nextPage);
        } catch (pageErr) {
          if (isAbortError(pageErr) || controller.signal.aborted || token !== runTokenRef.current) {
            break;
          }
          const errMsg = pageErr instanceof Error ? pageErr.message : String(pageErr);
          useTranslationStore.getState().patchTabState(resolvedTabId, { error: errMsg });
        }
      }
    } finally {
      if (token === runTokenRef.current) {
        useTranslationStore.getState().patchTabState(resolvedTabId, { running: false, streamingBlocks: {}, pipelinePhase: 'idle' });
      }
    }
  }, [
    resolvedTabId,
    pdfDoc,
    paperHash,
    paperTitle,
    numPages,
    profileSig,
    ensureSqliteHydrated,
    prepareBlock,
  ]);

  // Reconcile cleanly when parsePaper finishes (zero startup race, reusing SQLite cache with 0 wasted LLM calls)
  useEffect(() => {
    if (!pdfDoc || !paperHash) return;
    if (!lastParseSigRef.current) {
      lastParseSigRef.current = parseSig;
      return;
    }
    if (lastParseSigRef.current === parseSig) return;
    lastParseSigRef.current = parseSig;
    if (desktopAdapter.isDesktop() && profileRef.current.providerKind !== 'deterministic_eval') {
      if (modeRef.current !== 'off') void runLoop();
      return;
    }

    const existing = useTranslationStore.getState().getTabState(resolvedTabId);
    const loadedPages = Object.keys(existing.blocksByPage)
      .map(Number)
      .filter((p) => Number.isFinite(p) && p >= 1);
    if (loadedPages.length === 0) return;

    let cancelled = false;
    void (async () => {
      const cfg = profileRef.current;
      const pKey = providerCacheKey(cfg);
      await ensureSqliteHydrated(cfg, pKey, runTokenRef.current);
      if (cancelled) return;

      let needsMoreWork = false;
      for (const pageNumber of loadedPages) {
        if (cancelled) return;
        try {
          const extractOpts: ExtractPageBlocksOptions = {
            docIsTwoCol: docIsTwoColRef.current,
            refRange: refRangeRef.current,
            layoutZones: zonesByPageRef.current?.[pageNumber],
            zonesByPage: zonesByPageRef.current,
          };
          const extracted = await extractPdfPageBlocks(pdfDoc, pageNumber, undefined, extractOpts);
          if (cancelled) return;

          const prepared = extracted.map((rawBlock) => prepareBlock(rawBlock, pageNumber));
          const latestPrevBlocks =
            useTranslationStore.getState().getTabState(resolvedTabId).blocksByPage[pageNumber] ??
            existing.blocksByPage[pageNumber];
          const blocks = reconcileTranslatedBlocks(
            prepared.map((p) => p.block),
            latestPrevBlocks,
          );
          useTranslationStore.getState().setPageBlocks(resolvedTabId, pageNumber, blocks);

          if (blocks.some((b) => !b.translated)) {
            doneSetRef.current.delete(pageNumber);
            visitedSetRef.current.delete(pageNumber);
            needsMoreWork = true;
          } else {
            doneSetRef.current.add(pageNumber);
          }
        } catch {
          // Ignore single-page reconciliation errors
        }
      }

      if (!cancelled) {
        const donePageNumbers = [...doneSetRef.current].sort((a, b) => a - b);
        useTranslationStore.getState().patchTabState(resolvedTabId, {
          donePageNumbers,
          donePages: donePageNumbers.length,
        });
        if (needsMoreWork && modeRef.current !== 'off') {
          void runLoop();
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [resolvedTabId, pdfDoc, paperHash, parseSig, ensureSqliteHydrated, prepareBlock, runLoop]);

  // Live <1ms ruby terminology re-annotation when rubyTermMode or glossaryMap changes (0 LLM calls!)
  useEffect(() => {
    const store = useTranslationStore.getState();
    const existing = store.getTabState(resolvedTabId);
    const pageEntries = Object.entries(existing.blocksByPage);
    if (pageEntries.length === 0) return;

    for (const [pageStr, pageBlocks] of pageEntries) {
      const pageNumber = Number(pageStr);
      if (!Number.isFinite(pageNumber) || !pageBlocks?.length) continue;

      let pageChanged = false;
      const nextBlocks = pageBlocks.map((block) => {
        if (!block.translated) return block;
        const baseSegments: RichSegment[] =
          block.segments && block.segments.length > 0
            ? block.segments
            : [{ kind: 'text', text: block.translated }];
        const nextSegments = annotateRubySegments(baseSegments, {
          mode: rubyTermMode,
          glossaryMap,
          sourceText: block.text,
          isHeading: block.isHeading,
        });
        if (segmentsStructurallyEqual(block.segments, nextSegments)) {
          return block;
        }
        pageChanged = true;
        return {
          ...block,
          segments: nextSegments,
        };
      });

      if (pageChanged) {
        store.setPageBlocks(resolvedTabId, pageNumber, nextBlocks);
      }
    }
  }, [resolvedTabId, rubyTermMode, glossaryMap]);

  // Trigger translation loop when mode turns on or pages remain
  useEffect(() => {
    if (mode === 'off') {
      stop();
      return;
    }
    const pendingReview = desktopAdapter.isDesktop() && profileRef.current.providerKind !== 'deterministic_eval'
      && profileRef.current.polishMode !== 'off' && useTranslationStore.getState().getTabState(resolvedTabId).draftCount > 0;
    if (pdfDoc && paperHash && (doneSetRef.current.size < numPages || pendingReview)) {
      void runLoop();
    }
  }, [mode, pdfDoc, paperHash, numPages, profileSig, profileConfigured, effectiveProfile.polishMode, resolvedTabId, runLoop, stop]);

  const retryBlock = useCallback(
    async (pageNumber: number, blockId: string) => {
      if (!paperHash) return;
      const store = useTranslationStore.getState();
      const pageBlocks = store.getTabState(resolvedTabId).blocksByPage[pageNumber];
      const target = pageBlocks?.find((b) => b.id === blockId);
      if (!target) return;

      const cfg = profileRef.current;
      if (!isProfileReadyForTranslation(cfg)) {
        store.patchTabState(resolvedTabId, {
          error: modeRef.current === 'split' ? null : t('translate.missingConfigPrompt'),
        });
        if (modeRef.current !== 'split') {
          onMissingConfigRef.current?.();
        }
        return;
      }

      if (desktopAdapter.isDesktop() && cfg.providerKind !== 'deterministic_eval') {
        await runLoop(b => b.id === blockId && b.pageNumber === pageNumber);
        return;
      }
      // Clear previous error optimistically
      store.updateBlock(resolvedTabId, pageNumber, blockId, (b) => ({ ...b, error: undefined }));

      const tokenized =
        tokenizedCacheRef.current.get(blockId) ??
        tokenizeBlockText(
          target.text,
          collectBlockCitations(target.rect, citationsByPageRef.current?.[pageNumber]),
          collectBlockGlossaryMentions(target.rect, glossaryMentionsByPageRef.current?.[pageNumber]),
        );
      tokenizedCacheRef.current.set(blockId, tokenized);

      try {
        const [rawTranslated] = await translateBatchViaLlm([tokenized.tokenizedText], cfg, {
          paperHash,
          paperTitle,
          glossaryMap: glossaryRef.current,
          lockedTerms: paperTermsRef.current,
          sourceTexts: [target.text],
        });
        const restored = restoreTranslatedSegments(rawTranslated, tokenized, glossaryRef.current, {
          mode: profileRef.current.rubyTermMode ?? 'smart',
          glossaryMap: glossaryRef.current,
          sourceText: target.text,
          isHeading: target.isHeading,
        });
        const h = hashBlockText(tokenized.tokenizedText);
        await desktopAdapter.putTranslations(
          paperHash,
          providerCacheKey(cfg),
          cfg.model,
          cfg.targetLang,
          [{ blockHash: h, translatedText: rawTranslated }],
        );
        sqliteCacheRef.current.set(h, rawTranslated);

        useTranslationStore
          .getState()
          .updateBlock(resolvedTabId, pageNumber, blockId, (b) => ({
            ...b,
            translated: restored.text,
            segments: restored.segments,
            error: undefined,
          }));

        const updatedBlocks =
          useTranslationStore.getState().getTabState(resolvedTabId).blocksByPage[pageNumber] ?? [];
        if (updatedBlocks.length > 0 && updatedBlocks.every((b) => Boolean(b.translated) && !b.error)) {
          doneSetRef.current.add(pageNumber);
          useTranslationStore.getState().markPageDone(resolvedTabId, pageNumber);
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        useTranslationStore
          .getState()
          .updateBlock(resolvedTabId, pageNumber, blockId, (b) => ({ ...b, error: errMsg }));
        useTranslationStore.getState().patchTabState(resolvedTabId, { error: errMsg });
      }
    },
    [resolvedTabId, paperHash, paperTitle, runLoop],
  );

  const clearCacheAndRetranslate = useCallback(async () => {
    stop();
    if (paperHash) {
      await desktopAdapter.clearTranslations(paperHash);
    }
    sqliteCacheRef.current = new Map();
    sqliteHydratedSigRef.current = '';
    tokenizedCacheRef.current = new Map();
    doneSetRef.current = new Set();
    visitedSetRef.current = new Set();
    useTranslationStore.getState().resetTabCache(resolvedTabId, profileSig);
    if (modeRef.current !== 'off') {
      void runLoop();
    }
  }, [resolvedTabId, paperHash, profileSig, stop, runLoop]);

  const resume = useCallback(() => {
    visitedSetRef.current = new Set();
    void runLoop();
  }, [runLoop]);

  return {
    pipelinePhase: tabState.pipelinePhase,
    streamingBlocks: tabState.streamingBlocks,
    activeDomains: tabState.activeDomains,
    draftCount: tabState.draftCount,
    polishedCount: tabState.polishedCount,
    retranslateBlocksForTerm: async (term: string) => {
      if (term.trim()) await runLoop(b => matchesTranslationTerm(b.text, term.trim()));
    },
    blocksByPage: tabState.blocksByPage,
    donePages: tabState.donePages,
    running: tabState.running,
    error: tabState.error,
    retryBlock,
    clearCacheAndRetranslate,
    resume,
    stop,
  };
}
