import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import clsx from 'clsx';
import { Loader2, Plus, X } from 'lucide-react';
import type { CanvasScope, Theme, WindowChromeStyle, WorkspaceStage } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useLayoutStore } from '../../state/layoutStore';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import { RefPinLogoMark } from '../reader/RefPinLogoMark';
import { WindowChromeControls } from './WindowChromeControls';

export type WorkspaceActionName =
  | 'export-zip'
  | 'export-markdown'
  | 'open-command-palette'
  | 'open-backup'
  | 'open-shortcuts'
  | 'open-settings';

export interface TabBarProps {
  onOpenLocalPicker: () => void;
  onChangeStage?: (stage: WorkspaceStage) => void;
  onOpenCommandPalette?: () => void;
  onExportZip?: () => void;
  onExportMarkdown?: () => void;
  onOpenBackup?: () => void;
  onOpenShortcuts?: () => void;
  onOpenSettings?: () => void;
}

const THEME_OPTIONS: Theme[] = ['light', 'sepia', 'dark'];
const CHROME_STYLE_OPTIONS: WindowChromeStyle[] = ['windows', 'mac'];
const STAGE_OPTIONS: WorkspaceStage[] = ['pure', 'split', 'full'];
const CANVAS_SCOPES: CanvasScope[] = ['paper', 'cross'];
const MORE_MENU_ITEM_SELECTOR =
  '[role="menuitem"]:not([disabled]), [role="menuitemcheckbox"]:not([disabled]), [role="menuitemradio"]:not([disabled])';
const NON_DRAG_TITLEBAR_SELECTOR =
  'button, a, input, select, textarea, [role="tab"], [role="button"], [role="menu"], [role="menuitem"], [data-window-controls], [data-window-control]';

function supportsNativePopoverApi(): boolean {
  return (
    typeof HTMLElement !== 'undefined' &&
    typeof (HTMLElement.prototype as HTMLElement & { showPopover?: unknown }).showPopover ===
      'function'
  );
}

function dispatchWorkspaceAction(action: WorkspaceActionName, tabId: string | null) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('refpin:workspace-action', {
      detail: { action, tabId },
    }),
  );
}

