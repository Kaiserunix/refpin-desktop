import { create } from 'zustand';
import type { DrawerSection } from '../domain/desktop';

interface LayoutState {
  drawerOpen: boolean;
  drawerSection: DrawerSection;
  dockCollapsed: boolean;
  dockWidth: number;
  bilingualWidth: number;
  snipMode: boolean;

  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
  setDrawerSection: (section: DrawerSection) => void;
  toggleDrawerSection: (section: DrawerSection) => void;
  setDockCollapsed: (collapsed: boolean) => void;
  toggleDockCollapsed: () => void;
  commitDockWidth: (width: number) => void;
  commitBilingualWidth: (width: number) => void;
  setSnipMode: (on: boolean) => void;
  toggleSnipMode: () => void;
}

const LAYOUT_KEY = 'refpin.desktop.layout.v1';

function loadLayout() {
  const defaults = { dockWidth: 340, bilingualWidth: 440, dockCollapsed: false };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<typeof defaults>;
    return {
      dockWidth: Math.min(620, Math.max(240, Math.round(parsed.dockWidth ?? defaults.dockWidth))),
      bilingualWidth: Math.min(
        760,
        Math.max(300, Math.round(parsed.bilingualWidth ?? defaults.bilingualWidth)),
      ),
      dockCollapsed: parsed.dockCollapsed === true,
    };
  } catch {
    return defaults;
  }
}

function saveLayout(dockWidth: number, bilingualWidth: number, dockCollapsed: boolean) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify({ dockWidth, bilingualWidth, dockCollapsed }),
    );
  } catch {
    // Ignore storage errors
  }
}

const initial = loadLayout();

export const useLayoutStore = create<LayoutState>((set, get) => ({
  drawerOpen: false,
  drawerSection: 'assets',
  dockCollapsed: initial.dockCollapsed,
  dockWidth: initial.dockWidth,
  bilingualWidth: initial.bilingualWidth,
  snipMode: false,

  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  toggleDrawer: () => set((state) => ({ drawerOpen: !state.drawerOpen })),
  setDrawerSection: (drawerSection) => set({ drawerSection }),
  toggleDrawerSection: (section) =>
    set((state) =>
      state.drawerOpen && state.drawerSection === section
        ? { drawerOpen: false }
        : { drawerOpen: true, drawerSection: section },
    ),
  setDockCollapsed: (dockCollapsed) => {
    set({ dockCollapsed });
    saveLayout(get().dockWidth, get().bilingualWidth, dockCollapsed);
  },
  toggleDockCollapsed: () => {
    const next = !get().dockCollapsed;
    set({ dockCollapsed: next });
    saveLayout(get().dockWidth, get().bilingualWidth, next);
  },
  commitDockWidth: (width) => {
    const clamped = Math.min(620, Math.max(240, Math.round(width)));
    set({ dockWidth: clamped });
    saveLayout(clamped, get().bilingualWidth, get().dockCollapsed);
  },
  commitBilingualWidth: (width) => {
    const clamped = Math.min(760, Math.max(300, Math.round(width)));
    set({ bilingualWidth: clamped });
    saveLayout(get().dockWidth, clamped, get().dockCollapsed);
  },
  setSnipMode: (snipMode) => set({ snipMode }),
  toggleSnipMode: () => set((state) => ({ snipMode: !state.snipMode })),
}));
