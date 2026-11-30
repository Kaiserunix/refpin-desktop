import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { ChevronDown, ChevronUp, Loader2, Search, Sparkles, X } from 'lucide-react';
import type {
  ExplainTargetRequest,
  FullTextSearchHit,
  PaperTabSession,
  ReaderSourceMode,
  RightSidebarTab,
  TermLookupPayload,
  Theme,
  TranslateViewMode,
  WorkspaceStage,
} from '../../domain/desktop';
import { recropPageRegion } from '../../engine/assetExtractor';
import { currentPageAssets, glossaryPinId } from '../../engine/backlinks';
import { getCachedPageLines, searchPageLines } from '../../engine/pageLinesCache';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import { useI18n } from '../../i18n';
import { isProfileReadyForTranslation } from '../../services/desktopTranslator';
import { buildExplanationContext } from '../../services/explanationContext';
import { buildStudyNotesMarkdown, exportStudyPackZip } from '../../services/noteExporter';
import { openRecentLibraryPaper } from '../../services/paperSession';
import { lookupTermDefinition } from '../../services/termDefinitions';
import { ACADEMIC_RUBY_LEXICON } from '../../services/termRuby';
import { useDesktopTranslation } from '../../services/useDesktopTranslation';
import { runVisualPageLayoutParse, restoreTabLayouts } from '../../services/visualLayoutParser';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { clampScale, useTabsStore } from '../../state/tabsStore';
import { useTranslationStore } from '../../state/translationStore';
import type {
  GlossaryEntry,
  Highlight,
  InlineCitation,
  NormalizedRect,
  PaperAsset,
  ReaderMention,
  ReferenceEntry,
} from '../../types/paper';
import { HighlightPopover } from '../annotations/HighlightPopover';
import { SelectionToolbar, type SelectionPinPayload } from '../annotations/SelectionToolbar';
import {
  CommandPaletteDialog,
  type CommandPaletteAction,
} from '../overlays/CommandPaletteDialog';
import { PaperIndexDrawer } from '../paper-index/PaperIndexDrawer';
import { CitationPeekCard, type PeekTrigger } from '../peek/CitationPeekCard';
import { PinDock } from '../pinboard/PinDock';
import { TermInspectorPane } from '../terms/TermInspectorPane';
import { BilingualSidePane } from '../translation/BilingualSidePane';
import { PdfViewport, type PdfViewportHandle } from './PdfViewport';
import { ReflowReaderView, type ReflowReaderHandle } from './ReflowReaderView';
import { SampleDiscoveryCard } from './SampleDiscoveryCard';
import { TopBar } from './TopBar';

const ALT_PEEK_HINT_STORAGE_KEY = 'refpin.hint.altPeek.v1';

export interface EvalTargetConfig {
  tabId: string;
  page: number;
  mode: TranslateViewMode;
  evalStress: number;
  clickTerm?: string;
  rightTab?: RightSidebarTab;
  dockOpen?: boolean;
  dockExplicitlyClosed?: boolean;
}

export interface PendingJumpTarget {
  assetId?: string;
  tabId: string;
  pageNumber: number;
  rect?: NormalizedRect;
  seq: number;
}

interface PaperWorkspaceProps {
  tab: PaperTabSession;
  initialStage?: WorkspaceStage;
  evalTarget?: EvalTargetConfig | null;
  pendingJump?: PendingJumpTarget | null;
  onConsumePendingJump?: () => void;
  onOpenLayoutSettings?: () => void;
  onOpenLibraryHit?: (hit: FullTextSearchHit) => void;
  onJumpCrossPaper?: (paperHash: string, pageNumber: number, rect?: NormalizedRect) => void;
}

const NEXT_TRANSLATE_MODE: Record<TranslateViewMode, TranslateViewMode> = {
  off: 'overlay',
  overlay: 'reader',
  reader: 'split',
  split: 'off',
};

const NEXT_THEME: Record<Theme, Theme> = {
  light: 'sepia',
  sepia: 'dark',
  dark: 'light',
};

const EMPTY_CITATIONS: InlineCitation[] = [];
const PURE_GHOST_MIN_RIGHT_GUTTER_PX = 230;
const SHOWCASE_PAPER_RE =
  /attention(?:\s+is\s+all\s+you\s+need|\b)|1706\.03762|deep\s+residual\s+learning|resnet|1512\.03385|gw150914|ligo|1602\.03837|topological[-_\s]+pk|pharmacokinet|2611\.29879|energy[-_\s]+econ|2611\.16095|sample-zh/i;

function isShowcaseEligiblePaper(tab: PaperTabSession): boolean {
  if (tab.sampleId) return true;
  return SHOWCASE_PAPER_RE.test(tab.fileName);
}

function isEditableElement(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  );
}

function isInteractiveActiveElement(el: Element | null): boolean {
  if (!el || el === document.body || el === document.documentElement) return false;
  const tag = el.tagName;
  if (
    tag === 'BUTTON' ||
    tag === 'A' ||
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    tag === 'SUMMARY' ||
    tag === 'OPTION'
  ) {
    return true;
  }
  if ((el as HTMLElement).isContentEditable) return true;
  const role = el.getAttribute('role');
  return (
    role === 'button' ||
    role === 'link' ||
    role === 'menuitem' ||
    role === 'menuitemcheckbox' ||
    role === 'menuitemradio' ||
    role === 'tab' ||
    role === 'checkbox' ||
    role === 'radio' ||
    role === 'switch' ||
    role === 'combobox' ||
    role === 'listbox' ||
    role === 'option' ||
    role === 'slider' ||
    role === 'separator'
  );
}

function findOpenNativePopover(): (HTMLElement & { hidePopover?: () => void }) | null {
  if (typeof document === 'undefined') return null;
  try {
    const open = document.querySelectorAll<HTMLElement & { hidePopover?: () => void }>(
      '[popover]:popover-open',
    );
    return open.length > 0 ? open[open.length - 1] : null;
  } catch {
    return null;
  }
}

function hasFallbackPopoverOpen(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('[data-shell-more-btn="true"][aria-expanded="true"]')) {
    return true;
  }
  const cardPop = document.querySelector<HTMLElement>('[data-card-popover="true"]');
  if (cardPop && cardPop.style.display === 'block') {
    return true;
  }
  return false;
}

function findOpenDialogElement(): HTMLDialogElement | null {
  if (typeof document === 'undefined') return null;
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
  return dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
}

function findGlossaryEntry(
  glossaryMap: Record<string, GlossaryEntry>,
  query: string,
): GlossaryEntry | undefined {
  const trimmed = query.trim();
  if (!trimmed) return undefined;
  if (glossaryMap[trimmed]) return glossaryMap[trimmed];
  const lower = trimmed.toLowerCase();
  return Object.values(glossaryMap).find(
    (entry) =>
      entry.term.toLowerCase() === lower || entry.expansion.trim().toLowerCase() === lower,
  );
}

function rectContainsOrOverlaps(a: NormalizedRect, b: NormalizedRect): boolean {
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  if (cx >= a.x - 0.01 && cx <= a.x + a.width + 0.01 && cy >= a.y - 0.01 && cy <= a.y + a.height + 0.01) {
    return true;
  }
  const ix = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ix > 0 && iy > 0;
}

function findBlockForContext(
  blocks: TranslatedBlock[] | undefined,
  opts: { rect?: NormalizedRect; needles?: Array<string | undefined> },
): TranslatedBlock | undefined {
  if (!blocks?.length) return undefined;
  if (opts.rect) {
    const byRect = blocks.find((block) => rectContainsOrOverlaps(block.rect, opts.rect!));
    if (byRect) return byRect;
  }
  const needles = (opts.needles ?? [])
    .map((n) => n?.trim().toLowerCase())
    .filter((n): n is string => Boolean(n));
  if (!needles.length) return undefined;
  return blocks.find((block) => {
    const zhHay = (block.translated ?? '').toLowerCase();
    const enHay = block.text.toLowerCase();
    if (needles.some((needle) => zhHay.includes(needle) || enHay.includes(needle))) {
      return true;
    }
    return Boolean(
      block.segments?.some((seg) => {
        if (seg.kind === 'ruby') {
          return needles.some(
            (n) =>
              seg.termId?.toLowerCase() === n ||
              seg.text.toLowerCase() === n ||
              seg.ruby.toLowerCase() === n,
          );
        }
        if (seg.kind === 'glossary') {
          return needles.some(
            (n) =>
              seg.termId?.toLowerCase() === n ||
              seg.term.toLowerCase() === n ||
              seg.label.toLowerCase() === n ||
              seg.ruby?.toLowerCase() === n,
          );
        }
        if (seg.kind === 'math') {
          return needles.some((n) => seg.text.toLowerCase().includes(n));
        }
        return false;
      }),
    );
  });
}

function extractElementBaseText(el: Element): string {
  let out = '';
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? '';
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = (node as Element).tagName.toLowerCase();
      if (tag === 'rt' || tag === 'rp') continue;
      out += extractElementBaseText(node as Element);
    }
  }
  return out.trim();
}

const CLICKABLE_TERM_SELECTOR =
  '[data-term-id], [data-segment-kind="ruby"], [data-segment-kind="glossary"], .overlay-math-interactive';

function findMatchingTermElement(root: ParentNode, query: string): HTMLElement | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;

  const candidates = Array.from(root.querySelectorAll<HTMLElement>(CLICKABLE_TERM_SELECTOR));
  let bestEl: HTMLElement | null = null;
  let bestScore = 0;

  for (const el of candidates) {
    const termId = el.getAttribute('data-term-id')?.trim().toLowerCase() ?? '';
    const mathSym = el.getAttribute('data-math-symbol')?.trim().toLowerCase() ?? '';
    const title = el.getAttribute('title')?.trim().toLowerCase() ?? '';
    const ariaLabel = el.getAttribute('aria-label')?.trim().toLowerCase() ?? '';
    const baseText = extractElementBaseText(el).toLowerCase();
    const rtText = el.querySelector('rt')?.textContent?.trim().toLowerCase() ?? '';
    const fullText = el.textContent?.trim().toLowerCase() ?? '';

    let score = 0;
    if (
      termId === needle ||
      mathSym === needle ||
      baseText === needle ||
      rtText === needle ||
      fullText === needle
    ) {
      score = 100;
    } else if (
      termId.includes(needle) ||
      mathSym.includes(needle) ||
      baseText.includes(needle) ||
      rtText.includes(needle)
    ) {
      score = 60;
    } else if (title.includes(needle) || ariaLabel.includes(needle) || fullText.includes(needle)) {
      score = 30;
    }

    if (score > 0) {
      if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') score += 5;
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }
  }

  return bestEl;
}

function buildSynthesizedTermPayload(
  query: string,
  pageNumber: number,
  glossaryMap: Record<string, GlossaryEntry>,
  pageBlocks: TranslatedBlock[] | undefined,
): TermLookupPayload {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const glossaryEntry = findGlossaryEntry(glossaryMap, trimmed);
  const lexEntry = ACADEMIC_RUBY_LEXICON.find(
    (item) =>
      item.id.toLowerCase() === lower ||
      item.zh === trimmed ||
      item.en.toLowerCase() === lower ||
      item.zhAliases?.some((a) => a === trimmed) ||
      item.enAliases?.some((a) => a.toLowerCase() === lower),
  );
  const def = lookupTermDefinition({
    termId: lexEntry?.id ?? trimmed,
    zh: lexEntry?.zh ?? trimmed,
    en: lexEntry?.en ?? glossaryEntry?.expansion ?? trimmed,
    symbol: trimmed,
    glossaryEntry,
  });

  const matchingBlock = findBlockForContext(pageBlocks, {
    needles: [trimmed, def?.zh, def?.en, lexEntry?.zh, lexEntry?.en, glossaryEntry?.term],
  });

  const isSymbol = Boolean(def?.isSymbol || glossaryEntry?.kind === 'symbol');
  const sourceKind: TermLookupPayload['sourceKind'] = isSymbol
    ? 'math'
    : glossaryEntry && !lexEntry && (!def || def.id.startsWith('glossary:'))
      ? 'glossary'
      : 'lexicon';

  const resolvedTermId =
    def && !def.id.startsWith('glossary:') ? def.id : lexEntry?.id;
  const key = resolvedTermId
    ? isSymbol
      ? `sym:${resolvedTermId}`
      : `id:${resolvedTermId}`
    : glossaryEntry
      ? `gloss:${glossaryEntry.term}`
      : `query:${lower}`;

  return {
    key,
    sourceKind,
    termId: resolvedTermId,
    zh: def?.zh || lexEntry?.zh || (glossaryEntry ? glossaryEntry.term : trimmed),
    en: def?.en || lexEntry?.en || glossaryEntry?.expansion || trimmed,
    symbol: isSymbol ? (def?.en || glossaryEntry?.term || trimmed) : undefined,
    glossaryEntry,
    sourcePage: pageNumber,
    sourceRect: matchingBlock?.rect ?? glossaryEntry?.definedRect,
    sourceBlockId: matchingBlock?.id,
    sourceBlockText: matchingBlock?.text,
    translatedBlockText: matchingBlock?.translated,
  };
}

