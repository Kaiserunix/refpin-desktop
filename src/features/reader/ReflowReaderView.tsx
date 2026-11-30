import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from 'react';
import clsx from 'clsx';
import {
  AlertCircle,
  Crosshair,
  Eye,
  EyeOff,
  Loader2,
  Play,
  RefreshCw,
  Settings,
  Square,
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  PaperTabSession,
  ReaderSourceMode,
  RubyTermMode,
  TermLookupPayload,
} from '../../domain/desktop';
import {
  extractPdfPageBlocks,
  type PdfParagraphBlock,
  type TranslatedBlock,
} from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import { isProfileReadyForTranslation } from '../../services/desktopTranslator';
import type { DesktopTranslationController } from '../../services/useDesktopTranslation';
import { useLayoutStore } from '../../state/layoutStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import type {
  GlossaryEntry,
  NormalizedRect,
  PageLayoutZones,
  PaperAsset,
  ReaderMention,
  RichSegment,
} from '../../types/paper';
import { differsFromSourceText } from '../../utils/textCleanup';
import { OverlayRichText } from './OverlayRichText';
import {
  ReaderAssetCard,
  buildFallbackTermPayloadFromClick,
  interleavePageContent,
  type ReaderFlowItem,
} from './ReaderAssetCard';

export interface ReflowVisibleAnchor {
  pageNumber: number;
  blockId?: string;
  rect?: NormalizedRect;
  offsetRatio?: number;
}

export interface ReflowReaderHandle {
  scrollToPage: (pageNumber: number, rect?: NormalizedRect) => void;
  getVisibleAnchor?: () => ReflowVisibleAnchor | null;
}

export interface ReflowReaderViewProps {
  tab: PaperTabSession;
  translation: DesktopTranslationController;
  rubyTermMode: RubyTermMode;
  hideStickyHeader?: boolean;
  onPageChange: (page: number) => void;
  onLocateInPdf: (page: number, rect?: NormalizedRect) => void;
  onPinAsset: (asset: PaperAsset) => void;
  onExplainAsset: (asset: PaperAsset) => void;
  onOpenSettings: () => void;
  onMentionHover: (mention: ReaderMention, el: HTMLElement) => void;
  onMentionLeave: () => void;
  onMentionClick: (mention: ReaderMention, el: HTMLElement) => void;
  onTermClick: (payload: TermLookupPayload, el: HTMLElement) => void;
}

type TranslationControllerWithOptionalPage = DesktopTranslationController & {
  translatePage?: (pageNumber: number) => void | Promise<void>;
};

/**
 * Multi-tab isolated fallback block cache keyed per PDFDocumentProxy (AGENTS.md Rule #2).
 * Used only for pages not yet populated in `translation.blocksByPage` so scrolling never shows blank gaps.
 */
const fallbackBlocksCache = new WeakMap<PDFDocumentProxy, Map<number, PdfParagraphBlock[]>>();

function getCachedFallbackBlocks(
  pdfDoc: PDFDocumentProxy | null | undefined,
  pageNumber: number,
): PdfParagraphBlock[] | undefined {
  if (!pdfDoc) return undefined;
  return fallbackBlocksCache.get(pdfDoc)?.get(pageNumber);
}

function setCachedFallbackBlocks(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  blocks: PdfParagraphBlock[],
): void {
  let docMap = fallbackBlocksCache.get(pdfDoc);
  if (!docMap) {
    docMap = new Map();
    fallbackBlocksCache.set(pdfDoc, docMap);
  }
  docMap.set(pageNumber, blocks);
}

/**
 * Strips `<rt>` ruby annotations from heading segments while preserving text,
 * citations, and inline math so H1/H2/H3 headings stay clean and ruby-free.
 */
function sanitizeHeadingSegments(segments?: RichSegment[]): RichSegment[] | undefined {
  if (!segments?.length) return segments;
  return segments.map((seg) => {
    if (seg.kind === 'ruby') {
      return { kind: 'text', text: seg.text };
    }
    if (seg.kind === 'glossary' && seg.ruby) {
      const { ruby: _removed, ...rest } = seg;
      return rest;
    }
    return seg;
  });
}

function isSubsectionHeading(text: string): boolean {
  const trimmed = text.trim();
  return /^(?:\d+\.\d+|[A-Z]\.\d+)/.test(trimmed);
}

export { differsFromSourceText };

function findNearestFlowItemId(items: ReaderFlowItem[], targetRect: NormalizedRect): string | null {
  if (items.length === 0) return null;
  const targetCy = targetRect.y + targetRect.height / 2;
  const targetCx = targetRect.x + targetRect.width / 2;

  let bestId: string | null = null;
  let bestScore = Infinity;

  for (const item of items) {
    const r = item.rect;
    const cy = r.y + r.height / 2;
    const cx = r.x + r.width / 2;
    const interW = Math.min(r.x + r.width, targetRect.x + targetRect.width) - Math.max(r.x, targetRect.x);
    const interH =
      Math.min(r.y + r.height, targetRect.y + targetRect.height) - Math.max(r.y, targetRect.y);
    const overlapBonus = interW > 0 && interH > 0 ? -1 : 0;
    const dist = Math.abs(cy - targetCy) + Math.abs(cx - targetCx) * 0.25 + overlapBonus;
    if (dist < bestScore) {
      bestScore = dist;
      bestId = item.id;
    }
  }

  return bestId;
}

interface ReaderParagraphBlockProps {
  block: TranslatedBlock;
  isPageTitle: boolean;
  isHighlighted: boolean;
  streamingText?: string;
  readerSourceMode: ReaderSourceMode;
  rubyTermMode: RubyTermMode;
  isExpandedOriginal: boolean;
  isRetrying: boolean;
  isTranslationRunning: boolean;
  glossaryMap: Record<string, GlossaryEntry>;
  onToggleOriginal: (blockId: string) => void;
  onRetryBlock: (pageNumber: number, blockId: string) => void;
  onMentionHover: (mention: ReaderMention, el: HTMLElement) => void;
  onMentionLeave: () => void;
  onMentionClick: (mention: ReaderMention, el: HTMLElement) => void;
  onTermClick: (payload: TermLookupPayload, el: HTMLElement) => void;
}

