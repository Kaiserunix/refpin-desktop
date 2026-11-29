import { create } from 'zustand';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { buildBacklinksMap, glossaryPinId } from '../engine/backlinks';
import type { ParsePaperResult } from '../engine/parsePaper';
import { t } from '../i18n/core';
import type {
  PaperTabSession,
  PaperTermRecord,
  PersistedTabDescriptor,
  TermLookupPayload,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import type {
  GlossaryEntry,
  Highlight,
  HighlightSelection,
  JumpPosition,
  NormalizedRect,
  PageLayoutZones,
  PaperAsset,
  PersistedPinnedItem,
  PinnedItem,
  ReferenceEntry,
} from '../types/paper';
import { useTranslationStore } from './translationStore';

export const clampScale = (scale: number) =>
  Math.min(3.0, Math.max(0.5, Number(scale.toFixed(2))));

const OPEN_TABS_KV_KEY = 'session.openTabs.v1';

export function reorderPins(items: PinnedItem[], id: string, delta: number): PinnedItem[] {
  const index = items.findIndex((item) => item.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function createEmptyTab(init: {
  id: string;
  fileName: string;
  filePath?: string | null;
  sampleId?: string | null;
}): PaperTabSession {
  return {
    id: init.id,
    fileName: init.fileName,
    filePath: init.filePath ?? null,
    sampleId: init.sampleId ?? null,
    paperHash: null,
    pdfDoc: null,
    numPages: 0,
    currentPage: 1,
    scale: 1.25,
    scrollTop: 0,
    isOpening: true,
    isParsing: false,
    parseProgress: 0,
    error: null,
    isImageOnly: false,
    outline: [],
    assetsMap: {},
    referencesMap: {},
    citationsByPage: {},
    glossaryMap: {},
    glossaryMentionsByPage: {},
    backlinksMap: {},
    refRange: null,
    docIsTwoCol: undefined,
    zonesByPage: undefined,
    pinnedItems: [],
    highlights: [],
    jumpHistory: [],
    historyCursor: 0,
    historyVisible: false,
    activeTermLookup: null,
    termHistory: [],
    paperTerms: [],
  };
}

function persistOpenTabList(tabs: PaperTabSession[], activeTabId: string | null) {
  const persistable = tabs.filter((tab) => tab.filePath || tab.sampleId);
  const descriptors: PersistedTabDescriptor[] = persistable.map((tab) => ({
    filePath: tab.filePath,
    sampleId: tab.sampleId,
    fileName: tab.fileName,
    paperHash: tab.paperHash,
  }));
  const activeIndex = activeTabId
    ? persistable.findIndex((tab) => tab.id === activeTabId)
    : -1;
  void desktopAdapter
    .setKv(OPEN_TABS_KV_KEY, { tabs: descriptors, activeIndex })
    .catch(() => {});
}

export interface CreateTabOptions {
  fileName: string;
  filePath?: string | null;
  sampleId?: string | null;
  activate?: boolean;
  persist?: boolean;
}

export interface HighlightPatch {
  color?: Highlight['color'];
  note?: string;
}

interface TabsState {
  tabs: PaperTabSession[];
  activeTabId: string | null;

  createTab: (init: CreateTabOptions) => string;
  activateTab: (tabId: string | null) => void;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (keepTabId: string) => void;
  findTabBySource: (filePath?: string | null, sampleId?: string | null) => PaperTabSession | undefined;

  installDocument: (
    tabId: string,
    payload: {
      pdfDoc: PDFDocumentProxy;
      paperHash: string;
      fileName: string;
      filePath?: string | null;
      initialPage?: number;
      initialScrollTop?: number;
      initialScale?: number;
      pins?: PersistedPinnedItem[];
      highlights?: Highlight[];
      skipPersist?: boolean;
    },
  ) => void;
  setTabError: (tabId: string, error: string | null) => void;
  setTabParsing: (tabId: string, isParsing: boolean, progress?: number) => void;
  setTabParseResult: (tabId: string, result: ParsePaperResult) => void;
  restoreTabPinPreview: (tabId: string, pinId: string, cropRect: NormalizedRect, imageUrl?: string) => void;

  setTabViewport: (tabId: string, patch: { currentPage?: number; scale?: number; scrollTop?: number }) => void;

  pinAsset: (tabId: string, asset: PaperAsset) => boolean;
  pinReference: (tabId: string, reference: ReferenceEntry) => boolean;
  pinGlossary: (tabId: string, entry: GlossaryEntry) => boolean;
  pinSnip: (
    tabId: string,
    input: { pageNumber: number; cropRect: NormalizedRect; imageUrl: string; title?: string },
  ) => void;
  unpinItem: (tabId: string, id: string) => void;
  updatePinnedCrop: (tabId: string, id: string, cropRect: NormalizedRect, imageUrl: string) => void;
  resetPinnedCrop: (tabId: string, id: string, fallbackImageUrl?: string) => void;
  togglePinCollapse: (tabId: string, id: string) => void;
  renamePinnedItem: (tabId: string, pinId: string, nextTitle: string) => void;
  movePinnedItem: (tabId: string, id: string, delta: -1 | 1) => void;
  clearPinnedItems: (tabId: string) => PinnedItem[];
  restorePinnedItems: (tabId: string, items: PinnedItem[]) => void;

  addHighlights: (tabId: string, pages: HighlightSelection[], color: Highlight['color'], note?: string) => void;
  editHighlight: (tabId: string, id: string, color: Highlight['color'], note?: string) => void;
  updateHighlight: (tabId: string, id: string, patch: HighlightPatch) => void;
  deleteHighlight: (tabId: string, id: string) => void;
  removeHighlight: (tabId: string, id: string) => void;
  restoreHighlight: (tabId: string, item: Highlight) => void;

  recordJump: (tabId: string, origin: JumpPosition, target: JumpPosition) => void;
  navigateHistory: (tabId: string, direction: 'back' | 'forward') => JumpPosition | undefined;
  dismissHistory: (tabId: string) => void;

  inspectTerm: (tabId: string, payload: TermLookupPayload) => void;
  clearActiveTerm: (tabId: string) => void;

  setPaperTerms: (tabId: string, terms: PaperTermRecord[]) => void;
  upsertPaperTermLocal: (tabId: string, record: PaperTermRecord) => void;
  deletePaperTermLocal: (tabId: string, term: string) => void;
  setPageLayoutZones: (tabId: string, pageNumber: number, pageZones: PageLayoutZones) => void;
}

function updateTabInList(
  tabs: PaperTabSession[],
  tabId: string,
  updater: (tab: PaperTabSession) => PaperTabSession,
): PaperTabSession[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    const updated = updater(tab);
    if (updated !== tab) changed = true;
    return updated;
  });
  return changed ? next : tabs;
}

let tabCounter = 0;

export const useTabsStore = create<TabsState>((set, get) => ({
  tabs: [],
  activeTabId: null,

  createTab: (init) => {
    const id = `tab-${Date.now()}-${++tabCounter}`;
    const tab = createEmptyTab({
      id,
      fileName: init.fileName,
      filePath: init.filePath,
      sampleId: init.sampleId,
    });
    const shouldActivate = init.activate ?? true;
    const shouldPersist = init.persist ?? true;
    set((state) => {
      const tabs = [...state.tabs, tab];
      const nextActive = shouldActivate ? id : state.activeTabId;
      if (shouldPersist) {
        persistOpenTabList(tabs, nextActive);
      }
      return { tabs, activeTabId: nextActive };
    });
    return id;
  },

  activateTab: (activeTabId) => {
    set({ activeTabId });
    persistOpenTabList(get().tabs, activeTabId);
  },

  closeTab: (tabId) => {
    const { tabs, activeTabId } = get();
    const index = tabs.findIndex((item) => item.id === tabId);
    if (index < 0) return;
    const target = tabs[index];
    if (target.pdfDoc) {
      void target.pdfDoc.destroy().catch(() => {});
    }
    useTranslationStore.getState().clearTabTranslation(tabId);
    const nextTabs = tabs.filter((item) => item.id !== tabId);
    let nextActive = activeTabId;
    if (activeTabId === tabId) {
      nextActive = nextTabs[index]?.id ?? nextTabs[index - 1]?.id ?? null;
    }
    set({ tabs: nextTabs, activeTabId: nextActive });
    persistOpenTabList(nextTabs, nextActive);
  },

  closeOtherTabs: (keepTabId) => {
    const { tabs } = get();
    const keep = tabs.find((item) => item.id === keepTabId);
    if (!keep) return;
    const translationStore = useTranslationStore.getState();
    for (const tab of tabs) {
      if (tab.id === keepTabId) continue;
      if (tab.pdfDoc) {
        void tab.pdfDoc.destroy().catch(() => {});
      }
      translationStore.clearTabTranslation(tab.id);
    }
    const nextTabs = [keep];
    set({ tabs: nextTabs, activeTabId: keepTabId });
    persistOpenTabList(nextTabs, keepTabId);
  },

  findTabBySource: (filePath, sampleId) => {
    const { tabs } = get();
    if (filePath) return tabs.find((tab) => tab.filePath === filePath);
    if (sampleId) return tabs.find((tab) => tab.sampleId === sampleId);
    return undefined;
  },

  installDocument: (tabId, payload) => {
    set((state) => {
      const tabs = updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        pdfDoc: payload.pdfDoc,
        paperHash: payload.paperHash,
        fileName: payload.fileName,
        filePath: payload.filePath !== undefined ? payload.filePath : tab.filePath,
        numPages: payload.pdfDoc.numPages,
        currentPage: Math.min(
          payload.pdfDoc.numPages,
          Math.max(1, payload.initialPage ?? 1),
        ),
        scrollTop: payload.initialScrollTop ?? 0,
        scale: payload.initialScale ? clampScale(payload.initialScale) : tab.scale,
        isOpening: false,
        error: null,
        highlights: payload.highlights ?? [],
        pinnedItems: (payload.pins ?? []).map((item) => ({
          ...item,
          previewStatus:
            item.kind !== 'reference' && item.kind !== 'glossary' && item.cropRect
              ? 'restoring'
              : undefined,
        })),
      }));
      if (!payload.skipPersist) {
        persistOpenTabList(tabs, state.activeTabId);
      }
      return { tabs };
    });
  },

  setTabError: (tabId, error) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        isOpening: false,
        isParsing: false,
        error,
      })),
    })),

  setTabParsing: (tabId, isParsing, progress) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        isParsing,
        parseProgress: progress !== undefined ? Math.min(100, Math.max(0, progress)) : tab.parseProgress,
      })),
    })),

  setTabParseResult: (tabId, result) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        outline: result.outline ?? [],
        assetsMap: result.assetsMap,
        referencesMap: result.referencesMap,
        citationsByPage: result.citationsByPage,
        glossaryMap: result.glossaryMap ?? {},
        glossaryMentionsByPage: result.glossaryMentionsByPage ?? {},
        isImageOnly: result.isImageOnly ?? false,
        refRange: result.refRange ?? null,
        docIsTwoCol: result.docIsTwoCol,
        zonesByPage: result.zonesByPage,
        backlinksMap:
          result.backlinksMap ??
          buildBacklinksMap(result.citationsByPage, result.glossaryMentionsByPage),
      })),
    })),

  restoreTabPinPreview: (tabId, pinId, cropRect, imageUrl) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        pinnedItems: tab.pinnedItems.map((item) =>
          item.id === pinId && item.cropRect === cropRect && item.previewStatus === 'restoring'
            ? { ...item, imageUrl, previewStatus: imageUrl ? undefined : 'unavailable' }
            : item,
        ),
      })),
    })),

  setTabViewport: (tabId, patch) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (tab) => ({
        ...tab,
        currentPage: patch.currentPage ?? tab.currentPage,
        scale: patch.scale !== undefined ? clampScale(patch.scale) : tab.scale,
        scrollTop: patch.scrollTop ?? tab.scrollTop,
      })),
    })),

  pinAsset: (tabId, asset) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || tab.pinnedItems.some((item) => item.id === asset.key)) return false;
    const item: PinnedItem = {
      id: asset.key,
      kind: asset.kind,
      title: asset.label,
      subtitle: asset.caption,
      pageNumber: asset.pageNumber,
      imageUrl: asset.imageUrl,
      cropRect: asset.cropRect,
      originalCropRect: asset.cropRect,
      originalImageUrl: asset.imageUrl,
      createdAt: Date.now(),
    };
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return true;
  },

  pinReference: (tabId, reference) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || tab.pinnedItems.some((item) => item.id === reference.key)) return false;
    const item: PinnedItem = {
      id: reference.key,
      kind: 'reference',
      automaticTitle: !reference.title,
      title: reference.title || t('reference.number', { index: reference.index }),
      subtitle: reference.authors,
      pageNumber: reference.pageNumber,
      reference,
      createdAt: Date.now(),
    };
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return true;
  },

  pinGlossary: (tabId, entry) => {
    const id = glossaryPinId(entry.term);
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || tab.pinnedItems.some((item) => item.id === id)) return false;
    const item: PinnedItem = {
      id,
      kind: 'glossary',
      title: entry.term,
      subtitle: entry.expansion,
      textPreview: entry.contextSentence,
      pageNumber: entry.definedPage,
      cropRect: entry.definedRect,
      createdAt: Date.now(),
    };
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
    return true;
  },

  pinSnip: (tabId, { pageNumber, cropRect, imageUrl, title }) => {
    const item: PinnedItem = {
      id: `snip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: 'snip',
      automaticTitle: !title,
      title: title || t('snip.pageTitle', { page: pageNumber }),
      pageNumber,
      imageUrl,
      cropRect,
      originalCropRect: cropRect,
      originalImageUrl: imageUrl,
      createdAt: Date.now(),
    };
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = [item, ...current.pinnedItems];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
  },

  unpinItem: (tabId, id) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.filter((item) => item.id !== id);
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    })),

  updatePinnedCrop: (tabId, id, cropRect, imageUrl) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.map((item) =>
          item.id === id
            ? {
                ...item,
                originalCropRect: item.originalCropRect ?? item.cropRect,
                originalImageUrl:
                  item.originalImageUrl ?? (item.originalCropRect ? undefined : item.imageUrl),
                cropRect,
                imageUrl,
              }
            : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return {
          ...current,
          pinnedItems: nextPins,
          assetsMap: current.assetsMap[id]
            ? { ...current.assetsMap, [id]: { ...current.assetsMap[id], cropRect, imageUrl } }
            : current.assetsMap,
        };
      }),
    })),

  resetPinnedCrop: (tabId, id, fallbackImageUrl) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const target = current.pinnedItems.find((item) => item.id === id);
        if (!target?.originalCropRect) return current;
        const rect = target.originalCropRect;
        const img = target.originalImageUrl ?? fallbackImageUrl ?? target.imageUrl;
        const nextPins = current.pinnedItems.map((item) =>
          item.id === id ? { ...item, cropRect: rect, imageUrl: img, originalImageUrl: img } : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return {
          ...current,
          pinnedItems: nextPins,
          assetsMap: current.assetsMap[id]
            ? { ...current.assetsMap, [id]: { ...current.assetsMap[id], cropRect: rect, imageUrl: img } }
            : current.assetsMap,
        };
      }),
    })),

  togglePinCollapse: (tabId, id) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.map((item) =>
          item.id === id ? { ...item, collapsed: !item.collapsed } : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    })),

  renamePinnedItem: (tabId, pinId, nextTitle) => {
    const trimmed = nextTitle.trim();
    if (!trimmed) return;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = current.pinnedItems.map((item) =>
          item.id === pinId ? { ...item, title: trimmed, automaticTitle: false } : item,
        );
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    }));
  },

  movePinnedItem: (tabId, id, delta) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const nextPins = reorderPins(current.pinnedItems, id, delta);
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, nextPins);
        return { ...current, pinnedItems: nextPins };
      }),
    })),

  clearPinnedItems: (tabId) => {
    const previous = get().tabs.find((item) => item.id === tabId)?.pinnedItems ?? [];
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, []);
        return { ...current, pinnedItems: [] };
      }),
    }));
    return previous;
  },

  restorePinnedItems: (tabId, items) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const merged = [
          ...items,
          ...current.pinnedItems.filter((p) => !items.some((old) => old.id === p.id)),
        ];
        if (current.paperHash) void desktopAdapter.savePins(current.paperHash, merged);
        return { ...current, pinnedItems: merged };
      }),
    })),

  addHighlights: (tabId, pages, color, note) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const now = Date.now();
        const added: Highlight[] = pages.map((page) => ({
          ...page,
          id: crypto.randomUUID?.() ?? `hl-${now}-${Math.random().toString(36).slice(2, 7)}`,
          color,
          note,
          createdAt: now,
          updatedAt: now,
        }));
        const next = [...current.highlights, ...added];
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  editHighlight: (tabId, id, color, note) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const next = current.highlights.map((h) =>
          h.id === id ? { ...h, color, note, updatedAt: Date.now() } : h,
        );
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  updateHighlight: (tabId, id, patch) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        let matched = false;
        const next = current.highlights.map((h) => {
          if (h.id !== id) return h;
          matched = true;
          return {
            ...h,
            ...(patch.color !== undefined ? { color: patch.color } : {}),
            ...(patch.note !== undefined ? { note: patch.note } : {}),
            updatedAt: Date.now(),
          };
        });
        if (!matched) return current;
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  deleteHighlight: (tabId, id) => {
    get().removeHighlight(tabId, id);
  },

  removeHighlight: (tabId, id) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const next = current.highlights.filter((h) => h.id !== id);
        if (next.length === current.highlights.length) return current;
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  restoreHighlight: (tabId, item) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        if (current.highlights.some((h) => h.id === item.id)) return current;
        const next = [...current.highlights, item];
        if (current.paperHash) void desktopAdapter.saveHighlights(current.paperHash, next);
        return { ...current, highlights: next };
      }),
    })),

  recordJump: (tabId, origin, target) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const jumpHistory = [
          ...current.jumpHistory.slice(0, current.historyCursor),
          { origin, target },
        ].slice(-20);
        return {
          ...current,
          jumpHistory,
          historyCursor: jumpHistory.length,
          historyVisible: true,
        };
      }),
    })),

  navigateHistory: (tabId, direction) => {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab) return undefined;
    const back = direction === 'back';
    const step = tab.jumpHistory[back ? tab.historyCursor - 1 : tab.historyCursor];
    if (!step) return undefined;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        historyCursor: current.historyCursor + (back ? -1 : 1),
        historyVisible: true,
      })),
    }));
    return back ? step.origin : step.target;
  },

  dismissHistory: (tabId) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        historyVisible: false,
      })),
    })),

  inspectTerm: (tabId, payload) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const deduped = current.termHistory.filter((item) => item.key !== payload.key);
        const termHistory = [payload, ...deduped].slice(0, 24);
        return {
          ...current,
          activeTermLookup: payload,
          termHistory,
        };
      }),
    })),

  clearActiveTerm: (tabId) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) =>
        current.activeTermLookup === null
          ? current
          : {
              ...current,
              activeTermLookup: null,
            },
      ),
    })),

  setPaperTerms: (tabId, paperTerms) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        paperTerms,
      })),
    })),

  upsertPaperTermLocal: (tabId, record) => {
    const stamped: PaperTermRecord = {
      ...record,
      term: record.term.trim(),
      translation: record.translation.trim(),
      updatedAt: record.updatedAt > 0 ? record.updatedAt : Date.now(),
    };
    if (!stamped.term || !stamped.translation) return;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => {
        const rest = (current.paperTerms ?? []).filter(
          (item) => item.term.toLowerCase() !== stamped.term.toLowerCase(),
        );
        return {
          ...current,
          paperTerms: [stamped, ...rest],
        };
      }),
    }));
    if (stamped.paperHash) {
      void desktopAdapter.upsertPaperTerm(stamped).catch(() => {});
    }
  },

  deletePaperTermLocal: (tabId, term) => {
    const trimmed = term.trim();
    if (!trimmed) return;
    const targetTab = get().tabs.find((item) => item.id === tabId);
    const matched = (targetTab?.paperTerms ?? []).find(
      (item) => item.term.toLowerCase() === trimmed.toLowerCase(),
    );
    const exactKey = matched?.term ?? trimmed;
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        paperTerms: (current.paperTerms ?? []).filter(
          (item) => item.term.toLowerCase() !== trimmed.toLowerCase(),
        ),
      })),
    }));
    if (targetTab?.paperHash) {
      void desktopAdapter.deletePaperTerm(targetTab.paperHash, exactKey).catch(() => {});
    }
  },

  setPageLayoutZones: (tabId, pageNumber, pageZones) =>
    set((state) => ({
      tabs: updateTabInList(state.tabs, tabId, (current) => ({
        ...current,
        zonesByPage: {
          ...(current.zonesByPage ?? {}),
          [pageNumber]: pageZones,
        },
      })),
    })),
}));

export async function loadSavedSessionTabs(): Promise<{
  tabs: PersistedTabDescriptor[];
  activeIndex: number;
}> {
  const saved = await desktopAdapter.getKv<{
    tabs?: PersistedTabDescriptor[];
    activeIndex?: number;
  }>(OPEN_TABS_KV_KEY);
  const tabs = Array.isArray(saved?.tabs)
    ? saved.tabs.filter((desc): desc is PersistedTabDescriptor =>
        Boolean(desc && (desc.filePath || desc.sampleId) && typeof desc.fileName === 'string'),
      )
    : [];
  if (tabs.length === 0) {
    return { tabs: [], activeIndex: -1 };
  }
  const rawIndex = saved?.activeIndex;
  if (typeof rawIndex !== 'number' || !Number.isFinite(rawIndex)) {
    return { tabs, activeIndex: 0 };
  }
  if (rawIndex < 0) {
    return { tabs, activeIndex: -1 };
  }
  return {
    tabs,
    activeIndex: Math.min(tabs.length - 1, Math.trunc(rawIndex)),
  };
}
