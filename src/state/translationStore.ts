import { create } from 'zustand';
import type { TranslatedBlock } from '../engine/pdfParagraphs';

export interface TranslationProgress {
  pipelinePhase: 'idle' | 'terms' | 'streaming' | 'polishing' | 'done';
  activeDomains: import('../domain/desktop').DomainCandidate[];
  streamingBlocks: Record<string, string>;
  polishedCount: number;
  draftCount: number;
}

export interface TabTranslationState extends TranslationProgress {
  blocksByPage: Record<number, TranslatedBlock[]>;
  donePages: number;
  donePageNumbers: number[];
  running: boolean;
  error: string | null;
  profileSig: string;
  activePage: number;
}

export const EMPTY_TAB_TRANSLATION_STATE: TabTranslationState = {
  pipelinePhase: 'idle',
  activeDomains: [],
  streamingBlocks: {},
  polishedCount: 0,
  draftCount: 0,
  blocksByPage: {},
  donePages: 0,
  donePageNumbers: [],
  running: false,
  error: null,
  profileSig: '',
  activePage: 1,
};

interface TranslationStoreState {
  byTab: Record<string, TabTranslationState>;
  getTabState: (tabId: string) => TabTranslationState;
  setPageBlocks: (tabId: string, pageNumber: number, blocks: TranslatedBlock[]) => void;
  updateBlock: (
    tabId: string,
    pageNumber: number,
    blockId: string,
    updater: (block: TranslatedBlock) => TranslatedBlock,
  ) => void;
  markPageDone: (tabId: string, pageNumber: number) => void;
  setActivePage: (tabId: string, pageNumber: number) => void;
  patchTabState: (tabId: string, patch: Partial<TabTranslationState>) => void;
  resetTabCache: (tabId: string, profileSig?: string) => void;
  clearTabTranslation: (tabId: string) => void;
  clearAllTranslations: () => void;
}

export const useTranslationStore = create<TranslationStoreState>((set, get) => ({
  byTab: {},

  getTabState: (tabId) => get().byTab[tabId] ?? EMPTY_TAB_TRANSLATION_STATE,

  setPageBlocks: (tabId, pageNumber, blocks) =>
    set((state) => {
      const prev = state.byTab[tabId] ?? EMPTY_TAB_TRANSLATION_STATE;
      return {
        byTab: {
          ...state.byTab,
          [tabId]: {
            ...prev,
            blocksByPage: {
              ...prev.blocksByPage,
              [pageNumber]: blocks,
            },
          },
        },
      };
    }),

  updateBlock: (tabId, pageNumber, blockId, updater) =>
    set((state) => {
      const prev = state.byTab[tabId];
      const pageBlocks = prev?.blocksByPage[pageNumber];
      if (!prev || !pageBlocks) return state;
      let changed = false;
      const nextBlocks = pageBlocks.map((block) => {
        if (block.id !== blockId) return block;
        const updated = updater(block);
        if (updated !== block) changed = true;
        return updated;
      });
      if (!changed) return state;
      return {
        byTab: {
          ...state.byTab,
          [tabId]: {
            ...prev,
            blocksByPage: {
              ...prev.blocksByPage,
              [pageNumber]: nextBlocks,
            },
          },
        },
      };
    }),

  markPageDone: (tabId, pageNumber) =>
    set((state) => {
      const prev = state.byTab[tabId] ?? EMPTY_TAB_TRANSLATION_STATE;
      if (prev.donePageNumbers.includes(pageNumber)) return state;
      const donePageNumbers = [...prev.donePageNumbers, pageNumber].sort((a, b) => a - b);
      return {
        byTab: {
          ...state.byTab,
          [tabId]: {
            ...prev,
            donePageNumbers,
            donePages: donePageNumbers.length,
          },
        },
      };
    }),

  setActivePage: (tabId, pageNumber) =>
    set((state) => {
      const prev = state.byTab[tabId] ?? EMPTY_TAB_TRANSLATION_STATE;
      if (prev.activePage === pageNumber && tabId in state.byTab) return state;
      return {
        byTab: {
          ...state.byTab,
          [tabId]: {
            ...prev,
            activePage: pageNumber,
          },
        },
      };
    }),

  patchTabState: (tabId, patch) =>
    set((state) => {
      const hasEntry = tabId in state.byTab;
      const prev = state.byTab[tabId] ?? EMPTY_TAB_TRANSLATION_STATE;
      const next: TabTranslationState = { ...prev, ...patch };
      if (patch.donePageNumbers && patch.donePages === undefined) {
        next.donePages = patch.donePageNumbers.length;
      }
      if (hasEntry && (Object.keys(next) as (keyof TabTranslationState)[]).every(key => prev[key] === next[key])) {
        return state;
      }
      return {
        byTab: {
          ...state.byTab,
          [tabId]: next,
        },
      };
    }),

  resetTabCache: (tabId, profileSig) =>
    set((state) => {
      const prev = state.byTab[tabId] ?? EMPTY_TAB_TRANSLATION_STATE;
      return {
        byTab: {
          ...state.byTab,
          [tabId]: {
            ...EMPTY_TAB_TRANSLATION_STATE,
            blocksByPage: {},
            donePages: 0,
            donePageNumbers: [],
            running: false,
            error: null,
            profileSig: profileSig ?? prev.profileSig,
            activePage: prev.activePage,
          },
        },
      };
    }),

  clearTabTranslation: (tabId) =>
    set((state) => {
      if (!(tabId in state.byTab)) return state;
      const next = { ...state.byTab };
      delete next[tabId];
      return { byTab: next };
    }),

  clearAllTranslations: () => set({ byTab: {} }),
}));
