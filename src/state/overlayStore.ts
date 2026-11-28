import { create } from 'zustand';
import type { DisplayMessage } from '../i18n/types';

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

  showToast: (notice: DisplayMessage, action?: { label: DisplayMessage; run: () => void }) => void;
  clearToast: () => void;
  setTranslateSettingsOpen: (open: boolean) => void;
  setPaletteOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 0;

export const useOverlayStore = create<OverlayState>((set) => ({
  toast: null,
  translateSettingsOpen: false,
  paletteOpen: false,
  shortcutsOpen: false,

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
}));
