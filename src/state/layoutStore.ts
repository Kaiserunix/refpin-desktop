import { create } from 'zustand';
import type { DrawerSection, ReaderSourceMode, RightSidebarTab } from '../domain/desktop';

interface LayoutState {
  drawerOpen: boolean;
  drawerSection: DrawerSection;
  dockCollapsed: boolean;
  dockWidth: number;
  bilingualWidth: number;
  snipMode: boolean;
  rightSidebarTab: RightSidebarTab;
  readerSourceMode: ReaderSourceMode;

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
  setRightSidebarTab: (tab: RightSidebarTab) => void;
  openTermSidebar: () => void;
  setReaderSourceMode: (mode: ReaderSourceMode) => void;
}

interface PersistedLayout {
  dockWidth: number;
  bilingualWidth: number;
  dockCollapsed: boolean;
  rightSidebarTab: RightSidebarTab;
  readerSourceMode: ReaderSourceMode;
}

const LAYOUT_KEY = 'refpin.desktop.layout.v1';

function loadLayout(): PersistedLayout {
  const defaults: PersistedLayout = {
    dockWidth: 340,
    bilingualWidth: 440,
    dockCollapsed: false,
    rightSidebarTab: 'pins',
    readerSourceMode: 'translated',
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(LAYOUT_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedLayout>;
    return {
      dockWidth: Math.min(620, Math.max(240, Math.round(parsed.dockWidth ?? defaults.dockWidth))),
      bilingualWidth: Math.min(
        760,
        Math.max(300, Math.round(parsed.bilingualWidth ?? defaults.bilingualWidth)),
      ),
      dockCollapsed: parsed.dockCollapsed === true,
      rightSidebarTab: parsed.rightSidebarTab === 'terms' ? 'terms' : 'pins',
      readerSourceMode: parsed.readerSourceMode === 'bilingual' ? 'bilingual' : 'translated',
    };
  } catch {
    return defaults;
  }
}

function saveLayout(layout: PersistedLayout) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Ignore storage errors
  }
}

function persistState(state: LayoutState) {
  saveLayout({
    dockWidth: state.dockWidth,
    bilingualWidth: state.bilingualWidth,
    dockCollapsed: state.dockCollapsed,
    rightSidebarTab: state.rightSidebarTab,
    readerSourceMode: state.readerSourceMode,
  });
}

const initial = loadLayout();

export const useLayoutStore = create<LayoutState>((set, get) => ({
  drawerOpen: false,
  drawerSection: 'assets',
  dockCollapsed: initial.dockCollapsed,
  dockWidth: initial.dockWidth,
  bilingualWidth: initial.bilingualWidth,
  snipMode: false,
  rightSidebarTab: initial.rightSidebarTab,
  readerSourceMode: initial.readerSourceMode,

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
    persistState(get());
  },
  toggleDockCollapsed: () => {
    const next = !get().dockCollapsed;
    set({ dockCollapsed: next });
    persistState(get());
  },
  commitDockWidth: (width) => {
    const clamped = Math.min(620, Math.max(240, Math.round(width)));
    set({ dockWidth: clamped });
    persistState(get());
  },
  commitBilingualWidth: (width) => {
    const clamped = Math.min(760, Math.max(300, Math.round(width)));
    set({ bilingualWidth: clamped });
    persistState(get());
  },
  setSnipMode: (snipMode) => set({ snipMode }),
  toggleSnipMode: () => set((state) => ({ snipMode: !state.snipMode })),
  setRightSidebarTab: (rightSidebarTab) => {
    set({ rightSidebarTab });
    persistState(get());
  },
  openTermSidebar: () => {
    set({ dockCollapsed: false, rightSidebarTab: 'terms' });
    persistState(get());
  },
  setReaderSourceMode: (readerSourceMode) => {
    set({ readerSourceMode });
    persistState(get());
  },
}));
