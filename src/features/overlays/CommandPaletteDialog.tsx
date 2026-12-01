import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import {
  BookOpen,
  Command,
  CornerDownLeft,
  Database,
  FileText,
  Hash,
  Highlighter,
  Image,
  ListTree,
  Pin,
  Search,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import type { FullTextSearchHit, Theme, TranslateViewMode } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import type {
  AssetKind,
  GlossaryEntry,
  Highlight,
  NormalizedRect,
  OutlineItem,
  PaperAsset,
  ReferenceEntry,
} from '../../types/paper';
import { ftsSourceLabelKey, renderFtsSnippet } from '../../ui/FtsSnippet';
import { ModalDialog } from '../../ui/ModalDialog';

const AskLibraryPanel = lazy(() =>
  import('./AskLibraryPanel').then((m) => ({ default: m.AskLibraryPanel })),
);

export interface CommandPaletteAction {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

export interface CommandPaletteDialogProps {
  paperHash?: string;
  open: boolean;
  onClose: () => void;
  assets?: PaperAsset[];
  outline?: OutlineItem[];
  glossary?: GlossaryEntry[];
  references?: ReferenceEntry[];
  highlights?: Highlight[];
  numPages?: number;
  actions?: CommandPaletteAction[];
  onJumpPage?: (pageNumber: number, rect?: NormalizedRect) => void;
  onPinAsset?: (asset: PaperAsset) => void;
  onPinReference?: (ref: ReferenceEntry) => void;
  onPinGlossary?: (entry: GlossaryEntry) => void;
  onOpenLibraryHit?: (hit: FullTextSearchHit) => void;
}

type GroupId =
  | 'page'
  | 'actions'
  | 'assets'
  | 'outline'
  | 'glossary'
  | 'references'
  | 'highlights'
  | 'library';

interface PaletteEntry {
  id: string;
  group: GroupId;
  title: string;
  subtitle?: string;
  subtitleNode?: ReactNode;
  badge?: string;
  meta?: string;
  shortcut?: string;
  highlightColor?: Highlight['color'];
  score: number;
  icon: ReactNode;
  run: () => void;
  pin?: () => void;
}

interface FlatOutlineItem {
  item: OutlineItem;
  breadcrumb: string;
  depth: number;
}

interface ShortcutIntent {
  pageNumber?: number;
  referenceNumber?: string;
  assetKind?: AssetKind;
  assetNumber?: string;
}

const ROMAN_TO_ARABIC: Record<string, string> = {
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
  xi: '11',
  xii: '12',
  xiii: '13',
  xiv: '14',
  xv: '15',
  xvi: '16',
  xvii: '17',
  xviii: '18',
  xix: '19',
  xx: '20',
};

const NEXT_THEME: Record<Theme, Theme> = {
  light: 'sepia',
  sepia: 'dark',
  dark: 'light',
};

const NEXT_TRANSLATE_MODE: Record<TranslateViewMode, TranslateViewMode> = {
  off: 'overlay',
  overlay: 'reader',
  reader: 'split',
  split: 'off',
};

function normalizeNumberToken(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[–—]/g, '-');
  return ROMAN_TO_ARABIC[cleaned] ?? cleaned;
}

const NUMBER_TOKEN = String.raw`(?:\d+(?:[.\-–]\d+)*[a-z]?|[a-z]\.\d+)`;
const ROMAN_TOKEN = String.raw`(?:x{0,2}(?:ix|iv|v?i{1,3}|v)|x{1,2})`;
const ASSET_NUM = String.raw`(?:${NUMBER_TOKEN}|(?<=\s)${ROMAN_TOKEN})`;

const FIG_SHORT_RE = new RegExp(`^(?:f\\s*${NUMBER_TOKEN}|(?:fig\\.?|figure|图)\\s*${ASSET_NUM})$`, 'i');
const TAB_SHORT_RE = new RegExp(`^(?:t\\s*${NUMBER_TOKEN}|(?:tab\\.?|table|表)\\s*${ASSET_NUM})$`, 'i');
const EQ_SHORT_RE = new RegExp(`^(?:e\\s*${NUMBER_TOKEN}|(?:eq\\.?|equation|式|公式)\\s*\\(?\\s*${NUMBER_TOKEN}\\s*\\)?)$`, 'i');
const ALG_SHORT_RE = new RegExp(`^(?:a\\s*${NUMBER_TOKEN}|(?:alg\\.?|algorithm|算法)\\s*${ASSET_NUM})$`, 'i');
const THM_SHORT_RE = new RegExp(`^(?:thm\\.?|theorem|lem\\.?|lemma|def\\.?|definition|prop\\.?|cor\\.?|定理|引理|定义)\\s*${ASSET_NUM}$`, 'i');
const SEC_SHORT_RE = new RegExp(`^(?:s\\s*${NUMBER_TOKEN}|(?:sec\\.?|section|§)\\s*${ASSET_NUM})$`, 'i');

function extractTrailingToken(raw: string): string {
  const m = raw.match(/(?:([0-9]+(?:[.\-–][0-9]+)*[a-z]?|[a-z]\.[0-9]+)|(?<=\s)(x{0,2}(?:ix|iv|v?i{1,3}|v)|x{1,2}))\s*\)?$/i);
  return m ? normalizeNumberToken(m[1] ?? m[2] ?? '') : '';
}

