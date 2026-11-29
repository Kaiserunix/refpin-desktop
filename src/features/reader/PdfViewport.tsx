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
  getScrollTop: () => number;
  getFitWidthScale: () => number | undefined;
  getContainerElement?: () => HTMLDivElement | null;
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
  zonesByPage?: Record<number, PageLayoutZones>;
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
    zonesByPage,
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

  // Windows desktop Ctrl + Wheel smooth zoom
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const step = event.deltaY < 0 ? 0.1 : -0.1;
      onScaleChange(clampScale(scaleRef.current + step));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onScaleChange]);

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

  useEffect(() => {
    if (activeMatch && dims?.length) {
      scrollToPosition(activeMatch.pageNumber, activeMatch.rect);
    }
  }, [activeMatch, dims, scrollToPosition]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToPosition,
      getScrollTop: () => scrollRef.current?.scrollTop ?? 0,
      getContainerElement: () => scrollRef.current,
      getFitWidthScale: () => {
        const w = scrollRef.current?.clientWidth ?? 0;
        if (!dims?.length || w <= 0) return undefined;
        const widest = Math.max(1, ...dims.map((d) => d.width));
        return clampScale(Math.floor(((w - 56) / widest) * 100) / 100);
      },
    }),
    [scrollToPosition, dims],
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
    if (initialScrollTop > 0) {
      root.scrollTop = initialScrollTop;
    } else if (initialPage > 1) {
      const pageEl = root.querySelector<HTMLElement>(`[data-page="${initialPage}"]`);
      if (pageEl) {
        root.scrollTop += pageEl.getBoundingClientRect().top - root.getBoundingClientRect().top - 16;
      }
    }
    detectCurrentPage();
  }, [dims, initialPage, initialScrollTop, detectCurrentPage]);

  // High-FPS rAF-batched scroll reporting (zero React state set on every scroll pixel)
  const rafRef = useRef<number | null>(null);
  const handleScroll = () => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      if (didInitialScroll.current && scrollRef.current) {
        onScrollTopChange(scrollRef.current.scrollTop);
      }
      detectCurrentPage();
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
    <div className="relative h-full w-full overflow-hidden bg-paper-bg">
      <div
        ref={scrollRef}
        data-pdf-viewer
        onScroll={handleScroll}
        className="relative h-full w-full overflow-auto bg-paper-bg"
      >
        {!dims ? (
          <div className="flex h-full items-center justify-center text-xs text-paper-muted">
            {t('reader.renderingPages')}
          </div>
        ) : (
          <div data-page-list className="flex w-max min-w-full flex-col items-center gap-6 px-6 py-7">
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
                  figureRects={zonesByPage?.[pageNumber]?.figureRects}
                  keepFigureColor={keepFigureColor}
                  peekOriginal={effectivePeekOriginal}
                  rubyTermMode={rubyTermMode}
                  onMentionHover={onMentionHover}
                  onMentionLeave={onMentionLeave}
                  onMentionClick={onMentionClick}
                  onTermClick={onTermClick}
                  onHighlightClick={onHighlightClick}
                  onRetryBlock={onRetryBlock}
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
