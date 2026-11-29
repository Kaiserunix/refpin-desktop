import { create } from 'zustand';
import type {
  CanvasScope,
  DrawerSection,
  ReaderSourceMode,
  RightSidebarTab,
  WorkspaceStage,
} from '../domain/desktop';

interface LayoutState {
  drawerOpen: boolean;
  drawerSection: DrawerSection;
  dockCollapsed: boolean;
  dockWidth: number;
  bilingualWidth: number;
  snipMode: boolean;
  rightSidebarTab: RightSidebarTab;
  readerSourceMode: ReaderSourceMode;

  workspaceStage: WorkspaceStage;
  canvasScope: CanvasScope;
  termSheetOpen: boolean;
  followCamera: boolean;
  returnToCompare: boolean;
  canvasHintsLearned: boolean;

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
  openPinSidebar: () => void;
  setReaderSourceMode: (mode: ReaderSourceMode) => void;

  setWorkspaceStage: (stage: WorkspaceStage) => void;
  setCanvasScope: (scope: CanvasScope) => void;
  setTermSheetOpen: (open: boolean) => void;
  toggleTermSheet: () => void;
  setFollowCamera: (on: boolean) => void;
  toggleFollowCamera: () => void;
  setReturnToCompare: (show: boolean) => void;
  markCanvasHintsLearned: () => void;
}

interface PersistedLayout {
  dockWidth: number;
  bilingualWidth: number;
  dockCollapsed: boolean;
  rightSidebarTab: RightSidebarTab;
  readerSourceMode: ReaderSourceMode;
  canvasHintsLearned: boolean;
}

const LAYOUT_KEY = 'refpin.desktop.layout.v1';

function loadLayout(): PersistedLayout {
  const defaults: PersistedLayout = {
    dockWidth: 340,
    bilingualWidth: 440,
    dockCollapsed: false,
    rightSidebarTab: 'pins',
    readerSourceMode: 'translated',
    canvasHintsLearned: false,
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
      canvasHintsLearned: parsed.canvasHintsLearned === true,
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
    canvasHintsLearned: state.canvasHintsLearned,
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

  workspaceStage: 'pure',
  canvasScope: 'paper',
  termSheetOpen: false,
  followCamera: false,
  returnToCompare: false,
  canvasHintsLearned: initial.canvasHintsLearned,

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
    set((state) => ({
      dockCollapsed,
      workspaceStage: dockCollapsed
        ? 'pure'
        : state.workspaceStage === 'pure'
          ? 'split'
          : state.workspaceStage,
    }));
    persistState(get());
  },
  toggleDockCollapsed: () => {
    get().setDockCollapsed(!get().dockCollapsed);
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
    set({ dockCollapsed: false, rightSidebarTab: 'terms', termSheetOpen: true });
    persistState(get());
  },
  openPinSidebar: () => {
    set((state) => ({
      dockCollapsed: false,
      rightSidebarTab: 'pins',
      workspaceStage: state.workspaceStage === 'pure' ? 'split' : state.workspaceStage,
    }));
    persistState(get());
  },
  setReaderSourceMode: (readerSourceMode) => {
    set({ readerSourceMode });
    persistState(get());
  },

  setWorkspaceStage: (workspaceStage) => {
    set({
      workspaceStage,
      dockCollapsed: workspaceStage === 'pure',
    });
    persistState(get());
  },
  setCanvasScope: (canvasScope) => set({ canvasScope }),
  setTermSheetOpen: (termSheetOpen) => set({ termSheetOpen }),
  toggleTermSheet: () => set((state) => ({ termSheetOpen: !state.termSheetOpen })),
  setFollowCamera: (followCamera) => set({ followCamera }),
  toggleFollowCamera: () => set((state) => ({ followCamera: !state.followCamera })),
  setReturnToCompare: (returnToCompare) => set({ returnToCompare }),
  markCanvasHintsLearned: () => {
    if (get().canvasHintsLearned) return;
    set({ canvasHintsLearned: true });
    persistState(get());
  },
}));
