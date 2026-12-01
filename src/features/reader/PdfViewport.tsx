import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { RubyTermMode, TermLookupPayload } from '../../domain/desktop';
import type { SearchMatch } from '../../engine/pageLinesCache';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import { usePreferencesStore } from '../../state/preferencesStore';
import { clampScale } from '../../state/tabsStore';
import type {
  GlossaryMention,
  Highlight,
  InlineCitation,
  NormalizedRect,
  PageLayoutZones,
  PaperAsset,
  ReaderMention,
} from '../../types/paper';
import { PdfPageSheet, type FlashHighlight } from './PdfPageSheet';
import { ReadingRuler } from './ReadingRuler';
import { SnipOverlay } from './SnipOverlay';

const NO_CITATIONS: InlineCitation[] = [];
const NO_GLOSSARY: GlossaryMention[] = [];
const NOOP = () => {};

export interface PdfViewportHandle {
  scrollToPosition: (
    pageNumber: number,
    rectOrScrollTop?: NormalizedRect | number,
    flashHighlight?: boolean,
    flashRect?: NormalizedRect,
  ) => { scrollTop: number; scrollLeft: number } | undefined;
  syncToRectPassive?: (pageNumber: number, rect: NormalizedRect, blockOffset?: number) => void;
  getScrollTop: () => number;
  getFitWidthScale: () => number | undefined;
  getContainerElement?: () => HTMLDivElement | null;
  captureScrollAnchor?: () => void;
}

export interface PdfViewportProps {
  pdfDoc: PDFDocumentProxy;
  scale: number;
  initialPage: number;
  initialScrollTop: number;
  citationsByPage: Record<number, InlineCitation[]>;
  glossaryMentionsByPage: Record<number, GlossaryMention[]>;
  highlights: Highlight[];
  searchMatches: SearchMatch[];
  activeMatch?: SearchMatch;
  showTranslationOverlay: boolean;
  translatedBlocksByPage?: Record<number, TranslatedBlock[]>;
  streamingBlocks?: Record<string, string>;
  zonesByPage?: Record<number, PageLayoutZones>;
  assetsByPage?: Record<number, PaperAsset[]>;
  pinnedAssetKeys?: Set<string>;
  keepFigureColor?: boolean;
  peekOriginal?: boolean;
  snipMode?: boolean;
  readingRulerEnabled?: boolean;
  rubyTermMode?: RubyTermMode;
  onPageChange: (page: number) => void;
  onScaleChange: (scale: number) => void;
  onScrollTopChange: (top: number) => void;
  onMentionHover: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave: () => void;
  onMentionClick: (mention: ReaderMention, anchor: HTMLElement) => void;
  onTermClick?: (payload: TermLookupPayload, anchor: HTMLElement) => void;
  onHighlightClick?: (highlight: Highlight, anchor: HTMLElement) => void;
  onRetryBlock?: (pageNumber: number, blockId: string) => void;
  onSnip?: (pageNumber: number, rect: NormalizedRect) => void;
  onCancelSnip?: () => void;
  onPinAssetToCanvas?: (
    asset: PaperAsset,
    dropClientPos?: { clientX: number; clientY: number },
  ) => void;
  onDragAssetRevealCanvas?: () => void;
  onDragAssetCancel?: () => void;
}

