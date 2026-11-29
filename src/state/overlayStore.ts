import { create } from 'zustand';
import type {
  ExplainTargetRequest,
  LightboxPayload as BaseLightboxPayload,
} from '../domain/desktop';
import type { DisplayMessage } from '../i18n/types';

export type LightboxPayload = BaseLightboxPayload & {
  kind?: string;
};

export interface ToastItem {
  id: number;
  notice: DisplayMessage;
  action?: { label: DisplayMessage; run: () => void };
}

interface OverlayState {
  toast: ToastItem | null;
  translateSettingsOpen: boolean;
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  backupOpen: boolean;
  explainRequest: ExplainTargetRequest | null;
  lightboxItem: LightboxPayload | null;

  showToast: (notice: DisplayMessage, action?: { label: DisplayMessage; run: () => void }) => void;
  clearToast: () => void;
  setTranslateSettingsOpen: (open: boolean) => void;
  setPaletteOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setBackupOpen: (open: boolean) => void;
  setExplainRequest: (request: ExplainTargetRequest | null) => void;
  setLightboxItem: (item: LightboxPayload | null) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 0;

export const useOverlayStore = create<OverlayState>((set) => ({
  toast: null,
  translateSettingsOpen: false,
  paletteOpen: false,
  shortcutsOpen: false,
  backupOpen: false,
  explainRequest: null,
  lightboxItem: null,

  showToast: (notice, action) => {
    if (toastTimer) clearTimeout(toastTimer);
    const id = ++toastSeq;
    set({ toast: { id, notice, action } });
    toastTimer = setTimeout(
      () =>
        set((state) => (state.toast?.id === id ? { toast: null } : state)),
      action ? 6000 : 2000,
    );
  },
  clearToast: () => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: null });
  },
  setTranslateSettingsOpen: (translateSettingsOpen) => set({ translateSettingsOpen }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setBackupOpen: (backupOpen) => set({ backupOpen }),
  setExplainRequest: (explainRequest) => set({ explainRequest }),
  setLightboxItem: (lightboxItem) => set({ lightboxItem }),
}));
