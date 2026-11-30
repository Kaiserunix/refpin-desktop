// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLOUD_SYNC_CONFIG } from '../../../domain/desktop';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import { useLayoutStore } from '../../../state/layoutStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { useTabsStore } from '../../../state/tabsStore';
import { CloudSyncSettingsPanel } from '../../translation/CloudSyncSettingsPanel';
import { TabBar } from '../TabBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(node: ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return {
    container,
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('Frameless TabBar window chrome controls & optical cursors', () => {
  beforeEach(() => {
    useTabsStore.setState({ tabs: [], activeTabId: null });
    useLayoutStore.setState({ workspaceStage: 'split', canvasScope: 'paper', termSheetOpen: false });
    usePreferencesStore.setState({ theme: 'light', windowChromeStyle: 'windows' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hides desktop window controls and chrome switcher in web preview mode', () => {
    vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(false);
    useTabsStore.getState().createTab({ fileName: 'Paper.pdf', persist: false });

    const { container, unmount } = render(<TabBar onOpenLocalPicker={vi.fn()} />);
    expect(container.querySelector('[data-window-controls]')).toBeNull();
    expect(container.querySelector('[data-window-chrome-set]')).toBeNull();
    unmount();
  });

  it('defaults to sharp right-side Windows chrome, syncs resize state, supports titlebar drag/dblclick, and switches cleanly to optional Mac traffic lights', async () => {
    let maximized = false;
    let resizeCb: (() => void) | null = null;
    const unlistenSpy = vi.fn();

    vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true);
    const minimizeSpy = vi.spyOn(desktopAdapter, 'minimizeWindow').mockResolvedValue();
    const toggleMaxSpy = vi.spyOn(desktopAdapter, 'toggleMaximizeWindow').mockImplementation(async () => {
      maximized = !maximized;
    });
    vi.spyOn(desktopAdapter, 'isWindowMaximized').mockImplementation(async () => maximized);
    const dragSpy = vi.spyOn(desktopAdapter, 'startWindowDragging').mockResolvedValue();
    const closeSpy = vi.spyOn(desktopAdapter, 'closeWindow').mockResolvedValue();
    vi.spyOn(desktopAdapter, 'onWindowResized').mockImplementation(async (cb) => {
      resizeCb = cb;
      return unlistenSpy;
    });

    useTabsStore.getState().createTab({ fileName: 'Attention.pdf', persist: false });
    const { container, unmount } = render(<TabBar onOpenLocalPicker={vi.fn()} />);

    const header = container.querySelector<HTMLElement>('[data-shell-bar="true"]')!;
    expect(header.dataset.windowChromeStyle).toBe('windows');
    expect(header.className).toContain('pr-0');
    expect(container.querySelector('[data-window-controls="windows"]')).toBeTruthy();
    expect(container.querySelector('[data-window-controls="mac"]')).toBeNull();

    // Window buttons invoke native adapter commands without triggering drag
    const minBtn = container.querySelector<HTMLButtonElement>('[data-window-control="minimize"]')!;
    const maxBtn = container.querySelector<HTMLButtonElement>('[data-window-control="maximize"]')!;

    act(() => {
      minBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }));
    });
    expect(dragSpy).not.toHaveBeenCalled();

    await act(async () => {
      minBtn.click();
      maxBtn.click();
      await Promise.resolve();
    });
    expect(minimizeSpy).toHaveBeenCalledTimes(1);
    expect(toggleMaxSpy).toHaveBeenCalledTimes(1);

    // OS resize event keeps maximize/restore glyph synced
    const restoreLabel = maxBtn.getAttribute('aria-label');
    maximized = false;
    await act(async () => {
      resizeCb?.();
      await Promise.resolve();
    });
    expect(maxBtn.getAttribute('aria-label')).not.toBe(restoreLabel);

    // Empty titlebar space drags on single primary mousedown and maximizes on double click
    act(() => {
      header.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }));
    });
    expect(dragSpy).toHaveBeenCalledTimes(1);

    dragSpy.mockClear();
    act(() => {
      header.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 2 }));
    });
    expect(dragSpy).not.toHaveBeenCalled();

    await act(async () => {
      header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await Promise.resolve();
    });
    expect(toggleMaxSpy).toHaveBeenCalledTimes(2);

    // Clicking interactive button inside header never drags
    const moreBtn = container.querySelector<HTMLButtonElement>('[data-shell-more-btn="true"]')!;
    act(() => {
      moreBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }));
    });
    expect(dragSpy).not.toHaveBeenCalled();

    // Switch to optional Mac traffic-light chrome via More Menu
    act(() => {
      moreBtn.click();
    });
    const macToggle = container.querySelector<HTMLButtonElement>('[data-window-chrome-set="mac"]')!;
    expect(macToggle).toBeTruthy();
    act(() => {
      macToggle.click();
    });

    expect(usePreferencesStore.getState().windowChromeStyle).toBe('mac');
    expect(header.dataset.windowChromeStyle).toBe('mac');
    expect(header.className).toContain('pr-3.5');
    expect(container.querySelector('[data-window-controls="mac"]')).toBeTruthy();
    expect(container.querySelector('[data-window-controls="windows"]')).toBeNull();

    // Close button in Mac mode works cleanly
    const macCloseBtn = container.querySelector<HTMLButtonElement>('[data-window-control="close"]')!;
    await act(async () => {
      macCloseBtn.click();
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);

    unmount();
    expect(unlistenSpy).toHaveBeenCalledTimes(1);
  });

  it('exposes the Windows/Mac chrome toggle in desktop Settings so users can switch from Landing too', () => {
    vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true);
    vi.spyOn(desktopAdapter, 'getPdfCacheStats').mockResolvedValue({
      fileCount: 0,
      totalBytes: 0,
      maxBytes: 1024 * 1024,
    });
    vi.spyOn(desktopAdapter, 'listSnapshots').mockResolvedValue([]);
    vi.spyOn(desktopAdapter, 'getProxy').mockResolvedValue({
      mode: 'system',
      url: '',
    });

    const { container, unmount } = render(
      <CloudSyncSettingsPanel draft={DEFAULT_CLOUD_SYNC_CONFIG} onChange={vi.fn()} />,
    );
    const macBtn = container.querySelector<HTMLButtonElement>('[data-settings-window-chrome="mac"]')!;
    const winBtn = container.querySelector<HTMLButtonElement>('[data-settings-window-chrome="windows"]')!;
    expect(macBtn).toBeTruthy();
    expect(winBtn.getAttribute('aria-pressed')).toBe('true');

    act(() => {
      macBtn.click();
    });
    expect(usePreferencesStore.getState().windowChromeStyle).toBe('mac');
    expect(macBtn.getAttribute('aria-pressed')).toBe('true');

    act(() => {
      winBtn.click();
    });
    expect(usePreferencesStore.getState().windowChromeStyle).toBe('windows');
    unmount();
  });
});