export const PdfViewport = forwardRef<PdfViewportHandle, PdfViewportProps>(function PdfViewport(
  {
    pdfDoc,
    scale,
    initialPage,
    initialScrollTop,
    citationsByPage,
    glossaryMentionsByPage,
    highlights,
    searchMatches,
    activeMatch,
    showTranslationOverlay,
    translatedBlocksByPage,
    streamingBlocks,
    zonesByPage,
    assetsByPage,
    pinnedAssetKeys,
    keepFigureColor,
    peekOriginal,
    snipMode = false,
    readingRulerEnabled,
    rubyTermMode,
    onPageChange,
    onScaleChange,
    onScrollTopChange,
    onMentionHover,
    onMentionLeave,
    onMentionClick,
    onTermClick,
    onHighlightClick,
    onRetryBlock,
    onSnip,
    onCancelSnip,
    onPinAssetToCanvas,
    onDragAssetRevealCanvas,
    onDragAssetCancel,
  },
  ref,
) {
  const { t } = useI18n();
  const prefRulerEnabled = usePreferencesStore((s) => s.readingRulerEnabled);
  const rulerActive = readingRulerEnabled ?? prefRulerEnabled;

  const scrollRef = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState<Array<{ width: number; height: number }> | null>(null);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2]));
  const [flash, setFlash] = useState<FlashHighlight | null>(null);
  const [altPeeking, setAltPeeking] = useState(false);
  const flashTimer = useRef<number | null>(null);
  const didInitialScroll = useRef(false);
  const lastPageRef = useRef(0);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const prevScaleRef = useRef(scale);
  const lastScrollTopRef = useRef(initialScrollTop);
  const onScrollTopChangeRef = useRef(onScrollTopChange);
  onScrollTopChangeRef.current = onScrollTopChange;
  const zoomAnchorRef = useRef<{
    page: number;
    relInPage: number;
    prevScrollTop: number;
    syncedScrollTop: number;
  } | null>(null);

  const pageHighlights = useMemo(() => {
    const byPage: Record<number, Highlight[]> = {};
    for (const h of highlights) (byPage[h.pageNumber] ??= []).push(h);
    return byPage;
  }, [highlights]);

  const pageMatches = useMemo(() => {
    const byPage: Record<number, SearchMatch[]> = {};
    for (const m of searchMatches) (byPage[m.pageNumber] ??= []).push(m);
    return byPage;
  }, [searchMatches]);

  // Global Alt-hold X-Ray Original Peek listener (active only in overlay mode)
  useEffect(() => {
    if (!showTranslationOverlay) {
      setAltPeeking(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (!e.repeat) setAltPeeking(true);
      } else if (e.altKey) {
        // Cancel peek when Alt is used as a chord modifier (e.g. Alt+ArrowLeft history)
        setAltPeeking(false);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltPeeking(false);
    };
    const resetPeek = () => setAltPeeking(false);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', resetPeek);
    document.addEventListener('visibilitychange', resetPeek);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', resetPeek);
      document.removeEventListener('visibilitychange', resetPeek);
    };
  }, [showTranslationOverlay]);

  useEffect(() => {
    let cancelled = false;
    didInitialScroll.current = false;
    lastPageRef.current = 0;
    zoomAnchorRef.current = null;
    prevScaleRef.current = scaleRef.current;
    setDims(null);

    void (async () => {
      try {
        const list = await Promise.all(
          Array.from({ length: pdfDoc.numPages }, async (_, i) => {
            const page = await pdfDoc.getPage(i + 1);
            const vp = page.getViewport({ scale: 1 });
            return { width: vp.width, height: vp.height };
          }),
        );
        if (!cancelled) setDims(list);
      } catch {
        if (!cancelled) setDims([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pdfDoc]);

  const deriveAnchorFromDims = useCallback(
    (scrollTop: number, activeScale: number) => {
      if (scrollTop <= 1 || !dims?.length) {
        return { page: 1, relInPage: 0, prevScrollTop: 0, syncedScrollTop: scrollTop };
      }
      const anchorY = scrollTop + 96;
      let cursor = 28; // py-7
      let page = 1;
      let relInPage = 0;
      for (let i = 0; i < dims.length; i += 1) {
        const h = dims[i].height * activeScale;
        if (cursor <= anchorY) {
          page = i + 1;
          relInPage = h > 0 ? Math.max(0, Math.min(1, (anchorY - cursor) / h)) : 0;
        } else {
          break;
        }
        cursor += h + 24; // gap-6
      }
      return { page, relInPage, prevScrollTop: scrollTop, syncedScrollTop: scrollTop };
    },
    [dims],
  );

  const captureScrollAnchor = useCallback(() => {
    const container = scrollRef.current;
    if (!container || !dims?.length || !didInitialScroll.current) return;
    const curTop = container.scrollTop;
    // Reuse existing anchor across consecutive zoom steps without manual scrolling to prevent rounding drift
    if (zoomAnchorRef.current && Math.abs(curTop - zoomAnchorRef.current.syncedScrollTop) <= 2) {
      return;
    }
    if (curTop <= 1) {
      zoomAnchorRef.current = { page: 1, relInPage: 0, prevScrollTop: 0, syncedScrollTop: curTop };
      return;
    }
    const pages = container.querySelector('[data-page-list]')?.children;
    if (pages?.length) {
      const cRect = container.getBoundingClientRect();
      const anchorY = cRect.top + 96;
      let low = 0;
      let high = pages.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (pages[mid].getBoundingClientRect().top <= anchorY) low = mid + 1;
        else high = mid;
      }
      const page = Math.max(1, low);
      const pageEl = pages[page - 1] as HTMLElement | undefined;
      if (pageEl && pageEl.offsetHeight > 0) {
        const pRect = pageEl.getBoundingClientRect();
        const pageTop = pRect.top - cRect.top + curTop;
        const relInPage = Math.max(
          0,
          Math.min(1, (curTop + 96 - pageTop) / pageEl.offsetHeight),
        );
        zoomAnchorRef.current = { page, relInPage, prevScrollTop: curTop, syncedScrollTop: curTop };
        return;
      }
    }
    zoomAnchorRef.current = deriveAnchorFromDims(curTop, scaleRef.current);
  }, [dims, deriveAnchorFromDims]);

  // Windows desktop Ctrl + Wheel smooth zoom
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      captureScrollAnchor();
      const step = event.deltaY < 0 ? 0.1 : -0.1;
      onScaleChange(clampScale(scaleRef.current + step));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onScaleChange, captureScrollAnchor]);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !dims?.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const p = Number((entry.target as HTMLElement).dataset.page);
            if (entry.isIntersecting) next.add(p);
            else next.delete(p);
          }
          return next;
        });
      },
      { root, rootMargin: '900px 0px 900px 0px' },
    );
    root.querySelectorAll('[data-page]').forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [dims]);

  const scrollToPosition = useCallback<PdfViewportHandle['scrollToPosition']>(
    (pageNumber, rectOrScrollTop, flashHighlight, flashRect) => {
      const container = scrollRef.current;
      if (!container) return;
      const pageEl = container.querySelector<HTMLElement>(`[data-page="${pageNumber}"]`);
      if (!pageEl) return;

      const cRect = container.getBoundingClientRect();
      const pRect = pageEl.getBoundingClientRect();
      const pageOffset = pRect.top - cRect.top + container.scrollTop;

      let top = pageOffset - 16;
      let rect: NormalizedRect | null = null;
      if (typeof rectOrScrollTop === 'number') {
        top = rectOrScrollTop;
      } else if (rectOrScrollTop) {
        rect = rectOrScrollTop;
        top = pageOffset + rectOrScrollTop.y * pageEl.offsetHeight - 96;
      }
      top = Math.max(0, Math.min(top, container.scrollHeight - container.clientHeight));
      lastScrollTopRef.current = top;
      zoomAnchorRef.current = null;
      container.scrollTo({ top, behavior: 'smooth' });

      if (flashHighlight) {
        if (flashTimer.current) window.clearTimeout(flashTimer.current);
        const targetRect = flashRect ?? rect ?? { x: 0.08, y: 0.12, width: 0.84, height: 0.05 };
        setFlash({ pageNumber, rect: targetRect, token: Date.now() });
        flashTimer.current = window.setTimeout(() => setFlash(null), 1800);
      }
      return { scrollTop: top, scrollLeft: container.scrollLeft };
    },
    [],
  );

  const programmaticSyncUntilRef = useRef<number>(0);

  const syncToRectPassive = useCallback(
    (pageNumber: number, rect: NormalizedRect, blockOffset = 0) => {
      const container = scrollRef.current;
      if (!container) return;
      const pageEl = container.querySelector<HTMLElement>(`[data-page="${pageNumber}"]`);
      if (!pageEl) return;
      const pageHeight = pageEl.offsetHeight || pageEl.getBoundingClientRect().height;
      if (pageHeight <= 0) return;

      const cRect = container.getBoundingClientRect();
      const pRect = pageEl.getBoundingClientRect();
      const pageOffset = pRect.top - cRect.top + container.scrollTop;
      const clampedOffset = Math.max(0, Math.min(1, blockOffset));
      const targetY = rect.y + clampedOffset * Math.max(0, rect.height);
      const rawTop = pageOffset + targetY * pageHeight - 96;
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const nextTop = Math.max(0, Math.min(maxScroll, Math.round(rawTop)));

      programmaticSyncUntilRef.current = performance.now() + 220;
      lastScrollTopRef.current = nextTop;
      zoomAnchorRef.current = null;
      if (Math.abs(container.scrollTop - nextTop) >= 1) {
        container.scrollTop = nextTop;
      }
      if (pageNumber !== lastPageRef.current) {
        lastPageRef.current = pageNumber;
        onPageChange(pageNumber);
      }
    },
    [onPageChange],
  );

  useEffect(() => {
    if (activeMatch && dims?.length) {
      scrollToPosition(activeMatch.pageNumber, activeMatch.rect);
    }
  }, [activeMatch, dims, scrollToPosition]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToPosition,
      syncToRectPassive,
      getScrollTop: () => scrollRef.current?.scrollTop ?? 0,
      getContainerElement: () => scrollRef.current,
      captureScrollAnchor,
      getFitWidthScale: () => {
        const w = scrollRef.current?.clientWidth ?? 0;
        if (!dims?.length || w <= 0) return undefined;
        const widest = Math.max(1, ...dims.map((d) => d.width));
        const horizontalGutter = w <= 420 ? 24 : 56;
        return clampScale(Math.floor(((w - horizontalGutter) / widest) * 100) / 100);
      },
    }),
    [scrollToPosition, syncToRectPassive, dims, captureScrollAnchor],
  );

  const detectCurrentPage = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const anchorY = container.getBoundingClientRect().top + 96;
    const pages = container.querySelector('[data-page-list]')?.children;
    if (!pages?.length) return;
    let low = 0;
    let high = pages.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (pages[mid].getBoundingClientRect().top <= anchorY) low = mid + 1;
      else high = mid;
    }
    const page = Math.max(1, low);
    if (page !== lastPageRef.current) {
      lastPageRef.current = page;
      onPageChange(page);
    }
  }, [onPageChange]);

  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root || !dims?.length || didInitialScroll.current) return;
    didInitialScroll.current = true;
    prevScaleRef.current = scaleRef.current;
    zoomAnchorRef.current = null;
    if (initialScrollTop > 0) {
      root.scrollTop = initialScrollTop;
    } else if (initialPage > 1) {
      const pageEl = root.querySelector<HTMLElement>(`[data-page="${initialPage}"]`);
      if (pageEl) {
        root.scrollTop += pageEl.getBoundingClientRect().top - root.getBoundingClientRect().top - 16;
      }
    }
    lastScrollTopRef.current = root.scrollTop;
    detectCurrentPage();
  }, [dims, initialPage, initialScrollTop, detectCurrentPage]);

  // Preserve reading page & intra-page scroll anchor across zoom changes before paint, then re-sync TopBar page
  useLayoutEffect(() => {
    const root = scrollRef.current;
    const prevScale = prevScaleRef.current;
    if (!root || !dims?.length || !didInitialScroll.current) {
      prevScaleRef.current = scale;
      return;
    }
    if (Math.abs(scale - prevScale) < 1e-6) return;
    prevScaleRef.current = scale;

    const anchor = zoomAnchorRef.current ?? deriveAnchorFromDims(lastScrollTopRef.current, prevScale);
    if (anchor.prevScrollTop <= 1) {
      root.scrollTop = 0;
      lastScrollTopRef.current = 0;
      zoomAnchorRef.current = { page: 1, relInPage: 0, prevScrollTop: 0, syncedScrollTop: 0 };
      onScrollTopChangeRef.current(0);
      detectCurrentPage();
      return;
    }

    const ratio = prevScale > 0 ? scale / prevScale : 1;
    let nextTop = Math.max(0, Math.round(anchor.prevScrollTop * ratio));
    const pageEl = root.querySelector<HTMLElement>(`[data-page="${anchor.page}"]`);
    if (pageEl && pageEl.offsetHeight > 0) {
      const cRect = root.getBoundingClientRect();
      const pRect = pageEl.getBoundingClientRect();
      const pageTop = pRect.top - cRect.top + root.scrollTop;
      nextTop = Math.round(pageTop + anchor.relInPage * pageEl.offsetHeight - 96);
    }

    const hasLayoutScroll = root.scrollHeight > 0 && root.scrollHeight >= root.clientHeight;
    const clampedTop = hasLayoutScroll
      ? Math.max(0, Math.min(root.scrollHeight - root.clientHeight, nextTop))
      : Math.max(0, nextTop);

    root.scrollTop = clampedTop;
    lastScrollTopRef.current = clampedTop;
    zoomAnchorRef.current = {
      page: anchor.page,
      relInPage: anchor.relInPage,
      prevScrollTop: clampedTop,
      syncedScrollTop: clampedTop,
    };
    onScrollTopChangeRef.current(clampedTop);
    detectCurrentPage();
  }, [scale, dims, deriveAnchorFromDims, detectCurrentPage]);

  // High-FPS rAF-batched scroll reporting (zero React state set on every scroll pixel)
  const rafRef = useRef<number | null>(null);
  const handleScroll = () => {
    if (didInitialScroll.current && scrollRef.current) {
      const curTop = scrollRef.current.scrollTop;
      lastScrollTopRef.current = curTop;
      if (zoomAnchorRef.current && Math.abs(curTop - zoomAnchorRef.current.syncedScrollTop) > 2) {
        zoomAnchorRef.current = null;
      }
    }
    if (performance.now() < programmaticSyncUntilRef.current) {
      return;
    }
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      if (performance.now() < programmaticSyncUntilRef.current) return;
      detectCurrentPage();
      if (didInitialScroll.current && scrollRef.current) {
        onScrollTopChangeRef.current(scrollRef.current.scrollTop);
      }
    });
  };

  useEffect(
    () => () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    [],
  );

  const effectivePeekOriginal = Boolean(peekOriginal || (showTranslationOverlay && altPeeking));

  return (
    <div className="pdf-viewport-shell relative h-full w-full overflow-hidden bg-paper-bg">
      <div
        ref={scrollRef}
        data-pdf-viewer
        onWheel={() => {
          programmaticSyncUntilRef.current = 0;
        }}
        onPointerDown={() => {
          programmaticSyncUntilRef.current = 0;
        }}
        onTouchStart={() => {
          programmaticSyncUntilRef.current = 0;
        }}
        onScroll={handleScroll}
        className="relative h-full w-full overflow-auto bg-paper-bg"
      >
        {!dims ? (
          <div className="flex h-full items-center justify-center text-xs text-paper-muted">
            {t('reader.renderingPages')}
          </div>
        ) : (
          <div data-page-list className="pdf-page-list flex w-max min-w-full flex-col items-center gap-6 py-7">
            {dims.map((dim, idx) => {
              const pageNumber = idx + 1;
              return (
                <PdfPageSheet
                  key={pageNumber}
                  pdfDoc={pdfDoc}
                  pageNumber={pageNumber}
                  scale={scale}
                  isVisible={visiblePages.has(pageNumber)}
                  pageWidth={dim.width * scale}
                  pageHeight={dim.height * scale}
                  citations={citationsByPage[pageNumber] ?? NO_CITATIONS}
                  glossaryMentions={glossaryMentionsByPage[pageNumber] ?? NO_GLOSSARY}
                  highlights={pageHighlights[pageNumber]}
                  searchMatches={pageMatches[pageNumber]}
                  activeMatchId={activeMatch?.pageNumber === pageNumber ? activeMatch.id : undefined}
                  flash={flash?.pageNumber === pageNumber ? flash : null}
                  showTranslationOverlay={showTranslationOverlay}
                  translatedBlocks={translatedBlocksByPage?.[pageNumber]}
                  streamingBlocks={streamingBlocks}
                  figureRects={zonesByPage?.[pageNumber]?.figureRects}
                  pageAssets={assetsByPage?.[pageNumber]}
                  pinnedAssetKeys={pinnedAssetKeys}
                  snipMode={snipMode}
                  keepFigureColor={keepFigureColor}
                  peekOriginal={effectivePeekOriginal}
                  rubyTermMode={rubyTermMode}
                  onMentionHover={onMentionHover}
                  onMentionLeave={onMentionLeave}
                  onMentionClick={onMentionClick}
                  onTermClick={onTermClick}
                  onHighlightClick={onHighlightClick}
                  onRetryBlock={onRetryBlock}
                  onPinAssetToCanvas={onPinAssetToCanvas}
                  onDragAssetRevealCanvas={onDragAssetRevealCanvas}
                  onDragAssetCancel={onDragAssetCancel}
                />
              );
            })}
          </div>
        )}
      </div>

      <ReadingRuler enabled={rulerActive} containerRef={scrollRef} />

      {snipMode && onSnip && (
        <SnipOverlay
          active={snipMode}
          containerRef={scrollRef}
          onSnip={onSnip}
          onCancel={onCancelSnip ?? NOOP}
        />
      )}
    </div>
  );
});
