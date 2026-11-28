import { create } from 'zustand';
import type { TranslatedBlock } from '../engine/pdfParagraphs';

export interface TabTranslationState {
  blocksByPage: Record<number, TranslatedBlock[]>;
  donePages: number;
  running: boolean;
  error: string | null;
  profileSig: string;
}

export const EMPTY_TAB_TRANSLATION_STATE: TabTranslationState = {
  blocksByPage: {},
  donePages: 0,
  running: false,
  error: null,
  profileSig: '',
};

interface TranslationStoreState {
  byTab: Record<string, TabTranslationState>;
  getTabState: (tabId: string) => TabTranslationState;
  setPageBlocks: (tabId: string, pageNumber: number, blocks: TranslatedBlock[]) => void;
  patchTabState: (tabId: string, patch: Partial<TabTranslationState>) => void;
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

  patchTabState: (tabId, patch) =>
    set((state) => {
      const prev = state.byTab[tabId] ?? EMPTY_TAB_TRANSLATION_STATE;
      return {
        byTab: {
          ...state.byTab,
          [tabId]: { ...prev, ...patch },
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