export function TabBar({
  onOpenLocalPicker,
  onChangeStage,
  onOpenCommandPalette,
  onExportZip,
  onExportMarkdown,
  onOpenBackup,
  onOpenShortcuts,
  onOpenSettings,
}: TabBarProps) {
  const { locale, setLocale, t } = useI18n();

  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const activateTab = useTabsStore((s) => s.activateTab);
  const closeTab = useTabsStore((s) => s.closeTab);
  const setTabCanvasStage = useTabsStore((s) => s.setTabCanvasStage);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;

  const workspaceStage = useLayoutStore((s) => s.workspaceStage);
  const setWorkspaceStage = useLayoutStore((s) => s.setWorkspaceStage);
  const canvasScope = useLayoutStore((s) => s.canvasScope);
  const setCanvasScope = useLayoutStore((s) => s.setCanvasScope);
  const termSheetOpen = useLayoutStore((s) => s.termSheetOpen);
  const toggleTermSheet = useLayoutStore((s) => s.toggleTermSheet);

  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const windowChromeStyle = usePreferencesStore((s) => s.windowChromeStyle);
  const setWindowChromeStyle = usePreferencesStore((s) => s.setWindowChromeStyle);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const setKeepFigureColor = usePreferencesStore((s) => s.setKeepFigureColor);
  const readingRulerEnabled = usePreferencesStore((s) => s.readingRulerEnabled);
  const setReadingRulerEnabled = usePreferencesStore((s) => s.setReadingRulerEnabled);

  const isDesktop = desktopAdapter.isDesktop();
  const [isMaximized, setIsMaximized] = useState(false);

  const tabListRef = useRef<HTMLElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const nativePopover = supportsNativePopoverApi();

  const clearMoreMenuStyles = useCallback((el?: HTMLDivElement | null) => {
    const menu = el ?? moreMenuRef.current;
    if (!menu) return;
    menu.style.position = '';
    menu.style.inset = '';
    menu.style.top = '';
    menu.style.right = '';
    menu.style.left = '';
  }, []);

  const closeMoreMenu = useCallback(
    (options?: { restoreFocus?: boolean }) => {
      const menu = moreMenuRef.current as
        | (HTMLDivElement & { hidePopover?: () => void })
        | null;
      if (nativePopover && menu) {
        try {
          if (menu.matches(':popover-open')) {
            menu.hidePopover?.();
          }
        } catch {
          // Ignore popover state errors in non-standard environments
        }
      }
      clearMoreMenuStyles(menu);
      setMoreOpen(false);
      if (options?.restoreFocus) {
        moreBtnRef.current?.focus();
      }
    },
    [nativePopover, clearMoreMenuStyles],
  );

  const positionMoreMenu = useCallback(() => {
    const btn = moreBtnRef.current;
    const menu = moreMenuRef.current;
    if (!btn || !menu) return;
    const rect = btn.getBoundingClientRect();
    menu.style.position = 'fixed';
    menu.style.inset = 'auto';
    menu.style.top = `${Math.round(rect.bottom + 6)}px`;
    menu.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
    menu.style.left = 'auto';
  }, []);

  const handleFallbackToggleMoreMenu = useCallback(() => {
    if (nativePopover) return;
    setMoreOpen((prev) => {
      const next = !prev;
      if (next) {
        positionMoreMenu();
      } else {
        clearMoreMenuStyles();
      }
      return next;
    });
  }, [nativePopover, positionMoreMenu, clearMoreMenuStyles]);

  const handleMoreTriggerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== 'ArrowDown' || moreOpen) return;
      event.preventDefault();
      const menu = moreMenuRef.current as
        | (HTMLDivElement & { showPopover?: () => void })
        | null;
      if (nativePopover && menu?.showPopover) {
        try {
          positionMoreMenu();
          menu.showPopover();
          return;
        } catch {
          // Fall back to controlled state below
        }
      }
      positionMoreMenu();
      setMoreOpen(true);
    },
    [moreOpen, nativePopover, positionMoreMenu],
  );

  const handleMoreMenuKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMoreMenu({ restoreFocus: true });
        return;
      }
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return;
      }
      const menu = moreMenuRef.current;
      if (!menu) return;
      const items = Array.from(menu.querySelectorAll<HTMLElement>(MORE_MENU_ITEM_SELECTOR));
      if (items.length === 0) return;

      event.preventDefault();
      const currentIdx = items.indexOf(document.activeElement as HTMLElement);
      let nextIdx = 0;
      if (event.key === 'ArrowDown') {
        nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
      } else if (event.key === 'ArrowUp') {
        nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = items.length - 1;
      }
      items[nextIdx]?.focus();
    },
    [closeMoreMenu],
  );

  // Position before opening & keep aria-expanded synced with native Popover API events
  useEffect(() => {
    const menu = moreMenuRef.current;
    if (!menu || !nativePopover) return;
    const onBeforeToggle = (event: Event) => {
      const newState = (event as Event & { newState?: string }).newState;
      if (newState === 'open') {
        positionMoreMenu();
      }
    };
    const onToggle = (event: Event) => {
      const newState = (event as Event & { newState?: string }).newState;
      const open = newState === 'open';
      if (open) {
        positionMoreMenu();
      } else {
        clearMoreMenuStyles(menu);
      }
      setMoreOpen(open);
    };
    menu.addEventListener('beforetoggle', onBeforeToggle);
    menu.addEventListener('toggle', onToggle);
    return () => {
      menu.removeEventListener('beforetoggle', onBeforeToggle);
      menu.removeEventListener('toggle', onToggle);
      clearMoreMenuStyles(menu);
    };
  }, [nativePopover, positionMoreMenu, clearMoreMenuStyles, activeTabId]);

  // Clear any inline fixed positioning on unmount or Home transition even when native Popover API is absent
  useEffect(() => {
    const menu = moreMenuRef.current;
    return () => {
      clearMoreMenuStyles(menu);
    };
  }, [activeTabId, clearMoreMenuStyles]);

  // Focus first enabled menuitem when the overflow menu opens (works for both native popover & fallback)
  useEffect(() => {
    if (!moreOpen) return;
    const rafId = window.requestAnimationFrame(() => {
      const first = moreMenuRef.current?.querySelector<HTMLElement>(MORE_MENU_ITEM_SELECTOR);
      first?.focus();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [moreOpen]);

  // Fallback outside-click & Escape dismiss when native Popover API is absent (e.g. jsdom)
  useEffect(() => {
    if (nativePopover || !moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (moreMenuRef.current?.contains(target) || moreBtnRef.current?.contains(target))
      ) {
        return;
      }
      closeMoreMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeMoreMenu({ restoreFocus: true });
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [nativePopover, moreOpen, closeMoreMenu]);

  const scrollActiveTabIntoView = useCallback(() => {
    const activeEl = tabListRef.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, []);

  // Keep active tab scrolled cleanly into view when switching tabs, changing stage, or resizing tab strip
  useEffect(() => {
    if (!activeTabId) return;
    scrollActiveTabIntoView();
    const listEl = tabListRef.current;
    if (!listEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      scrollActiveTabIntoView();
    });
    ro.observe(listEl);
    return () => {
      ro.disconnect();
    };
  }, [activeTabId, tabs.length, workspaceStage, scrollActiveTabIntoView]);

  // Close overflow menu cleanly if switching back to LandingView
  useEffect(() => {
    if (activeTabId === null) {
      closeMoreMenu();
    }
  }, [activeTabId, closeMoreMenu]);

  // Keep native desktop window maximize/restore glyph synced with OS snap & resize events
  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    const syncMaximized = () => {
      void desktopAdapter
        .isWindowMaximized()
        .then((max) => {
          if (!cancelled) setIsMaximized(max);
        })
        .catch(() => {});
    };
    syncMaximized();
    void desktopAdapter
      .onWindowResized(syncMaximized)
      .then((dispose) => {
        if (cancelled) {
          dispose();
        } else {
          unlisten = dispose;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isDesktop]);

  const handleTitlebarMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (!isDesktop || event.button !== 0 || event.detail !== 1) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(NON_DRAG_TITLEBAR_SELECTOR)) return;
      void desktopAdapter.startWindowDragging().catch(() => {});
    },
    [isDesktop],
  );

  const handleMinimizeWindow = useCallback(() => {
    void desktopAdapter.minimizeWindow().catch(() => {});
  }, []);

  const handleToggleMaximizeWindow = useCallback(() => {
    void desktopAdapter
      .toggleMaximizeWindow()
      .then(() => desktopAdapter.isWindowMaximized())
      .then((max) => setIsMaximized(max))
      .catch(() => {});
  }, []);

  const handleCloseWindow = useCallback(() => {
    void desktopAdapter.closeWindow().catch(() => {});
  }, []);

  const handleTitlebarDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (!isDesktop) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(NON_DRAG_TITLEBAR_SELECTOR)) return;
      handleToggleMaximizeWindow();
    },
    [isDesktop, handleToggleMaximizeWindow],
  );

  const handleStageSelect = (stage: WorkspaceStage) => {
    if (onChangeStage) {
      onChangeStage(stage);
      return;
    }
    setWorkspaceStage(stage);
    if (activeTabId) {
      setTabCanvasStage(activeTabId, stage, stage !== 'pure' ? true : undefined);
    }
  };

  const handleOpenPalette = () => {
    if (onOpenCommandPalette) {
      onOpenCommandPalette();
      return;
    }
    const evt = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(evt);
    if (!evt.defaultPrevented) {
      const overlay = useOverlayStore.getState();
      overlay.setPaletteOpen(!overlay.paletteOpen);
    }
  };

  const handleExportZip = () => {
    closeMoreMenu();
    if (onExportZip) {
      onExportZip();
    } else {
      dispatchWorkspaceAction('export-zip', activeTabId);
    }
  };

  const handleExportMarkdown = () => {
    closeMoreMenu();
    if (onExportMarkdown) {
      onExportMarkdown();
    } else {
      dispatchWorkspaceAction('export-markdown', activeTabId);
    }
  };

  const handleOpenBackup = () => {
    closeMoreMenu({ restoreFocus: Boolean(moreBtnRef.current) });
    if (onOpenBackup) {
      onOpenBackup();
    } else {
      useOverlayStore.getState().setBackupOpen(true);
    }
  };

  const handleOpenShortcuts = () => {
    closeMoreMenu({ restoreFocus: Boolean(moreBtnRef.current) });
    if (onOpenShortcuts) {
      onOpenShortcuts();
    } else {
      useOverlayStore.getState().setShortcutsOpen(true);
    }
  };

  const handleOpenSettings = () => {
    closeMoreMenu({ restoreFocus: Boolean(moreBtnRef.current) });
    if (onOpenSettings) {
      onOpenSettings();
    } else {
      useOverlayStore.getState().setTranslateSettingsOpen(true);
    }
  };

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (tabs.length <= 1) return;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (index + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = tabs.length - 1;
    }
    if (nextIdx === null) return;
    event.preventDefault();
    const nextTab = tabs[nextIdx];
    if (!nextTab) return;
    activateTab(nextTab.id);
    const tabButtons = tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabButtons?.[nextIdx]?.focus();
  };

  const hasActiveTermDot = Boolean(activeTab?.activeTermLookup) && !termSheetOpen;
  const showCanvasScope = activeTabId !== null && workspaceStage === 'full';

  const stageMeta: Record<WorkspaceStage, { label: string; hint: string }> = {
    pure: { label: t('stage.pure'), hint: t('stage.pureHint') },
    split: { label: t('stage.split'), hint: t('stage.splitHint') },
    full: { label: t('stage.full'), hint: t('stage.fullHint') },
  };

  const themeLabels: Record<Theme, string> = {
    light: t('theme.light'),
    sepia: t('theme.sepia'),
    dark: t('theme.dark'),
  };

  const chromeStyleLabels: Record<WindowChromeStyle, string> = {
    windows: t('menu.chromeWindows'),
    mac: t('menu.chromeMac'),
  };

  const scopeLabels: Record<CanvasScope, string> = {
    paper: t('canvas.scopePaper'),
    cross: t('canvas.scopeCross'),
  };

  const popoverAttrs = { popover: 'auto' } as Record<string, string>;
  const popoverTriggerAttrs = nativePopover
    ? ({ popovertarget: moreMenuId } as Record<string, string>)
    : {};

  const showWindowsControls = isDesktop && windowChromeStyle === 'windows';
  const showMacControls = isDesktop && windowChromeStyle === 'mac';

  return (
    <header
      data-shell-bar="true"
      data-window-chrome-style={isDesktop ? windowChromeStyle : undefined}
      onMouseDown={handleTitlebarMouseDown}
      onDoubleClick={handleTitlebarDoubleClick}
      className={clsx(
        'relative z-30 grid h-10 shrink-0 select-none items-center gap-2.5 border-b border-[var(--hairline)] bg-paper-bg pl-3.5',
        showWindowsControls ? 'pr-0' : 'pr-3.5',
        !showCanvasScope
          ? 'grid-cols-[minmax(0,1fr)_auto_auto]'
          : 'grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]',
      )}
    >
      {/* Left: Optional Mac Traffic Lights + Brand Home + Quiet Horizontally Scrollable Tab Strip + Open Picker */}
      <div className="flex min-w-0 items-center gap-3 overflow-hidden">
        {showMacControls && (
          <WindowChromeControls
            chromeStyle="mac"
            isMaximized={isMaximized}
            onMinimize={handleMinimizeWindow}
            onToggleMaximize={handleToggleMaximizeWindow}
            onClose={handleCloseWindow}
          />
        )}
        <button
          type="button"
          onClick={() => activateTab(null)}
          aria-current={activeTabId === null ? 'page' : undefined}
          title={t('menu.home')}
          className={clsx(
            'inline-flex h-10 shrink-0 items-center gap-[7px] text-[12.5px] font-semibold tracking-[0.05em] transition-colors',
            activeTabId === null
              ? 'text-paper-ink'
              : 'text-paper-ink/85 hover:text-paper-ink',
          )}
        >
          <RefPinLogoMark variant="micro" className="h-4 w-4" />
          <span>RefPin</span>
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-1 border-l border-[var(--hairline)] pl-3">
          <nav
            ref={tabListRef}
            role="tablist"
            aria-label={t('tabs.openPapers')}
            className={clsx(
              'quiet-tab-mask flex min-w-0 items-center gap-3.5',
              tabs.length > 0 && 'pr-4',
            )}
          >
            {tabs.map((tab, idx) => {
              const active = tab.id === activeTabId;
              const tabIndex = active || (activeTabId === null && idx === 0) ? 0 : -1;
              return (
                <div
                  key={tab.id}
                  role="presentation"
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeTab(tab.id);
                    }
                  }}
                  className={clsx(
                    'group relative inline-flex h-10 max-w-[156px] shrink-0 scroll-mr-5 items-center gap-1 text-[12px] transition-colors',
                    active
                      ? 'font-medium text-paper-ink'
                      : 'text-paper-muted hover:text-[var(--paper-ink-2)]',
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    tabIndex={tabIndex}
                    onClick={() => activateTab(tab.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    title={tab.filePath || tab.fileName}
                  >
                    {(tab.isOpening || tab.isParsing) && (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-paper-gold" />
                    )}
                    <span className="truncate">{tab.fileName}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`${t('common.close')} ${tab.fileName}`}
                    title={t('common.close')}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.id);
                    }}
                    className="shrink-0 rounded px-0.5 py-0.5 text-paper-muted opacity-0 transition-opacity hover:bg-[var(--hover-wash)] hover:text-paper-ink focus-visible:opacity-100 group-hover:opacity-80 group-hover:hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                  {active && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] bg-paper-gold"
                    />
                  )}
                </div>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={onOpenLocalPicker}
            title={t('tabs.openPdf')}
            aria-label={t('tabs.openPdf')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Center: Canvas Scope Toggle (visible ONLY in Full Canvas mode) */}
      <div className="flex min-w-0 items-center justify-center">
        {showCanvasScope && (
          <div
            role="group"
            aria-label={t('canvas.scopeGroup')}
            className="inline-flex items-center gap-4"
          >
            {CANVAS_SCOPES.map((scope) => {
              const active = canvasScope === scope;
              return (
                <button
                  key={scope}
                  type="button"
                  data-canvas-scope={scope}
                  aria-pressed={active}
                  onClick={(e) => {
                    setCanvasScope(scope);
                    if (e.detail > 0) e.currentTarget.blur();
                  }}
                  className={clsx(
                    'relative whitespace-nowrap px-0.5 py-1.5 text-[12px] transition-colors',
                    active
                      ? 'font-medium text-paper-ink'
                      : 'text-paper-muted hover:text-paper-ink',
                  )}
                >
                  <span>{scopeLabels[scope]}</span>
                  {active && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-[16%] bottom-0 h-[1.5px] rounded-full bg-paper-gold"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Right: Landing Quiet Utilities (when Home) OR 3-State Stage Switch + Terms + CmdK + Overflow Menu */}
      <div className="flex min-w-0 items-center justify-end gap-2">
        {activeTabId === null ? (
          <div
            key="landing-utilities"
            data-landing-utilities="true"
            className="flex shrink-0 items-center gap-3 text-[11.5px] text-paper-muted"
          >
            <div
              role="group"
              aria-label={t('theme.choose')}
              className="inline-flex items-center gap-2.5"
            >
              {THEME_OPTIONS.map((id) => {
                const active = theme === id;
                return (
                  <button
                    key={id}
                    type="button"
                    data-theme-set={id}
                    aria-pressed={active}
                    onClick={() => setTheme(id)}
                    className={clsx(
                      'relative whitespace-nowrap px-0.5 py-1 text-[11.5px] transition-colors',
                      active
                        ? 'font-medium text-paper-ink'
                        : 'text-paper-muted hover:text-paper-ink',
                    )}
                  >
                    <span>{themeLabels[id]}</span>
                    {active && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-[16%] bottom-0 h-[1.5px] rounded-full bg-paper-gold"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <span aria-hidden="true" className="h-3 w-px bg-[var(--hairline-strong)]" />

            <button
              type="button"
              aria-label={t('language.switch')}
              title={t('language.switch')}
              onClick={() => setLocale(locale === 'en' ? 'zh-CN' : 'en')}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] px-1.5 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              <span lang="en" className={locale === 'en' ? 'font-medium text-paper-ink' : ''}>
                EN
              </span>
              <span aria-hidden="true" className="text-[var(--paper-faint)]">
                /
              </span>
              <span lang="zh-CN" className={locale === 'zh-CN' ? 'font-medium text-paper-ink' : ''}>
                中文
              </span>
            </button>

            <span aria-hidden="true" className="h-3 w-px bg-[var(--hairline-strong)]" />

            <div key="landing-actions" className="inline-flex items-center gap-1.5">
              <button
                type="button"
                data-landing-action="backup"
                onClick={handleOpenBackup}
                title={t('backup.title')}
                className="whitespace-nowrap rounded-[6px] px-1.5 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                {t('backup.openButton')}
              </button>
              <button
                type="button"
                data-landing-action="shortcuts"
                onClick={handleOpenShortcuts}
                title={`${t('shortcuts.title')} (?)`}
                aria-label={t('shortcuts.title')}
                className="whitespace-nowrap rounded-[6px] px-1.5 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                {t('shortcuts.title')}
              </button>
              <button
                type="button"
                data-landing-action="settings"
                onClick={handleOpenSettings}
                title={t('settings.dialogTitle')}
                className="whitespace-nowrap rounded-[6px] px-1.5 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                {t('settings.menu')}
              </button>
            </div>
          </div>
        ) : (
          <div
            key="workspace-toolbar"
            role="toolbar"
            aria-label={t('stage.groupLabel')}
            className="flex min-w-0 items-center gap-2"
          >
            <div
              role="group"
              aria-label={t('stage.groupLabel')}
              className="inline-flex items-center gap-2.5 border-r border-[var(--hairline)] pr-2.5"
            >
              {STAGE_OPTIONS.map((stage) => {
                const active = workspaceStage === stage;
                return (
                  <button
                    key={stage}
                    type="button"
                    data-workspace-stage={stage}
                    aria-pressed={active}
                    title={stageMeta[stage].hint}
                    onClick={(e) => {
                      handleStageSelect(stage);
                      if (e.detail > 0) e.currentTarget.blur();
                    }}
                    className={clsx(
                      'relative whitespace-nowrap px-0.5 py-1.5 text-[12px] transition-colors',
                      active
                        ? 'font-medium text-paper-ink'
                        : 'text-paper-muted hover:text-paper-ink',
                    )}
                  >
                    <span>{stageMeta[stage].label}</span>
                    {active && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-[16%] bottom-0 h-[1.5px] rounded-full bg-paper-gold"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              data-term-sheet-toggle="true"
              aria-pressed={termSheetOpen}
              title={t('stage.termsHint')}
              onClick={(e) => {
                toggleTermSheet();
                if (e.detail > 0) e.currentTarget.blur();
              }}
              className={clsx(
                'relative inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2 text-[12px] transition-colors hover:bg-[var(--hover-wash)]',
                termSheetOpen
                  ? 'font-medium text-paper-ink'
                  : 'text-paper-muted hover:text-paper-ink',
              )}
            >
              {hasActiveTermDot && (
                <span
                  aria-hidden="true"
                  data-term-active-dot="true"
                  className="h-[5px] w-[5px] shrink-0 rounded-full bg-paper-gold"
                />
              )}
              <span>{t('stage.terms')}</span>
              {termSheetOpen && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-[7px] bottom-[1px] h-[1.5px] rounded-full bg-paper-gold"
                />
              )}
            </button>

            <button
              type="button"
              data-command-palette-btn="true"
              title={t('stage.cmdKHint')}
              onClick={handleOpenPalette}
              className="inline-flex h-7 items-center whitespace-nowrap rounded-[7px] px-2 text-[12px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              {t('stage.cmdK')}
            </button>

            <button
              ref={moreBtnRef}
              type="button"
              {...popoverTriggerAttrs}
              data-shell-more-btn="true"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-controls={moreMenuId}
              aria-label={t('stage.more')}
              title={t('stage.more')}
              onClick={handleFallbackToggleMoreMenu}
              onKeyDown={handleMoreTriggerKeyDown}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-[13px] leading-none text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              ⋯
            </button>

            <div
              key="more-menu"
              ref={moreMenuRef}
              id={moreMenuId}
              {...popoverAttrs}
              role="menu"
              aria-label={t('stage.more')}
              onKeyDown={handleMoreMenuKeyDown}
              className={clsx(
                'quiet-popover fixed inset-auto z-50',
                !nativePopover && !moreOpen && 'hidden',
              )}
            >
              {/* Inline 3-Theme Switch */}
              <div className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-[12px] text-[var(--paper-ink-2)]">
                <span>{t('menu.themeLabel')}</span>
                <div
                  role="group"
                  aria-label={t('theme.choose')}
                  className="inline-flex items-center gap-1"
                >
                  {THEME_OPTIONS.map((id) => {
                    const active = theme === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        data-theme-set={id}
                        aria-pressed={active}
                        onClick={() => setTheme(id)}
                        className={clsx(
                          'rounded-[5px] px-1.5 py-0.5 text-[11px] transition-colors',
                          active
                            ? 'bg-[var(--hover-wash)] font-medium text-paper-ink'
                            : 'text-paper-muted hover:text-paper-ink',
                        )}
                      >
                        {themeLabels[id]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Desktop Window Chrome Style Switch (Default Sharp Windows vs Optional Mac) */}
              {isDesktop && (
                <div className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-[12px] text-[var(--paper-ink-2)]">
                  <span>{t('menu.windowChrome')}</span>
                  <div
                    role="group"
                    aria-label={t('menu.windowChrome')}
                    className="inline-flex items-center gap-1"
                  >
                    {CHROME_STYLE_OPTIONS.map((styleOption) => {
                      const active = windowChromeStyle === styleOption;
                      return (
                        <button
                          key={styleOption}
                          type="button"
                          data-window-chrome-set={styleOption}
                          aria-pressed={active}
                          onClick={() => setWindowChromeStyle(styleOption)}
                          className={clsx(
                            'rounded-[5px] px-1.5 py-0.5 text-[11px] transition-colors',
                            active
                              ? 'bg-[var(--hover-wash)] font-medium text-paper-ink'
                              : 'text-paper-muted hover:text-paper-ink',
                          )}
                        >
                          {chromeStyleLabels[styleOption]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Language Toggle */}
              <button
                type="button"
                role="menuitem"
                aria-label={t('language.switch')}
                onClick={() => setLocale(locale === 'en' ? 'zh-CN' : 'en')}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-[7px] text-left text-[12px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{t('menu.language')}</span>
                <span className="font-mono text-[11px] text-paper-muted">
                  <span lang="en" className={locale === 'en' ? 'font-semibold text-paper-ink' : ''}>
                    EN
                  </span>
                  <span aria-hidden="true"> / </span>
                  <span
                    lang="zh-CN"
                    className={locale === 'zh-CN' ? 'font-semibold text-paper-ink' : ''}
                  >
                    中文
                  </span>
                </span>
              </button>

              <hr className="mx-1.5 my-1.5 h-px border-0 bg-[var(--hairline-strong)]" />

              <button
                type="button"
                role="menuitem"
                data-shell-menu-action="export-zip"
                onClick={handleExportZip}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-[7px] text-left text-[12px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{t('menu.exportZip')}</span>
                <span className="font-mono text-[11px] text-paper-muted">ZIP</span>
              </button>

              <button
                type="button"
                role="menuitem"
                data-shell-menu-action="export-markdown"
                onClick={handleExportMarkdown}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-[7px] text-left text-[12px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{t('menu.copyMarkdown')}</span>
              </button>

              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={keepFigureColor}
                data-shell-menu-action="keep-figure-color"
                onClick={() => setKeepFigureColor(!keepFigureColor)}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-[7px] text-left text-[12px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{t('menu.keepFigureColor')}</span>
                <span
                  className={clsx(
                    'font-mono text-[11px]',
                    keepFigureColor ? 'font-medium text-paper-goldtext' : 'text-paper-muted',
                  )}
                >
                  {keepFigureColor ? t('menu.on') : t('menu.off')}
                </span>
              </button>

              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={readingRulerEnabled}
                data-shell-menu-action="reading-ruler"
                onClick={() => setReadingRulerEnabled(!readingRulerEnabled)}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-[7px] text-left text-[12px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{t('menu.readingRuler')}</span>
                <span
                  className={clsx(
                    'font-mono text-[11px]',
                    readingRulerEnabled ? 'font-medium text-paper-goldtext' : 'text-paper-muted',
                  )}
                >
                  {readingRulerEnabled ? t('menu.on') : 'R'}
                </span>
              </button>

              <hr className="mx-1.5 my-1.5 h-px border-0 bg-[var(--hairline-strong)]" />

              <button
                type="button"
                role="menuitem"
                data-shell-menu-action="backup"
                onClick={handleOpenBackup}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-[7px] text-left text-[12px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{t('menu.backup')}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                data-shell-menu-action="shortcuts"
                onClick={handleOpenShortcuts}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-[7px] text-left text-[12px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{t('menu.shortcuts')}</span>
                <span className="font-mono text-[11px] text-paper-muted">?</span>
              </button>

              <button
                type="button"
                role="menuitem"
                data-shell-menu-action="settings"
                onClick={handleOpenSettings}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-[7px] text-left text-[12px] text-[var(--paper-ink-2)] transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{t('menu.settings')}</span>
              </button>
            </div>
          </div>
        )}
        {showWindowsControls && (
          <WindowChromeControls
            chromeStyle="windows"
            isMaximized={isMaximized}
            onMinimize={handleMinimizeWindow}
            onToggleMaximize={handleToggleMaximizeWindow}
            onClose={handleCloseWindow}
          />
        )}
      </div>
    </header>
  );
}