function parseShortcutIntent(rawQuery: string): ShortcutIntent {
  const q = rawQuery.trim();
  if (!q) return {};

  const intent: ShortcutIntent = {};

  const colonPage = q.match(/^:\s*(\d+)$/);
  if (colonPage) {
    intent.pageNumber = Number(colonPage[1]);
    return intent;
  }

  const wordPage = q.match(/^(?:p\.?|page)\s*(\d+)$/i);
  if (wordPage) {
    intent.pageNumber = Number(wordPage[1]);
    return intent;
  }

  const bracketRef = q.match(/^\[\s*(\d+)\s*\]?$/);
  if (bracketRef) {
    intent.referenceNumber = bracketRef[1];
    return intent;
  }

  const prefixRef = q.match(/^(?:ref\.?|r|文献)\s*(\d+)$/i);
  if (prefixRef) {
    intent.referenceNumber = prefixRef[1];
    return intent;
  }

  if (FIG_SHORT_RE.test(q)) {
    intent.assetKind = 'figure';
    intent.assetNumber = extractTrailingToken(q);
    return intent;
  }

  if (TAB_SHORT_RE.test(q)) {
    intent.assetKind = 'table';
    intent.assetNumber = extractTrailingToken(q);
    return intent;
  }

  if (EQ_SHORT_RE.test(q)) {
    intent.assetKind = 'equation';
    intent.assetNumber = extractTrailingToken(q);
    return intent;
  }

  if (ALG_SHORT_RE.test(q)) {
    intent.assetKind = 'algorithm';
    intent.assetNumber = extractTrailingToken(q);
    return intent;
  }

  if (THM_SHORT_RE.test(q)) {
    intent.assetKind = 'theorem';
    intent.assetNumber = extractTrailingToken(q);
    return intent;
  }

  if (SEC_SHORT_RE.test(q)) {
    intent.assetKind = 'section';
    intent.assetNumber = extractTrailingToken(q);
    return intent;
  }

  if (/^\d+$/.test(q)) {
    intent.pageNumber = Number(q);
    intent.referenceNumber = q;
  }

  return intent;
}

function extractAssetNumber(asset: PaperAsset): string {
  const fromKey = asset.key.match(/^[a-z]+-(.+)$/i);
  if (fromKey) return normalizeNumberToken(fromKey[1]);
  const fromLabel = asset.label.match(/([0-9]+(?:[.\-–][0-9]+)?[a-zA-Z]?|[IVXLC]+)\s*\)?$/i);
  if (fromLabel) return normalizeNumberToken(fromLabel[1]);
  return '';
}