export function PaperWorkspace({
  tab,
  initialStage,
  evalTarget,
  pendingJump,
  onConsumePendingJump,
  onOpenLayoutSettings,
  onOpenLibraryHit,
  onJumpCrossPaper,
}: PaperWorkspaceProps) {
  const { t } = useI18n();
  const viewerRef = useRef<PdfViewportHandle>(null);
  const readerRef = useRef<ReflowReaderHandle>(null);
  const mainRef = useRef<HTMLElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const paperPaneRef = useRef<HTMLElement>(null);
  const termAsideRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number>();
  const scrollSyncTimerRef = useRef<number>();
  const bilingualScrollRafRef = useRef<number | null>(null);
  const lastBilingualColRef = useRef<'left' | 'right' | 'full'>('full');
  const translationBlocksRef = useRef<Record<number, TranslatedBlock[]>>({});
  const zoomAnchorRafRef = useRef<number | null>(null);
  const latestScrollTopRef = useRef(tab.scrollTop);
  const hadPdfDocRef = useRef(Boolean(tab.pdfDoc));
  const pointerOverPdfViewerRef = useRef(false);
  const pendingPdfLocateRef = useRef<{ pageNumber: number; rect?: NormalizedRect } | null>(null);
  const appliedEvalClickTermRef = useRef<string | null>(null);
  const scrolledEvalReaderRef = useRef<string | null>(null);

  const theme = usePreferencesStore((s) => s.theme);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const readingRulerEnabled = usePreferencesStore((s) => s.readingRulerEnabled);
  const autoSyncEnabled = usePreferencesStore((s) => s.autoSyncEnabled);
  const translateMode = usePreferencesStore((s) => s.translateViewMode);
  const translateProfile = usePreferencesStore((s) => s.translateProfile);
  const rubyTermMode = usePreferencesStore((s) => s.translateProfile.rubyTermMode ?? 'smart');
  const layoutParserConfig = usePreferencesStore((s) => s.layoutParserConfig);

  const storeWorkspaceStage = useLayoutStore((s) => s.workspaceStage);
  const initialStoreStageRef = useRef<WorkspaceStage>(storeWorkspaceStage);
  const stageSyncedRef = useRef<boolean>(
    initialStage === undefined || storeWorkspaceStage === initialStage,
  );
  if (
    !stageSyncedRef.current &&
    (storeWorkspaceStage === initialStage ||
      storeWorkspaceStage !== initialStoreStageRef.current)
  ) {
    stageSyncedRef.current = true;
  }
  const workspaceStage: WorkspaceStage = stageSyncedRef.current
    ? storeWorkspaceStage
    : initialStage!;
  const drawerOpen = useLayoutStore((s) => s.drawerOpen);
  const termSheetOpen = useLayoutStore((s) => s.termSheetOpen);
  const bilingualWidth = useLayoutStore((s) => s.bilingualWidth);
  const snipMode = useLayoutStore((s) => s.snipMode);

  const paletteOpen = useOverlayStore((s) => s.paletteOpen);
  const setPaletteOpen = useOverlayStore((s) => s.setPaletteOpen);
  const showToast = useOverlayStore((s) => s.showToast);
  const setTranslateSettingsOpen = useOverlayStore((s) => s.setTranslateSettingsOpen);
  const setBackupOpen = useOverlayStore((s) => s.setBackupOpen);
  const setShortcutsOpen = useOverlayStore((s) => s.setShortcutsOpen);

  const [hoverTrigger, setHoverTrigger] = useState<PeekTrigger | null>(null);
  const [highlightTarget, setHighlightTarget] = useState<{
    id: string;
    anchorEl: HTMLElement;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [complexBannerDismissed, setComplexBannerDismissed] = useState(false);
  const [visualParsingPage, setVisualParsingPage] = useState(false);
  const [paperSplitPct, setPaperSplitPct] = useState(48);
  const [pureGhostHasSafeGutter, setPureGhostHasSafeGutter] = useState(true);
  const [pureGhostDismissedPages, setPureGhostDismissedPages] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [samplePeeked, setSamplePeeked] = useState(false);
  const [sampleUsedOverlay, setSampleUsedOverlay] = useState(() => translateMode === 'overlay');
  const [liveDragAnnouncement, setLiveDragAnnouncement] = useState('');
  const liveAnnounceTimerRef = useRef<number>();

  useEffect(() => {
    if (translateMode === 'overlay') {
      setSampleUsedOverlay(true);
    }
  }, [translateMode]);

  useEffect(() => {
    if (!hoverTrigger || samplePeeked) return;
    const timer = window.setTimeout(() => setSamplePeeked(true), 180);
    return () => window.clearTimeout(timer);
  }, [hoverTrigger, samplePeeked]);

  useEffect(
    () => () => {
      window.clearTimeout(liveAnnounceTimerRef.current);
    },
    [],
  );

  // Refs kept synced for zero-stale-closure single-layer Escape & mode/stage transitions
  const hoverTriggerRef = useRef(hoverTrigger);
  hoverTriggerRef.current = hoverTrigger;
  const highlightTargetRef = useRef(highlightTarget);
  highlightTargetRef.current = highlightTarget;
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const prevWorkspaceStageRef = useRef<WorkspaceStage>(workspaceStage);
  const prevTermSheetOpenRef = useRef<boolean>(termSheetOpen);
  const prevTranslateModeRef = useRef<TranslateViewMode>(translateMode);
  const hasSettledDocStageRef = useRef(false);
  const prevNonSplitModeRef = useRef<Exclude<TranslateViewMode, 'split'>>(
    translateMode === 'split'
      ? isProfileReadyForTranslation(translateProfile)
        ? 'overlay'
        : 'off'
      : translateMode,
  );
  if (translateMode !== 'split') {
    prevNonSplitModeRef.current = translateMode;
  }

  const showcaseEligible = isShowcaseEligiblePaper(tab);

  const restoreNonSplitTranslateMode = useCallback(() => {
    const prefs = usePreferencesStore.getState();
    if (prefs.translateViewMode !== 'split') return;
    const prior = prevNonSplitModeRef.current;
    if (prior !== 'off' && !isProfileReadyForTranslation(prefs.translateProfile) && !showcaseEligible) {
      prefs.setTranslateViewMode('off');
    } else {
      prefs.setTranslateViewMode(prior);
    }
  }, [showcaseEligible]);

  // Keep collapsed paper pane and closed term sidebar non-focusable via inert
  useEffect(() => {
    const el = paperPaneRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (el) el.inert = workspaceStage === 'full';
  }, [workspaceStage]);

  useEffect(() => {
    const el = termAsideRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (el) el.inert = !termSheetOpen;
  }, [termSheetOpen]);

  // Sync latestScrollTopRef when a newly opening tab installs its PDF document & restored scrollTop
  useEffect(() => {
    if (!hadPdfDocRef.current && tab.pdfDoc) {
      hadPdfDocRef.current = true;
      latestScrollTopRef.current = tab.scrollTop;
    }
  }, [tab.pdfDoc, tab.scrollTop]);

  // Track pointer hover over [data-pdf-viewer] so Space/Shift+Space scrolls the paper pane
  // without requiring an explicit click inside it first, while never interfering with canvas Space+Drag.
  useEffect(() => {
    if (tab.isOpening || !tab.pdfDoc || translateMode === 'reader') {
      pointerOverPdfViewerRef.current = false;
      return;
    }
    const resolveViewer = () =>
      viewerRef.current?.getContainerElement?.() ??
      mainRef.current?.querySelector<HTMLElement>('[data-pdf-viewer]') ??
      null;
    const viewer = resolveViewer();
    const onEnter = () => {
      pointerOverPdfViewerRef.current = true;
    };
    const onLeave = () => {
      pointerOverPdfViewerRef.current = false;
    };
    const onPointerMove = (event: PointerEvent) => {
      const currentViewer = resolveViewer();
      if (!currentViewer) {
        pointerOverPdfViewerRef.current = false;
        return;
      }
      const target = event.target as Node | null;
      pointerOverPdfViewerRef.current = Boolean(target && currentViewer.contains(target));
    };
    viewer?.addEventListener('pointerenter', onEnter);
    viewer?.addEventListener('pointerleave', onLeave);
    viewer?.addEventListener('mouseenter', onEnter);
    viewer?.addEventListener('mouseleave', onLeave);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', onLeave);
    window.addEventListener('blur', onLeave);
    return () => {
      viewer?.removeEventListener('pointerenter', onEnter);
      viewer?.removeEventListener('pointerleave', onLeave);
      viewer?.removeEventListener('mouseenter', onEnter);
      viewer?.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('blur', onLeave);
    };
  }, [tab.isOpening, tab.pdfDoc, translateMode]);

  // Debounced SQLite reading-progress persistence (zero impact on scroll FPS)
  const schedulePersistProgress = useCallback(() => {
    if (evalTarget) return;
    window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      const current = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
      if (!current?.paperHash || !current.pdfDoc) return;
      void desktopAdapter.upsertPaper({
        paperHash: current.paperHash,
        filePath: current.filePath,
        fileName: current.fileName,
        sampleId: current.sampleId,
        numPages: current.numPages,
        lastPage: current.currentPage,
        lastScrollTop: latestScrollTopRef.current,
        scale: current.scale,
        lastOpenedAt: Date.now(),
        pinCount: current.pinnedItems.length,
      });
    }, 800);
  }, [tab.id, evalTarget]);

  // Unified scroll-anchored PDF zoom for TopBar +/-/Fit, Ctrl+Wheel, Ctrl+=/−/0, and narrow-pane auto-fit
  const applyAnchoredScale = useCallback(
    (nextScale: number, options?: { persist?: boolean }) => {
      const tabsStore = useTabsStore.getState();
      const currentTab = tabsStore.tabs.find((item) => item.id === tab.id);
      if (!currentTab) return;
      const clamped = clampScale(nextScale);
      if (Math.abs(clamped - currentTab.scale) < 0.001) return;

      const viewer = viewerRef.current;
      const scrollEl = viewer?.getContainerElement?.() ?? null;
      const prevScrollTop = scrollEl
        ? scrollEl.scrollTop
        : (viewer?.getScrollTop() ?? latestScrollTopRef.current);
      const anchorPage = currentTab.currentPage;
      const prevScale = currentTab.scale;
      const ratio = prevScale > 0 ? clamped / prevScale : 1;
      const scaledScrollTop =
        prevScrollTop <= 1 ? 0 : Math.max(0, Math.round(prevScrollTop * ratio));

      const hasNativeViewportAnchor = typeof viewer?.captureScrollAnchor === 'function';
      if (hasNativeViewportAnchor) {
        viewer.captureScrollAnchor?.();
      }

      let relInPage: number | null = null;
      if (!hasNativeViewportAnchor && scrollEl && prevScrollTop > 1) {
        const pageEl = scrollEl.querySelector<HTMLElement>(`[data-page="${anchorPage}"]`);
        if (pageEl && pageEl.offsetHeight > 0) {
          const cRect = scrollEl.getBoundingClientRect();
          const pRect = pageEl.getBoundingClientRect();
          const pageTop = pRect.top - cRect.top + scrollEl.scrollTop;
          relInPage = (scrollEl.scrollTop + 96 - pageTop) / pageEl.offsetHeight;
        }
      }

      window.clearTimeout(scrollSyncTimerRef.current);
      latestScrollTopRef.current = scaledScrollTop;
      tabsStore.setTabViewport(tab.id, {
        scale: clamped,
        scrollTop: scaledScrollTop,
      });
      if (options?.persist !== false) {
        schedulePersistProgress();
      }

      if (!hasNativeViewportAnchor) {
        if (zoomAnchorRafRef.current !== null) {
          window.cancelAnimationFrame(zoomAnchorRafRef.current);
        }
        zoomAnchorRafRef.current = window.requestAnimationFrame(() => {
          zoomAnchorRafRef.current = null;
          const el = viewerRef.current?.getContainerElement?.() ?? null;
          if (el) {
            if (prevScrollTop <= 1) {
              el.scrollTop = 0;
              latestScrollTopRef.current = 0;
              return;
            }
            const maxScroll =
              el.scrollHeight > el.clientHeight
                ? el.scrollHeight - el.clientHeight
                : Number.POSITIVE_INFINITY;
            let nextTop = scaledScrollTop;
            const pageEl = el.querySelector<HTMLElement>(`[data-page="${anchorPage}"]`);
            if (pageEl && pageEl.offsetHeight > 0 && relInPage !== null) {
              const cRect = el.getBoundingClientRect();
              const pRect = pageEl.getBoundingClientRect();
              const pageTop = pRect.top - cRect.top + el.scrollTop;
              nextTop = Math.round(pageTop + relInPage * pageEl.offsetHeight - 96);
            }
            const clampedTop = Math.max(0, Math.min(maxScroll, nextTop));
            el.scrollTop = clampedTop;
            latestScrollTopRef.current = clampedTop;
            useTabsStore.getState().setTabViewport(tab.id, {
              currentPage: anchorPage,
              scrollTop: clampedTop,
            });
          } else if (prevScrollTop > 1) {
            latestScrollTopRef.current = scaledScrollTop;
            viewerRef.current?.scrollToPosition(anchorPage, scaledScrollTop);
          }
        });
      }
    },
    [tab.id, schedulePersistProgress],
  );

  // Zero-state rAF-throttled block-anchored scroll sync event for BilingualSidePane (AGENTS.md Rule #1)
  const scheduleBilingualScrollSync = useCallback(() => {
    if (bilingualScrollRafRef.current !== null) return;
    bilingualScrollRafRef.current = window.requestAnimationFrame(() => {
      bilingualScrollRafRef.current = null;
      const currentTab = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
      if (!currentTab) return;
      const scrollEl =
        viewerRef.current?.getContainerElement?.() ??
        mainRef.current?.querySelector<HTMLElement>('[data-pdf-viewer]') ??
        null;
      if (!scrollEl) return;
      const page = currentTab.currentPage;
      const pageEl = scrollEl.querySelector<HTMLElement>(`[data-page="${page}"]`);
      if (!pageEl) return;
      const cRect = scrollEl.getBoundingClientRect();
      const pRect = pageEl.getBoundingClientRect();
      const pageHeight = pRect.height || pageEl.offsetHeight;
      if (pageHeight <= 0) return;
      const denom = Math.max(1, pageHeight - 56);
      const rawOffset = cRect.top + 16 - pRect.top;
      let ratio = Math.max(0, Math.min(1, rawOffset / denom));
      if (
        page === currentTab.numPages &&
        scrollEl.scrollHeight > scrollEl.clientHeight &&
        scrollEl.scrollTop >= scrollEl.scrollHeight - scrollEl.clientHeight - 2 &&
        rawOffset > 0
      ) {
        ratio = 1;
      }

      // Resolve exact block & intra-block fractional offset at the 96px PDF reading line
      const readingRelY = Math.max(0, Math.min(1, (cRect.top + 96 - pRect.top) / pageHeight));
      const pageBlocks = translationBlocksRef.current[page] ?? [];
      let blockId: string | undefined;
      let blockOffset = 0;

      if (pageBlocks.length > 0) {
        const blockCol = (b: TranslatedBlock): 'left' | 'right' | 'full' => {
          if (b.rect.width >= 0.56) return 'full';
          return b.rect.x + b.rect.width / 2 < 0.5 ? 'left' : 'right';
        };
        const spanning = pageBlocks.filter(
          (b) => readingRelY >= b.rect.y - 0.012 && readingRelY <= b.rect.y + b.rect.height + 0.012,
        );
        let chosen: TranslatedBlock | undefined;
        if (spanning.length === 1) {
          chosen = spanning[0];
        } else if (spanning.length > 1) {
          chosen =
            spanning.find((b) => blockCol(b) === lastBilingualColRef.current) ?? spanning[0];
        } else {
          // Inside figure/margin gap: choose closest block in reading order
          let bestDist = Infinity;
          for (const b of pageBlocks) {
            const top = b.rect.y;
            const bot = b.rect.y + b.rect.height;
            const dist = readingRelY < top ? top - readingRelY : Math.max(0, readingRelY - bot);
            if (dist < bestDist) {
              bestDist = dist;
              chosen = b;
            }
          }
        }
        if (chosen) {
          blockId = chosen.id;
          lastBilingualColRef.current = blockCol(chosen);
          const h = Math.max(chosen.rect.height, 0.01);
          blockOffset = Math.max(0, Math.min(1, (readingRelY - chosen.rect.y) / h));
        }
      }

      window.dispatchEvent(
        new CustomEvent('refpin:pdf-page-scroll', {
          detail: { tabId: tab.id, page, ratio, blockId, blockOffset },
        }),
      );
    });
  }, [tab.id]);

  // Auto-fit PDF width ONLY on explicit same-tab narrowing transitions (pure -> split, opening Terms
  // in split/bilingual, or entering Bilingual split mode), preserving the vertical scroll anchor and
  // never clobbering zoom on tab mount or tab switches.
  useEffect(() => {
    if (tab.isOpening || !tab.pdfDoc) {
      hasSettledDocStageRef.current = false;
      prevWorkspaceStageRef.current = workspaceStage;
      prevTermSheetOpenRef.current = termSheetOpen;
      prevTranslateModeRef.current = translateMode;
      return;
    }
    if (!hasSettledDocStageRef.current) {
      hasSettledDocStageRef.current = true;
      prevWorkspaceStageRef.current = workspaceStage;
      prevTermSheetOpenRef.current = termSheetOpen;
      prevTranslateModeRef.current = translateMode;
      return;
    }
    const prevStage = prevWorkspaceStageRef.current;
    const prevTermOpen = prevTermSheetOpenRef.current;
    const prevTransMode = prevTranslateModeRef.current;
    prevWorkspaceStageRef.current = workspaceStage;
    prevTermSheetOpenRef.current = termSheetOpen;
    prevTranslateModeRef.current = translateMode;

    const enteredSplitStage = prevStage === 'pure' && workspaceStage === 'split';
    const openedTermsInNarrow =
      !prevTermOpen && termSheetOpen && (workspaceStage === 'split' || translateMode === 'split');
    const enteredBilingualSplit = prevTransMode !== 'split' && translateMode === 'split';

    if (!enteredSplitStage && !openedTermsInNarrow && !enteredBilingualSplit) return;
    if (translateMode === 'reader' || workspaceStage === 'full') return;

    let cancelled = false;
    let rafId = 0;
    let timerId = 0;

    const applyFitIfOverflowing = () => {
      if (cancelled) return;
      const curStage = useLayoutStore.getState().workspaceStage;
      const curTransMode = usePreferencesStore.getState().translateViewMode;
      if (curStage === 'full' || curTransMode === 'reader') return;
      if (curStage !== 'split' && curTransMode !== 'split') return;
      const currentTab = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
      if (!currentTab) return;
      const fit = viewerRef.current?.getFitWidthScale();
      if (typeof fit !== 'number' || !Number.isFinite(fit)) return;
      if (fit < currentTab.scale - 0.01) {
        applyAnchoredScale(fit, { persist: false });
      }
    };

    const paperEl = paperPaneRef.current;
    const termEl = termAsideRef.current;
    const onTransitionEnd = (event: TransitionEvent) => {
      if (
        (event.target === paperEl || event.target === termEl) &&
        event.propertyName === 'width'
      ) {
        applyFitIfOverflowing();
      }
    };
    paperEl?.addEventListener('transitionend', onTransitionEnd);
    termEl?.addEventListener('transitionend', onTransitionEnd);

    rafId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      if (enteredBilingualSplit) {
        applyFitIfOverflowing();
        return;
      }
      const wsW = workspaceRef.current?.clientWidth ?? 0;
      const paneW = paperEl?.getBoundingClientRect().width ?? 0;
      if (
        wsW === 0 ||
        (enteredSplitStage && paneW > 0 && paneW < wsW * 0.85) ||
        openedTermsInNarrow
      ) {
        applyFitIfOverflowing();
      }
    });
    timerId = window.setTimeout(applyFitIfOverflowing, 300);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      paperEl?.removeEventListener('transitionend', onTransitionEnd);
      termEl?.removeEventListener('transitionend', onTransitionEnd);
    };
  }, [
    workspaceStage,
    termSheetOpen,
    translateMode,
    tab.id,
    tab.isOpening,
    tab.pdfDoc,
    applyAnchoredScale,
  ]);

  const isNarrowPaperPane = useCallback(() => {
    const width =
      paperPaneRef.current?.getBoundingClientRect().width ||
      mainRef.current?.clientWidth ||
      0;
    return width > 0 && width < 600;
  }, []);

  const openSearchWithExclusion = useCallback(() => {
    if (isNarrowPaperPane() && useLayoutStore.getState().drawerOpen) {
      useLayoutStore.getState().setDrawerOpen(false);
    }
    setSearchOpen(true);
  }, [isNarrowPaperPane]);

  const toggleSearchWithExclusion = useCallback(() => {
    const next = !searchOpenRef.current;
    if (next && isNarrowPaperPane() && useLayoutStore.getState().drawerOpen) {
      useLayoutStore.getState().setDrawerOpen(false);
    }
    setSearchOpen(next);
  }, [isNarrowPaperPane]);

  // On narrow Split/paper panes (< 600px), close floating Ctrl+F search when opening floating PaperIndexDrawer
  useEffect(() => {
    if (drawerOpen && searchOpenRef.current && isNarrowPaperPane()) {
      setSearchOpen(false);
    }
  }, [drawerOpen, isNarrowPaperPane]);

  // Only show Pure-Read right-margin ghost when available right gutter >= 230px
  useEffect(() => {
    if (workspaceStage !== 'pure' || translateMode === 'split') {
      setPureGhostHasSafeGutter(false);
      return;
    }

    const measureGutter = () => {
      const mainEl = mainRef.current;
      const containerW = mainEl?.clientWidth ?? 0;
      if (containerW <= 0) {
        // Non-layout environment (e.g. jsdom unit tests): preserve default visibility
        setPureGhostHasSafeGutter(true);
        return;
      }
      if (translateMode === 'reader') {
        const readerW = Math.min(containerW, 768);
        setPureGhostHasSafeGutter((containerW - readerW) / 2 >= PURE_GHOST_MIN_RIGHT_GUTTER_PX);
        return;
      }
      const pageEl =
        mainEl?.querySelector<HTMLElement>(`[data-page="${tab.currentPage}"]`) ??
        mainEl?.querySelector<HTMLElement>('[data-page]');
      const pageW = pageEl?.offsetWidth || Math.round(612 * tab.scale);
      const rightGutter = (containerW - pageW) / 2;
      setPureGhostHasSafeGutter(rightGutter >= PURE_GHOST_MIN_RIGHT_GUTTER_PX);
    };

    measureGutter();
    const rafId = window.requestAnimationFrame(measureGutter);
    const mainEl = mainRef.current;
    let observer: ResizeObserver | null = null;
    if (mainEl && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measureGutter);
      observer.observe(mainEl);
    }
    window.addEventListener('resize', measureGutter);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('resize', measureGutter);
    };
  }, [workspaceStage, translateMode, tab.scale, tab.currentPage, tab.pdfDoc, tab.isParsing]);

  const handleChangeWorkspaceStage = useCallback(
    (nextStage: WorkspaceStage) => {
      if (nextStage === 'split' || nextStage === 'full') {
        restoreNonSplitTranslateMode();
      }
      const layout = useLayoutStore.getState();
      if (nextStage === 'full' && layout.snipMode) {
        layout.setSnipMode(false);
      }
      if (nextStage !== 'full' && layout.canvasScope === 'cross') {
        layout.setCanvasScope('paper');
        layout.setReturnToCompare(false);
      }
      layout.setWorkspaceStage(nextStage);
      useTabsStore
        .getState()
        .setTabCanvasStage(tab.id, nextStage, nextStage !== 'pure' ? true : undefined);
    },
    [tab.id, restoreNonSplitTranslateMode],
  );

  const handleChangeTranslateMode = useCallback(
    (nextMode: TranslateViewMode) => {
      const prefs = usePreferencesStore.getState();
      if (nextMode === 'split') {
        if (prefs.translateViewMode !== 'split') {
          prevNonSplitModeRef.current = prefs.translateViewMode;
        }
      } else {
        prevNonSplitModeRef.current = nextMode;
      }
      prefs.setTranslateViewMode(nextMode);
      if (nextMode === 'reader') {
        const layout = useLayoutStore.getState();
        if (layout.snipMode) layout.setSnipMode(false);
      }
      if (nextMode === 'overlay') {
        setSampleUsedOverlay(true);
        try {
          if (!window.localStorage?.getItem(ALT_PEEK_HINT_STORAGE_KEY)) {
            window.localStorage?.setItem(ALT_PEEK_HINT_STORAGE_KEY, '1');
            showToast({ key: 'hint.altPeekOnce' });
          }
        } catch {
          // Ignore storage errors
        }
      }
      if (nextMode === 'split') {
        const layout = useLayoutStore.getState();
        if (layout.workspaceStage === 'split' || layout.workspaceStage === 'full') {
          layout.setWorkspaceStage('pure');
          useTabsStore.getState().setTabCanvasStage(tab.id, 'pure');
          showToast({ key: 'stage.bilingualPausedCanvas' });
        }
      }
    },
    [tab.id, showToast],
  );

  const revealCanvasIfPure = useCallback(() => {
    const layout = useLayoutStore.getState();
    if (layout.workspaceStage === 'pure') {
      restoreNonSplitTranslateMode();
      setHoverTrigger(null);
      layout.setCanvasScope('paper');
      layout.setWorkspaceStage('split');
      useTabsStore.getState().setTabCanvasStage(tab.id, 'split', true);
    } else if (layout.dockCollapsed) {
      layout.setDockCollapsed(false);
    }
  }, [tab.id, restoreNonSplitTranslateMode]);

  const paperTitle = useMemo(() => tab.fileName.replace(/\.pdf$/i, ''), [tab.fileName]);

  const activeHighlight = useMemo(() => {
    if (!highlightTarget) return null;
    const found = tab.highlights.find((h) => h.id === highlightTarget.id);
    return found ? { highlight: found, anchorEl: highlightTarget.anchorEl } : null;
  }, [highlightTarget, tab.highlights]);

  const handleMissingConfig = useCallback(() => {
    if (usePreferencesStore.getState().translateViewMode === 'split') return;
    setTranslateSettingsOpen(true);
  }, [setTranslateSettingsOpen]);

  const translationParams = {
    tabId: tab.id,
    pdfDoc: tab.pdfDoc,
    paperHash: tab.paperHash,
    paperTitle,
    numPages: tab.numPages,
    currentPage: tab.currentPage,
    mode: translateMode,
    profile: translateProfile,
    glossaryMap: tab.glossaryMap,
    paperTerms: tab.paperTerms,
    assetsMap: tab.assetsMap,
    refRange: tab.refRange ?? undefined,
    docIsTwoCol: tab.docIsTwoCol,
    zonesByPage: tab.zonesByPage,
    citationsByPage: tab.citationsByPage,
    glossaryMentionsByPage: tab.glossaryMentionsByPage,
    allowOfflineFallback: showcaseEligible,
    onMissingConfig: handleMissingConfig,
  };
  const translation = useDesktopTranslation(translationParams);
  translationBlocksRef.current = translation.blocksByPage;

  const cachedLines = tab.pdfDoc ? getCachedPageLines(tab.pdfDoc) : undefined;
  const searchMatches = useMemo(
    () => searchPageLines(cachedLines, searchOpen ? searchQuery : ''),
    [cachedLines, searchOpen, searchQuery],
  );

  const handleTermClick = useCallback(
    (payload: TermLookupPayload, _anchor?: HTMLElement) => {
      useTabsStore.getState().inspectTerm(tab.id, payload);
      useLayoutStore.getState().openTermSidebar();
      setHoverTrigger(null);
    },
    [tab.id],
  );

  const inspectTermByQuery = useCallback(
    (termOrPayload: string | TermLookupPayload, preferredPage?: number): boolean => {
      if (typeof termOrPayload !== 'string') {
        handleTermClick(termOrPayload);
        return true;
      }
      const trimmed = termOrPayload.trim();
      if (!trimmed) return false;

      const currentTab = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
      const targetPage = preferredPage ?? currentTab?.currentPage ?? 1;
      const modeNow = usePreferencesStore.getState().translateViewMode;
      const pageSelector =
        modeNow === 'reader'
          ? `[data-reader-page="${targetPage}"]`
          : `[data-page="${targetPage}"]`;
      const pageScope =
        mainRef.current?.querySelector(pageSelector) ??
        document.querySelector(pageSelector) ??
        mainRef.current ??
        document;

      const matchedEl =
        findMatchingTermElement(pageScope, trimmed) ??
        (pageScope !== document ? findMatchingTermElement(document, trimmed) : null);

      if (matchedEl) {
        const beforeLookup = currentTab?.activeTermLookup ?? null;
        matchedEl.click();
        const afterTab = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
        if (afterTab?.activeTermLookup && afterTab.activeTermLookup !== beforeLookup) {
          return true;
        }
      }

      const pageBlocks = useTranslationStore.getState().getTabState(tab.id).blocksByPage[targetPage];
      const synthesized = buildSynthesizedTermPayload(
        trimmed,
        targetPage,
        currentTab?.glossaryMap ?? {},
        pageBlocks,
      );
      handleTermClick(synthesized);
      return true;
    },
    [tab.id, handleTermClick],
  );

  // Exit transient snip mode when switching away from this workspace or entering full/reader views
  useEffect(() => {
    return () => {
      useLayoutStore.getState().setSnipMode(false);
    };
  }, []);

  useEffect(() => {
    if ((workspaceStage === 'full' || translateMode === 'reader') && snipMode) {
      useLayoutStore.getState().setSnipMode(false);
    }
  }, [workspaceStage, translateMode, snipMode]);

  // DEV-only interactive CDP eval API (`window.__REFPIN_EVAL_API__`)
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.__REFPIN_EVAL_API__ = {
      inspectTerm: (termOrPayload) => inspectTermByQuery(termOrPayload),
      setMode: (mode: TranslateViewMode) => {
        handleChangeTranslateMode(mode);
      },
      setReaderSourceMode: (mode: ReaderSourceMode) => {
        useLayoutStore.getState().setReaderSourceMode(mode);
      },
    };
    return () => {
      delete window.__REFPIN_EVAL_API__;
    };
  }, [inspectTermByQuery, handleChangeTranslateMode]);

  // Complete deferred PDF locate/flash after switching out of Reader mode into PdfViewport
  useEffect(() => {
    if (translateMode === 'reader') return;
    const pending = pendingPdfLocateRef.current;
    if (!pending) return;

    let cancelled = false;
    let timer = 0;
    const deadline = Date.now() + 2000;

    const attempt = () => {
      if (cancelled) return;
      const result = viewerRef.current?.scrollToPosition(
        pending.pageNumber,
        pending.rect,
        true,
        pending.rect,
      );
      if (result) {
        const nextTop = Math.max(0, Math.round(result.scrollTop));
        latestScrollTopRef.current = nextTop;
        window.clearTimeout(scrollSyncTimerRef.current);
        useTabsStore.getState().setTabViewport(tab.id, {
          currentPage: pending.pageNumber,
          scrollTop: nextTop,
        });
        pendingPdfLocateRef.current = null;
        return;
      }
      if (Date.now() >= deadline) {
        pendingPdfLocateRef.current = null;
        return;
      }
      timer = window.setTimeout(attempt, 40);
    };

    const raf = window.requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [translateMode, tab.id]);

  // Complete cross-paper or library jump & flash once the target tab's document handle is ready
  useEffect(() => {
    if (!pendingJump || pendingJump.tabId !== tab.id || tab.isOpening || !tab.pdfDoc) return;
    const asset = pendingJump.assetId ? tab.assetsMap[pendingJump.assetId] : undefined;
    if (pendingJump.assetId && !asset && tab.isParsing) return;
    const targetRect = asset?.cropRect ?? pendingJump.rect;

    let cancelled = false;
    let timer = 0;
    const deadline = Date.now() + 2500;

    const attempt = () => {
      if (cancelled) return;
      if (usePreferencesStore.getState().translateViewMode === 'reader') {
        if (readerRef.current) {
          readerRef.current.scrollToPage(pendingJump.pageNumber, targetRect);
          latestScrollTopRef.current = 0;
          window.clearTimeout(scrollSyncTimerRef.current);
          useTabsStore.getState().setTabViewport(tab.id, {
            currentPage: pendingJump.pageNumber,
            scrollTop: 0,
          });
          onConsumePendingJump?.();
          return;
        }
      } else {
        const result = viewerRef.current?.scrollToPosition(
          pendingJump.pageNumber,
          targetRect,
          true,
          targetRect,
        );
        if (result) {
          const nextTop = Math.max(0, Math.round(result.scrollTop));
          latestScrollTopRef.current = nextTop;
          window.clearTimeout(scrollSyncTimerRef.current);
          useTabsStore.getState().setTabViewport(tab.id, {
            currentPage: pendingJump.pageNumber,
            scrollTop: nextTop,
          });
          onConsumePendingJump?.();
          return;
        }
      }
      if (Date.now() >= deadline) {
        onConsumePendingJump?.();
        return;
      }
      timer = window.setTimeout(attempt, 40);
    };

    const raf = window.requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [pendingJump, tab.id, tab.isOpening, tab.isParsing, tab.assetsMap, tab.pdfDoc, translateMode, onConsumePendingJump]);

  // DEV-only headless CDP eval readiness marker (`window.__REFPIN_EVAL_READY__`)
  useEffect(() => {
    if (!import.meta.env.DEV || !evalTarget || evalTarget.tabId !== tab.id) return;

    if (tab.error) {
      const freshTab = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
      window.__REFPIN_EVAL_READY__ = {
        ready: true,
        ok: false,
        tabId: tab.id,
        paperHash: tab.paperHash,
        fileName: tab.fileName,
        page: evalTarget.page,
        numPages: tab.numPages,
        mode: translateMode,
        theme,
        keepFigureColor,
        evalStress: evalTarget.evalStress,
        translatedBlocks: 0,
        donePages: translation.donePages,
        termInspected: freshTab?.activeTermLookup?.key ?? null,
        rightSidebarTab: useLayoutStore.getState().rightSidebarTab,
        error: tab.error,
      };
      return;
    }

    if (tab.isOpening || tab.isParsing || !tab.pdfDoc) return;

    const targetPage = Math.min(tab.numPages || 1, Math.max(1, evalTarget.page));
    const pageBlocks = translation.blocksByPage[targetPage];
    const hasPageBlocks = Array.isArray(pageBlocks);
    const allBlocksSettled =
      hasPageBlocks &&
      pageBlocks.length > 0 &&
      pageBlocks.every((b) => Boolean(b.translated || b.error));
    const translationReady =
      translateMode === 'off' ||
      allBlocksSettled ||
      (!translation.running && (translation.donePages >= 1 || Boolean(translation.error)));

    if (!translationReady) return;

    const isReaderMode = translateMode === 'reader';
    const hasTranslatedOnTarget = Boolean(pageBlocks?.some((b) => Boolean(b.translated)));

    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    let pollTimer = 0;
    const deadline = Date.now() + 2500;

    const publish = () => {
      if (cancelled) return;
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (cancelled) return;
          const freshTab = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
          window.__REFPIN_EVAL_READY__ = {
            ready: true,
            ok: !translation.error,
            tabId: tab.id,
            paperHash: tab.paperHash,
            fileName: tab.fileName,
            page: targetPage,
            numPages: tab.numPages,
            mode: translateMode,
            theme,
            keepFigureColor,
            evalStress: evalTarget.evalStress,
            translatedBlocks: pageBlocks?.filter((b) => Boolean(b.translated)).length ?? 0,
            donePages: translation.donePages,
            termInspected: freshTab?.activeTermLookup?.key ?? null,
            rightSidebarTab: useLayoutStore.getState().rightSidebarTab,
            error: translation.error,
          };
        });
      });
    };

    const finalize = () => {
      if (cancelled) return;
      if (evalTarget.clickTerm) {
        const clickKey = `${tab.id}:${targetPage}:${translateMode}:${evalTarget.clickTerm}`;
        if (appliedEvalClickTermRef.current !== clickKey) {
          appliedEvalClickTermRef.current = clickKey;
          inspectTermByQuery(evalTarget.clickTerm, targetPage);
        }
      }
      publish();
    };

    const waitForReadySurface = () => {
      if (cancelled) return;
      if (isReaderMode) {
        const readerPageEl =
          mainRef.current?.querySelector(`[data-reader-page="${targetPage}"]`) ??
          document.querySelector(`[data-reader-page="${targetPage}"]`);
        if (readerPageEl) {
          const scrollKey = `${tab.id}:${targetPage}:reader`;
          if (targetPage > 1 && scrolledEvalReaderRef.current !== scrollKey) {
            scrolledEvalReaderRef.current = scrollKey;
            readerRef.current?.scrollToPage(targetPage);
          }
          finalize();
          return;
        }
        if (Date.now() >= deadline) {
          finalize();
          return;
        }
        pollTimer = window.setTimeout(waitForReadySurface, 50);
        return;
      }

      const pageEl = mainRef.current?.querySelector(`[data-page="${targetPage}"]`);
      const canvas = pageEl?.querySelector<HTMLCanvasElement>('canvas');
      const canvasReady = Boolean(canvas && canvas.width > 0 && canvas.height > 0);
      const overlayBlocksReady =
        translateMode !== 'overlay' ||
        !evalTarget.clickTerm ||
        !hasTranslatedOnTarget ||
        Boolean(pageEl?.querySelector('[data-overlay-block-id]'));

      if ((canvasReady && overlayBlocksReady) || Date.now() >= deadline) {
        finalize();
        return;
      }
      pollTimer = window.setTimeout(waitForReadySurface, 50);
    };

    waitForReadySurface();

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.clearTimeout(pollTimer);
    };
  }, [
    evalTarget,
    tab.id,
    tab.error,
    tab.isOpening,
    tab.isParsing,
    tab.pdfDoc,
    tab.paperHash,
    tab.fileName,
    tab.numPages,
    tab.zonesByPage,
    translateMode,
    theme,
    keepFigureColor,
    translation.blocksByPage,
    translation.running,
    translation.donePages,
    translation.error,
    inspectTermByQuery,
  ]);

  // Flush latest scrollTop to tabsStore on unmount so tab switches always restore exact page & scroll position
  useEffect(
    () => () => {
      window.clearTimeout(saveTimerRef.current);
      window.clearTimeout(scrollSyncTimerRef.current);
      if (bilingualScrollRafRef.current !== null) {
        window.cancelAnimationFrame(bilingualScrollRafRef.current);
      }
      if (zoomAnchorRafRef.current !== null) {
        window.cancelAnimationFrame(zoomAnchorRafRef.current);
      }
      const tabsStore = useTabsStore.getState();
      const current = tabsStore.tabs.find((item) => item.id === tab.id);
      if (!current?.pdfDoc) return;
      const finalTop = Math.max(0, Math.round(latestScrollTopRef.current));
      if (current.scrollTop !== finalTop) {
        tabsStore.setTabViewport(tab.id, { scrollTop: finalTop });
      }
    },
    [tab.id],
  );

  const navigateHistoryPos = useCallback(
    (direction: 'back' | 'forward') => {
      const pos = useTabsStore.getState().navigateHistory(tab.id, direction);
      if (!pos) return;
      if (usePreferencesStore.getState().translateViewMode === 'reader') {
        readerRef.current?.scrollToPage(pos.pageNumber, pos.highlightRect);
        latestScrollTopRef.current = 0;
        window.clearTimeout(scrollSyncTimerRef.current);
        useTabsStore.getState().setTabViewport(tab.id, {
          currentPage: pos.pageNumber,
          scrollTop: 0,
        });
      } else {
        const target = viewerRef.current?.scrollToPosition(
          pos.pageNumber,
          pos.scrollTop,
          true,
          pos.highlightRect,
        );
        if (target) {
          const nextTop = Math.max(0, Math.round(target.scrollTop));
          latestScrollTopRef.current = nextTop;
          window.clearTimeout(scrollSyncTimerRef.current);
          useTabsStore.getState().setTabViewport(tab.id, {
            currentPage: pos.pageNumber,
            scrollTop: nextTop,
          });
        }
      }
      schedulePersistProgress();
    },
    [tab.id, schedulePersistProgress],
  );

  // Reader-scoped shortcuts & strict single-layer Esc stack:
  // Ctrl+K palette, Ctrl+F search, [ / ] stage stepping (pure <-> split <-> full),
  // T translate mode, Shift+R reader mode, I term inspector, R ruler, S snip, G keepFigureColor,
  // Alt+Left/Right history, Esc pops strictly one layer per press.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Strictly layer 1 of Esc stack: dismiss any open popover (`⋯` overflow menu / card popover)
      // even if focus moved to PageInput whose local Escape handler already called preventDefault().
      if (e.key === 'Escape') {
        const openPopover = findOpenNativePopover();
        if (openPopover) {
          e.preventDefault();
          try {
            openPopover.hidePopover?.();
          } catch {
            // Ignore popover dismiss errors
          }
          return;
        }
        if (hasFallbackPopoverOpen()) {
          e.preventDefault();
          return;
        }
      }

      if (e.defaultPrevented) return;

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (!e.shiftKey && lower === 'k') {
          e.preventDefault();
          const overlay = useOverlayStore.getState();
          overlay.setPaletteOpen(!overlay.paletteOpen);
          return;
        }
        if (!e.shiftKey && lower === 'f') {
          e.preventDefault();
          if (useLayoutStore.getState().workspaceStage === 'full') {
            useOverlayStore.getState().setPaletteOpen(true);
          } else {
            toggleSearchWithExclusion();
          }
          return;
        }
        const isZoomIn = e.key === '=' || e.key === '+';
        const isZoomOut = e.key === '-' || e.key === '_';
        const isZoomReset = !e.shiftKey && e.key === '0';
        if (isZoomIn || isZoomOut || isZoomReset) {
          const overlay = useOverlayStore.getState();
          const hasOpenModal =
            overlay.translateSettingsOpen ||
            overlay.paletteOpen ||
            overlay.shortcutsOpen ||
            overlay.backupOpen ||
            Boolean(overlay.lightboxItem) ||
            Boolean(overlay.explainRequest) ||
            Boolean(findOpenDialogElement());
          if (
            !hasOpenModal &&
            useLayoutStore.getState().workspaceStage !== 'full' &&
            usePreferencesStore.getState().translateViewMode !== 'reader'
          ) {
            e.preventDefault();
            if (isZoomReset) {
              const fit = viewerRef.current?.getFitWidthScale();
              if (typeof fit === 'number' && Number.isFinite(fit)) {
                applyAnchoredScale(fit);
              }
            } else {
              const curTab = useTabsStore.getState().tabs.find((item) => item.id === tab.id);
              if (curTab) {
                applyAnchoredScale(curTab.scale + (isZoomIn ? 0.15 : -0.15));
              }
            }
            return;
          }
        }
      }

      if (e.key === 'Escape') {
        // Strictly ONE layer per Esc press (layer 1 popover handled above):
        // 2. Top-layer <dialog open>
        const overlay = useOverlayStore.getState();
        const openDialog = findOpenDialogElement();
        if (openDialog) {
          e.preventDefault();
          if (overlay.lightboxItem) overlay.setLightboxItem(null);
          else if (overlay.explainRequest) overlay.setExplainRequest(null);
          else if (overlay.paletteOpen) overlay.setPaletteOpen(false);
          else if (overlay.shortcutsOpen) overlay.setShortcutsOpen(false);
          else if (overlay.backupOpen) overlay.setBackupOpen(false);
          else if (overlay.translateSettingsOpen) overlay.setTranslateSettingsOpen(false);
          else if (typeof openDialog.close === 'function') openDialog.close();
          return;
        }

        // 3. CitationPeekCard / HighlightPopover / ExplainPopover
        if (hoverTriggerRef.current) {
          e.preventDefault();
          setHoverTrigger(null);
          return;
        }
        if (highlightTargetRef.current) {
          e.preventDefault();
          setHighlightTarget(null);
          return;
        }
        if (overlay.explainRequest) {
          e.preventDefault();
          overlay.setExplainRequest(null);
          return;
        }

        // Yield if InfinitePinCanvas is mid-edge-link drag
        if (
          typeof document !== 'undefined' &&
          document.querySelector('[data-canvas-viewport="true"][data-linking="true"]')
        ) {
          return;
        }

        // 4. snipMode -> 5. readingRuler -> 6. searchOpen -> 7. drawerOpen -> 8. termSheetOpen
        const layout = useLayoutStore.getState();
        const prefs = usePreferencesStore.getState();
        if (
          layout.snipMode &&
          layout.workspaceStage !== 'full' &&
          prefs.translateViewMode !== 'reader'
        ) {
          e.preventDefault();
          layout.setSnipMode(false);
          return;
        }
        if (
          prefs.readingRulerEnabled &&
          prefs.translateViewMode !== 'reader' &&
          layout.workspaceStage !== 'full'
        ) {
          e.preventDefault();
          prefs.setReadingRulerEnabled(false);
          return;
        }
        if (searchOpenRef.current) {
          e.preventDefault();
          setSearchOpen(false);
          return;
        }
        if (layout.drawerOpen) {
          e.preventDefault();
          layout.setDrawerOpen(false);
          return;
        }
        if (layout.termSheetOpen) {
          e.preventDefault();
          layout.setTermSheetOpen(false);
          return;
        }
        return;
      }

      if (isEditableElement(e.target)) return;

      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        navigateHistoryPos(e.key === 'ArrowLeft' ? 'back' : 'forward');
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const overlay = useOverlayStore.getState();
      if (
        overlay.translateSettingsOpen ||
        overlay.paletteOpen ||
        overlay.shortcutsOpen ||
        overlay.backupOpen ||
        Boolean(overlay.lightboxItem) ||
        Boolean(overlay.explainRequest)
      ) {
        return;
      }

      // Space / Shift+Space scrolls [data-pdf-viewer] whenever the pointer hovers it,
      // even without clicking inside it first, while never touching Space+Drag on the canvas
      // or interactive focused controls.
      if (e.key === ' ' || e.code === 'Space') {
        if (
          isEditableElement(document.activeElement) ||
          isInteractiveActiveElement(document.activeElement)
        ) {
          return;
        }
        const layout = useLayoutStore.getState();
        if (
          layout.workspaceStage === 'full' ||
          layout.snipMode ||
          usePreferencesStore.getState().translateViewMode === 'reader' ||
          hoverTriggerRef.current ||
          highlightTargetRef.current ||
          findOpenNativePopover() ||
          hasFallbackPopoverOpen() ||
          findOpenDialogElement()
        ) {
          return;
        }
        const viewer =
          viewerRef.current?.getContainerElement?.() ??
          mainRef.current?.querySelector<HTMLElement>('[data-pdf-viewer]') ??
          null;
        if (!viewer || viewer.clientHeight <= 0) return;
        let isHoveringViewer = pointerOverPdfViewerRef.current;
        if (!isHoveringViewer) {
          try {
            isHoveringViewer = viewer.matches(':hover');
          } catch {
            isHoveringViewer = false;
          }
        }
        if (!isHoveringViewer) return;
        e.preventDefault();
        const delta = (e.shiftKey ? -1 : 1) * viewer.clientHeight * 0.875;
        if (typeof viewer.scrollBy === 'function') {
          viewer.scrollBy({ top: delta, behavior: 'smooth' });
        } else {
          viewer.scrollTop += delta;
        }
        return;
      }

      const blurTopBarButton = () => {
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLElement &&
          activeEl.tagName === 'BUTTON' &&
          activeEl.closest('[data-paper-whisper-header="true"]')
        ) {
          activeEl.blur();
        }
      };

      const noMod = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
      const lower = e.key.toLowerCase();
      if (noMod && e.key === '[') {
        e.preventDefault();
        blurTopBarButton();
        const curStage = useLayoutStore.getState().workspaceStage;
        handleChangeWorkspaceStage(curStage === 'full' ? 'split' : 'pure');
      } else if (noMod && e.key === ']') {
        e.preventDefault();
        blurTopBarButton();
        const curStage = useLayoutStore.getState().workspaceStage;
        handleChangeWorkspaceStage(curStage === 'pure' ? 'split' : 'full');
      } else if (noMod && lower === 't') {
        e.preventDefault();
        const prefs = usePreferencesStore.getState();
        handleChangeTranslateMode(NEXT_TRANSLATE_MODE[prefs.translateViewMode]);
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && lower === 'r') {
        e.preventDefault();
        handleChangeTranslateMode('reader');
      } else if (noMod && lower === 'i') {
        e.preventDefault();
        useLayoutStore.getState().openTermSidebar();
      } else if (noMod && lower === 'r') {
        e.preventDefault();
        const prefs = usePreferencesStore.getState();
        prefs.setReadingRulerEnabled(!prefs.readingRulerEnabled);
      } else if (noMod && lower === 's') {
        const layout = useLayoutStore.getState();
        const prefs = usePreferencesStore.getState();
        if (layout.workspaceStage === 'full' || prefs.translateViewMode === 'reader') {
          return;
        }
        e.preventDefault();
        layout.toggleSnipMode();
      } else if (noMod && lower === 'g') {
        e.preventDefault();
        const prefs = usePreferencesStore.getState();
        prefs.setKeepFigureColor(!prefs.keepFigureColor);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    tab.id,
    navigateHistoryPos,
    handleChangeWorkspaceStage,
    handleChangeTranslateMode,
    toggleSearchWithExclusion,
    applyAnchoredScale,
  ]);

  const assetsList = useMemo(
    () =>
      Object.values(tab.assetsMap).sort(
        (a, b) => a.pageNumber - b.pageNumber || a.cropRect.y - b.cropRect.y,
      ),
    [tab.assetsMap],
  );
  const assetsByPage = useMemo(() => {
    const grouped: Record<number, PaperAsset[]> = {};
    for (const asset of assetsList) {
      if (asset.kind === 'section') continue;
      (grouped[asset.pageNumber] ??= []).push(asset);
    }
    return grouped;
  }, [assetsList]);
  const referencesList = useMemo(
    () => Object.values(tab.referencesMap).sort((a, b) => a.index - b.index),
    [tab.referencesMap],
  );
  const glossaryList = useMemo(
    () =>
      Object.values(tab.glossaryMap).sort(
        (a, b) => a.definedPage - b.definedPage || a.definedRect.y - b.definedRect.y,
      ),
    [tab.glossaryMap],
  );
  const pinnedIds = useMemo(() => tab.pinnedItems.map((i) => i.id), [tab.pinnedItems]);
  const pinnedAssetKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of tab.pinnedItems) {
      keys.add(item.id);
      if (item.assetKey) keys.add(item.assetKey);
    }
    return keys;
  }, [tab.pinnedItems]);

  const handlePageChange = useCallback(
    (page: number) => {
      if (usePreferencesStore.getState().translateViewMode === 'reader') {
        latestScrollTopRef.current = 0;
        window.clearTimeout(scrollSyncTimerRef.current);
        useTabsStore.getState().setTabViewport(tab.id, { currentPage: page, scrollTop: 0 });
      } else {
        const liveTop = viewerRef.current?.getScrollTop();
        const nextTop =
          typeof liveTop === 'number' && Number.isFinite(liveTop)
            ? Math.max(0, Math.round(liveTop))
            : Math.max(0, Math.round(latestScrollTopRef.current));
        latestScrollTopRef.current = nextTop;
        useTabsStore.getState().setTabViewport(tab.id, { currentPage: page, scrollTop: nextTop });
      }
      schedulePersistProgress();
    },
    [tab.id, schedulePersistProgress],
  );

  const handleJump = useCallback(
    (pageNumber: number, rect?: NormalizedRect, sourceRect?: NormalizedRect, sourcePage?: number) => {
      if (translateMode === 'reader') {
        const origin = {
          pageNumber: sourcePage ?? tab.currentPage,
          scrollTop: 0,
          highlightRect: sourceRect,
        };
        readerRef.current?.scrollToPage(pageNumber, rect);
        latestScrollTopRef.current = 0;
        window.clearTimeout(scrollSyncTimerRef.current);
        useTabsStore.getState().setTabViewport(tab.id, { currentPage: pageNumber, scrollTop: 0 });
        useTabsStore.getState().recordJump(tab.id, origin, {
          pageNumber,
          scrollTop: 0,
          highlightRect: rect,
        });
        schedulePersistProgress();
        setHoverTrigger(null);
        return;
      }
      const viewer = viewerRef.current;
      if (!viewer) return;
      const origin = {
        pageNumber: sourcePage ?? tab.currentPage,
        scrollTop: viewer.getScrollTop(),
        highlightRect: sourceRect,
      };
      const target = viewer.scrollToPosition(pageNumber, rect, true);
      if (target) {
        const nextTop = Math.max(0, Math.round(target.scrollTop));
        latestScrollTopRef.current = nextTop;
        window.clearTimeout(scrollSyncTimerRef.current);
        useTabsStore.getState().setTabViewport(tab.id, {
          currentPage: pageNumber,
          scrollTop: nextTop,
        });
        useTabsStore.getState().recordJump(tab.id, origin, {
          ...target,
          pageNumber,
          highlightRect: rect,
        });
        schedulePersistProgress();
      }
      setHoverTrigger(null);
    },
    [translateMode, tab.id, tab.currentPage, schedulePersistProgress],
  );

  const handleLocateInPdf = useCallback(
    (page: number, rect?: NormalizedRect) => {
      setHoverTrigger(null);
      const currentMode = usePreferencesStore.getState().translateViewMode;
      if (currentMode === 'reader') {
        const visibleAnchor = readerRef.current?.getVisibleAnchor?.();
        const resolvedRect = rect ?? (visibleAnchor?.pageNumber === page ? visibleAnchor.rect : undefined);
        const origin = {
          pageNumber: visibleAnchor?.pageNumber ?? tab.currentPage,
          scrollTop: 0,
          highlightRect: visibleAnchor?.rect,
        };
        pendingPdfLocateRef.current = { pageNumber: page, rect: resolvedRect };
        latestScrollTopRef.current = 0;
        window.clearTimeout(scrollSyncTimerRef.current);
        useTabsStore.getState().setTabViewport(tab.id, { currentPage: page, scrollTop: 0 });
        useTabsStore.getState().recordJump(tab.id, origin, {
          pageNumber: page,
          scrollTop: 0,
          highlightRect: resolvedRect,
        });
        usePreferencesStore.getState().setTranslateViewMode('overlay');
        schedulePersistProgress();
        return;
      }
      handleJump(page, rect);
    },
    [tab.id, tab.currentPage, schedulePersistProgress, handleJump],
  );

  const handlePassiveBilingualSyncToPdf = useCallback(
    (pageNumber: number, rect: NormalizedRect, blockOffset = 0) => {
      viewerRef.current?.syncToRectPassive?.(pageNumber, rect, blockOffset);
    },
    [],
  );

  const handleExplainAsset = useCallback(
    (asset: PaperAsset) => {
      const cached = tab.pdfDoc ? getCachedPageLines(tab.pdfDoc) : undefined;
      let contextLines: string[] | undefined;
      if (cached) {
        const ctx = buildExplanationContext(
          {
            asset: {
              key: asset.key,
              label: asset.label,
              caption: asset.caption,
              pageNumber: asset.pageNumber,
            },
            rect: asset.cropRect,
          },
          cached,
          tab.backlinksMap,
          tab.glossaryMap,
        );
        if (ctx.text) {
          contextLines = [ctx.text];
        }
      }

      const haystack = `${asset.label} ${asset.caption}`;
      const glossaryTerms = Object.values(tab.glossaryMap)
        .filter((entry) => entry.term && haystack.includes(entry.term))
        .slice(0, 12);

      const request: ExplainTargetRequest = {
        kind: asset.kind === 'equation' ? 'equation' : 'asset',
        title: asset.label,
        text: asset.caption || asset.label,
        pageNumber: asset.pageNumber,
        anchorRect: asset.cropRect,
        assetKey: asset.key,
        paperHash: tab.paperHash ?? 'local',
        paperTitle,
        contextLines,
        glossaryTerms: glossaryTerms.length ? glossaryTerms : undefined,
      };
      useOverlayStore.getState().setExplainRequest(request);
    },
    [tab.pdfDoc, tab.backlinksMap, tab.glossaryMap, tab.paperHash, paperTitle],
  );

  const handlePinAsset = useCallback(
    (asset: PaperAsset, dropClientPos?: { clientX: number; clientY: number }) => {
      const tabsStore = useTabsStore.getState();
      const currentTab = tabsStore.tabs.find((item) => item.id === tab.id);
      const existingPin = currentTab?.pinnedItems.find(
        (item) => item.id === asset.key || item.assetKey === asset.key,
      );
      const alreadyPinned = Boolean(existingPin);
      if (currentTab && !alreadyPinned) {
        tabsStore.pushCanvasUndo(tab.id, t('canvas.undoPin', { title: asset.label }));
      } else if (currentTab && alreadyPinned && dropClientPos) {
        tabsStore.pushCanvasUndo(tab.id, t('canvas.undoMove', { title: asset.label }));
      }
      const added = tabsStore.pinAsset(tab.id, asset);

      if (dropClientPos) {
        const vpEl = document.querySelector<HTMLElement>('[data-canvas-viewport="true"]');
        const rect = vpEl?.getBoundingClientRect();
        if (vpEl && rect && rect.width > 0 && rect.height > 0) {
          const fallbackVp = currentTab?.canvasViewport ?? { x: 0, y: 0, scale: 1 };
          const rawX = Number(vpEl.dataset.vpX);
          const rawY = Number(vpEl.dataset.vpY);
          const rawScale = Number(vpEl.dataset.vpScale);
          const vpX = Number.isFinite(rawX) ? rawX : fallbackVp.x;
          const vpY = Number.isFinite(rawY) ? rawY : fallbackVp.y;
          const vpScale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : fallbackVp.scale || 1;
          const worldX = Math.round((dropClientPos.clientX - rect.left - vpX) / vpScale - 128);
          const worldY = Math.round((dropClientPos.clientY - rect.top - vpY) / vpScale - 56);
          const targetId = existingPin?.id ?? asset.key;
          tabsStore.updatePinCanvas(tab.id, targetId, {
            canvasX: worldX,
            canvasY: worldY,
            sticky: false,
          });
        }
      }

      revealCanvasIfPure();
      setLiveDragAnnouncement(t('assetDrag.droppedLive', { label: asset.label }));
      window.clearTimeout(liveAnnounceTimerRef.current);
      liveAnnounceTimerRef.current = window.setTimeout(() => setLiveDragAnnouncement(''), 1200);

      showToast(
        added || dropClientPos
          ? { key: 'dock.pinnedName', params: { name: asset.label } }
          : { key: 'dock.alreadyPinned' },
      );
    },
    [tab.id, revealCanvasIfPure, showToast, t],
  );

  const handlePinReference = useCallback(
    (ref: ReferenceEntry) => {
      const tabsStore = useTabsStore.getState();
      const currentTab = tabsStore.tabs.find((item) => item.id === tab.id);
      const alreadyPinned = Boolean(
        currentTab?.pinnedItems.some((item) => item.id === ref.key || item.assetKey === ref.key),
      );
      if (currentTab && !alreadyPinned) {
        const title = ref.title || t('reference.number', { index: ref.index });
        tabsStore.pushCanvasUndo(tab.id, t('canvas.undoPin', { title }));
      }
      const added = tabsStore.pinReference(tab.id, ref);
      revealCanvasIfPure();
      showToast(
        added
          ? { key: 'dock.pinnedRef', params: { index: ref.index } }
          : { key: 'dock.alreadyPinnedRef', params: { index: ref.index } },
      );
    },
    [tab.id, revealCanvasIfPure, showToast, t],
  );

  const handlePinGlossary = useCallback(
    (entry: GlossaryEntry) => {
      const tabsStore = useTabsStore.getState();
      const currentTab = tabsStore.tabs.find((item) => item.id === tab.id);
      const pinId = glossaryPinId(entry.term);
      const alreadyPinned = Boolean(
        currentTab?.pinnedItems.some((item) => item.id === pinId || item.assetKey === pinId),
      );
      if (currentTab && !alreadyPinned) {
        tabsStore.pushCanvasUndo(tab.id, t('canvas.undoPin', { title: entry.term }));
      }
      const added = tabsStore.pinGlossary(tab.id, entry);
      revealCanvasIfPure();
      showToast(
        added
          ? { key: 'dock.pinnedTerm', params: { term: entry.term } }
          : { key: 'dock.alreadyPinnedTerm', params: { term: entry.term } },
      );
    },
    [tab.id, revealCanvasIfPure, showToast, t],
  );

  const handleSnip = useCallback(
    async (pageNumber: number, rect: NormalizedRect) => {
      useLayoutStore.getState().setSnipMode(false);
      if (!tab.pdfDoc) return;
      try {
        const imageUrl = await recropPageRegion(tab.pdfDoc, pageNumber, rect);
        const tabsStore = useTabsStore.getState();
        const title = t('snip.pageTitle', { page: pageNumber });
        tabsStore.pushCanvasUndo(tab.id, t('canvas.undoPin', { title }));
        tabsStore.pinSnip(tab.id, { pageNumber, cropRect: rect, imageUrl });
        revealCanvasIfPure();
        showToast({ key: 'snip.pinned' });
      } catch {
        showToast({ key: 'snip.failed' });
      }
    },
    [tab.id, tab.pdfDoc, revealCanvasIfPure, showToast, t],
  );

  const handlePinSelection = useCallback(
    (selection: SelectionPinPayload) => {
      const clean = selection.text.replace(/\s+/g, ' ').trim();
      if (!clean) return;
      const isLongerThanTitle = clean.length > 42;
      const title = isLongerThanTitle ? `${clean.slice(0, 41).trimEnd()}…` : clean;
      const id = `excerpt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const tabsStore = useTabsStore.getState();
      tabsStore.pushCanvasUndo(tab.id, t('canvas.undoPin', { title }));
      tabsStore.pinItem(tab.id, {
        id,
        kind: 'note',
        title,
        noteText: isLongerThanTitle ? clean : '',
        ...(isLongerThanTitle ? { textPreview: clean } : {}),
        pageNumber: selection.pageNumber,
        cropRect: selection.rect,
      });
      revealCanvasIfPure();
      showToast({ key: 'canvas.pinnedToast', params: { title } });
    },
    [tab.id, revealCanvasIfPure, showToast, t],
  );

  const handleJumpCrossPaper = useCallback(
    async (paperHash: string, pageNumber: number, rect?: NormalizedRect) => {
      restoreNonSplitTranslateMode();
      const layout = useLayoutStore.getState();
      layout.setReturnToCompare(true);
      layout.setCanvasScope('paper');
      layout.setWorkspaceStage('split');

      if (paperHash === tab.paperHash) {
        useTabsStore.getState().setTabCanvasStage(tab.id, 'split', true);
        handleJump(pageNumber, rect);
        return;
      }

      if (onJumpCrossPaper) {
        onJumpCrossPaper(paperHash, pageNumber, rect);
        return;
      }

      // Standalone fallback when PaperWorkspace is mounted outside App.tsx
      const reopenedId = await openRecentLibraryPaper(paperHash, {
        initialPage: pageNumber,
        activate: true,
      });
      if (reopenedId) {
        useTabsStore.getState().setTabCanvasStage(reopenedId, 'split', true);
      } else {
        showToast({ key: 'landing.reselectNotice' });
      }
    },
    [tab.id, tab.paperHash, restoreNonSplitTranslateMode, handleJump, onJumpCrossPaper, showToast],
  );

  const handleExpandCrop = useCallback(
    async (id: string, direction: 'up' | 'down') => {
      const item = tab.pinnedItems.find((p) => p.id === id);
      if (!item?.cropRect || !tab.pdfDoc) return;
      const delta = 0.06;
      const { x, y, width, height } = item.cropRect;
      const nextY = direction === 'up' ? Math.max(0, y - delta) : y;
      const addedUp = y - nextY;
      const nextHeight =
        direction === 'up' ? Math.min(1 - nextY, height + addedUp) : Math.min(1 - y, height + delta);
      const nextRect: NormalizedRect = { x, y: nextY, width, height: nextHeight };
      try {
        const imageUrl = await recropPageRegion(tab.pdfDoc, item.pageNumber, nextRect);
        useTabsStore.getState().updatePinnedCrop(tab.id, id, nextRect, imageUrl);
      } catch {
        showToast({ key: 'crop.extendFailed' });
      }
    },
    [tab.id, tab.pdfDoc, tab.pinnedItems, showToast],
  );

  const handleResetCrop = useCallback(
    async (id: string) => {
      const item = tab.pinnedItems.find((p) => p.id === id);
      if (!item?.originalCropRect) return;
      if (item.originalImageUrl) {
        useTabsStore.getState().resetPinnedCrop(tab.id, id);
        return;
      }
      if (!tab.pdfDoc) return;
      try {
        const img = await recropPageRegion(tab.pdfDoc, item.pageNumber, item.originalCropRect);
        useTabsStore.getState().resetPinnedCrop(tab.id, id, img);
      } catch {
        showToast({ key: 'crop.resetFailed' });
      }
    },
    [tab.id, tab.pdfDoc, tab.pinnedItems, showToast],
  );

  const handleDeleteHighlight = useCallback(
    (id: string) => {
      const removed = useTabsStore
        .getState()
        .tabs.find((item) => item.id === tab.id)
        ?.highlights.find((h) => h.id === id);
      useTabsStore.getState().deleteHighlight(tab.id, id);
      setHighlightTarget((prev) => (prev?.id === id ? null : prev));
      if (removed) {
        showToast(
          { key: 'highlight.deleted' },
          {
            label: { key: 'common.undo' },
            run: () => {
              useTabsStore.getState().restoreHighlight(tab.id, removed);
              useOverlayStore.getState().clearToast();
            },
          },
        );
      }
    },
    [tab.id, showToast],
  );

  const handleExportMarkdown = useCallback(async () => {
    try {
      const md = buildStudyNotesMarkdown({
        fileName: tab.fileName,
        numPages: tab.numPages,
        currentPage: tab.currentPage,
        pinnedItems: tab.pinnedItems,
        highlights: tab.highlights,
        backlinksMap: tab.backlinksMap,
        glossaryMap: tab.glossaryMap,
      });
      await navigator.clipboard.writeText(md);
      showToast({ key: 'notes.copied' });
    } catch {
      showToast({ key: 'notes.copyFailed' });
    }
  }, [tab, showToast]);

  const handleExportZip = useCallback(async () => {
    if (!tab.pdfDoc || exporting) return;
    setExporting(true);
    try {
      await exportStudyPackZip(
        {
          fileName: tab.fileName,
          numPages: tab.numPages,
          currentPage: tab.currentPage,
          pinnedItems: tab.pinnedItems,
          highlights: tab.highlights,
          backlinksMap: tab.backlinksMap,
          glossaryMap: tab.glossaryMap,
        },
        tab.pdfDoc,
      );
      showToast({ key: 'reader.exportZipDone' });
    } catch {
      showToast({ key: 'reader.exportZipFailed' });
    } finally {
      setExporting(false);
    }
  }, [tab, exporting, showToast]);

  const handleMentionHover = useCallback((mention: ReaderMention, anchorEl: HTMLElement) => {
    setHoverTrigger((prev) => (prev?.locked ? prev : { mention, anchorEl }));
  }, []);
  const handleMentionLeave = useCallback(() => {
    setHoverTrigger((prev) => (prev?.locked ? prev : null));
  }, []);
  const handleMentionClick = useCallback(
    (mention: ReaderMention, anchorEl: HTMLElement) => {
      if ('term' in mention) {
        const glossaryEntry = findGlossaryEntry(tab.glossaryMap, mention.term);
        const def = lookupTermDefinition({
          zh: mention.rawText,
          en: glossaryEntry?.expansion || mention.term,
          symbol: glossaryEntry?.kind === 'symbol' ? mention.term : undefined,
          glossaryEntry,
        });
        const pageBlocks = useTranslationStore
          .getState()
          .getTabState(tab.id).blocksByPage[mention.pageNumber];
        const block = findBlockForContext(pageBlocks, {
          rect: mention.rect,
          needles: [mention.rawText, mention.term, glossaryEntry?.expansion],
        });
        const isSymbol = Boolean(glossaryEntry?.kind === 'symbol' || def?.isSymbol);
        const resolvedTermId = def && !def.id.startsWith('glossary:') ? def.id : undefined;
        const payload: TermLookupPayload = {
          key: glossaryEntry
            ? `gloss:${glossaryEntry.term}`
            : resolvedTermId
              ? isSymbol
                ? `sym:${resolvedTermId}`
                : `id:${resolvedTermId}`
              : `gloss:${mention.term}`,
          sourceKind: isSymbol ? 'math' : 'glossary',
          termId: resolvedTermId,
          zh:
            def?.zh ||
            (mention.rawText && mention.rawText !== mention.term ? mention.rawText : mention.term),
          en: glossaryEntry?.expansion || def?.en || mention.term,
          symbol: isSymbol ? mention.term : undefined,
          glossaryEntry,
          sourcePage: mention.pageNumber,
          sourceRect: mention.rect,
          sourceBlockId: block?.id,
          sourceBlockText: block?.text,
          translatedBlockText: block?.translated,
        };
        handleTermClick(payload, anchorEl);
        return;
      }
      setSamplePeeked(true);
      setHoverTrigger({ mention, anchorEl, locked: true });
    },
    [tab.id, tab.glossaryMap, handleTermClick],
  );
  const handleHighlightClick = useCallback((highlight: Highlight, anchorEl: HTMLElement) => {
    setHighlightTarget({ id: highlight.id, anchorEl });
  }, []);

  useEffect(() => {
    if (tab.builtinZonesByPage) useTabsStore.getState().resetVisualZones(tab.id);
  }, [tab.id, layoutParserConfig, tab.builtinZonesByPage]);

  const completedLayouts = useMemo(() => new Set<number>(), [tab.pdfDoc, layoutParserConfig, tab.builtinZonesByPage, tab.isParsing]);
  useEffect(() => {
    if (tab.isParsing || !desktopAdapter.isDesktop()) return;
    const controller = new AbortController();
    void restoreTabLayouts(tab, layoutParserConfig, completedLayouts, controller.signal,
      (page, zones) => useTabsStore.getState().setPageLayoutZones(tab.id, page, zones))
      .catch(() => {});
    return () => controller.abort();
  }, [tab.id, tab.currentPage, tab.numPages, tab.pdfDoc, tab.paperHash, tab.isParsing, layoutParserConfig, completedLayouts]);

  const manualLayoutRequest = useRef<AbortController | null>(null);
  useEffect(() => () => manualLayoutRequest.current?.abort(), [tab.pdfDoc, layoutParserConfig]);

  const handleVisualParseCurrentPage = useCallback(async () => {
    if (visualParsingPage || !tab.pdfDoc || !tab.paperHash) return;
    if (layoutParserConfig.engine === 'builtin') {
      if (onOpenLayoutSettings) onOpenLayoutSettings();
      else setTranslateSettingsOpen(true);
      return;
    }
    if (!desktopAdapter.isDesktop()) {
      showToast({ key: 'sync.desktopOnly' });
      return;
    }
    const targetPage = tab.currentPage;
    const controller = new AbortController();
    manualLayoutRequest.current = controller;
    setVisualParsingPage(true);
    showToast({ key: 'layout.parsingPage', params: { page: targetPage } });
    try {
      const { parsed, pageZones } = await runVisualPageLayoutParse({
        pdfDoc: tab.pdfDoc,
        paperHash: tab.paperHash,
        pageNumber: targetPage,
        signal: controller.signal,
        config: layoutParserConfig,
        existingZones: tab.builtinZonesByPage?.[targetPage] ?? tab.zonesByPage?.[targetPage],
      });
      controller.signal.throwIfAborted();
      if (!useTabsStore.getState().tabs.some(item => item.id === tab.id && item.pdfDoc === tab.pdfDoc) ||
          usePreferencesStore.getState().layoutParserConfig !== layoutParserConfig) return;
      if (!getCachedPageLines(tab.pdfDoc)?.[targetPage]?.length) {
        const text = parsed.zones.map(zone => zone.text?.trim()).filter(Boolean).join('\n');
        if (text) void desktopAdapter.indexPaperPages(tab.paperHash, [{ pageNumber: targetPage, text }])
          .catch(() => desktopAdapter.logDiagnosticEvent('warn', 'search', 'Could not index parsed page'));
      }
      useTabsStore.getState().setPageLayoutZones(tab.id, targetPage, pageZones);
      if (parsed.zones.length > 0) {
        showToast({
          key: 'layout.parseDone',
          params: { page: targetPage, count: parsed.zones.length },
        });
      } else {
        showToast({ key: 'layout.parseEmpty', params: { page: targetPage } });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      const reason = err instanceof Error ? err.message : String(err);
      showToast({ key: 'layout.parseFailed', params: { reason } });
    } finally {
      setVisualParsingPage(false);
    }
  }, [
    visualParsingPage,
    tab.builtinZonesByPage,
    tab.pdfDoc,
    tab.paperHash,
    tab.currentPage,
    tab.zonesByPage,
    tab.id,
    layoutParserConfig,
    onOpenLayoutSettings,
    setTranslateSettingsOpen,
    showToast,
  ]);

  // Listen to refpin:workspace-action events dispatched by TabBar's overflow menu
  useEffect(() => {
    const onWorkspaceAction = (event: Event) => {
      const detail = (event as CustomEvent<{ action?: string; tabId?: string | null }>).detail;
      if (!detail?.action) return;
      if (detail.tabId && detail.tabId !== tab.id) return;
      if (!detail.tabId && useTabsStore.getState().activeTabId !== tab.id) return;

      switch (detail.action) {
        case 'export-zip':
        case 'export-pack':
          void handleExportZip();
          break;
        case 'export-markdown':
        case 'copy-md':
          void handleExportMarkdown();
          break;
        case 'open-search':
          if (useLayoutStore.getState().workspaceStage === 'full') {
            handleChangeWorkspaceStage('split');
          }
          openSearchWithExclusion();
          break;
        case 'open-command-palette':
          setPaletteOpen(true);
          break;
        case 'open-backup':
          setBackupOpen(true);
          break;
        case 'open-shortcuts':
          setShortcutsOpen(true);
          break;
        case 'open-settings':
          setTranslateSettingsOpen(true);
          break;
      }
    };
    window.addEventListener('refpin:workspace-action', onWorkspaceAction);
    return () => window.removeEventListener('refpin:workspace-action', onWorkspaceAction);
  }, [
    tab.id,
    handleExportZip,
    handleExportMarkdown,
    handleChangeWorkspaceStage,
    openSearchWithExclusion,
    setPaletteOpen,
    setBackupOpen,
    setShortcutsOpen,
    setTranslateSettingsOpen,
  ]);

  const unpinnedPureAssets = useMemo(() => {
    const pageCitations = tab.citationsByPage[tab.currentPage] ?? EMPTY_CITATIONS;
    const raw = currentPageAssets(tab.currentPage, pageCitations, tab.assetsMap, tab.pinnedItems);
    if (raw.length === 0) return raw;
    const pinnedKeys = new Set<string>();
    for (const item of tab.pinnedItems) {
      pinnedKeys.add(item.id);
      if (item.assetKey) pinnedKeys.add(item.assetKey);
    }
    return raw.filter((asset) => !pinnedKeys.has(asset.key));
  }, [tab.currentPage, tab.citationsByPage, tab.assetsMap, tab.pinnedItems]);

  /** Direct-DOM 60fps hairline splitter drag; commits to state & layoutStore only on pointerup with <18% / >82% edge snap. */
  const handleSplitterPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const workspaceEl = workspaceRef.current;
      const paperEl = paperPaneRef.current;
      if (!workspaceEl || !paperEl) return;

      const wsRect = workspaceEl.getBoundingClientRect();
      const termWidth = useLayoutStore.getState().termSheetOpen
        ? (termAsideRef.current?.offsetWidth ?? 320)
        : 0;
      const availW = Math.max(320, wsRect.width - termWidth);
      let lastPct = paperSplitPct;

      paperEl.dataset.resizing = 'true';

      const onMove = (m: PointerEvent) => {
        lastPct = ((m.clientX - wsRect.left) / availW) * 100;
        const clamped = Math.min(82, Math.max(18, lastPct));
        paperEl.style.width = `${clamped.toFixed(2)}%`;
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        delete paperEl.dataset.resizing;

        if (lastPct < 18) {
          paperEl.style.width = '0px';
          handleChangeWorkspaceStage('full');
        } else if (lastPct > 82) {
          paperEl.style.width = '';
          handleChangeWorkspaceStage('pure');
        } else {
          const committed = Math.min(78, Math.max(22, Math.round(lastPct)));
          paperEl.style.width = `${committed}%`;
          setPaperSplitPct(committed);
          useLayoutStore.getState().commitDockWidth(Math.round(availW * (1 - committed / 100)));
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [paperSplitPct, handleChangeWorkspaceStage],
  );

  const handleSplitterKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const delta = event.key === 'ArrowLeft' ? -4 : 4;
      const nextPct = paperSplitPct + delta;
      if (nextPct < 18) {
        handleChangeWorkspaceStage('full');
      } else if (nextPct > 82) {
        handleChangeWorkspaceStage('pure');
      } else {
        const committed = Math.min(78, Math.max(22, nextPct));
        setPaperSplitPct(committed);
      }
    },
    [paperSplitPct, handleChangeWorkspaceStage],
  );

  const paletteActions = useMemo<CommandPaletteAction[]>(
    () => [
      {
        id: 'toggle-translate',
        label: t('palette.toggleTranslate'),
        shortcut: 'T',
        run: () => {
          const prefs = usePreferencesStore.getState();
          handleChangeTranslateMode(NEXT_TRANSLATE_MODE[prefs.translateViewMode]);
        },
      },
      {
        id: 'switch-reader-mode',
        label: t('palette.switchReaderMode'),
        shortcut: 'Shift+R',
        run: () => {
          handleChangeTranslateMode('reader');
        },
      },
      {
        id: 'open-term-inspector',
        label: t('palette.openTermInspector'),
        shortcut: 'I',
        run: () => {
          useLayoutStore.getState().openTermSidebar();
        },
      },
      {
        id: 'toggle-theme',
        label: t('palette.toggleTheme'),
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setTheme(NEXT_THEME[prefs.theme]);
        },
      },
      {
        id: 'toggle-figure-color',
        label: t('palette.toggleFigureColor'),
        shortcut: 'G',
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setKeepFigureColor(!prefs.keepFigureColor);
        },
      },
      {
        id: 'toggle-ruler',
        label: t('palette.toggleRuler'),
        shortcut: 'R',
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setReadingRulerEnabled(!prefs.readingRulerEnabled);
        },
      },
      {
        id: 'toggle-snip',
        label: t('palette.toggleSnip'),
        shortcut: 'S',
        run: () => {
          const layout = useLayoutStore.getState();
          const prefs = usePreferencesStore.getState();
          if (layout.workspaceStage === 'full' || prefs.translateViewMode === 'reader') return;
          layout.toggleSnipMode();
        },
      },
      {
        id: 'open-translate-settings',
        label: t('palette.openTranslateSettings'),
        run: () => setTranslateSettingsOpen(true),
      },
      {
        id: 'open-backup',
        label: t('palette.openBackup'),
        run: () => setBackupOpen(true),
      },
      {
        id: 'open-shortcuts',
        label: t('palette.openShortcuts'),
        shortcut: '?',
        run: () => setShortcutsOpen(true),
      },
      {
        id: 'export-markdown',
        label: t('palette.exportMarkdown'),
        run: () => void handleExportMarkdown(),
      },
      {
        id: 'export-zip',
        label: t('palette.exportZip'),
        run: () => void handleExportZip(),
      },
      ...(layoutParserConfig.engine !== 'builtin'
        ? [
            {
              id: 'visual-parse-page',
              label: t('layout.complexAction'),
              run: () => void handleVisualParseCurrentPage(),
            },
          ]
        : []),
    ],
    [
      t,
      handleChangeTranslateMode,
      setTranslateSettingsOpen,
      setBackupOpen,
      setShortcutsOpen,
      handleExportMarkdown,
      handleExportZip,
      layoutParserConfig.engine,
      handleVisualParseCurrentPage,
    ],
  );

  if (tab.isOpening) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-paper-bg">
        <Loader2 className="h-6 w-6 animate-spin text-paper-gold" />
        <p className="text-xs text-paper-ink">
          {t('reader.openingFile', { name: tab.fileName })}
        </p>
      </div>
    );
  }

  if (tab.error || !tab.pdfDoc) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-paper-bg px-6 text-center">
        <p className="text-sm font-semibold text-paper-ink">
          {t('reader.openErrorTitle', { name: tab.fileName })}
        </p>
        <p className="max-w-md text-xs text-paper-muted">
          {tab.error || t('reader.docHandleMissing')}
        </p>
      </div>
    );
  }

  const prevJumpStep = tab.historyCursor > 0 ? tab.jumpHistory[tab.historyCursor - 1] : undefined;
  const canJumpBack = Boolean(prevJumpStep);
  const jumpBackPage = prevJumpStep?.origin.pageNumber ?? null;

  const pureDismissKey = `${tab.id}:${tab.currentPage}`;
  const firstPureAsset = unpinnedPureAssets[0] ?? null;
  const showPureMarginGhost =
    workspaceStage === 'pure' &&
    autoSyncEnabled &&
    translateMode !== 'split' &&
    !termSheetOpen &&
    pureGhostHasSafeGutter &&
    Boolean(firstPureAsset) &&
    !pureGhostDismissedPages.has(pureDismissKey);

  const indexDrawerProps = {
    tabId: tab.id,
    floating: true,
    assets: assetsList,
    outline: tab.outline,
    glossary: glossaryList,
    references: referencesList,
    highlights: tab.highlights,
    pinnedIds,
    onLocate: (page: number, rect?: NormalizedRect) => handleJump(page, rect),
    onPinAsset: handlePinAsset,
    onPinReference: handlePinReference,
    onPinGlossary: handlePinGlossary,
    onDeleteHighlight: handleDeleteHighlight,
  };

  const viewportProps = {
    pdfDoc: tab.pdfDoc,
    scale: tab.scale,
    initialPage: tab.currentPage,
    initialScrollTop: tab.scrollTop,
    citationsByPage: tab.citationsByPage,
    glossaryMentionsByPage: tab.glossaryMentionsByPage,
    highlights: tab.highlights,
    searchMatches,
    activeMatch: searchMatches[matchIndex],
    showTranslationOverlay: translateMode === 'overlay',
    translatedBlocksByPage: translation.blocksByPage,
    streamingBlocks: translation.streamingBlocks,
    zonesByPage: tab.zonesByPage,
    assetsByPage,
    pinnedAssetKeys,
    keepFigureColor,
    snipMode,
    readingRulerEnabled,
    rubyTermMode,
    onSnip: (pageNumber: number, rect: NormalizedRect) => void handleSnip(pageNumber, rect),
    onCancelSnip: () => useLayoutStore.getState().setSnipMode(false),
    onPinAssetToCanvas: handlePinAsset,
    onDragAssetRevealCanvas: revealCanvasIfPure,
    onDragAssetCancel: () => showToast({ key: 'canvas.ghostCancelled' }),
    onHighlightClick: handleHighlightClick,
    onRetryBlock: translation.retryBlock,
    onPageChange: handlePageChange,
    onScaleChange: (s: number) => {
      applyAnchoredScale(s);
    },
    onScrollTopChange: (top: number) => {
      latestScrollTopRef.current = top;
      scheduleBilingualScrollSync();
      window.clearTimeout(scrollSyncTimerRef.current);
      scrollSyncTimerRef.current = window.setTimeout(() => {
        const rounded = Math.max(0, Math.round(latestScrollTopRef.current));
        useTabsStore.getState().setTabViewport(tab.id, { scrollTop: rounded });
      }, 200);
      schedulePersistProgress();
    },
    onMentionHover: handleMentionHover,
    onMentionLeave: handleMentionLeave,
    onMentionClick: handleMentionClick,
    onTermClick: handleTermClick,
  };

  const bilingualPaneProps = {
    tabId: tab.id,
    currentPage: tab.currentPage,
    numPages: tab.numPages,
    width: bilingualWidth,
    className: 'max-w-[48%]',
    translation,
    paperHash: tab.paperHash ?? undefined,
    onJumpToRect: (p: number, r: NormalizedRect) => handleJump(p, r),
    onPassiveSyncToPdf: handlePassiveBilingualSyncToPdf,
    onOpenSettings: () => setTranslateSettingsOpen(true),
    onMentionHover: handleMentionHover,
    onMentionLeave: handleMentionLeave,
    onMentionClick: handleMentionClick,
    onTermClick: handleTermClick,
  };

  const pinDockProps = {
    tabId: tab.id,
    currentPage: tab.currentPage,
    citations: tab.citationsByPage[tab.currentPage] ?? EMPTY_CITATIONS,
    assetsMap: tab.assetsMap,
    items: tab.pinnedItems,
    paperHash: tab.paperHash ?? undefined,
    paperTitle,
    glossaryMap: tab.glossaryMap,
    backlinksMap: tab.backlinksMap,
    glossaryMentionsByPage: tab.glossaryMentionsByPage,
    onOpenSettings: () => setTranslateSettingsOpen(true),
    onPinGlossary: handlePinGlossary,
    onPinAsset: handlePinAsset,
    onUnpin: (id: string) => useTabsStore.getState().unpinItem(tab.id, id),
    onToggleCollapse: (id: string) => useTabsStore.getState().togglePinCollapse(tab.id, id),
    onRename: (id: string, nextTitle: string) =>
      useTabsStore.getState().renamePinnedItem(tab.id, id, nextTitle),
    onMove: (id: string, delta: -1 | 1) => useTabsStore.getState().movePinnedItem(tab.id, id, delta),
    onJump: (p: number, r?: NormalizedRect) => handleJump(p, r),
    onJumpCrossPaper: (hash: string, p: number, r?: NormalizedRect) =>
      void handleJumpCrossPaper(hash, p, r),
    onExpandCrop: (id: string, dir: 'up' | 'down') => void handleExpandCrop(id, dir),
    onResetCrop: (id: string) => void handleResetCrop(id),
    onClear: () => {
      const prev = useTabsStore.getState().clearPinnedItems(tab.id);
      if (!prev.length) return;
      showToast(
        { key: 'dock.cleared', params: { count: prev.length } },
        {
          label: { key: 'common.undo' },
          run: () => {
            useTabsStore.getState().restorePinnedItems(tab.id, prev);
            useOverlayStore.getState().clearToast();
          },
        },
      );
    },
  };

  const peekCardProps = {
    tabId: tab.id,
    trigger: hoverTrigger,
    assetsMap: tab.assetsMap,
    referencesMap: tab.referencesMap,
    glossaryMap: tab.glossaryMap,
    pinnedIds,
    paperHash: tab.paperHash ?? undefined,
    paperTitle,
    onPinAsset: handlePinAsset,
    onPinReference: handlePinReference,
    onPinGlossary: handlePinGlossary,
    onJump: handleJump,
    onDismiss: () => setHoverTrigger(null),
  };

  const paperPaneStyle =
    workspaceStage === 'split'
      ? { width: `${paperSplitPct}%` }
      : workspaceStage === 'full'
        ? { width: '0px' }
        : undefined;

  return (
    <div
      ref={workspaceRef}
      data-workspace-stage={workspaceStage}
      className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-paper-bg"
    >
      {/* Left Paper Pane: (TopBar + Floating Index Drawer + Reader/PDF) alongside flush BilingualSidePane */}
      <section
        ref={paperPaneRef}
        data-paper-pane="true"
        aria-label={t('tabs.openPapers')}
        aria-hidden={workspaceStage === 'full' ? true : undefined}
        style={paperPaneStyle}
        className={clsx(
          'relative flex h-full min-h-0 bg-paper-bg transition-[width,opacity] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] data-[resizing=true]:min-w-0 data-[resizing=true]:transition-none',
          workspaceStage === 'pure' && 'w-full min-w-0 flex-1 opacity-100',
          workspaceStage === 'split' && 'min-w-[360px] shrink-0 opacity-100 max-[1199px]:min-w-[300px]',
          workspaceStage === 'split' &&
            (termSheetOpen
              ? 'max-w-[calc(100%-633px)] max-[1199px]:max-w-[calc(100%-601px)]'
              : 'max-w-[calc(100%-312px)]'),
          workspaceStage === 'full' &&
            'pointer-events-none w-0 min-w-0 shrink-0 overflow-hidden opacity-0',
        )}
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <TopBar
            fileName={tab.fileName}
            numPages={tab.numPages}
            currentPage={tab.currentPage}
            scale={tab.scale}
            isParsing={tab.isParsing}
            parseProgress={tab.parseProgress}
            assetCount={assetsList.length + glossaryList.length + referencesList.length}
            pinCount={tab.pinnedItems.length}
            translating={translation.running}
            translatedPages={translation.donePages}
            pipelinePhase={translation.pipelinePhase}
            translateError={translation.error}
            canJumpBack={canJumpBack}
            jumpBackPage={jumpBackPage}
            onJumpBack={() => navigateHistoryPos('back')}
            onJumpPage={(p) => handleJump(p)}
            onZoom={(s) => {
              applyAnchoredScale(s);
            }}
            onFitWidth={() => {
              const fit = viewerRef.current?.getFitWidthScale();
              if (typeof fit === 'number' && Number.isFinite(fit)) {
                applyAnchoredScale(fit);
              }
            }}
            onChangeTranslateMode={handleChangeTranslateMode}
            onToggleSearch={toggleSearchWithExclusion}
            onOpenCommandPalette={() => setPaletteOpen(true)}
            onOpenTranslateSettings={() => setTranslateSettingsOpen(true)}
            onPauseTranslate={translation.stop}
            onResumeTranslate={translation.resume}
            onOpenBackup={() => setBackupOpen(true)}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onExportMarkdown={() => void handleExportMarkdown()}
            onExportZip={() => void handleExportZip()}
            exporting={exporting}
          />

          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <PaperIndexDrawer {...indexDrawerProps} />

            <main ref={mainRef} className="relative min-h-0 min-w-0 flex-1">
              {tab.isImageOnly &&
                layoutParserConfig.autoSuggestComplexPages &&
                !complexBannerDismissed &&
                !snipMode && (
                  <div
                    data-complex-page-banner="true"
                    className="absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-[color:var(--amber-line)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs shadow-[var(--card-shadow)] backdrop-blur-[16px]"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
                    <span className="whitespace-nowrap text-paper-ink">
                      {t('layout.complexBanner')}
                    </span>
                    <button
                      type="button"
                      disabled={visualParsingPage}
                      onClick={() => void handleVisualParseCurrentPage()}
                      className="inline-flex items-center gap-1 rounded-md bg-[var(--amber-soft)] px-2.5 py-0.5 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-paper-goldsoft disabled:opacity-60"
                    >
                      {visualParsingPage && <Loader2 className="h-3 w-3 animate-spin" />}
                      {t('layout.complexAction')}
                    </button>
                    <button
                      type="button"
                      aria-label={t('common.close')}
                      onClick={() => setComplexBannerDismissed(true)}
                      className="rounded-md p-0.5 text-paper-muted transition-colors hover:text-paper-ink"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}

              {searchOpen && (
                <div
                  data-paper-search-float="true"
                  className="absolute right-4 top-3 z-30 flex items-center gap-1.5 rounded-[10px] border border-[color:var(--hairline-strong)] bg-[var(--surface-elevated)] px-2.5 py-1.5 text-xs shadow-[var(--card-shadow)] backdrop-blur-[16px]"
                >
                  <Search className="h-3.5 w-3.5 text-paper-muted" />
                  <input
                    ref={searchInputRef}
                    autoFocus
                    value={searchQuery}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setMatchIndex(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && searchMatches.length) {
                        setMatchIndex(
                          (i) =>
                            (i + (e.shiftKey ? -1 : 1) + searchMatches.length) %
                            searchMatches.length,
                        );
                      }
                    }}
                    placeholder={t('reader.searchPlaceholder')}
                    className="w-44 bg-transparent text-paper-ink outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      data-paper-search-clear="true"
                      aria-label={t('common.clear')}
                      title={t('common.clear')}
                      onClick={() => {
                        setSearchQuery('');
                        setMatchIndex(0);
                        searchInputRef.current?.focus();
                      }}
                      className="rounded p-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  <span className="font-mono text-[11px] text-paper-muted">
                    {searchMatches.length ? `${matchIndex + 1}/${searchMatches.length}` : '0'}
                  </span>
                  {searchMatches.length > 0 && (
                    <>
                      <button
                        type="button"
                        aria-label={t('search.previous')}
                        onClick={() =>
                          setMatchIndex((i) => (i - 1 + searchMatches.length) % searchMatches.length)
                        }
                        className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
                      >
                        <ChevronUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={t('search.next')}
                        onClick={() => setMatchIndex((i) => (i + 1) % searchMatches.length)}
                        className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
                      >
                        <ChevronDown className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    aria-label={t('common.close')}
                    onClick={() => setSearchOpen(false)}
                    className="rounded p-0.5 text-paper-muted hover:text-paper-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* Pure-Read Cold-Start Subtle Right-Margin Ghost Trigger */}
              {showPureMarginGhost && firstPureAsset && (
                <div
                  data-pure-margin-ghost="true"
                  data-pure-ghost-asset-key={firstPureAsset.key}
                  className="absolute right-6 top-6 z-20 w-[204px] rounded-[11px] border border-[color:var(--hairline-strong)] border-l-2 border-l-paper-gold bg-[var(--surface-ghost)] p-3 text-[11.5px] shadow-[var(--card-shadow)] backdrop-blur-[14px]"
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px] text-paper-muted">
                    <span>{t('canvas.ghostMeta', { page: tab.currentPage })}</span>
                    <button
                      type="button"
                      data-pure-ghost-dismiss="true"
                      onClick={() =>
                        setPureGhostDismissedPages((prev) => {
                          const next = new Set(prev);
                          next.add(pureDismissKey);
                          return next;
                        })
                      }
                      title={t('canvas.ghostDismiss')}
                      aria-label={t('canvas.ghostDismiss')}
                      className="rounded px-0.5 text-[11px] text-paper-muted transition-colors hover:text-paper-ink"
                    >
                      ✕
                    </button>
                  </div>
                  <div className="mb-1.5 truncate font-medium text-paper-ink">
                    {firstPureAsset.label}
                  </div>
                  <button
                    type="button"
                    data-pure-ghost-pin="true"
                    onClick={() => handlePinAsset(firstPureAsset)}
                    className="font-medium text-paper-goldtext hover:underline"
                  >
                    {t('stage.pureGhostCta')}
                  </button>
                </div>
              )}

              {translateMode === 'reader' ? (
                <ReflowReaderView
                  ref={readerRef}
                  tab={tab}
                  translation={translation}
                  rubyTermMode={rubyTermMode}
                  onPageChange={handlePageChange}
                  onLocateInPdf={handleLocateInPdf}
                  onPinAsset={handlePinAsset}
                  onExplainAsset={handleExplainAsset}
                  onOpenSettings={() => setTranslateSettingsOpen(true)}
                  onMentionHover={handleMentionHover}
                  onMentionLeave={handleMentionLeave}
                  onMentionClick={handleMentionClick}
                  onTermClick={handleTermClick}
                />
              ) : (
                <PdfViewport ref={viewerRef} {...viewportProps} />
              )}

              <SampleDiscoveryCard
                visible={
                  Boolean(tab.sampleId) &&
                  translateMode !== 'reader' &&
                  workspaceStage !== 'full' &&
                  !snipMode
                }
                compact={workspaceStage === 'split' || !pureGhostHasSafeGutter}
                hasPinnedCard={tab.pinnedItems.length > 0}
                hasPeekedCitation={samplePeeked || Boolean(hoverTrigger)}
                hasUsedOverlay={sampleUsedOverlay}
                onLocateSampleCitation={() => {
                  const curCitations = tab.citationsByPage[tab.currentPage];
                  let target = curCitations?.[0];
                  if (!target) {
                    const pages = Object.keys(tab.citationsByPage)
                      .map(Number)
                      .sort((a, b) => a - b);
                    for (const p of pages) {
                      const list = tab.citationsByPage[p];
                      if (list?.length) {
                        target = list[0];
                        break;
                      }
                    }
                  }
                  if (target) {
                    handleJump(target.pageNumber, target.rect);
                  }
                }}
              />

              <div className="sr-only" aria-live="polite" aria-atomic="true">
                {liveDragAnnouncement}
              </div>

              <SelectionToolbar
                tabId={tab.id}
                paperHash={tab.paperHash}
                paperTitle={paperTitle}
                containerRef={mainRef}
                glossaryMap={tab.glossaryMap}
                onHighlight={(pages, color, note) => {
                  useTabsStore.getState().addHighlights(tab.id, pages, color, note);
                }}
                onExplain={(request) => {
                  useOverlayStore.getState().setExplainRequest(request);
                }}
                onPinSelection={handlePinSelection}
              />

              <HighlightPopover
                highlight={activeHighlight?.highlight ?? null}
                anchorEl={activeHighlight?.anchorEl ?? null}
                onSave={(id, color, note) => {
                  useTabsStore.getState().updateHighlight(tab.id, id, { color, note });
                  setHighlightTarget(null);
                }}
                onDelete={handleDeleteHighlight}
                onClose={() => setHighlightTarget(null)}
              />
            </main>
          </div>
        </div>

        {translateMode === 'split' && <BilingualSidePane {...bilingualPaneProps} />}
      </section>

      {/* Hairline Vertical Splitter (Split Stage Only, Direct-DOM Resize + <18%/>82% Edge Snap) */}
      {workspaceStage === 'split' && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t('dock.dragHorizontal')}
          aria-valuemin={18}
          aria-valuemax={82}
          aria-valuenow={paperSplitPct}
          data-workspace-splitter="true"
          onPointerDown={handleSplitterPointerDown}
          onKeyDown={handleSplitterKeyDown}
          className="relative z-10 w-px shrink-0 cursor-col-resize bg-[var(--hairline)] transition-colors after:absolute after:inset-y-0 after:-inset-x-1 after:content-[''] hover:bg-[var(--amber-line)] focus-visible:bg-paper-gold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--paper-gold)] focus-visible:ring-2 focus-visible:ring-[var(--paper-gold)]"
        />
      )}

      {/* Right Infinite Pin Canvas (Split & Full Stages) */}
      {workspaceStage !== 'pure' && <PinDock {...pinDockProps} className="min-w-[310px]" />}

      {/* Push-Layout Term Inspector Sidebar (Never overlaps StickyCornerDock or Canvas Corner HUD) */}
      <aside
        ref={termAsideRef}
        data-term-sidebar="true"
        data-open={termSheetOpen ? 'true' : 'false'}
        aria-label={t('stage.terms')}
        aria-hidden={!termSheetOpen ? true : undefined}
        className={clsx(
          'flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-l bg-[var(--surface-elevated)] transition-[width,opacity,border-color] duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
          termSheetOpen
            ? 'w-[320px] border-[color:var(--hairline)] opacity-100 max-[1199px]:w-[288px]'
            : 'pointer-events-none w-0 border-transparent opacity-0',
        )}
      >
        <div className="min-h-0 w-[320px] flex-1 overflow-y-auto max-[1199px]:w-[288px]">
          {termSheetOpen && (
            <TermInspectorPane
              tabId={tab.id}
              glossaryMap={tab.glossaryMap}
              glossaryMentionsByPage={tab.glossaryMentionsByPage}
              backlinksMap={tab.backlinksMap}
              paperHash={tab.paperHash}
              paperTitle={paperTitle}
              activeDomains={translation.activeDomains}
              onRetranslateTerm={(term) => void translation.retranslateBlocksForTerm(term)}
              onJump={(p, r) => handleJump(p, r)}
              onPinGlossary={handlePinGlossary}
              onPinTerm={handlePinGlossary}
              onOpenSettings={() => setTranslateSettingsOpen(true)}
              onClose={() => useLayoutStore.getState().setTermSheetOpen(false)}
            />
          )}
        </div>
      </aside>

      <CitationPeekCard {...peekCardProps} />

      <CommandPaletteDialog
        paperHash={tab.paperHash ?? undefined}
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        assets={assetsList}
        outline={tab.outline}
        glossary={glossaryList}
        references={referencesList}
        highlights={tab.highlights}
        numPages={tab.numPages}
        actions={paletteActions}
        onJumpPage={(page, rect) => handleJump(page, rect)}
        onPinAsset={handlePinAsset}
        onPinReference={handlePinReference}
        onPinGlossary={handlePinGlossary}
        onOpenLibraryHit={onOpenLibraryHit}
      />
    </div>
  );
}
