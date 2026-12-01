import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Cpu,
  Crosshair,
  Eye,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Settings,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import clsx from 'clsx';
import type {
  OllamaModelInfo,
  RubyTermMode,
  TermLookupPayload,
  TranslateProfile,
} from '../../domain/desktop';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { isProfileReadyForTranslation, probeOllamaModels } from '../../services/desktopTranslator';
import { resolveTermDisplayStyle } from '../../services/termDefinitions';
import type { DesktopTranslationController } from '../../services/useDesktopTranslation';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import { useTranslationStore } from '../../state/translationStore';
import type { NormalizedRect, ReaderMention } from '../../types/paper';
import { differsFromSourceText } from '../../utils/textCleanup';
import { OverlayRichText } from '../reader/OverlayRichText';

export interface BilingualSidePaneProps {
  currentPage: number;
  numPages: number;
  width?: number;
  className?: string;
  translation: DesktopTranslationController & {
    clearCacheAndRetranslate?: () => Promise<void> | void;
  };
  onJumpToRect: (pageNumber: number, rect: NormalizedRect) => void;
  onPassiveSyncToPdf?: (pageNumber: number, rect: NormalizedRect, blockOffset: number) => void;
  onOpenSettings: () => void;
  tabId?: string;
  paperHash?: string | null;
  activeBlockId?: string | null;
  onMentionHover?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave?: () => void;
  onMentionClick?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onTermClick?: (payload: TermLookupPayload, anchor: HTMLElement) => void;
}

type GlobalSourceMode = 'bilingual' | 'only' | 'original';

const MIN_WIDTH = 300;
const MAX_WIDTH = 760;

function blockHasRubySegments(block: TranslatedBlock, mode: RubyTermMode): boolean {
  if (!block.segments?.length || mode === 'off' || mode === 'underline' || block.isHeading) {
    return false;
  }
  return block.segments.some((seg) => {
    if (seg.kind !== 'ruby' && seg.kind !== 'glossary') return false;
    const base = (seg.kind === 'ruby' ? seg.text : seg.label || seg.term).trim();
    const ruby = seg.ruby?.trim() ?? '';
    return (
      resolveTermDisplayStyle({
        baseZh: base,
        enRuby: ruby,
        mode,
        isHeading: block.isHeading,
      }) === 'ruby'
    );
  });
}

function formatProviderBadge(
  profile: TranslateProfile,
  t: ReturnType<typeof useI18n>['t'],
): string {
  if (profile.providerKind === 'deterministic_eval') {
    return t('translate.providerEval');
  }
  const model = profile.model.trim();
  if (profile.providerKind === 'ollama') {
    return model ? `Ollama · ${model}` : t('translate.providerOllama');
  }
  return model || t('translate.providerOpenAi');
}

/**
 * Right-side streaming bilingual companion pane.
 * Direct-DOM drag resizing on the left edge commits to layoutStore only on pointerup (AGENTS.md Rule #1).
 */