function subsequenceScore(token: string, target: string): number {
  let ti = 0;
  let score = 0;
  let streak = 0;
  let prevMatchIdx = -2;
  for (let i = 0; i < target.length && ti < token.length; i += 1) {
    if (target[i] === token[ti]) {
      const boundary = i === 0 || /[\s\-_.:/([（]/.test(target[i - 1]);
      const adjacent = i === prevMatchIdx + 1;
      if (!boundary && !adjacent) {
        streak = 0;
        continue;
      }
      streak += 1;
      prevMatchIdx = i;
      score += 8 + streak * 4 + (boundary ? 12 : 0);
      ti += 1;
    } else {
      streak = 0;
    }
  }
  return ti === token.length ? Math.min(180, score) : 0;
}

function fuzzyMatchScore(rawQuery: string, primary: string, secondary = ''): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;

  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();

  if (p === q) return 520;
  if (p.startsWith(q)) return 420;

  const tokens = q.split(/\s+/).filter(Boolean);
  let total = 0;

  for (const token of tokens) {
    const pIdx = p.indexOf(token);
    if (pIdx === 0) {
      total += 340;
      continue;
    }
    if (pIdx > 0) {
      const boundary = /[\s\-_.:/([（]/.test(p[pIdx - 1]);
      total += boundary ? 300 : 240;
      continue;
    }
    const sIdx = s.indexOf(token);
    if (sIdx >= 0) {
      total += sIdx === 0 ? 190 : 150;
      continue;
    }
    const sub = subsequenceScore(token, p);
    if (sub <= 0) return 0;
    total += sub;
  }

  return Math.round(total / tokens.length);
}

function flattenOutline(items: OutlineItem[], parentPath = '', depth = 0): FlatOutlineItem[] {
  const result: FlatOutlineItem[] = [];
  for (const item of items) {
    const breadcrumb = parentPath ? `${parentPath} › ${item.title}` : item.title;
    result.push({ item, breadcrumb, depth });
    if (item.children.length > 0) {
      result.push(...flattenOutline(item.children, breadcrumb, depth + 1));
    }
  }
  return result;
}

const DEFAULT_GROUP_ORDER: GroupId[] = [
  'page',
  'actions',
  'assets',
  'outline',
  'glossary',
  'references',
  'highlights',
  'library',
];

export function CommandPaletteDialog({
  open,
  onClose,
  paperHash,
  assets = [],
  outline = [],
  glossary = [],
  references = [],
  highlights = [],
  numPages,
  actions,
  onJumpPage,
  onPinAsset,
  onPinReference,
  onPinGlossary,
  onOpenLibraryHit,
}: CommandPaletteDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [askLibrary, setAskLibrary] = useState(false);
  const [libraryHits, setLibraryHits] = useState<FullTextSearchHit[]>([]);

  useEffect(() => {
    if (!open) {
      setAskLibrary(false);
      setQuery('');
      setActiveIndex(0);
      setLibraryHits([]);
      return;
    }
    setQuery('');
    setActiveIndex(0);
    setLibraryHits([]);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  // Live debounced FTS5 cross-paper library search
  useEffect(() => {
    if (!open || !onOpenLibraryHit) {
      setLibraryHits([]);
      return;
    }
    const trimmed = query.trim();
    const intent = parseShortcutIntent(trimmed);
    const isShortShortcut =
      intent.pageNumber !== undefined ||
      intent.referenceNumber !== undefined ||
      intent.assetKind !== undefined;
    if (trimmed.length < 2 || isShortShortcut) {
      setLibraryHits([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void desktopAdapter
        .searchLibrary(trimmed, 8)
        .then((hits) => {
          if (!cancelled) setLibraryHits(hits);
        })
        .catch(() => {
          if (!cancelled) setLibraryHits([]);
        });
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, onOpenLibraryHit]);

  const flatOutline = useMemo(() => flattenOutline(outline), [outline]);

  const resolvedActions = useMemo<CommandPaletteAction[]>(() => {
    if (actions !== undefined) return actions;
    return [
      {
        id: 'builtin-toggle-translate',
        label: t('palette.toggleTranslate'),
        shortcut: 'T',
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setTranslateViewMode(NEXT_TRANSLATE_MODE[prefs.translateViewMode]);
        },
      },
      {
        id: 'builtin-switch-reader-mode',
        label: t('palette.switchReaderMode'),
        shortcut: 'Shift+R',
        run: () => {
          usePreferencesStore.getState().setTranslateViewMode('reader');
        },
      },
      {
        id: 'builtin-open-term-inspector',
        label: t('palette.openTermInspector'),
        shortcut: 'I',
        run: () => {
          useLayoutStore.getState().openTermSidebar();
        },
      },
      {
        id: 'builtin-toggle-theme',
        label: t('palette.toggleTheme'),
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setTheme(NEXT_THEME[prefs.theme]);
        },
      },
      {
        id: 'builtin-toggle-figure-color',
        label: t('palette.toggleFigureColor'),
        shortcut: 'G',
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setKeepFigureColor(!prefs.keepFigureColor);
        },
      },
      {
        id: 'builtin-toggle-ruler',
        label: t('palette.toggleRuler'),
        shortcut: 'R',
        run: () => {
          const prefs = usePreferencesStore.getState();
          prefs.setReadingRulerEnabled(!prefs.readingRulerEnabled);
        },
      },
      {
        id: 'builtin-open-settings',
        label: t('palette.openTranslateSettings'),
        run: () => useOverlayStore.getState().setTranslateSettingsOpen(true),
      },
      {
        id: 'builtin-open-backup',
        label: t('palette.openBackup'),
        run: () => useOverlayStore.getState().setBackupOpen(true),
      },
      {
        id: 'builtin-open-shortcuts',
        label: t('palette.openShortcuts'),
        shortcut: '?',
        run: () => useOverlayStore.getState().setShortcutsOpen(true),
      },
    ];
  }, [actions, t]);

  const grouped = useMemo(() => {
    const trimmed = query.trim();
    const intent = parseShortcutIntent(trimmed);
    const buckets: Record<GroupId, PaletteEntry[]> = {
      page: [],
      actions: [],
      assets: [],
      outline: [],
      glossary: [],
      references: [],
      highlights: [],
      library: [],
    };

    // 1. Direct page jump (:8, p8, page 8, or bare page number)
    if (
      onJumpPage &&
      intent.pageNumber !== undefined &&
      Number.isInteger(intent.pageNumber) &&
      intent.pageNumber >= 1 &&
      (numPages === undefined || numPages <= 0 || intent.pageNumber <= numPages)
    ) {
      const targetPage = intent.pageNumber;
      const explicitPage = /^[:p]/i.test(trimmed);
      buckets.page.push({
        id: `page-${targetPage}`,
        group: 'page',
        title: t('palette.page', { page: targetPage }),
        meta: numPages ? `${targetPage} / ${numPages}` : undefined,
        score: explicitPage ? 1100 : 720,
        icon: <Hash className="h-3.5 w-3.5 text-paper-gold" />,
        run: () => {
          onJumpPage(targetPage);
          onClose();
        },
      });
    }

    // 2. Reader Actions
    for (const action of resolvedActions) {
      const score = trimmed ? fuzzyMatchScore(trimmed, action.label, action.shortcut ?? '') : 100;
      if (score <= 0) continue;
      buckets.actions.push({
        id: `action-${action.id}`,
        group: 'actions',
        title: action.label,
        shortcut: action.shortcut,
        score,
        icon: <Zap className="h-3.5 w-3.5 text-paper-muted" />,
        run: () => {
          onClose();
          action.run();
        },
      });
    }

    // 3. Assets (Figures, Tables, Equations, Algorithms, Theorems, Sections)
    for (const asset of assets) {
      let score = trimmed ? fuzzyMatchScore(trimmed, asset.label, `${asset.caption} ${asset.key}`) : 90;
      if (intent.assetKind && intent.assetNumber) {
        const assetNum = extractAssetNumber(asset);
        if (asset.kind === intent.assetKind && assetNum) {
          if (assetNum === intent.assetNumber) {
            score = 1050;
          } else if (assetNum.startsWith(intent.assetNumber)) {
            score = Math.max(score, 920);
          }
        }
      } else if (/^\d+$/.test(trimmed)) {
        const assetNum = extractAssetNumber(asset);
        if (assetNum === trimmed) {
          score = Math.max(score, 620);
        }
      }
      if (score <= 0) continue;
      buckets.assets.push({
        id: `asset-${asset.key}`,
        group: 'assets',
        title: asset.label,
        subtitle: asset.caption || undefined,
        badge: t(`kind.${asset.kind}`),
        meta: t('reader.page', { page: asset.pageNumber }),
        score,
        icon: <Image className="h-3.5 w-3.5 text-paper-muted" />,
        run: () => {
          onJumpPage?.(asset.pageNumber, asset.cropRect);
          onClose();
        },
        pin: onPinAsset
          ? () => {
              onPinAsset(asset);
              onClose();
            }
          : undefined,
      });
    }

    // 4. Outline headings
    for (const { item, breadcrumb, depth } of flatOutline) {
      if (item.pageNumber === null) continue;
      const targetPage = item.pageNumber;
      const score = trimmed ? fuzzyMatchScore(trimmed, item.title, breadcrumb) : 80;
      if (score <= 0) continue;
      buckets.outline.push({
        id: `outline-${item.id}`,
        group: 'outline',
        title: item.title,
        subtitle: depth > 0 ? breadcrumb : undefined,
        meta: t('reader.page', { page: targetPage }),
        score,
        icon: <ListTree className="h-3.5 w-3.5 text-paper-muted" />,
        run: () => {
          onJumpPage?.(
            targetPage,
            item.destY !== undefined ? { x: 0.05, y: item.destY, width: 0.9, height: 0.02 } : undefined,
          );
          onClose();
        },
      });
    }

    // 5. Glossary terms
    for (const entry of glossary) {
      const score = trimmed
        ? fuzzyMatchScore(trimmed, entry.term, `${entry.expansion} ${entry.contextSentence}`)
        : 70;
      if (score <= 0) continue;
      buckets.glossary.push({
        id: `glossary-${entry.term}`,
        group: 'glossary',
        title: entry.term,
        subtitle: entry.expansion,
        badge: t('kind.glossary'),
        meta: t('reader.page', { page: entry.definedPage }),
        score,
        icon: <Sparkles className="h-3.5 w-3.5 text-paper-gold" />,
        run: () => {
          onJumpPage?.(entry.definedPage, entry.definedRect);
          onClose();
        },
        pin: onPinGlossary
          ? () => {
              onPinGlossary(entry);
              onClose();
            }
          : undefined,
      });
    }

    // 6. References (excluded when query expresses an explicit figure/table/equation/etc. asset intent)
    if (!intent.assetKind) {
      for (const ref of references) {
        const refTag = `[${ref.index}]`;
        const primary = ref.title ? `${refTag} ${ref.title}` : `${refTag} ${ref.rawText}`;
        const secondary = [ref.authors, ref.year, ref.rawText].filter(Boolean).join(' ');
        let score = trimmed ? fuzzyMatchScore(trimmed, primary, secondary) : 60;
        if (intent.referenceNumber) {
          const idxStr = String(ref.index);
          if (idxStr === intent.referenceNumber) {
            score = /^\[/.test(trimmed) || /^(?:ref|r|文献)/i.test(trimmed) ? 1080 : 860;
          } else if (idxStr.startsWith(intent.referenceNumber)) {
            score = Math.max(score, 740);
          }
        }
        if (score <= 0) continue;
        buckets.references.push({
          id: `ref-${ref.key}`,
          group: 'references',
          title: primary,
          subtitle: ref.authors ? `${ref.authors}${ref.year ? ` (${ref.year})` : ''}` : undefined,
          meta: t('reader.page', { page: ref.pageNumber }),
          score,
          icon: <BookOpen className="h-3.5 w-3.5 text-paper-muted" />,
          run: () => {
            onJumpPage?.(ref.pageNumber);
            onClose();
          },
          pin: onPinReference
            ? () => {
                onPinReference(ref);
                onClose();
              }
            : undefined,
        });
      }
    }

    // 7. Highlights & Annotations
    for (const hl of highlights) {
      const score = trimmed ? fuzzyMatchScore(trimmed, hl.text, hl.note ?? '') : 50;
      if (score <= 0) continue;
      buckets.highlights.push({
        id: `hl-${hl.id}`,
        group: 'highlights',
        title: hl.text,
        subtitle: hl.note,
        meta: t('reader.page', { page: hl.pageNumber }),
        highlightColor: hl.color,
        score,
        icon: <Highlighter className="h-3.5 w-3.5 text-paper-muted" />,
        run: () => {
          onJumpPage?.(hl.pageNumber, hl.rects[0]);
          onClose();
        },
      });
    }

    // 8. Full-Library FTS5 Hits (cross-paper search)
    if (trimmed && onOpenLibraryHit && libraryHits.length > 0) {
      libraryHits.forEach((hit, idx) => {
        buckets.library.push({
          id: `lib-${hit.paperHash}-${hit.sourceKind}-${hit.pageNumber ?? 'p'}-${idx}`,
          group: 'library',
          title: hit.fileName || t('canvas.scopeCross'),
          subtitleNode: renderFtsSnippet(hit.snippet),
          badge: t(ftsSourceLabelKey(hit.sourceKind)),
          meta: hit.pageNumber ? t('reader.page', { page: hit.pageNumber }) : undefined,
          score: 210 - idx * 4,
          icon: <Database className="h-3.5 w-3.5 text-paper-gold" />,
          run: () => {
            onClose();
            onOpenLibraryHit(hit);
          },
        });
      });
    }

    const perGroupCap: Record<GroupId, number> = trimmed
      ? {
          page: 1,
          actions: 12,
          assets: 10,
          outline: 8,
          glossary: 8,
          references: 10,
          highlights: 8,
          library: 8,
        }
      : {
          page: 1,
          actions: 14,
          assets: 6,
          outline: 6,
          glossary: 4,
          references: 4,
          highlights: 4,
          library: 0,
        };

    const groups: Array<{ id: GroupId; label: string; items: PaletteEntry[]; topScore: number }> = [];
    const groupLabels: Record<GroupId, string> = {
      page: t('palette.actions'),
      actions: t('palette.groupActions'),
      assets: t('palette.groupAssets'),
      outline: t('palette.groupOutline'),
      glossary: t('palette.groupGlossary'),
      references: t('palette.groupReferences'),
      highlights: t('palette.groupHighlights'),
      library: t('palette.groupLibrary'),
    };

    for (const id of DEFAULT_GROUP_ORDER) {
      const sorted = buckets[id]
        .sort((a, b) => b.score - a.score)
        .slice(0, perGroupCap[id]);
      if (sorted.length > 0) {
        groups.push({
          id,
          label: groupLabels[id],
          items: sorted,
          topScore: sorted[0].score,
        });
      }
    }

    // When a search query is active, surface whichever group has the strongest match first
    // so power-user shortcuts (`f2`, `t1`, `eq3`, `[14]`, `:8`) always sit at index 0.
    if (trimmed) {
      groups.sort((a, b) => b.topScore - a.topScore);
    }

    const flat: PaletteEntry[] = [];
    for (const g of groups) {
      for (const item of g.items) flat.push(item);
    }

    return { groups, flat };
  }, [
    query,
    onJumpPage,
    numPages,
    resolvedActions,
    assets,
    flatOutline,
    glossary,
    references,
    highlights,
    libraryHits,
    onClose,
    onPinAsset,
    onPinGlossary,
    onPinReference,
    onOpenLibraryHit,
    t,
  ]);

  const clampedIndex = grouped.flat.length > 0 ? Math.min(activeIndex, grouped.flat.length - 1) : -1;

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (clampedIndex >= 0) {
      itemRefs.current[clampedIndex]?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [clampedIndex]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (grouped.flat.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % grouped.flat.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + grouped.flat.length) % grouped.flat.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(grouped.flat.length - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = grouped.flat[clampedIndex];
      if (!chosen) return;
      if (event.shiftKey && chosen.pin) {
        chosen.pin();
      } else {
        chosen.run();
      }
    }
  };

  let runningIndex = -1;
  itemRefs.current.length = grouped.flat.length;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      titleId={titleId}
      className="mt-[10vh] w-[min(38rem,94vw)] overflow-hidden"
    >
      <div className="flex max-h-[72vh] flex-col text-paper-ink">
        <span id={titleId} className="sr-only">
          {t('palette.title')}
        </span>

        {open && askLibrary ? (
          <Suspense fallback={null}>
            <AskLibraryPanel
              paperHash={paperHash}
              onClose={onClose}
              onJump={(c) => {
                onOpenLibraryHit?.({
                  paperHash: c.paperHash,
                  fileName: c.paperTitle,
                  pageNumber: c.pageNumber,
                  assetId: c.assetId,
                  sourceKind: 'page_text',
                  snippet: c.excerpt,
                });
                onClose();
              }}
            />
          </Suspense>
        ) : (
          <>
        {/* Spotlight-style quiet optical search header */}
        <div className="flex items-center gap-2.5 border-b border-[color:var(--hairline)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-paper-gold" />
          <input
            ref={inputRef}
            autoFocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={
              clampedIndex >= 0 ? `${listboxId}-opt-${clampedIndex}` : undefined
            }
            aria-label={t('palette.title')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('palette.placeholder')}
            className="min-w-0 flex-1 bg-transparent text-sm text-paper-ink outline-none placeholder:text-paper-muted"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label={t('common.clear')}
              className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-md border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-1.5 py-0.5 font-mono text-[10px] text-paper-muted transition-colors hover:text-paper-ink"
          >
            Esc
          </button>
        </div>

        {/* Power-user syntax quick chips */}
        {!query && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[color:var(--hairline)] px-4 py-2 text-[11px] text-paper-muted">
            <Command className="h-3 w-3 shrink-0 text-paper-gold" />
            {(['f2', 't1', 'eq3', 'alg1', '[14]', ':8'] as const).map((token) => (
              <button
                key={token}
                type="button"
                tabIndex={-1}
                onClick={() => {
                  setQuery(token);
                  inputRef.current?.focus();
                }}
                className="rounded-md bg-[var(--hover-wash)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--amber-soft)] hover:text-paper-goldtext"
              >
                {token}
              </button>
            ))}
          </div>
        )}

        {/* Results listbox */}
        <div
          id={listboxId}
          role="listbox"
          aria-label={t('palette.title')}
          className="min-h-0 flex-1 overflow-y-auto p-2 pb-3 scroll-pb-3"
        >
          {grouped.flat.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-10 text-center">
              <FileText className="h-5 w-5 text-paper-muted/60" />
              <p className="text-xs text-paper-muted">{t('palette.empty')}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {grouped.groups.map((group) => (
                <section key={group.id} aria-label={group.label}>
                  <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-paper-muted">
                    {group.label}
                  </div>
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      runningIndex += 1;
                      const idx = runningIndex;
                      const active = idx === clampedIndex;
                      return (
                        <div
                          key={item.id}
                          id={`${listboxId}-opt-${idx}`}
                          ref={(node) => {
                            itemRefs.current[idx] = node;
                          }}
                          role="option"
                          aria-selected={active}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => item.run()}
                          className={clsx(
                            'flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors',
                            active
                              ? 'bg-[var(--amber-soft)] text-paper-ink'
                              : 'text-[var(--paper-ink-2)] hover:bg-[var(--hover-wash)] hover:text-paper-ink',
                          )}
                        >
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                            {item.highlightColor ? (
                              <span
                                data-ink={item.highlightColor}
                                className="highlight-swatch h-3 w-3 rounded-full"
                              />
                            ) : (
                              item.icon
                            )}
                          </span>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-paper-ink">
                                {item.title}
                              </span>
                              {item.badge && (
                                <span
                                  className={clsx(
                                    'shrink-0 rounded bg-[var(--hover-wash)] px-1.5 py-0.5 text-[10px]',
                                    active ? 'text-[var(--paper-ink-2)]' : 'text-paper-muted',
                                  )}
                                >
                                  {item.badge}
                                </span>
                              )}
                            </div>
                            {(item.subtitleNode ?? item.subtitle) && (
                              <p
                                className={clsx(
                                  'mt-0.5 truncate text-[11px]',
                                  active ? 'text-[var(--paper-ink-2)]' : 'text-paper-muted',
                                )}
                              >
                                {item.subtitleNode ?? item.subtitle}
                              </p>
                            )}
                          </div>

                          {item.meta && (
                            <span
                              className={clsx(
                                'shrink-0 font-mono text-[11px]',
                                active ? 'text-[var(--paper-ink-2)]' : 'text-paper-muted',
                              )}
                            >
                              {item.meta}
                            </span>
                          )}

                          {item.shortcut && (
                            <kbd
                              className={clsx(
                                'shrink-0 rounded-md border bg-[var(--hover-wash)] px-1.5 py-0.5 font-mono text-[10px]',
                                active
                                  ? 'border-[color:var(--hairline-strong)] text-[var(--paper-ink-2)]'
                                  : 'border-[color:var(--hairline)] text-paper-muted',
                              )}
                            >
                              {item.shortcut}
                            </kbd>
                          )}

                          {item.pin && (
                            <button
                              type="button"
                              tabIndex={-1}
                              onClick={(e) => {
                                e.stopPropagation();
                                item.pin?.();
                              }}
                              title={t('common.pin')}
                              aria-label={t('common.pin')}
                              className="shrink-0 rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-goldtext"
                            >
                              <Pin className="h-3.5 w-3.5" />
                            </button>
                          )}

                          {active && !item.shortcut && (
                            <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>

        {/* Footer keyboard legend */}
        <div className="flex items-center justify-between gap-2 border-t border-[color:var(--hairline)] px-4 py-2 text-[11px] text-paper-muted">
          {desktopAdapter.isDesktop() && <button type="button" className="font-medium text-paper-goldtext" onClick={()=>setAskLibrary(true)}>{t('intelligence.ask')}</button>}
          <span>{t('palette.keys')}</span>
          <span className="font-mono text-[10px]">↑ / ↓</span>
        </div>
          </>
        )}
      </div>
    </ModalDialog>
  );
}