const ReaderParagraphBlock = memo(function ReaderParagraphBlock({
  block,
  isPageTitle,
  isHighlighted,
  streamingText,
  readerSourceMode,
  rubyTermMode,
  isExpandedOriginal,
  isRetrying,
  isTranslationRunning,
  glossaryMap,
  onToggleOriginal,
  onRetryBlock,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
  onTermClick,
}: ReaderParagraphBlockProps) {
  const { t } = useI18n();

  const isStreamingBlock = Boolean(streamingText && streamingText.length > 0);
  const isAuthor = block.blockRole === 'author';
  const isFootnote = block.blockRole === 'footnote';
  const isEffectiveHeading = Boolean(isPageTitle || block.isHeading);
  const hasTranslated = Boolean(
    !isAuthor && ((block.translated && block.translated.trim().length > 0) || isStreamingBlock),
  );
  const differsFromSource = !isAuthor && differsFromSourceText(block.text, block.translated);
  const showOriginal =
    differsFromSource &&
    (readerSourceMode === 'bilingual' || isExpandedOriginal);
  const canToggleOriginal = differsFromSource && readerSourceMode === 'translated';

  const headingSegments = useMemo(
    () => (isEffectiveHeading ? sanitizeHeadingSegments(block.segments) : block.segments),
    [isEffectiveHeading, block.segments],
  );

  const handleRichMentionClick = useCallback(
    (mention: ReaderMention, anchor: HTMLElement) => {
      if ('targetKeys' in mention) {
        onMentionClick(mention, anchor);
        return;
      }
      const entry = glossaryMap[mention.term];
      onTermClick(
        {
          key: `gloss:${mention.term}`,
          sourceKind: 'glossary',
          zh: mention.rawText || mention.term,
          en: entry?.expansion || mention.term,
          glossaryEntry: entry,
          sourcePage: block.pageNumber,
          sourceRect: block.rect,
          sourceBlockId: block.id,
          sourceBlockText: block.text,
          translatedBlockText: block.translated,
        },
        anchor,
      );
    },
    [block, glossaryMap, onMentionClick, onTermClick],
  );

  const handleContainerClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      if (window.getSelection()?.toString().trim()) return;
      const fallback = buildFallbackTermPayloadFromClick(
        e.target as HTMLElement,
        block,
        glossaryMap,
      );
      if (fallback) {
        e.stopPropagation();
        onTermClick(fallback.payload, fallback.anchor);
      }
    },
    [block, glossaryMap, onTermClick],
  );

  const richContent = isStreamingBlock ? (
    <>
      <span>{streamingText}</span>
      <span aria-hidden="true" className="refpin-stream-caret" />
    </>
  ) : (
    <OverlayRichText
      text={hasTranslated ? block.translated! : block.text}
      segments={hasTranslated ? headingSegments : undefined}
      rubyTermMode={isEffectiveHeading || isFootnote ? 'off' : rubyTermMode}
      isHeading={isEffectiveHeading}
      blockContext={{
        pageNumber: block.pageNumber,
        blockId: block.id,
        rect: block.rect,
        sourceText: block.text,
        translatedText: block.translated,
      }}
      onMentionHover={onMentionHover}
      onMentionLeave={onMentionLeave}
      onMentionClick={handleRichMentionClick}
      onTermClick={onTermClick}
    />
  );

  const subHeading = block.isHeading && !isPageTitle && isSubsectionHeading(block.text);

  if (isAuthor) {
    return (
      <div
        data-reader-block-id={block.id}
        data-reader-block-kind="author"
        className={clsx(
          'rounded-lg px-2.5 py-1.5 text-center transition-colors',
          isHighlighted && 'bg-[var(--amber-soft)] ring-1 ring-[var(--amber-line)]',
        )}
      >
        <p className="font-sans text-[12.5px] leading-[1.55] text-[var(--paper-ink-2)]">
          {block.text}
        </p>
      </div>
    );
  }

  return (
    <div
      data-reader-block-id={block.id}
      data-reader-block-kind={
        isPageTitle
          ? 'title'
          : isFootnote
            ? 'footnote'
            : block.isHeading
              ? 'heading'
              : block.isCaption
                ? 'caption'
                : 'body'
      }
      onClick={handleContainerClick}
      className={clsx(
        'group/para relative rounded-lg transition-all',
        isPageTitle
          ? 'mb-4 mt-2 px-2 py-1'
          : isFootnote
            ? 'my-2 border-l border-[var(--hairline-strong)] pl-3 py-0.5'
            : block.isHeading
              ? subHeading
                ? 'mb-2.5 mt-6 px-1 py-0.5'
                : 'mb-3 mt-7 px-1 py-0.5'
              : block.isCaption
                ? 'my-3 border-l-2 border-[var(--hairline-strong)] pl-3.5 py-0.5'
                : 'mb-4 px-1 py-0.5',
        isHighlighted && 'bg-[var(--amber-soft)] ring-1 ring-[var(--amber-line)]',
      )}
    >
      {/* Floating micro-toolbar on hover/focus (consumes zero vertical gap while idle) */}
      {(canToggleOriginal || block.error) && (
        <div
          className={clsx(
            'flex items-center justify-end gap-1.5 transition-opacity',
            isExpandedOriginal || block.error
              ? 'mb-1 opacity-100'
              : 'pointer-events-none absolute right-1 top-0 z-10 -translate-y-1/2 rounded-md border border-[var(--hairline)] bg-paper-card/95 px-1 py-0.5 opacity-0 shadow-sm backdrop-blur-sm group-hover/para:pointer-events-auto group-hover/para:opacity-100 group-focus-within/para:pointer-events-auto group-focus-within/para:opacity-100',
          )}
        >
          {block.error && (
            <button
              type="button"
              disabled={isRetrying}
              onClick={(e) => {
                e.stopPropagation();
                onRetryBlock(block.pageNumber, block.id);
              }}
              title={block.error || t('translate.retryBlock')}
              className="inline-flex items-center gap-1 rounded-md border border-paper-goldborder bg-paper-goldbg px-2 py-0.5 font-sans text-[11px] font-medium text-paper-goldtext transition hover:border-paper-gold disabled:opacity-50"
            >
              <RefreshCw className={clsx('h-3 w-3', isRetrying && 'animate-spin')} />
              <span>{t('translate.blockError')}</span>
            </button>
          )}

          {canToggleOriginal && (
            <button
              type="button"
              data-reader-toggle-original={block.id}
              aria-expanded={isExpandedOriginal}
              onClick={(e) => {
                e.stopPropagation();
                onToggleOriginal(block.id);
              }}
              className={clsx(
                'inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-sans text-[11px] font-medium transition focus-visible:opacity-100',
                isExpandedOriginal
                  ? 'bg-[var(--amber-soft)] text-paper-goldtext'
                  : 'text-paper-muted hover:bg-[var(--hover-wash)] hover:text-paper-ink',
              )}
            >
              {isExpandedOriginal ? (
                <>
                  <EyeOff className="h-3 w-3" />
                  <span>{t('readerMode.hideOriginal')}</span>
                </>
              ) : (
                <>
                  <Eye className="h-3 w-3" />
                  <span>{t('readerMode.showOriginal')}</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* Main editorial typography block */}
      {isPageTitle ? (
        <h1 className="text-center font-serif text-[1.48rem] font-semibold leading-snug tracking-tight text-paper-ink">
          {richContent}
        </h1>
      ) : isFootnote ? (
        <p className="font-sans text-[11.5px] leading-[1.6] text-paper-muted/85">
          {richContent}
        </p>
      ) : block.isHeading ? (
        subHeading ? (
          <h3 className="text-left font-serif text-[1.06rem] font-semibold leading-snug tracking-tight text-paper-ink/95">
            {richContent}
          </h3>
        ) : (
          <h2 className="text-left font-serif text-[1.16rem] font-semibold leading-snug tracking-tight text-paper-ink">
            {richContent}
          </h2>
        )
      ) : block.isCaption ? (
        <p className="font-serif text-[14px] leading-[1.72] text-paper-ink/85 text-justify [text-justify:inter-ideograph] [line-break:strict]">
          {richContent}
        </p>
      ) : (
        <p
          className={clsx(
            'font-serif text-[15.5px] leading-[1.85] text-justify [text-justify:inter-ideograph] [line-break:strict] sm:text-[16px]',
            hasTranslated ? 'text-paper-ink' : 'text-paper-ink/75',
          )}
        >
          {richContent}
          {!hasTranslated && !block.error && isTranslationRunning && (
            <span className="ml-2 inline-flex items-center gap-1 align-middle font-sans text-[11px] text-paper-muted">
              <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
              <span>{t('translate.busy')}</span>
            </span>
          )}
        </p>
      )}

      {/* Soft indented left-bordered English original block */}
      {showOriginal && (
        <p
          data-reader-original-text={block.id}
          className={clsx(
            'mt-2 border-l-2 border-[var(--amber-line)] pl-3.5 font-sans text-[13.5px] leading-[1.6] text-paper-muted',
            isPageTitle && 'mx-auto max-w-[64ch] text-left',
          )}
        >
          {block.text}
        </p>
      )}
    </div>
  );
});

interface ReaderPageSectionProps {
  pageNumber: number;
  isTopVisiblePage: boolean;
  flowItems: ReaderFlowItem[];
  streamingBlocks?: Record<string, string>;
  isObserved: boolean;
  isExtracting: boolean;
  isTranslationRunning: boolean;
  pdfDoc: PDFDocumentProxy | null;
  pinnedIdSet: Set<string>;
  highlightedItemId: string | null;
  readerSourceMode: ReaderSourceMode;
  rubyTermMode: RubyTermMode;
  expandedOriginalIds: Record<string, boolean>;
  retryingIds: Record<string, boolean>;
  glossaryMap: Record<string, GlossaryEntry>;
  onToggleOriginal: (blockId: string) => void;
  onRetryBlock: (pageNumber: number, blockId: string) => void;
  onLocateInPdf: (page: number, rect?: NormalizedRect) => void;
  onLocatePageInPdf: (page: number) => void;
  onPinAsset: (asset: PaperAsset) => void;
  onExplainAsset: (asset: PaperAsset) => void;
  onMentionHover: (mention: ReaderMention, el: HTMLElement) => void;
  onMentionLeave: () => void;
  onMentionClick: (mention: ReaderMention, el: HTMLElement) => void;
  onTermClick: (payload: TermLookupPayload, el: HTMLElement) => void;
}

const ReaderPageSection = memo(function ReaderPageSection({
  pageNumber,
  isTopVisiblePage,
  flowItems,
  streamingBlocks,
  isObserved,
  isExtracting,
  isTranslationRunning,
  pdfDoc,
  pinnedIdSet,
  highlightedItemId,
  readerSourceMode,
  rubyTermMode,
  expandedOriginalIds,
  retryingIds,
  glossaryMap,
  onToggleOriginal,
  onRetryBlock,
  onLocateInPdf,
  onLocatePageInPdf,
  onPinAsset,
  onExplainAsset,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
  onTermClick,
}: ReaderPageSectionProps) {
  const { t } = useI18n();

  // Prefer parser-identified front-matter title; fall back to first top heading for synthetic inputs
  const page1TitleId = useMemo(() => {
    if (pageNumber !== 1) return null;
    const explicitTitle = flowItems.find(
      (item): item is Extract<ReaderFlowItem, { kind: 'block' }> =>
        item.kind === 'block' && item.block.blockRole === 'title',
    );
    if (explicitTitle) return explicitTitle.id;
    const candidate = flowItems.find(
      (item): item is Extract<ReaderFlowItem, { kind: 'block' }> =>
        item.kind === 'block' &&
        item.block.isHeading &&
        item.block.blockRole !== 'footnote' &&
        item.block.rect.y < 0.28,
    );
    return candidate?.id ?? null;
  }, [pageNumber, flowItems]);

  // Group consecutive page-1 author blocks into a balanced editorial byline grid
  const groupedItems = useMemo(() => {
    const out: Array<
      | { kind: 'single'; item: ReaderFlowItem }
      | { kind: 'authors'; id: string; items: Extract<ReaderFlowItem, { kind: 'block' }>[] }
    > = [];
    for (const item of flowItems) {
      if (item.kind === 'block' && item.block.blockRole === 'author') {
        const last = out.at(-1);
        if (last && last.kind === 'authors') {
          last.items.push(item);
        } else {
          out.push({ kind: 'authors', id: `authors:${item.id}`, items: [item] });
        }
      } else {
        out.push({ kind: 'single', item });
      }
    }
    return out;
  }, [flowItems]);

  return (
    <section
      data-reader-page={pageNumber}
      aria-label={t('readerMode.pageBadge', { page: pageNumber })}
      className={clsx('scroll-mt-14', pageNumber > 1 && 'mt-10 pt-2')}
    >
      {/* Quiet non-redundant editorial folio / page divider (omits redundant "第 X 页 / N" beneath TopBar) */}
      {isTopVisiblePage ? (
        <div
          data-reader-page-divider={pageNumber}
          className="mb-5 flex h-5 items-center justify-end"
        >
          <button
            type="button"
            data-reader-page-locate={pageNumber}
            onClick={() => onLocatePageInPdf(pageNumber)}
            title={t('readerMode.locatePdf', { page: pageNumber })}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[11px] font-medium text-paper-muted transition hover:bg-[var(--hover-wash)] hover:text-paper-goldtext"
          >
            <Crosshair className="h-3 w-3 text-paper-gold/80" />
            <span>{t('assets.source')}</span>
          </button>
        </div>
      ) : (
        <div
          data-reader-page-divider={pageNumber}
          className="mb-5 flex h-5 items-center gap-3"
        >
          <span className="h-px flex-1 bg-[var(--hairline)]" />
          <div className="flex items-center gap-2 font-sans text-[11px] text-paper-muted">
            <span className="font-mono text-[10.5px] text-paper-muted">p.{pageNumber}</span>
            <span aria-hidden="true" className="text-[var(--paper-faint)]">
              ·
            </span>
            <button
              type="button"
              data-reader-page-locate={pageNumber}
              onClick={() => onLocatePageInPdf(pageNumber)}
              title={t('readerMode.locatePdf', { page: pageNumber })}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-paper-muted transition hover:bg-[var(--hover-wash)] hover:text-paper-goldtext"
            >
              <Crosshair className="h-3 w-3 text-paper-gold/80" />
              <span>{t('assets.source')}</span>
            </button>
          </div>
          <span className="h-px flex-1 bg-[var(--hairline)]" />
        </div>
      )}

      {/* Page content */}
      {flowItems.length > 0 ? (
        <div>
          {groupedItems.map((entry) => {
            if (entry.kind === 'authors') {
              return (
                <div
                  key={entry.id}
                  data-reader-author-grid="true"
                  className="mb-6 grid grid-cols-1 gap-x-4 gap-y-2 border-y border-[var(--hairline)] py-3.5 sm:grid-cols-2 md:grid-cols-3"
                >
                  {entry.items.map((item) => (
                    <ReaderParagraphBlock
                      key={item.id}
                      block={item.block}
                      isPageTitle={false}
                      isHighlighted={highlightedItemId === item.id}
                      readerSourceMode={readerSourceMode}
                      rubyTermMode={rubyTermMode}
                      isExpandedOriginal={false}
                      isRetrying={false}
                      isTranslationRunning={isTranslationRunning}
                      glossaryMap={glossaryMap}
                      onToggleOriginal={onToggleOriginal}
                      onRetryBlock={onRetryBlock}
                      onMentionHover={onMentionHover}
                      onMentionLeave={onMentionLeave}
                      onMentionClick={onMentionClick}
                      onTermClick={onTermClick}
                    />
                  ))}
                </div>
              );
            }
            const { item } = entry;
            if (item.kind === 'asset') {
              return (
                <ReaderAssetCard
                  key={item.id}
                  item={item}
                  pdfDoc={pdfDoc}
                  shouldLoadCrop={isObserved}
                  isPinned={pinnedIdSet.has(item.asset.key)}
                  isHighlighted={highlightedItemId === item.id}
                  readerSourceMode={readerSourceMode}
                  rubyTermMode={rubyTermMode}
                  glossaryMap={glossaryMap}
                  onPinAsset={onPinAsset}
                  onExplainAsset={onExplainAsset}
                  onLocateInPdf={onLocateInPdf}
                  onMentionHover={onMentionHover}
                  onMentionLeave={onMentionLeave}
                  onMentionClick={onMentionClick}
                  onTermClick={onTermClick}
                />
              );
            }

            return (
              <ReaderParagraphBlock
                key={item.id}
                block={item.block}
                isPageTitle={item.id === page1TitleId}
                isHighlighted={highlightedItemId === item.id}
                streamingText={
                  item.block.blockHash ? streamingBlocks?.[item.block.blockHash] : undefined
                }
                readerSourceMode={readerSourceMode}
                rubyTermMode={rubyTermMode}
                isExpandedOriginal={Boolean(expandedOriginalIds[item.id])}
                isRetrying={Boolean(retryingIds[item.id])}
                isTranslationRunning={isTranslationRunning}
                glossaryMap={glossaryMap}
                onToggleOriginal={onToggleOriginal}
                onRetryBlock={onRetryBlock}
                onMentionHover={onMentionHover}
                onMentionLeave={onMentionLeave}
                onMentionClick={onMentionClick}
                onTermClick={onTermClick}
              />
            );
          })}
        </div>
      ) : isExtracting || (isObserved && isTranslationRunning) ? (
        <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-paper-border/80 bg-paper-bg/35 py-10 text-xs text-paper-muted">
          <Loader2 className="h-4 w-4 animate-spin text-paper-gold" />
          <span>{t('translate.extractingPage', { page: pageNumber })}</span>
        </div>
      ) : !isObserved ? (
        <div className="min-h-[220px] rounded-xl bg-paper-bg/20" aria-hidden="true" />
      ) : (
        <div className="flex min-h-[100px] items-center justify-center rounded-xl border border-dashed border-paper-border/60 bg-paper-bg/20 py-6 text-xs text-paper-muted">
          <span>{t('translate.pageEmpty')}</span>
        </div>
      )}
    </section>
  );
});

export const ReflowReaderView = forwardRef<ReflowReaderHandle, ReflowReaderViewProps>(
  function ReflowReaderView(
    {
      tab,
      translation,
      rubyTermMode,
      hideStickyHeader,
      onPageChange,
      onLocateInPdf,
      onPinAsset,
      onExplainAsset,
      onOpenSettings,
      onMentionHover,
      onMentionLeave,
      onMentionClick,
      onTermClick,
    },
    ref,
  ) {
    const { t } = useI18n();
    const readerSourceMode = useLayoutStore((s) => s.readerSourceMode);
    const setReaderSourceMode = useLayoutStore((s) => s.setReaderSourceMode);
    const translateProfile = usePreferencesStore((s) => s.translateProfile);
    const credentialStatus = usePreferencesStore((s) => s.credentialStatus);

    const scrollRef = useRef<HTMLDivElement>(null);
    const sheetRef = useRef<HTMLElement>(null);
    const rafRef = useRef<number | null>(null);
    const highlightTimerRef = useRef<number | null>(null);
    const lastReportedPageRef = useRef<number>(Math.max(1, tab.currentPage || 1));
    const didInitialScrollTabRef = useRef<string | null>(null);
    const initialAnchorPageRef = useRef<number | null>(null);
    const userScrolledRef = useRef(false);
    const triggeredTranslatePagesRef = useRef<Set<number>>(new Set());
    const extractingPagesRef = useRef<Set<number>>(new Set());

    const totalPages = useMemo(() => {
      const translatedKeys = Object.keys(translation.blocksByPage)
        .map(Number)
        .filter((n) => Number.isFinite(n) && n >= 1);
      const assetPages = Object.values(tab.assetsMap)
        .map((a) => a.pageNumber)
        .filter((n) => Number.isFinite(n) && n >= 1);
      const zonePages = tab.zonesByPage
        ? Object.keys(tab.zonesByPage)
            .map(Number)
            .filter((n) => Number.isFinite(n) && n >= 1)
        : [];
      return Math.max(
        tab.numPages || 0,
        tab.pdfDoc?.numPages || 0,
        ...translatedKeys,
        ...assetPages,
        ...zonePages,
        1,
      );
    }, [tab.numPages, tab.pdfDoc, tab.assetsMap, tab.zonesByPage, translation.blocksByPage]);

    const pageNumbers = useMemo(
      () => Array.from({ length: totalPages }, (_, idx) => idx + 1),
      [totalPages],
    );

    const clampedInitialPage = Math.min(totalPages, Math.max(1, tab.currentPage || 1));
    const [visiblePage, setVisiblePage] = useState<number>(clampedInitialPage);
    const [observedPages, setObservedPages] = useState<Set<number>>(() => {
      const seed = new Set<number>();
      for (let p = Math.max(1, clampedInitialPage - 1); p <= Math.min(totalPages, clampedInitialPage + 1); p += 1) {
        seed.add(p);
      }
      return seed;
    });
    const [fallbackVersion, setFallbackVersion] = useState(0);
    const [extractingSet, setExtractingSet] = useState<Set<number>>(() => new Set());
    const [expandedOriginalIds, setExpandedOriginalIds] = useState<Record<string, boolean>>({});
    const [retryingIds, setRetryingIds] = useState<Record<string, boolean>>({});
    const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
    const [hasExternalHeader, setHasExternalHeader] = useState(false);

    // Suppress the standalone sticky header whenever PaperWorkspace's TopBar already hosts Reader controls
    useLayoutEffect(() => {
      if (hideStickyHeader !== undefined) return;
      const pane = scrollRef.current?.closest('[data-paper-pane="true"]');
      setHasExternalHeader(Boolean(pane?.querySelector('[data-paper-whisper-header="true"]')));
    }, [hideStickyHeader]);

    const showStandaloneHeader =
      hideStickyHeader !== undefined ? !hideStickyHeader : !hasExternalHeader;

    const initialPageRef = useRef(clampedInitialPage);
    initialPageRef.current = clampedInitialPage;
    const totalPagesRef = useRef(totalPages);
    totalPagesRef.current = totalPages;

    // Reset tab-local state only when switching tabs or document handles
    useEffect(() => {
      const initial = Math.min(totalPagesRef.current, Math.max(1, initialPageRef.current));
      lastReportedPageRef.current = initial;
      setVisiblePage(initial);
      setExpandedOriginalIds({});
      setRetryingIds({});
      setHighlightedItemId(null);
      userScrolledRef.current = false;
      initialAnchorPageRef.current = initial > 1 ? initial : null;
      triggeredTranslatePagesRef.current = new Set();
      extractingPagesRef.current = new Set();
      setExtractingSet(new Set());
      const seed = new Set<number>();
      for (
        let p = Math.max(1, initial - 1);
        p <= Math.min(totalPagesRef.current, initial + 1);
        p += 1
      ) {
        seed.add(p);
      }
      setObservedPages(seed);
    }, [tab.id, tab.pdfDoc]);

    const markPagesObserved = useCallback(
      (pages: number[]) => {
        setObservedPages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const raw of pages) {
            const p = Math.min(totalPages, Math.max(1, raw));
            if (!next.has(p)) {
              next.add(p);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      [totalPages],
    );

    // Interleave prose blocks + visual assets/zones per page (memoized cleanly)
    const flowByPage = useMemo(() => {
      // Reference fallbackVersion so lazy block extraction refreshes memo cleanly
      void fallbackVersion;
      const result: Record<number, ReaderFlowItem[]> = {};
      for (const pageNumber of pageNumbers) {
        const translatedBlocks = translation.blocksByPage[pageNumber];
        const fallbackBlocks = translatedBlocks
          ? undefined
          : getCachedFallbackBlocks(tab.pdfDoc, pageNumber);
        const blocks: TranslatedBlock[] = translatedBlocks ?? fallbackBlocks ?? [];
        const pageZones: PageLayoutZones | undefined = tab.zonesByPage?.[pageNumber];

        result[pageNumber] = interleavePageContent({
          pageNumber,
          blocks,
          assetsMap: tab.assetsMap,
          pageZones,
          docIsTwoCol: tab.docIsTwoCol,
        });
      }
      return result;
    }, [
      pageNumbers,
      translation.blocksByPage,
      tab.pdfDoc,
      tab.assetsMap,
      tab.zonesByPage,
      tab.docIsTwoCol,
      fallbackVersion,
    ]);

    const flowByPageRef = useRef(flowByPage);
    flowByPageRef.current = flowByPage;

    const pinnedIdSet = useMemo(
      () => new Set(tab.pinnedItems.map((item) => item.id)),
      [tab.pinnedItems],
    );

    // Observe page sections via IntersectionObserver for lazy extraction & translation trigger
    useEffect(() => {
      const root = scrollRef.current;
      if (!root || typeof IntersectionObserver === 'undefined') return;

      const observer = new IntersectionObserver(
        (entries) => {
          const toAdd: number[] = [];
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const p = Number((entry.target as HTMLElement).dataset.readerPage);
            if (Number.isFinite(p) && p >= 1) {
              toAdd.push(p - 1, p, p + 1);
            }
          }
          if (toAdd.length > 0) {
            markPagesObserved(toAdd);
          }
        },
        { root, rootMargin: '700px 0px 700px 0px' },
      );

      root.querySelectorAll('[data-reader-page]').forEach((el) => observer.observe(el));
      return () => observer.disconnect();
    }, [totalPages, markPagesObserved]);

    // Trigger optional translatePage(page) & lazy PDF block extraction for observed un-extracted pages
    useEffect(() => {
      const controller = new AbortController();
      const ctrlWithPage = translation as TranslationControllerWithOptionalPage;

      const pagesToProcess = [...observedPages].sort((a, b) => a - b);
      for (const pageNumber of pagesToProcess) {
        const hasTranslatedBlocks = Array.isArray(translation.blocksByPage[pageNumber]);

        if (
          !hasTranslatedBlocks &&
          typeof ctrlWithPage.translatePage === 'function' &&
          !triggeredTranslatePagesRef.current.has(pageNumber)
        ) {
          triggeredTranslatePagesRef.current.add(pageNumber);
          void ctrlWithPage.translatePage(pageNumber);
        }

        if (
          !hasTranslatedBlocks &&
          tab.pdfDoc &&
          typeof tab.pdfDoc.getPage === 'function' &&
          !getCachedFallbackBlocks(tab.pdfDoc, pageNumber) &&
          !extractingPagesRef.current.has(pageNumber)
        ) {
          extractingPagesRef.current.add(pageNumber);
          setExtractingSet((prev) => {
            const next = new Set(prev);
            next.add(pageNumber);
            return next;
          });

          const docRef = tab.pdfDoc;
          void extractPdfPageBlocks(docRef, pageNumber, controller.signal, {
            docIsTwoCol: tab.docIsTwoCol,
            refRange: tab.refRange,
            layoutZones: tab.zonesByPage?.[pageNumber],
            zonesByPage: tab.zonesByPage,
            assetsMap: tab.assetsMap,
          })
            .then((extracted) => {
              if (controller.signal.aborted) return;
              setCachedFallbackBlocks(docRef, pageNumber, extracted);
              setFallbackVersion((v) => v + 1);
            })
            .catch(() => {
              // Ignore aborted or unreadable page extraction
            })
            .finally(() => {
              extractingPagesRef.current.delete(pageNumber);
              if (!controller.signal.aborted) {
                setExtractingSet((prev) => {
                  if (!prev.has(pageNumber)) return prev;
                  const next = new Set(prev);
                  next.delete(pageNumber);
                  return next;
                });
              }
            });
        }
      }

      return () => {
        controller.abort();
      };
    }, [
      observedPages,
      translation,
      tab.pdfDoc,
      tab.docIsTwoCol,
      tab.refRange,
      tab.zonesByPage,
      tab.assetsMap,
    ]);

    const detectVisiblePage = useCallback(() => {
      const container = scrollRef.current;
      if (!container) return;
      const sections = container.querySelectorAll<HTMLElement>('[data-reader-page]');
      if (sections.length === 0) return;

      const anchorY = container.getBoundingClientRect().top + 96;
      let low = 0;
      let high = sections.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (sections[mid].getBoundingClientRect().top <= anchorY) {
          low = mid + 1;
        } else {
          high = mid;
        }
      }
      const idx = Math.max(0, Math.min(sections.length - 1, low - 1));
      const detected = Number(sections[idx].dataset.readerPage) || 1;

      if (detected !== lastReportedPageRef.current) {
        lastReportedPageRef.current = detected;
        setVisiblePage(detected);
        markPagesObserved([detected - 1, detected, detected + 1]);
        onPageChange(detected);
      }
    }, [markPagesObserved, onPageChange]);

    // rAF-throttled scroll sync (zero React state updates per scroll pixel)
    const handleScroll = useCallback(() => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        detectVisiblePage();
      });
    }, [detectVisiblePage]);

    const scrollToPage = useCallback<ReflowReaderHandle['scrollToPage']>(
      (pageNumber, rect) => {
        const targetPage = Math.min(totalPages, Math.max(1, Math.round(pageNumber)));
        markPagesObserved([targetPage - 1, targetPage, targetPage + 1]);

        const container = scrollRef.current;
        if (container) {
          const pageEl = container.querySelector<HTMLElement>(
            `[data-reader-page="${targetPage}"]`,
          );

          let targetEl: HTMLElement | null = pageEl;
          let matchedId: string | null = null;

          if (rect) {
            const pageItems = flowByPageRef.current[targetPage] ?? [];
            matchedId = findNearestFlowItemId(pageItems, rect);
            if (matchedId && pageEl) {
              const blockNode =
                pageEl.querySelector<HTMLElement>(`[data-reader-block-id="${matchedId}"]`) ??
                pageEl.querySelector<HTMLElement>(
                  `[data-reader-asset-key="${matchedId.replace(/^asset:/, '')}"]`,
                );
              if (blockNode) {
                targetEl = blockNode;
              }
            }
          }

          if (targetEl) {
            const cRect = container.getBoundingClientRect();
            const tRect = targetEl.getBoundingClientRect();
            const hasLayoutMetrics =
              cRect.height > 0 && (tRect.height > 0 || tRect.top !== cRect.top);

            if (hasLayoutMetrics && typeof container.scrollTo === 'function') {
              const offset = tRect.top - cRect.top + container.scrollTop - 72;
              container.scrollTo({ top: Math.max(0, offset), behavior: 'smooth' });
            } else if (typeof targetEl.scrollIntoView === 'function') {
              targetEl.scrollIntoView({
                block: rect ? 'center' : 'start',
                behavior: 'smooth',
              });
            }
          }

          if (matchedId) {
            if (highlightTimerRef.current !== null) {
              window.clearTimeout(highlightTimerRef.current);
            }
            setHighlightedItemId(matchedId);
            highlightTimerRef.current = window.setTimeout(() => {
              setHighlightedItemId(null);
            }, 1800);
          }
        }

        if (targetPage !== lastReportedPageRef.current) {
          lastReportedPageRef.current = targetPage;
          setVisiblePage(targetPage);
          onPageChange(targetPage);
        } else {
          setVisiblePage(targetPage);
        }
      },
      [totalPages, markPagesObserved, onPageChange],
    );

    const getVisibleAnchor = useCallback((): ReflowVisibleAnchor | null => {
      const container = scrollRef.current;
      if (!container) return { pageNumber: lastReportedPageRef.current };
      const cRect = container.getBoundingClientRect();
      const readingY = cRect.top + 96;
      const nodes = container.querySelectorAll<HTMLElement>('[data-reader-block-id]');
      let chosen: HTMLElement | null = null;
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.height <= 0) continue;
        if (rect.top <= readingY && rect.bottom >= readingY) {
          chosen = node;
          break;
        }
        if (rect.top <= readingY) {
          chosen = node;
        } else if (!chosen) {
          chosen = node;
          break;
        }
      }
      if (!chosen) return { pageNumber: lastReportedPageRef.current };
      const blockId = chosen.dataset.readerBlockId;
      const sectionEl = chosen.closest<HTMLElement>('[data-reader-page]');
      const pageNumber = Number(sectionEl?.dataset.readerPage) || lastReportedPageRef.current;
      const pageItems = flowByPageRef.current[pageNumber] ?? [];
      const item = pageItems.find((entry) => entry.id === blockId);
      const bRect = chosen.getBoundingClientRect();
      const offsetRatio =
        bRect.height > 0 ? Math.max(0, Math.min(1, (readingY - bRect.top) / bRect.height)) : 0;
      return {
        pageNumber,
        blockId,
        rect: item?.rect,
        offsetRatio,
      };
    }, []);

    const handleLocatePageInPdf = useCallback(
      (pageNumber: number) => {
        const anchor = getVisibleAnchor();
        if (anchor && anchor.pageNumber === pageNumber && anchor.rect) {
          onLocateInPdf(pageNumber, anchor.rect);
          return;
        }
        onLocateInPdf(pageNumber);
      },
      [getVisibleAnchor, onLocateInPdf],
    );

    useImperativeHandle(
      ref,
      () => ({
        scrollToPage,
        getVisibleAnchor,
      }),
      [scrollToPage, getVisibleAnchor],
    );

    const alignToTargetPageTop = useCallback(
      (targetPage: number) => {
        const container = scrollRef.current;
        const pageEl = container?.querySelector<HTMLElement>(
          `[data-reader-page="${targetPage}"]`,
        );
        if (!container || !pageEl) return;
        const cRect = container.getBoundingClientRect();
        const pRect = pageEl.getBoundingClientRect();
        if (cRect.height > 0 && pRect.top !== cRect.top) {
          const topPad = showStandaloneHeader ? 52 : 20;
          container.scrollTop = Math.max(0, container.scrollTop + pRect.top - cRect.top - topPad);
        } else if (typeof pageEl.scrollIntoView === 'function') {
          pageEl.scrollIntoView({ block: 'start' });
        }
      },
      [showStandaloneHeader],
    );

    // On initial mount or tab switch, align viewport to tab.currentPage and re-anchor
    // while pre-target observed pages settle before the user's first manual scroll.
    useLayoutEffect(() => {
      const targetPage = Math.min(totalPages, Math.max(1, tab.currentPage || 1));
      if (didInitialScrollTabRef.current !== tab.id) {
        didInitialScrollTabRef.current = tab.id;
        userScrolledRef.current = false;
        initialAnchorPageRef.current = targetPage > 1 ? targetPage : null;
        if (targetPage > 1) {
          alignToTargetPageTop(targetPage);
        }
        return;
      }
      if (!userScrolledRef.current && initialAnchorPageRef.current && initialAnchorPageRef.current > 1) {
        alignToTargetPageTop(initialAnchorPageRef.current);
      }
    }, [tab.id, tab.currentPage, totalPages, fallbackVersion, translation.blocksByPage, alignToTargetPageTop]);

    useEffect(() => {
      const anchorPage = initialAnchorPageRef.current;
      const sheet = sheetRef.current;
      if (!anchorPage || anchorPage <= 1 || !sheet || typeof ResizeObserver === 'undefined') {
        return;
      }
      const ro = new ResizeObserver(() => {
        if (userScrolledRef.current || !initialAnchorPageRef.current) {
          ro.disconnect();
          return;
        }
        alignToTargetPageTop(initialAnchorPageRef.current);
      });
      ro.observe(sheet);
      const timer = window.setTimeout(() => ro.disconnect(), 3000);
      return () => {
        window.clearTimeout(timer);
        ro.disconnect();
      };
    }, [tab.id, alignToTargetPageTop]);

    useEffect(
      () => () => {
        if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
        if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      },
      [],
    );

    const handleToggleOriginal = useCallback((blockId: string) => {
      setExpandedOriginalIds((prev) => ({
        ...prev,
        [blockId]: !prev[blockId],
      }));
    }, []);

    const handleRetryBlock = useCallback(
      (pageNumber: number, blockId: string) => {
        if (retryingIds[blockId]) return;
        setRetryingIds((prev) => ({ ...prev, [blockId]: true }));
        void Promise.resolve(translation.retryBlock(pageNumber, blockId)).finally(() => {
          setRetryingIds((prev) => {
            const next = { ...prev };
            delete next[blockId];
            return next;
          });
        });
      },
      [retryingIds, translation],
    );

    // Release initial page-top settling anchor when a keyboard reader navigates the document
    useEffect(() => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (
          event.key === 'ArrowDown' ||
          event.key === 'ArrowUp' ||
          event.key === 'PageDown' ||
          event.key === 'PageUp' ||
          event.key === 'Home' ||
          event.key === 'End' ||
          event.key === ' '
        ) {
          userScrolledRef.current = true;
        }
      };
      window.addEventListener('keydown', onKeyDown, true);
      return () => window.removeEventListener('keydown', onKeyDown, true);
    }, []);

    const configured = isProfileReadyForTranslation(translateProfile, credentialStatus.llmApiKey);
    const hasAnyTranslatedBlocks = useMemo(
      () =>
        Object.values(translation.blocksByPage).some((pageBlocks) =>
          pageBlocks.some((b) => Boolean(b.translated)),
        ),
      [translation.blocksByPage],
    );
    const progressPct =
      totalPages > 0 ? Math.min(100, Math.round((translation.donePages / totalPages) * 100)) : 0;
    const isStreaming = translation.running || (configured && translation.donePages < totalPages);
    const whisperProgressStyle = {
      '--trans-pct': `${Math.max(progressPct, translation.running ? 8 : 0)}%`,
      '--trans-active': translation.running ? 1 : 0,
    } as CSSProperties;

    return (
      <div
        ref={scrollRef}
        data-reader-root
        data-reader-source-mode={readerSourceMode}
        onWheel={() => {
          userScrolledRef.current = true;
        }}
        onTouchStart={() => {
          userScrolledRef.current = true;
        }}
        onPointerDown={() => {
          userScrolledRef.current = true;
        }}
        onScroll={handleScroll}
        className="relative flex h-full w-full flex-col overflow-y-auto bg-paper-bg"
      >
        {/* Standalone fallback header only when rendered outside PaperWorkspace's TopBar */}
        {showStandaloneHeader && (
          <header
            data-reader-standalone-header="true"
            className="sticky top-0 z-20 shrink-0 bg-paper-bg/88 backdrop-blur-md"
          >
            <div
              style={whisperProgressStyle}
              className="paper-whisper-progress mx-auto flex h-8 w-full max-w-[760px] items-center justify-between gap-2 px-4 text-[11.5px] text-paper-muted sm:px-6"
            >
              {/* Left: Borderless Translated / Bilingual Switch + Quiet Streaming Status */}
              <div className="flex min-w-0 items-center gap-2.5">
                <div
                  role="group"
                  aria-label={t('translate.modeReader')}
                  className="inline-flex shrink-0 items-center gap-2.5"
                >
                  {(
                    [
                      ['translated', t('readerMode.translatedOnly')],
                      ['bilingual', t('readerMode.bilingual')],
                    ] as const
                  ).map(([modeValue, label]) => {
                    const active = readerSourceMode === modeValue;
                    return (
                      <button
                        key={modeValue}
                        type="button"
                        data-reader-source-btn={modeValue}
                        aria-pressed={active}
                        onClick={() => setReaderSourceMode(modeValue)}
                        className={clsx(
                          'relative whitespace-nowrap py-0.5 text-[11.5px] transition-colors',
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

                {isStreaming && (
                  <div className="hidden items-center gap-1.5 text-[11px] text-paper-muted sm:inline-flex">
                    <span aria-hidden="true" className="text-[var(--paper-faint)]">
                      ·
                    </span>
                    {translation.running ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin text-paper-gold" />
                        <span className="truncate font-mono text-[10.5px]">
                          {t('translate.done', {
                            done: translation.donePages,
                            total: totalPages,
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={translation.stop}
                          title={t('translate.pause')}
                          aria-label={t('translate.pause')}
                          className="rounded p-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                        >
                          <Square className="h-2.5 w-2.5 fill-current" />
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="truncate font-mono text-[10.5px]">
                          {t('translate.done', {
                            done: translation.donePages,
                            total: totalPages,
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={translation.resume}
                          title={t('translate.resume')}
                          className="inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 text-[10.5px] font-medium text-paper-goldtext transition-colors hover:bg-[var(--amber-soft)]"
                        >
                          <Play className="h-2.5 w-2.5 fill-current" />
                          <span>{t('translate.resume')}</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Right: Quiet Page Indicator + Locate Original PDF + Settings */}
              <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                <span
                  data-reader-current-page={visiblePage}
                  className="font-mono text-[11px] text-paper-muted"
                >
                  {t('readerMode.pageBadge', { page: visiblePage })}
                </span>

                <span aria-hidden="true" className="text-[var(--paper-faint)]">
                  ·
                </span>

                <button
                  type="button"
                  data-reader-locate-pdf="toolbar"
                  onClick={() => onLocateInPdf(visiblePage)}
                  title={t('readerMode.locatePdf', { page: visiblePage })}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-goldtext"
                >
                  <Crosshair className="h-3 w-3 text-paper-gold/80" />
                  <span>{t('readerMode.locatePdf', { page: visiblePage })}</span>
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
          </header>
        )}

        {/* Centered Editorial Reading Sheet */}
        <div className="mx-auto w-full max-w-[760px] flex-1 px-3 py-4 sm:px-6 sm:py-6">
          <article
            ref={sheetRef}
            className="rounded-[6px] border border-[var(--hairline)] bg-paper-surface shadow-[var(--paper-shadow)]"
          >
            <div className="mx-auto max-w-[72ch] px-6 py-8 sm:px-10 sm:py-10">
              {/* Unconfigured API Prompt (non-blocking: still shows extracted prose & figures below) */}
              {!configured && !hasAnyTranslatedBlocks && (
                <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hairline-strong)] border-l-2 border-l-paper-gold bg-[var(--surface-ghost)] px-4 py-3 text-xs text-paper-ink">
                  <div className="flex min-w-0 items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 text-paper-gold" />
                    <span className="leading-relaxed">{t('translate.evalPreviewBanner')}</span>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--amber-line)] bg-[var(--amber-soft)] px-2.5 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-paper-goldsoft"
                  >
                    <Settings className="h-3 w-3" />
                    <span>{t('translate.settings')}</span>
                  </button>
                </div>
              )}

              {/* Runtime Translation Error Banner */}
              {translation.error && configured && (
                <div
                  role="alert"
                  className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-[var(--hairline-strong)] border-l-2 border-l-paper-gold bg-[var(--surface-ghost)] px-4 py-2.5 text-xs text-paper-ink"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 text-paper-gold" />
                    <span className="truncate">{translation.error}</span>
                  </div>
                  <button
                    type="button"
                    onClick={translation.resume}
                    className="shrink-0 rounded-md border border-[var(--hairline-strong)] bg-paper-card px-2.5 py-1 text-[11px] font-medium text-paper-ink transition hover:border-[var(--amber-line)]"
                  >
                    {t('translate.resume')}
                  </button>
                </div>
              )}

              {/* Paginated Reflow Sections */}
              {pageNumbers.map((pageNumber) => (
                <ReaderPageSection
                  key={pageNumber}
                  pageNumber={pageNumber}
                  isTopVisiblePage={!showStandaloneHeader && pageNumber === visiblePage}
                  flowItems={flowByPage[pageNumber] ?? []}
                  streamingBlocks={translation.streamingBlocks}
                  isObserved={observedPages.has(pageNumber) || Array.isArray(translation.blocksByPage[pageNumber])}
                  isExtracting={extractingSet.has(pageNumber)}
                  isTranslationRunning={translation.running}
                  pdfDoc={tab.pdfDoc}
                  pinnedIdSet={pinnedIdSet}
                  highlightedItemId={highlightedItemId}
                  readerSourceMode={readerSourceMode}
                  rubyTermMode={rubyTermMode}
                  expandedOriginalIds={expandedOriginalIds}
                  retryingIds={retryingIds}
                  glossaryMap={tab.glossaryMap}
                  onToggleOriginal={handleToggleOriginal}
                  onRetryBlock={handleRetryBlock}
                  onLocateInPdf={onLocateInPdf}
                  onLocatePageInPdf={handleLocatePageInPdf}
                  onPinAsset={onPinAsset}
                  onExplainAsset={onExplainAsset}
                  onMentionHover={onMentionHover}
                  onMentionLeave={onMentionLeave}
                  onMentionClick={onMentionClick}
                  onTermClick={onTermClick}
                />
              ))}
            </div>
          </article>
        </div>
      </div>
    );
  },
);