export function BilingualSidePane({
  currentPage,
  numPages,
  width,
  className,
  translation,
  onJumpToRect,
  onPassiveSyncToPdf,
  onOpenSettings,
  tabId,
  paperHash,
  activeBlockId,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
  onTermClick,
}: BilingualSidePaneProps) {
  const { t } = useI18n();
  const storeWidth = useLayoutStore((s) => s.bilingualWidth);
  const resolvedWidth = width ?? storeWidth;
  const profile = usePreferencesStore((s) => s.translateProfile);
  const credentialStatus = usePreferencesStore((s) => s.credentialStatus);
  const rubyTermMode = usePreferencesStore((s) => s.translateProfile.rubyTermMode ?? 'smart');
  const setTranslateProfile = usePreferencesStore((s) => s.setTranslateProfile);
  const showToast = useOverlayStore((s) => s.showToast);

  const { blocksByPage, streamingBlocks, donePages, running, error, retryBlock, resume, stop } =
    translation;
  const renderedPages = useMemo(() => {
    const pages = Object.keys(blocksByPage)
      .map(Number)
      .filter((p) => Number.isFinite(p) && p >= 1 && (blocksByPage[p]?.length ?? 0) > 0)
      .sort((a, b) => a - b);
    if (pages.length === 0) return [currentPage];
    if (!pages.includes(currentPage) && (blocksByPage[currentPage]?.length ?? 0) === 0) {
      return pages;
    }
    return pages;
  }, [blocksByPage, currentPage]);
  const allRenderedBlocks = useMemo(() => {
    const list: TranslatedBlock[] = [];
    for (const p of renderedPages) {
      const blocks = blocksByPage[p];
      if (blocks?.length) list.push(...blocks);
    }
    return list;
  }, [blocksByPage, renderedPages]);
  const blockById = useMemo(() => {
    const map = new Map<string, TranslatedBlock>();
    for (const block of allRenderedBlocks) {
      map.set(block.id, block);
    }
    return map;
  }, [allRenderedBlocks]);

  const asideRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const pageHeaderRefs = useRef<Map<number, HTMLElement>>(new Map());
  const lastUserScrollRef = useRef<number>(0);
  const programmaticScrollUntilRef = useRef<number>(0);
  const reverseScrollRafRef = useRef<number | null>(null);
  const pendingLayoutAnchorRef = useRef<{ blockId: string; offsetRatio: number } | null>(null);
  const blockByIdRef = useRef<Map<string, TranslatedBlock>>(blockById);
  blockByIdRef.current = blockById;

  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(activeBlockId ?? null);
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [sourceMode, setSourceMode] = useState<GlobalSourceMode>('bilingual');
  const [cardSourceOverrides, setCardSourceOverrides] = useState<Record<string, boolean>>({});
  const [retryingIds, setRetryingIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [clearingCache, setClearingCache] = useState(false);

  const [ollamaProbing, setOllamaProbing] = useState(false);
  const [ollamaModels, setOllamaModels] = useState<OllamaModelInfo[]>([]);
  const [ollamaChecked, setOllamaChecked] = useState(false);

  const configured = isProfileReadyForTranslation(profile, credentialStatus.llmApiKey);
  const progressPct = numPages > 0 ? Math.min(100, Math.round((donePages / numPages) * 100)) : 0;

  const captureReadingAnchor = useCallback((): { blockId: string; offsetRatio: number } | null => {
    const list = listRef.current;
    if (!list) return null;
    const listRect = list.getBoundingClientRect();
    const readingY = listRect.top + 64;
    let bestId: string | null = null;
    let bestDist = Infinity;
    let bestOffset = 0;

    for (const [id, el] of cardRefs.current.entries()) {
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (rect.top <= readingY && rect.bottom >= readingY) {
        return {
          blockId: id,
          offsetRatio: Math.max(0, Math.min(1, (readingY - rect.top) / rect.height)),
        };
      }
      const dist = readingY < rect.top ? rect.top - readingY : readingY - rect.bottom;
      if (dist < bestDist) {
        bestDist = dist;
        bestId = id;
        bestOffset = readingY < rect.top ? 0 : 1;
      }
    }
    return bestId ? { blockId: bestId, offsetRatio: bestOffset } : null;
  }, []);

  const alignCardToReadingLine = useCallback((blockId: string, offsetRatio = 0): boolean => {
    const list = listRef.current;
    const card = cardRefs.current.get(blockId);
    if (!list || !card) return false;
    const cardHeight = card.offsetHeight || card.getBoundingClientRect().height;
    if (cardHeight <= 0) return false;
    const listRect = list.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const cardTopInList = cardRect.top - listRect.top + list.scrollTop;
    const clampedOffset = Math.max(0, Math.min(1, offsetRatio));
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    const nextTop = Math.max(
      0,
      Math.min(maxScroll, Math.round(cardTopInList + clampedOffset * cardHeight - 64)),
    );
    programmaticScrollUntilRef.current = performance.now() + 220;
    if (Math.abs(list.scrollTop - nextTop) >= 1) {
      list.scrollTop = nextTop;
    }
    return true;
  }, []);

  // Restore exact reading anchor after source-mode, original-toggle, or width reflows
  useLayoutEffect(() => {
    const anchor = pendingLayoutAnchorRef.current;
    if (!anchor) return;
    pendingLayoutAnchorRef.current = null;
    alignCardToReadingLine(anchor.blockId, anchor.offsetRatio);
  }, [sourceMode, cardSourceOverrides, resolvedWidth, alignCardToReadingLine]);

  // Sync externally focused paragraph and scroll into view cleanly.
  useEffect(() => {
    if (!activeBlockId) return;
    setFocusedBlockId(activeBlockId);
    if (!alignCardToReadingLine(activeBlockId, 0)) {
      const el = cardRefs.current.get(activeBlockId);
      if (el) {
        programmaticScrollUntilRef.current = performance.now() + 220;
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }, [activeBlockId, alignCardToReadingLine]);

  // Follow explicit page jumps when the right pane is NOT actively being scrolled by the user
  useEffect(() => {
    if (activeBlockId) return;
    if (Date.now() - lastUserScrollRef.current < 800) return;
    const list = listRef.current;
    if (!list) return;
    if (renderedPages.length <= 1) {
      setFocusedBlockId(null);
      programmaticScrollUntilRef.current = performance.now() + 220;
      list.scrollTo?.({ top: 0, behavior: 'smooth' });
      return;
    }
    const pageEl = pageHeaderRefs.current.get(currentPage);
    if (pageEl && (pageEl.offsetHeight > 0 || pageEl.getBoundingClientRect().height > 0)) {
      const listRect = list.getBoundingClientRect();
      const pRect = pageEl.getBoundingClientRect();
      const targetTop = Math.max(0, Math.round(pRect.top - listRect.top + list.scrollTop - 12));
      programmaticScrollUntilRef.current = performance.now() + 220;
      if (Math.abs(list.scrollTop - targetTop) >= 2) {
        list.scrollTop = targetTop;
      }
    }
  }, [currentPage, activeBlockId, renderedPages.length]);

  // Forward scroll sync: PDF -> Bilingual (exact block-anchored alignment with jsdom ratio fallback)
  useEffect(() => {
    const onPdfPageScroll = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          tabId?: string;
          page: number;
          ratio: number;
          blockId?: string;
          blockOffset?: number;
        }>
      ).detail;
      if (!detail) return;
      if (detail.tabId && tabId && detail.tabId !== tabId) return;
      if (Date.now() - lastUserScrollRef.current < 800) return;

      if (detail.blockId) {
        setFocusedBlockId((prev) => (prev === detail.blockId ? prev : detail.blockId!));
        if (alignCardToReadingLine(detail.blockId, detail.blockOffset ?? 0)) {
          return;
        }
      }

      if (detail.page !== currentPage) return;
      if (typeof detail.ratio !== 'number' || !Number.isFinite(detail.ratio)) return;
      const list = listRef.current;
      if (!list) return;
      const maxScroll = list.scrollHeight - list.clientHeight;
      if (maxScroll <= 0) return;

      const clampedRatio = Math.max(0, Math.min(1, detail.ratio));
      const nextTop = Math.round(clampedRatio * maxScroll);
      programmaticScrollUntilRef.current = performance.now() + 220;
      if (Math.abs(list.scrollTop - nextTop) >= 1) {
        list.scrollTop = nextTop;
      }
    };

    window.addEventListener('refpin:pdf-page-scroll', onPdfPageScroll);
    return () => {
      window.removeEventListener('refpin:pdf-page-scroll', onPdfPageScroll);
    };
  }, [currentPage, tabId, alignCardToReadingLine]);

  // Reverse scroll sync: Bilingual -> PDF (passive follow, zero jump history pollution)
  const handleListScroll = useCallback(() => {
    if (performance.now() < programmaticScrollUntilRef.current) return;
    lastUserScrollRef.current = Date.now();
    if (reverseScrollRafRef.current !== null) return;
    reverseScrollRafRef.current = window.requestAnimationFrame(() => {
      reverseScrollRafRef.current = null;
      if (performance.now() < programmaticScrollUntilRef.current) return;
      const anchor = captureReadingAnchor();
      if (!anchor) return;
      const block = blockByIdRef.current.get(anchor.blockId);
      if (!block) return;
      setFocusedBlockId((prev) => (prev === block.id ? prev : block.id));
      onPassiveSyncToPdf?.(block.pageNumber, block.rect, anchor.offsetRatio);
    });
  }, [captureReadingAnchor, onPassiveSyncToPdf]);

  useEffect(
    () => () => {
      if (reverseScrollRafRef.current !== null) {
        window.cancelAnimationFrame(reverseScrollRafRef.current);
      }
    },
    [],
  );

  const probeLocalOllama = useCallback(async (timeoutMs = 1200) => {
    setOllamaProbing(true);
    try {
      const models = await probeOllamaModels('http://127.0.0.1:11434', timeoutMs);
      setOllamaModels(models);
    } catch {
      setOllamaModels([]);
    } finally {
      setOllamaProbing(false);
      setOllamaChecked(true);
    }
  }, []);

  // Quietly probe local Ollama once when unconfigured so zero-key users see 1-click activation.
  useEffect(() => {
    if (configured || ollamaChecked) return;
    let active = true;
    void (async () => {
      setOllamaProbing(true);
      try {
        const models = await probeOllamaModels('http://127.0.0.1:11434', 600);
        if (!active) return;
        setOllamaModels(models);
      } catch {
        if (!active) return;
        setOllamaModels([]);
      } finally {
        if (active) {
          setOllamaProbing(false);
          setOllamaChecked(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [configured, ollamaChecked]);

  /** Zero-rerender pointer resize: mutates DOM width during drag and commits once on pointerup. */
  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startW = asideRef.current?.offsetWidth ?? resolvedWidth;
    let latestW = startW;

    if (asideRef.current) {
      asideRef.current.dataset.resizing = 'true';
    }

    const onMove = (e: PointerEvent) => {
      const parentW = asideRef.current?.parentElement?.clientWidth ?? 0;
      const maxAllowed =
        parentW > 0 ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.floor(parentW * 0.48))) : MAX_WIDTH;
      latestW = Math.min(maxAllowed, Math.max(MIN_WIDTH, Math.round(startW + (startX - e.clientX))));
      if (asideRef.current) {
        asideRef.current.style.width = `${latestW}px`;
      }
    };

    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
      if (asideRef.current) {
        delete asideRef.current.dataset.resizing;
      }
      pendingLayoutAnchorRef.current = captureReadingAnchor();
      useLayoutStore.getState().commitBilingualWidth(latestW);
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const handleResizeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowLeft' ? 24 : -24;
    const current = asideRef.current?.offsetWidth ?? resolvedWidth;
    const parentW = asideRef.current?.parentElement?.clientWidth ?? 0;
    const maxAllowed =
      parentW > 0 ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.floor(parentW * 0.48))) : MAX_WIDTH;
    const next = Math.min(maxAllowed, Math.max(MIN_WIDTH, Math.round(current + delta)));
    if (asideRef.current) {
      asideRef.current.style.width = `${next}px`;
    }
    useLayoutStore.getState().commitBilingualWidth(next);
  };

  const handleEnableOfflinePreview = () => {
    setTranslateProfile({
      ...profile,
      providerKind: 'deterministic_eval',
      apiBaseUrl: 'http://127.0.0.1/eval',
      model: 'deterministic-eval-v1',
      stressFactor: profile.stressFactor ?? 1.08,
    });
  };

  const handleEnableOllamaModel = (modelName: string) => {
    setTranslateProfile({
      ...profile,
      providerKind: 'ollama',
      apiBaseUrl: 'http://127.0.0.1:11434/v1',
      model: modelName,
      apiKey: '',
    });
  };

  const handleClearPaperCache = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    try {
      if (typeof translation.clearCacheAndRetranslate === 'function') {
        await translation.clearCacheAndRetranslate();
        showToast(t('translate.cacheCleared'));
        return;
      }

      const tabsState = useTabsStore.getState();
      const activeTab = tabsState.tabs.find((item) => item.id === (tabId ?? tabsState.activeTabId));
      const resolvedPaperHash = paperHash ?? activeTab?.paperHash ?? undefined;
      const resolvedTabId = tabId ?? activeTab?.id;

      stop();
      await desktopAdapter.clearTranslations(resolvedPaperHash);
      if (resolvedTabId) {
        useTranslationStore.getState().clearTabTranslation(resolvedTabId);
      } else {
        useTranslationStore.getState().clearAllTranslations();
      }
      showToast(t('translate.cacheCleared'));
      resume();
    } finally {
      setClearingCache(false);
    }
  };

  const handleRetryBlock = async (block: TranslatedBlock) => {
    if (retryingIds[block.id]) return;
    setRetryingIds((prev) => ({ ...prev, [block.id]: true }));
    try {
      await retryBlock(block.pageNumber, block.id);
    } finally {
      setRetryingIds((prev) => {
        const next = { ...prev };
        delete next[block.id];
        return next;
      });
    }
  };

  const handleCopyBlock = async (block: TranslatedBlock) => {
    const content = block.translated?.trim() || block.text;
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(block.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === block.id ? null : prev));
      }, 1500);
    } catch {
      showToast(t('copy.failed'));
    }
  };

  const handleFocusAndJump = (block: TranslatedBlock) => {
    setFocusedBlockId(block.id);
    onJumpToRect(block.pageNumber, block.rect);
  };

  const toggleCardSource = (blockId: string) => {
    pendingLayoutAnchorRef.current = captureReadingAnchor();
    setCardSourceOverrides((prev) => ({
      ...prev,
      [blockId]: !prev[blockId],
    }));
  };

  const providerBadge = formatProviderBadge(profile, t);
  const headerProgressStyle = {
    '--trans-pct': `${Math.max(progressPct, running ? 8 : 0)}%`,
    '--trans-active': running ? 1 : 0,
  } as CSSProperties;

  return (
    <aside
      ref={asideRef}
      data-bilingual-pane="true"
      style={{ width: `min(${resolvedWidth}px, 48%)` }}
      className={clsx(
        'relative flex h-full min-h-0 max-w-[48%] shrink-0 flex-col border-l border-[var(--hairline)] bg-paper-bg',
        className,
      )}
    >
      {/* Left-edge Direct-DOM drag resize handle */}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={t('dock.dragHorizontal')}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={resolvedWidth}
        onPointerDown={handleResizePointerDown}
        onKeyDown={handleResizeKeyDown}
        className="group absolute -left-1.5 top-0 z-20 flex h-full w-3 cursor-col-resize items-center justify-center focus-visible:outline-none"
      >
        <span className="h-full w-px bg-transparent transition-colors group-hover:bg-[var(--amber-line)] group-focus-visible:bg-[var(--amber-line)]" />
      </div>

      {/* Quiet Primary Header with 1px hairline translation progress */}
      <div
        style={headerProgressStyle}
        className="paper-whisper-progress flex h-10 shrink-0 items-center gap-2 border-b border-[var(--hairline)] bg-paper-bg px-3.5"
      >
        <span className="truncate text-[12px] font-medium text-paper-ink">
          {t('translate.bilingualPaneTitle', { page: currentPage })}
        </span>
        <span
          title={t('translate.done', { done: donePages, total: numPages })}
          className="shrink-0 font-mono text-[11px] text-paper-muted"
        >
          {donePages}/{numPages}
        </span>

        <div className="ml-auto flex items-center gap-1">
          {running ? (
            <button
              type="button"
              onClick={stop}
              title={t('translate.pause')}
              aria-label={t('translate.pause')}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
            >
              <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          ) : (
            configured &&
            donePages < numPages && (
              <button
                type="button"
                onClick={resume}
                title={t('translate.resume')}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[var(--amber-soft)]"
              >
                <Play className="h-2.5 w-2.5 fill-current" />
                {t('translate.resume')}
              </button>
            )
          )}

          <button
            type="button"
            disabled={clearingCache}
            onClick={() => void handleClearPaperCache()}
            title={t('translate.clearCacheCurrent')}
            aria-label={t('translate.clearCacheCurrent')}
            className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink disabled:opacity-40"
          >
            {clearingCache ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            title={t('translate.overlaySettings')}
            aria-label={t('translate.overlaySettings')}
            className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Whisper Sub-bar: Provider link + Pure-Text Bilingual / Translation / Original Switch */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--hairline)] px-3.5 py-1.5">
        <button
          type="button"
          onClick={onOpenSettings}
          title={t('translate.overlaySettings')}
          className="inline-flex min-w-0 max-w-[55%] items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
        >
          {profile.providerKind === 'ollama' ? (
            <Server className="h-3 w-3 shrink-0 text-paper-gold/85" />
          ) : profile.providerKind === 'deterministic_eval' ? (
            <Sparkles className="h-3 w-3 shrink-0 text-paper-gold/85" />
          ) : (
            <Cpu className="h-3 w-3 shrink-0 text-paper-gold/85" />
          )}
          <span className="truncate font-mono">{providerBadge}</span>
        </button>

        <div
          role="group"
          aria-label={t('translate.bilingual')}
          className="inline-flex shrink-0 items-center gap-2.5 text-[11px]"
        >
          {(
            [
              ['bilingual', t('translate.bilingual')],
              ['only', t('translate.only')],
              ['original', t('translate.original')],
            ] as const
          ).map(([modeKey, label]) => {
            const active = sourceMode === modeKey;
            return (
              <button
                key={modeKey}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  pendingLayoutAnchorRef.current = captureReadingAnchor();
                  setSourceMode(modeKey);
                  setCardSourceOverrides({});
                }}
                className={clsx(
                  'relative whitespace-nowrap py-0.5 transition-colors',
                  active
                    ? 'font-medium text-paper-ink'
                    : 'text-paper-muted hover:text-paper-ink',
                )}
              >
                <span>{label}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -bottom-[3px] left-1/2 h-[3px] w-[3px] -translate-x-1/2 rounded-full bg-paper-gold"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Error banner (shown when configured or unexpected runtime failure occurs) */}
      {error && configured && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-[var(--hairline-strong)] border-l-2 border-l-paper-gold bg-[var(--surface-ghost)] px-3.5 py-2 text-xs text-paper-ink"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-paper-gold" />
          <p className="min-w-0 flex-1 leading-relaxed">{error}</p>
          <button
            type="button"
            onClick={resume}
            className="shrink-0 rounded-md border border-[var(--hairline-strong)] bg-paper-card px-2 py-0.5 text-[11px] font-medium text-paper-ink transition-colors hover:border-[var(--amber-line)]"
          >
            {t('translate.resume')}
          </button>
        </div>
      )}

      {/* Main paragraph list / cold-start surface */}
      <div
        ref={listRef}
        data-bilingual-scroll-list="true"
        onWheel={() => {
          programmaticScrollUntilRef.current = 0;
          lastUserScrollRef.current = Date.now();
        }}
        onPointerDown={() => {
          programmaticScrollUntilRef.current = 0;
          lastUserScrollRef.current = Date.now();
        }}
        onTouchStart={() => {
          programmaticScrollUntilRef.current = 0;
          lastUserScrollRef.current = Date.now();
        }}
        onScroll={handleListScroll}
        className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3.5"
      >
        {!configured && allRenderedBlocks.length === 0 ? (
          <div className="rounded-xl border border-[var(--hairline-strong)] border-l-2 border-l-paper-gold bg-paper-card p-4 text-xs text-paper-ink shadow-[var(--card-shadow)]">
            <div className="flex items-center gap-2 font-medium text-paper-ink">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
              <span>{t('translate.settings')}</span>
            </div>
            <p className="mt-2 leading-relaxed text-[var(--paper-ink-2)]">
              {t('translate.evalPreviewBanner')}
            </p>
            <p className="mt-1.5 text-[11px] leading-relaxed text-paper-muted">
              {t('translate.evalPreviewHint')}
            </p>

            {/* Auto-detected local Ollama models */}
            {ollamaModels.length > 0 && (
              <div className="mt-3 rounded-lg border border-[var(--hairline)] bg-paper-bg/60 p-2.5">
                <p className="text-[11px] font-medium text-paper-ink">
                  {t('translate.ollamaDetected', { count: ollamaModels.length })}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {ollamaModels.slice(0, 4).map((m) => (
                    <button
                      key={m.name}
                      type="button"
                      onClick={() => handleEnableOllamaModel(m.name)}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1 text-[11px] font-medium text-paper-goldtext transition hover:bg-paper-gold hover:text-paper-card"
                    >
                      <Server className="h-3 w-3" />
                      {t('translate.ollamaOneClick', { model: m.name })}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-3.5 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleEnableOfflinePreview}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--amber-line)] bg-[var(--amber-soft)] px-3 py-2 text-xs font-medium text-paper-goldtext transition-colors hover:bg-paper-goldsoft"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
                {t('translate.evalPreviewEnable')}
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={ollamaProbing}
                  onClick={() => void probeLocalOllama(1500)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--hairline-strong)] bg-paper-bg/60 px-2.5 py-1.5 text-[11px] font-medium text-paper-ink transition hover:border-[var(--amber-line)] disabled:opacity-60"
                >
                  {ollamaProbing ? (
                    <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
                  ) : (
                    <Server className="h-3 w-3 text-paper-gold" />
                  )}
                  <span className="truncate">
                    {ollamaProbing ? t('translate.ollamaDetecting') : t('translate.ollamaDetect')}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--hairline-strong)] bg-paper-bg/60 px-2.5 py-1.5 text-[11px] font-medium text-paper-ink transition hover:border-[var(--amber-line)]"
                >
                  <Settings className="h-3 w-3 text-paper-muted" />
                  <span className="truncate">{t('translate.settings')}</span>
                </button>
              </div>

              {ollamaChecked && !ollamaProbing && ollamaModels.length === 0 && (
                <p className="text-[11px] text-paper-muted">{t('translate.ollamaNotFound')}</p>
              )}
            </div>
          </div>
        ) : allRenderedBlocks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-paper-muted">
            {running ? (
              <>
                <Loader2 className="mb-2 h-4 w-4 animate-spin text-paper-gold" />
                <span>{t('translate.extractingPage', { page: currentPage })}</span>
              </>
            ) : (
              <span>{t('translate.pageEmpty')}</span>
            )}
          </div>
        ) : (
          renderedPages.map((pageNum, pageIdx) => {
            const blocksForPage = blocksByPage[pageNum] ?? [];
            if (blocksForPage.length === 0) return null;
            return (
              <Fragment key={pageNum}>
                {(renderedPages.length > 1 || pageIdx > 0) && (
                  <div
                    ref={(node) => {
                      if (node) pageHeaderRefs.current.set(pageNum, node);
                      else pageHeaderRefs.current.delete(pageNum);
                    }}
                    data-bilingual-page={pageNum}
                    className={clsx(
                      'flex items-center gap-2.5 px-1 text-[10.5px] text-paper-muted',
                      pageIdx > 0 && 'pt-2',
                    )}
                  >
                    <span className="h-px flex-1 bg-[var(--hairline)]" />
                    <span className="font-mono">p.{pageNum}</span>
                    <span className="h-px flex-1 bg-[var(--hairline)]" />
                  </div>
                )}
                {blocksForPage.map((block, index) => {
            const isFocused = focusedBlockId === block.id;
            const isHovered = hoveredBlockId === block.id;
            const isRetrying = Boolean(retryingIds[block.id]);
            const isFlipped = Boolean(cardSourceOverrides[block.id]);
            const hasRuby = blockHasRubySegments(block, rubyTermMode);
            const differsFromSource = differsFromSourceText(block.text, block.translated);
            const liveStream = block.blockHash ? streamingBlocks?.[block.blockHash] : undefined;
            const isBlockStreaming = Boolean(liveStream && liveStream.length > 0);

            // Resolve per-card display behavior from global sourceMode + per-card toggle:
            const showOriginalOnly =
              (sourceMode === 'original' && !isFlipped) ||
              (differsFromSource && sourceMode === 'bilingual' && isFlipped);
            const showOriginalBelow =
              differsFromSource &&
              ((sourceMode === 'bilingual' && !isFlipped) ||
                (sourceMode === 'only' && isFlipped) ||
                (sourceMode === 'original' && isFlipped));

            return (
              <article
                key={block.id}
                ref={(node) => {
                  if (node) cardRefs.current.set(block.id, node);
                  else cardRefs.current.delete(block.id);
                }}
                data-bilingual-block-id={block.id}
                data-bilingual-active={isFocused ? 'true' : undefined}
                onMouseEnter={() => setHoveredBlockId(block.id)}
                onMouseLeave={() =>
                  setHoveredBlockId((prev) => (prev === block.id ? null : prev))
                }
                className={clsx(
                  'group min-w-0 rounded-[10px] border px-3.5 py-3 transition-all',
                  isFocused
                    ? 'border-[var(--amber-line)] bg-paper-card shadow-[var(--card-shadow)] ring-1 ring-[var(--amber-soft)]'
                    : isHovered
                      ? 'border-[var(--hairline-strong)] bg-paper-card shadow-[var(--card-shadow)]'
                      : 'border-[var(--hairline)] bg-paper-card',
                  block.error && 'border-[var(--amber-line)]',
                )}
              >
                {/* Clickable paragraph content (avoids nesting interactive OverlayRichText chips inside <button>) */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest('button, a')) return;
                    if (window.getSelection()?.toString().trim()) return;
                    handleFocusAndJump(block);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      if ((e.target as HTMLElement).closest('button, a')) return;
                      e.preventDefault();
                      handleFocusAndJump(block);
                    }
                  }}
                  className={clsx(
                    'min-w-0 cursor-pointer break-words text-left text-paper-ink outline-none',
                    block.isHeading
                      ? hasRuby
                        ? 'font-sans text-[13.5px] font-semibold leading-[1.85]'
                        : 'font-sans text-[13.5px] font-semibold leading-snug'
                      : block.isCaption
                        ? hasRuby
                          ? 'font-serif text-[12.5px] italic leading-[1.88] text-[var(--paper-ink-2)]'
                          : 'font-serif text-[12.5px] italic leading-[1.72] text-[var(--paper-ink-2)]'
                        : hasRuby
                          ? 'font-serif text-[13.5px] leading-[1.9]'
                          : 'font-serif text-[13.5px] leading-[1.78]',
                  )}
                >
                  {showOriginalOnly ? (
                    <p className="font-sans text-[12.5px] leading-[1.68] text-[var(--paper-ink-2)]">
                      {block.text}
                    </p>
                  ) : isBlockStreaming ? (
                    <span>
                      <span>{liveStream}</span>
                      <span aria-hidden="true" className="refpin-stream-caret" />
                    </span>
                  ) : block.translated ? (
                    <OverlayRichText
                      text={block.translated}
                      segments={block.segments}
                      rubyTermMode={rubyTermMode}
                      isHeading={block.isHeading}
                      blockContext={{
                        pageNumber: block.pageNumber,
                        blockId: block.id,
                        rect: block.rect,
                        sourceText: block.text,
                        translatedText: block.translated,
                      }}
                      onMentionHover={onMentionHover}
                      onMentionLeave={onMentionLeave}
                      onMentionClick={onMentionClick}
                      onTermClick={onTermClick}
                    />
                  ) : block.error ? (
                    <button
                      type="button"
                      onClick={() => void handleRetryBlock(block)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1 font-sans text-[11px] font-medium text-paper-goldtext transition hover:bg-paper-gold hover:text-paper-card"
                    >
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      <span>{t('translate.blockError')}</span>
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 font-sans text-xs italic text-paper-muted">
                      <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
                      {t('translate.busy')}
                    </span>
                  )}
                </div>

                {/* Inline error notice when translated text existed or failed during retry */}
                {block.error && block.translated && (
                  <button
                    type="button"
                    onClick={() => void handleRetryBlock(block)}
                    className="mt-2 flex w-full items-center gap-1.5 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1 text-left text-[11px] text-paper-goldtext transition hover:border-paper-gold"
                  >
                    <AlertCircle className="h-3 w-3 shrink-0" />
                    <span className="truncate">{block.error || t('translate.blockError')}</span>
                  </button>
                )}

                {/* Original source passage when showing bilingual comparison */}
                {showOriginalBelow && (
                  <p
                    data-bilingual-original-text={block.id}
                    className="mt-2.5 border-l-2 border-[var(--hairline-strong)] pl-3 text-[11.5px] leading-[1.62] text-paper-muted"
                  >
                    {block.text}
                  </p>
                )}

                {/* Card footer actions */}
                <div className="mt-2.5 flex items-center justify-between gap-1.5 border-t border-[var(--hairline)] pt-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="font-mono text-[10px] text-paper-muted">
                      #{index + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleFocusAndJump(block)}
                      title={t('common.locate')}
                      className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-goldtext"
                    >
                      <Crosshair className="h-3 w-3" />
                      <span>{t('common.locate')}</span>
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {differsFromSource && (
                      <button
                        type="button"
                        data-bilingual-flip-btn={block.id}
                        aria-pressed={isFlipped}
                        onClick={() => toggleCardSource(block.id)}
                        className={clsx(
                          'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium transition-colors',
                          isFlipped
                            ? 'bg-[var(--amber-soft)] text-paper-goldtext'
                            : 'text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                        )}
                      >
                        <Eye className="h-3 w-3" />
                        <span>
                          {showOriginalOnly ? t('translate.bilingual') : t('translate.original')}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleCopyBlock(block)}
                      title={t('translate.copy')}
                      aria-label={t('translate.copy')}
                      className="rounded p-1 text-paper-muted opacity-65 transition hover:bg-[var(--hover-wash)] hover:text-paper-ink group-hover:opacity-100"
                    >
                      {copiedId === block.id ? (
                        <Check className="h-3 w-3 text-paper-gold" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={isRetrying}
                      onClick={() => void handleRetryBlock(block)}
                      title={t('translate.retryBlock')}
                      aria-label={t('translate.retryBlock')}
                      className={clsx(
                        'rounded p-1 text-paper-muted transition hover:bg-[var(--hover-wash)] hover:text-paper-goldtext disabled:opacity-50',
                        block.error || isRetrying || isFocused
                          ? 'opacity-100'
                          : 'opacity-65 group-hover:opacity-100',
                      )}
                    >
                      <RefreshCw className={clsx('h-3 w-3', isRetrying && 'animate-spin text-paper-gold')} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
              </Fragment>
            );
          })
        )}
      </div>
    </aside>
  );
}
