// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { LandingView } from '../LandingView';
import { TopBar } from '../TopBar';
import { TabBar } from '../../tabs/TabBar';
import { BilingualSidePane } from '../../translation/BilingualSidePane';
import { TranslateSettingsDialog } from '../../translation/TranslateSettingsDialog';
import { ModalDialog } from '../../../ui/ModalDialog';
import { ToastViewport } from '../../../ui/ToastViewport';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import { useLayoutStore } from '../../../state/layoutStore';
import { useOverlayStore } from '../../../state/overlayStore';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { useTabsStore } from '../../../state/tabsStore';
import { isProfileReadyForTranslation } from '../../../services/desktopTranslator';
import { LayoutModelSettings } from '../../translation/LayoutModelSettings';
import { DEFAULT_LAYOUT_PARSER_CONFIG, type LayoutModelProgress, type LayoutModelStatus, DEFAULT_TRANSLATE_PROFILE } from '../../../domain/desktop';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(node: React.ReactNode) {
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

describe('LandingView & Unified Settings UI', () => {
  beforeEach(() => {
    // jsdom lacks HTMLDialogElement.prototype.showModal/close
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open');
      };
    }
    usePreferencesStore.setState({
      theme: 'dark',
      layoutParserConfig: {
        engine: 'builtin',
        onnxModelReady: false,
        externalPreset: 'mineru',
        externalEndpoint: 'http://127.0.0.1:8000',
        externalApiKey: '',
        autoSuggestComplexPages: true,
      },
      cloudSyncConfig: {
        mode: 'off',
        folderPath: '',
        webdavUrl: '',
        webdavUsername: '',
        webdavPassword: '',
        encryptE2e: false,
        syncNotes: true,
        syncTranslations: true,
        syncPdfCache: false,
        lastSyncedAt: null,
      },
    });
  });

  it('tracks a model download across progress, cancel and verified installation', async () => {
    let status: LayoutModelStatus = {
      model: { id:'doclayout', name:'DocLayout', sizeBytes:1024, expectedSha256:'abc' }, legacyFile:false,
      status:'not_installed', localPath:'models/layout/model.onnx', localBytes:0, sha256:null,
      runtimeReady:true, onnxRuntimeCompiled:true, progress:null,
    };
    let progress!: (event: LayoutModelProgress) => void;
    let finish!: () => void;
    const unsubscribe = vi.fn();
    const spies = [
      vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true),
      vi.spyOn(desktopAdapter, 'getLayoutModelStatus').mockImplementation(async () => status),
      vi.spyOn(desktopAdapter, 'onLayoutModelProgress').mockImplementation(async handler => { progress=handler; return unsubscribe; }),
    ];
    const download = vi.spyOn(desktopAdapter, 'downloadLayoutModel').mockImplementation(() =>
      new Promise<void>(resolve => { finish = resolve; }));
    const cancel = vi.spyOn(desktopAdapter, 'cancelLayoutModel').mockResolvedValue();
    const remove = vi.spyOn(desktopAdapter, 'deleteLayoutModel').mockResolvedValue();
    const onChange = vi.fn();
    const { container, unmount } = render(<LayoutModelSettings draft={{...DEFAULT_LAYOUT_PARSER_CONFIG,engine:'local_onnx'}} onChange={onChange} />);
    try {
      await act(async () => {});
      await act(async () => container.querySelector('button')!.click());
      expect(download).toHaveBeenCalledOnce();
      const event: LayoutModelProgress={modelId:'doclayout',phase:'downloading',downloadedBytes:512,totalBytes:1024,message:''};
      act(() => progress(event));
      expect(container.querySelector('progress')?.value).toBe(512);
      await act(async () => container.querySelector('button')!.click());
      expect(cancel).toHaveBeenCalledOnce();
      await act(async () => { progress({...event,phase:'cancelled'}); finish(); });
      expect(container.querySelector('progress')).toBeNull();
      status={...status,status:'installed',sha256:'abc',localBytes:1024};
      await act(async () => progress({...event,phase:'ready'}));
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({onnxModelReady:true,modelSha256:'abc'}));
      await act(async () => container.querySelector('button')!.click());
      expect(remove).toHaveBeenCalledOnce();
    } finally {
      unmount();
      await Promise.resolve();
      for (const spy of [...spies,download,cancel,remove]) spy.mockRestore();
    }
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('renders frameless hollow Logo D with zero dashed upload box and supports click + drag-drop fly-in', () => {
    vi.useFakeTimers();
    const onPickLocal = vi.fn();
    const onDropFile = vi.fn();

    const { container, unmount } = render(
      <LandingView
        recent={[]}
        onPickLocal={onPickLocal}
        onDropFile={onDropFile}
        onOpenSample={vi.fn()}
        onOpenRecent={vi.fn()}
        onDeleteRecent={vi.fn()}
        onOpenRemote={vi.fn().mockResolvedValue(undefined)}
        onOpenTranslateSettings={vi.fn()}
        onOpenBackup={vi.fn()}
      />,
    );

    // No dashed upload box anywhere in the landing view
    expect(container.querySelector('.border-dashed')).toBeNull();

    // Starts in hollow empty Logo D state
    const logoSvg = container.querySelector('[data-logo-state]');
    expect(logoSvg?.getAttribute('data-logo-state')).toBe('empty');

    // Clicking the hero logo triggers local picker directly
    const heroBtn = logoSvg?.closest('button');
    expect(heroBtn).toBeTruthy();
    act(() => {
      heroBtn?.click();
    });
    expect(onPickLocal).toHaveBeenCalledTimes(1);

    // Dropping a PDF anywhere on the landing canvas triggers fly-in -> entering -> onDropFile
    const canvas = container.querySelector('[data-drag-state]') as HTMLElement;
    const pdfFile = new File(['%PDF-1.7'], 'attention.pdf', { type: 'application/pdf' });
    act(() => {
      const dropEvt = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(dropEvt, 'dataTransfer', {
        value: { files: [pdfFile], items: [] },
      });
      Object.defineProperty(dropEvt, 'clientX', { value: 920 });
      Object.defineProperty(dropEvt, 'clientY', { value: 180 });
      canvas.dispatchEvent(dropEvt);
    });

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(container.querySelector('[data-logo-state]')?.getAttribute('data-logo-state')).toBe(
      'entering',
    );

    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(onDropFile).toHaveBeenCalledWith(pdfFile);

    unmount();
    vi.useRealTimers();
  });

  it('switches Settings tabs between Translation, Layout Engine (3-card picker), and Cloud Sync (4-card picker) and persists choices', () => {
    const onClose = vi.fn();
    const { container, unmount } = render(
      <TranslateSettingsDialog open={true} initialTab="layout" onClose={onClose} />,
    );

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('.refpin-tab-btn'));
    expect(tabs.length).toBe(4);
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');

    // Select External API layout engine card and choose BabelDOC preset
    const radios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(radios.length).toBe(3);
    act(() => {
      radios[2].click();
    });
    const babelBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'BabelDOC',
    );
    expect(babelBtn).toBeTruthy();
    act(() => {
      babelBtn?.click();
    });

    // Switch to Cloud Sync tab and select WebDAV mode
    act(() => {
      tabs[3].click();
    });
    expect(tabs[3].getAttribute('aria-selected')).toBe('true');
    const syncRadios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(syncRadios.length).toBe(4);
    act(() => {
      syncRadios[2].click();
    });

    const dav = container.querySelector<HTMLInputElement>('input[placeholder^="https://dav."]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(dav,'https://dav.example.com/papers');
      dav.dispatchEvent(new Event('input',{bubbles:true}));
    });
    // Save form
    const form = container.querySelector('form')!;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const state = usePreferencesStore.getState();
    expect(state.layoutParserConfig.engine).toBe('external_api');
    expect(state.layoutParserConfig.externalPreset).toBe('babeldoc');
    expect(state.layoutParserConfig.externalEndpoint).toBe('http://127.0.0.1:8080');
    expect(state.cloudSyncConfig.mode).toBe('webdav');
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('recognizes OS Keyring llm_api_key readiness without plaintext apiKey in preferences', () => {
    usePreferencesStore.setState({
      credentialStatus: {
        llmApiKey: false,
        externalParserToken: false,
        webdavPassword: false,
        syncE2ePassphrase: false,
      },
    });
    expect(isProfileReadyForTranslation({ ...DEFAULT_TRANSLATE_PROFILE, apiKey: '' })).toBe(false);

    usePreferencesStore.setState({
      credentialStatus: {
        llmApiKey: true,
        externalParserToken: false,
        webdavPassword: false,
        syncE2ePassphrase: false,
      },
    });
    expect(isProfileReadyForTranslation({ ...DEFAULT_TRANSLATE_PROFILE, apiKey: '' })).toBe(true);
  });

  it('renders v3 40px quiet shell TabBar with full-canvas scope switch, conditional term dot, and overflow menu', () => {
    useTabsStore.setState({ tabs: [], activeTabId: null });
    useLayoutStore.setState({
      workspaceStage: 'split',
      canvasScope: 'paper',
      termSheetOpen: false,
    });
    useOverlayStore.setState({
      paletteOpen: false,
      backupOpen: false,
      shortcutsOpen: false,
      translateSettingsOpen: false,
    });

    const tabId = useTabsStore.getState().createTab({
      fileName: 'Attention.pdf',
      persist: false,
    });

    const onOpenLocalPicker = vi.fn();
    const workspaceEvents: string[] = [];
    const onWorkspaceAction = (ev: Event) => {
      workspaceEvents.push((ev as CustomEvent<{ action: string }>).detail.action);
    };
    window.addEventListener('refpin:workspace-action', onWorkspaceAction);

    const { container, unmount } = render(<TabBar onOpenLocalPicker={onOpenLocalPicker} />);

    // Center canvas scope is hidden in split mode
    expect(container.querySelector('[data-canvas-scope="paper"]')).toBeNull();
    // Active term dot is hidden when activeTermLookup is null
    expect(container.querySelector('[data-term-active-dot="true"]')).toBeNull();

    // Switch stage to full -> center canvas scope switch appears
    const fullBtn = container.querySelector<HTMLButtonElement>('[data-workspace-stage="full"]');
    expect(fullBtn).toBeTruthy();
    act(() => {
      fullBtn?.click();
    });
    expect(useLayoutStore.getState().workspaceStage).toBe('full');
    const crossBtn = container.querySelector<HTMLButtonElement>('[data-canvas-scope="cross"]');
    expect(crossBtn).toBeTruthy();
    act(() => {
      crossBtn?.click();
    });
    expect(useLayoutStore.getState().canvasScope).toBe('cross');

    // Inspect a term -> 5px amber dot appears while term sheet is closed, hides when opened
    act(() => {
      useTabsStore.getState().inspectTerm(tabId, {
        key: 'id:attention',
        sourceKind: 'lexicon',
        zh: '注意力',
        en: 'attention',
        sourcePage: 1,
      });
    });
    expect(container.querySelector('[data-term-active-dot="true"]')).toBeTruthy();

    const termsBtn = container.querySelector<HTMLButtonElement>('[data-term-sheet-toggle="true"]');
    act(() => {
      termsBtn?.click();
    });
    expect(useLayoutStore.getState().termSheetOpen).toBe(true);
    expect(container.querySelector('[data-term-active-dot="true"]')).toBeNull();

    // Open overflow menu and trigger theme switch + export-zip custom event + settings
    const moreBtn = container.querySelector<HTMLButtonElement>('[data-shell-more-btn="true"]');
    act(() => {
      moreBtn?.click();
    });
    expect(moreBtn?.getAttribute('aria-expanded')).toBe('true');

    const sepiaBtn = container.querySelector<HTMLButtonElement>('[data-theme-set="sepia"]');
    act(() => {
      sepiaBtn?.click();
    });
    expect(usePreferencesStore.getState().theme).toBe('sepia');

    const exportZipBtn = container.querySelector<HTMLButtonElement>(
      '[data-shell-menu-action="export-zip"]',
    );
    act(() => {
      exportZipBtn?.click();
    });
    expect(workspaceEvents).toContain('export-zip');

    window.removeEventListener('refpin:workspace-action', onWorkspaceAction);
    unmount();
  });

  it('renders v3 Paper Whisper TopBar with reading modes, ruby cycling, jump-back, and reader-mode snip hiding', () => {
    useLayoutStore.setState({ drawerOpen: false, snipMode: false });
    usePreferencesStore.setState({
      translateViewMode: 'overlay',
      translateProfile: { ...DEFAULT_TRANSLATE_PROFILE, rubyTermMode: 'smart' },
    });

    const onJumpPage = vi.fn();
    const onJumpBack = vi.fn();
    const onZoom = vi.fn();
    const onFitWidth = vi.fn();

    const { container, unmount } = render(
      <TopBar
        numPages={15}
        currentPage={4}
        scale={1.0}
        assetCount={7}
        translating={true}
        translatedPages={3}
        canJumpBack={true}
        jumpBackPage={2}
        onJumpBack={onJumpBack}
        onJumpPage={onJumpPage}
        onZoom={onZoom}
        onFitWidth={onFitWidth}
      />,
    );

    // Translating progress counter visible while translating
    expect(container.querySelector('[data-translate-progress="true"]')?.textContent).toContain(
      '3/15',
    );

    // Jump-back link fires callback
    const jumpBackBtn = container.querySelector<HTMLButtonElement>('[data-jump-back-btn="true"]');
    expect(jumpBackBtn).toBeTruthy();
    act(() => {
      jumpBackBtn?.click();
    });
    expect(onJumpBack).toHaveBeenCalledTimes(1);

    // Ruby cycles smart -> underline -> all -> off
    const rubyBtn = container.querySelector<HTMLButtonElement>('[data-ruby-mode]');
    expect(rubyBtn?.getAttribute('data-ruby-mode')).toBe('smart');
    act(() => {
      rubyBtn?.click();
    });
    expect(usePreferencesStore.getState().translateProfile.rubyTermMode).toBe('underline');

    // Snip visible in overlay mode, hidden in reader mode
    expect(container.querySelector('[data-snip-toggle="true"]')).toBeTruthy();
    const readerBtn = container.querySelector<HTMLButtonElement>('[data-translate-mode="reader"]');
    act(() => {
      readerBtn?.click();
    });
    expect(usePreferencesStore.getState().translateViewMode).toBe('reader');
    expect(container.querySelector('[data-snip-toggle="true"]')).toBeNull();

    // Reader mode renders inline Translated / Bilingual switch directly in TopBar
    const bilingualReaderBtn = container.querySelector<HTMLButtonElement>(
      '[data-reader-source-btn="bilingual"]',
    );
    expect(bilingualReaderBtn).toBeTruthy();
    act(() => {
      bilingualReaderBtn?.click();
    });
    expect(useLayoutStore.getState().readerSourceMode).toBe('bilingual');

    // AA contrast guards: jump-back uses text-paper-goldtext and asset count avoids opacity-60
    expect(jumpBackBtn?.className).toContain('text-paper-goldtext');
    expect(container.querySelector('[data-paper-index-toggle="true"] .opacity-60')).toBeNull();

    unmount();
  });

  it('renders quiet bottom-14 frosted ToastViewport with AA goldtext action, single-axis Landing TabBar, ghost dragleave/0-coord guard, TabBar stage/resize scroll, TopBar hairline/blur, and BilingualSidePane polish', async () => {
    // 1. ToastViewport: bottom-14 quiet optical surface + text-paper-goldtext action
    const undoSpy = vi.fn();
    useOverlayStore.setState({
      toast: {
        id: 1,
        notice: '已钉住 Figure 2',
        action: { label: '撤销', run: undoSpy },
      },
    });
    const toastView = render(<ToastViewport />);
    const statusEl = toastView.container.querySelector('[role="status"]') as HTMLElement;
    expect(statusEl).toBeTruthy();
    expect(statusEl.className).toContain('bottom-14');
    expect(statusEl.className).not.toContain('top-12');
    expect(statusEl.className).not.toContain('bottom-5');
    expect(statusEl.className).toContain('bg-[var(--surface-elevated)]');
    expect(statusEl.className).not.toContain('bg-paper-ink');
    const actionBtn = statusEl.querySelector('button') as HTMLButtonElement;
    expect(actionBtn.className).toContain('text-paper-goldtext');
    act(() => {
      actionBtn.click();
    });
    expect(undoSpy).toHaveBeenCalledTimes(1);
    toastView.unmount();

    // 2. TabBar: Landing single 40px utility axis when activeTabId === null, AND active tab scrollIntoView on activeTabId, workspaceStage, and ResizeObserver
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const origRO = globalThis.ResizeObserver;
    const scrollIntoViewSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy;
    let capturedRoCb: ResizeObserverCallback | null = null;
    class MockResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        capturedRoCb = cb;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    try {
      useTabsStore.setState({ tabs: [], activeTabId: null });
      const onOpenBackup = vi.fn();
      const onOpenShortcuts = vi.fn();
      const onOpenSettings = vi.fn();
      const landingBar = render(
        <TabBar
          onOpenLocalPicker={vi.fn()}
          onOpenBackup={onOpenBackup}
          onOpenShortcuts={onOpenShortcuts}
          onOpenSettings={onOpenSettings}
        />,
      );
      expect(landingBar.container.querySelector('[data-landing-utilities="true"]')).toBeTruthy();
      act(() => {
        landingBar.container.querySelector<HTMLButtonElement>('[data-landing-action="backup"]')?.click();
        landingBar.container.querySelector<HTMLButtonElement>('[data-landing-action="shortcuts"]')?.click();
        landingBar.container.querySelector<HTMLButtonElement>('[data-landing-action="settings"]')?.click();
      });
      expect(onOpenBackup).toHaveBeenCalledTimes(1);
      expect(onOpenShortcuts).toHaveBeenCalledTimes(1);
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
      landingBar.unmount();

      useTabsStore.setState({ tabs: [], activeTabId: null });
      useLayoutStore.setState({ workspaceStage: 'split' });
      const t1 = useTabsStore.getState().createTab({ fileName: 'Paper1.pdf', persist: false });
      const t2 = useTabsStore.getState().createTab({ fileName: 'Paper2.pdf', persist: false });
      const tabBarView = render(<TabBar onOpenLocalPicker={vi.fn()} />);
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
      scrollIntoViewSpy.mockClear();
      act(() => {
        useTabsStore.getState().activateTab(t1);
      });
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });

      // Stage transition split -> full re-scrolls active tab
      scrollIntoViewSpy.mockClear();
      act(() => {
        useLayoutStore.getState().setWorkspaceStage('full');
      });
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });

      // ResizeObserver shrinking tabListRef also re-scrolls active tab
      scrollIntoViewSpy.mockClear();
      expect(capturedRoCb).not.toBeNull();
      act(() => {
        capturedRoCb!([], {} as ResizeObserver);
      });
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });

      expect(t2).toBeTruthy();
      tabBarView.unmount();
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      globalThis.ResizeObserver = origRO;
    }

    // 2b. TopBar: adds bottom hairline in reader/split modes, blurs on pointer click (detail > 0), and preserves focus on keyboard activation (detail === 0)
    usePreferencesStore.setState({ translateViewMode: 'overlay' });
    const topBarView = render(
      <TopBar
        numPages={15}
        currentPage={4}
        scale={1}
        onJumpPage={vi.fn()}
        onZoom={vi.fn()}
        onFitWidth={vi.fn()}
      />,
    );
    const headerEl = topBarView.container.querySelector('[data-paper-whisper-header="true"]') as HTMLElement;
    expect(headerEl.className).not.toContain('border-b');
    const splitModeBtn = topBarView.container.querySelector<HTMLButtonElement>('[data-translate-mode="split"]')!;
    act(() => {
      splitModeBtn.focus();
      splitModeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(document.activeElement).not.toBe(splitModeBtn);
    expect(headerEl.className).toContain('border-b');
    const readerModeBtn = topBarView.container.querySelector<HTMLButtonElement>('[data-translate-mode="reader"]')!;
    act(() => {
      readerModeBtn.focus();
      readerModeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    });
    expect(document.activeElement).toBe(readerModeBtn);
    expect(headerEl.className).toContain('border-b');
    act(() => {
      readerModeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(document.activeElement).not.toBe(readerModeBtn);
    topBarView.unmount();

    // 3. LandingView: no duplicate header, ghost dragleave clears inline opacity + guards (0,0), omits duplicate filename snippet
    vi.useFakeTimers();
    const searchSpy = vi.spyOn(desktopAdapter, 'searchLibrary').mockResolvedValue([
      {
        paperHash: 'hash-dup',
        fileName: 'Attention Is All You Need.pdf',
        sourceKind: 'paper',
        pageNumber: null,
        snippet: 'Attention Is All You Need.pdf',
      },
    ]);
    const landingView = render(
      <LandingView
        recent={[
          {
            paperHash: 'hash-dup',
            filePath: null,
            fileName: 'Attention Is All You Need.pdf',
            sampleId: 'attention',
            numPages: 15,
            lastPage: 4,
            lastScrollTop: 0,
            scale: 1,
            lastOpenedAt: Date.now(),
            pinCount: 1,
          },
        ]}
        onPickLocal={vi.fn()}
        onDropFile={vi.fn()}
        onOpenSample={vi.fn()}
        onOpenRecent={vi.fn()}
        onDeleteRecent={vi.fn()}
        onOpenRemote={vi.fn().mockResolvedValue(undefined)}
        onOpenTranslateSettings={vi.fn()}
        onOpenBackup={vi.fn()}
      />,
    );
    expect(landingView.container.querySelector('header')).toBeNull();
    expect(landingView.container.innerHTML).not.toContain('text-paper-muted/75');
    expect(landingView.container.innerHTML).not.toContain('text-paper-muted/80');

    // Drag (0,0) must not show ghost over top-left brand, while valid coords + dragleave must clear inline opacity
    const dragCanvas = landingView.container.querySelector('[data-drag-state]') as HTMLElement;
    const ghostPaper = landingView.container.querySelector('[data-ghost-paper]') as HTMLElement;
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    const rafQueue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    window.cancelAnimationFrame = vi.fn();
    try {
      act(() => {
        const enterZero = new Event('dragenter', { bubbles: true, cancelable: true }) as DragEvent;
        Object.defineProperty(enterZero, 'clientX', { value: 0 });
        Object.defineProperty(enterZero, 'clientY', { value: 0 });
        Object.defineProperty(enterZero, 'dataTransfer', { value: { items: [] } });
        dragCanvas.dispatchEvent(enterZero);
      });
      expect(dragCanvas.getAttribute('data-drag-state')).toBe('hovering');
      expect(ghostPaper.getAttribute('data-ghost-paper')).toBe('hidden');
      expect(ghostPaper.style.opacity).toBe('');

      act(() => {
        const overValid = new Event('dragover', { bubbles: true, cancelable: true }) as DragEvent;
        Object.defineProperty(overValid, 'clientX', { value: 840 });
        Object.defineProperty(overValid, 'clientY', { value: 340 });
        Object.defineProperty(overValid, 'dataTransfer', { value: { dropEffect: '' } });
        dragCanvas.dispatchEvent(overValid);
      });
      act(() => {
        rafQueue.shift()?.(16);
      });
      expect(ghostPaper.getAttribute('data-ghost-paper')).toBe('visible');
      expect(ghostPaper.style.opacity).toBe('1');

      act(() => {
        const leaveEvt = new Event('dragleave', { bubbles: true, cancelable: true }) as DragEvent;
        dragCanvas.dispatchEvent(leaveEvt);
      });
      expect(dragCanvas.getAttribute('data-drag-state')).toBe('empty');
      expect(ghostPaper.getAttribute('data-ghost-paper')).toBe('hidden');
      expect(ghostPaper.style.opacity).toBe('');
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }

    const input = landingView.container.querySelector('input') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(input, 'Attention');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(220);
      await Promise.resolve();
    });
    const hitBtn = landingView.container.querySelector(
      '[data-library-search-results="true"] li button',
    );
    const filenameMatches = (hitBtn?.textContent ?? '').match(/Attention Is All You Need\.pdf/g);
    expect(filenameMatches).toHaveLength(1);
    searchSpy.mockRestore();
    landingView.unmount();
    vi.useRealTimers();

    // 4. BilingualSidePane: calm amber cold-start CTA & no leaked 1.08× QA factor
    const getJsonSpy = vi
      .spyOn(desktopAdapter, 'getJson')
      .mockResolvedValue({ status: 0, ok: false, data: null, body: '' });
    usePreferencesStore.setState({
      translateProfile: { ...DEFAULT_TRANSLATE_PROFILE, providerKind: 'openai_compat', apiKey: '' },
      credentialStatus: {
        llmApiKey: false,
        externalParserToken: false,
        webdavPassword: false,
        syncE2ePassphrase: false,
        semanticScholarApiKey: false,
      },
    });
    const mockTranslation = {
      blocksByPage: {},
      donePages: 0,
      running: false,
      error: null,
      retryBlock: vi.fn(async () => {}),
      clearCacheAndRetranslate: vi.fn(async () => {}),
      resume: vi.fn(),
      stop: vi.fn(),
    };
    const bilingualCold = render(
      <BilingualSidePane
        currentPage={1}
        numPages={5}
        translation={mockTranslation}
        onJumpToRect={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    const previewCta = Array.from(bilingualCold.container.querySelectorAll('button')).find((b) =>
      /离线预览|offline preview/i.test(b.textContent ?? ''),
    );
    expect(previewCta).toBeTruthy();
    expect(previewCta?.className).toContain('bg-[var(--amber-soft)]');
    expect(previewCta?.className).not.toContain('bg-paper-ink');
    bilingualCold.unmount();

    usePreferencesStore.setState({
      translateProfile: {
        ...DEFAULT_TRANSLATE_PROFILE,
        providerKind: 'deterministic_eval',
        stressFactor: 1.08,
      },
    });
    const bilingualEval = render(
      <BilingualSidePane
        currentPage={1}
        numPages={5}
        translation={mockTranslation}
        onJumpToRect={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(bilingualEval.container.textContent).not.toContain('1.08×');
    bilingualEval.unmount();
    getJsonSpy.mockRestore();
  });

  it('enforces Wave 3 WCAG AA Landing CTA, TabBar keys/grid/ARIA/menu, TopBar focus/Esc, ModalDialog focus return, Settings tab arrows, and rounded-md chips', async () => {
    // 1. LandingView Spotlight URL CTA uses WCAG AA >= 5.0:1 theme tokens across Light/Sepia/Dark
    const landingView = render(
      <LandingView
        recent={[]}
        onPickLocal={vi.fn()}
        onDropFile={vi.fn()}
        onOpenSample={vi.fn()}
        onOpenRecent={vi.fn()}
        onDeleteRecent={vi.fn()}
        onOpenRemote={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const urlInput = landingView.container.querySelector('input') as HTMLInputElement;
    const setInputVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setInputVal.call(urlInput, '1706.03762');
      urlInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitCta = landingView.container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitCta).toBeTruthy();
    expect(submitCta.className).toContain('bg-paper-goldtext');
    expect(submitCta.className).toContain('text-[#fffaf2]');
    expect(submitCta.className).toContain("[[data-theme='dark']_&]:bg-paper-gold");
    expect(submitCta.className).toContain("[[data-theme='dark']_&]:text-paper-bg");
    expect(submitCta.className).not.toContain('text-white');
    landingView.unmount();

    // 2. TabBar: 4-tab Pure/Split grid, non-nested role="tab" with Arrow/Home/End nav, overflow menu focus/keys/Esc, and zero inline fixed leak onto Landing
    useTabsStore.setState({ tabs: [], activeTabId: null });
    useLayoutStore.setState({ workspaceStage: 'split', canvasScope: 'paper' });
    const t1 = useTabsStore.getState().createTab({ fileName: 'Attention.pdf', persist: false });
    const t2 = useTabsStore.getState().createTab({ fileName: 'ResNet.pdf', persist: false });
    const t3 = useTabsStore.getState().createTab({ fileName: 'Sample-ZH.pdf', persist: false });
    const t4 = useTabsStore.getState().createTab({ fileName: 'LIGO.pdf', persist: false });
    useTabsStore.getState().activateTab(t1);

    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    const rafQueue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    window.cancelAnimationFrame = vi.fn();

    const tabBar = render(<TabBar onOpenLocalPicker={vi.fn()} />);
    try {
      const shellHeader = tabBar.container.querySelector<HTMLElement>('[data-shell-bar="true"]')!;
      // Split stage (!showCanvasScope) expands left tab strip cleanly (auto right, no 50% squeeze)
      expect(shellHeader.className).toContain('grid-cols-[minmax(0,1fr)_auto_auto]');
      expect(shellHeader.className).not.toContain('grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]');

      // Full stage (showCanvasScope) uses symmetric centered 3-column grid
      act(() => {
        useLayoutStore.getState().setWorkspaceStage('full');
      });
      expect(shellHeader.className).toContain('grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]');
      act(() => {
        useLayoutStore.getState().setWorkspaceStage('split');
      });
      expect(shellHeader.className).toContain('grid-cols-[minmax(0,1fr)_auto_auto]');

      // role="tab" is on the primary <button> with zero nested <button> inside
      const tabBtns = Array.from(tabBar.container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      expect(tabBtns).toHaveLength(4);
      for (const btn of tabBtns) {
        expect(btn.tagName).toBe('BUTTON');
        expect(btn.querySelector('button')).toBeNull();
      }
      expect(tabBtns[0].getAttribute('aria-selected')).toBe('true');

      // ArrowRight / End / Home / ArrowLeft roving keyboard nav
      act(() => {
        tabBtns[0].focus();
        tabBtns[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      });
      expect(useTabsStore.getState().activeTabId).toBe(t2);
      expect(document.activeElement).toBe(tabBtns[1]);

      act(() => {
        tabBtns[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      });
      expect(useTabsStore.getState().activeTabId).toBe(t4);
      expect(document.activeElement).toBe(tabBtns[3]);

      act(() => {
        tabBtns[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      });
      expect(useTabsStore.getState().activeTabId).toBe(t1);
      expect(document.activeElement).toBe(tabBtns[0]);

      act(() => {
        tabBtns[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      });
      expect(useTabsStore.getState().activeTabId).toBe(t4);
      expect(document.activeElement).toBe(tabBtns[3]);
      expect(t3).toBeTruthy();

      // Overflow `⋯` menu: focus first menuitem via rAF, ArrowDown/ArrowUp/End/Home, Escape restores focus to trigger & clears inline styles
      const moreBtn = tabBar.container.querySelector<HTMLButtonElement>('[data-shell-more-btn="true"]')!;
      const moreMenu = tabBar.container.querySelector<HTMLDivElement>('[role="menu"]')!;
      act(() => {
        moreBtn.click();
      });
      expect(moreBtn.getAttribute('aria-expanded')).toBe('true');
      expect(moreMenu.style.position).toBe('fixed');

      act(() => {
        while (rafQueue.length > 0) rafQueue.shift()?.(16);
      });
      const menuItems = Array.from(
        moreMenu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]'),
      );
      expect(menuItems.length).toBeGreaterThanOrEqual(5);
      expect(document.activeElement).toBe(menuItems[0]);

      act(() => {
        moreMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(menuItems[1]);

      act(() => {
        moreMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(menuItems[menuItems.length - 1]);

      act(() => {
        moreMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(menuItems[menuItems.length - 2]);

      act(() => {
        moreMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(moreBtn.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(moreBtn);
      expect(moreMenu.style.position).toBe('');
      expect(moreMenu.style.top).toBe('');

      // Re-open `⋯` (sets inline fixed top) and immediately switch Home (activeTabId = null):
      // React distinct keys + cleanup must guarantee ZERO leaked fixed style on Landing utilities
      act(() => {
        moreBtn.click();
      });
      expect(moreMenu.style.position).toBe('fixed');
      act(() => {
        useTabsStore.getState().activateTab(null);
      });
      const landingUtils = tabBar.container.querySelector<HTMLElement>('[data-landing-utilities="true"]')!;
      expect(landingUtils).toBeTruthy();
      expect(landingUtils.style.position).toBe('');
      const backupWrapper = landingUtils
        .querySelector<HTMLElement>('[data-landing-action="backup"]')!
        .parentElement as HTMLElement;
      expect(backupWrapper.style.position).toBe('');
      expect(backupWrapper.style.top).toBe('');
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
      tabBar.unmount();
    }

    // 3. TopBar PageInput: visible focus-visible ring (no bare outline-none) + Escape does not block external popover dismiss
    usePreferencesStore.setState({ translateViewMode: 'reader' });
    const topBarView = render(
      <TopBar
        numPages={15}
        currentPage={4}
        scale={1}
        onJumpPage={vi.fn()}
        onZoom={vi.fn()}
        onFitWidth={vi.fn()}
      />,
    );
    const pageInput = topBarView.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    const inputClasses = pageInput.className.split(/\s+/);
    expect(inputClasses).not.toContain('outline-none');
    expect(pageInput.className).toContain('focus-visible:outline-2');
    expect(pageInput.className).toContain('focus-visible:outline-paper-gold');

    // Escape with NO external popover open calls preventDefault()
    act(() => {
      pageInput.focus();
    });
    const escNoPop = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      pageInput.dispatchEvent(escNoPop);
    });
    expect(escNoPop.defaultPrevented).toBe(true);

    // Escape WITH external popover open does NOT call preventDefault() so document-level Esc closes popover
    const fakeMoreBtn = document.createElement('button');
    fakeMoreBtn.setAttribute('data-shell-more-btn', 'true');
    fakeMoreBtn.setAttribute('aria-expanded', 'true');
    document.body.appendChild(fakeMoreBtn);
    try {
      act(() => {
        pageInput.focus();
      });
      const escWithPop = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        pageInput.dispatchEvent(escWithPop);
      });
      expect(escWithPop.defaultPrevented).toBe(false);
    } finally {
      fakeMoreBtn.remove();
    }

    // Reader source mode buttons also preserve focus on keyboard activation (detail === 0) and blur on pointer click (detail === 1)
    const bilingualSrcBtn = topBarView.container.querySelector<HTMLButtonElement>(
      '[data-reader-source-btn="bilingual"]',
    )!;
    act(() => {
      bilingualSrcBtn.focus();
      bilingualSrcBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    });
    expect(document.activeElement).toBe(bilingualSrcBtn);
    act(() => {
      bilingualSrcBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(document.activeElement).not.toBe(bilingualSrcBtn);
    topBarView.unmount();

    // 4. ModalDialog restores focus to the trigger element on close
    const triggerBtn = document.createElement('button');
    triggerBtn.textContent = 'Open Settings';
    document.body.appendChild(triggerBtn);
    try {
      triggerBtn.focus();
      expect(document.activeElement).toBe(triggerBtn);
      const modalRoot = document.createElement('div');
      document.body.appendChild(modalRoot);
      const root = createRoot(modalRoot);
      const onModalClose = vi.fn();
      act(() => {
        root.render(
          <ModalDialog open={true} onClose={onModalClose} ariaLabel="Test Modal">
            <button type="button" autoFocus>
              Inside Modal
            </button>
          </ModalDialog>,
        );
      });
      act(() => {
        root.render(
          <ModalDialog open={false} onClose={onModalClose} ariaLabel="Test Modal">
            <button type="button" autoFocus>
              Inside Modal
            </button>
          </ModalDialog>,
        );
      });
      expect(document.activeElement).toBe(triggerBtn);
      act(() => root.unmount());
      modalRoot.remove();
    } finally {
      triggerBtn.remove();
    }

    // 5. TranslateSettingsDialog tab ArrowLeft/ArrowRight nav & LayoutEngineSettingsPanel rounded-md chips
    const settingsView = render(
      <TranslateSettingsDialog open={true} initialTab="translation" onClose={vi.fn()} />,
    );
    const sectionTabs = Array.from(
      settingsView.container.querySelectorAll<HTMLButtonElement>('.refpin-tab-btn'),
    );
    expect(sectionTabs).toHaveLength(4);
    act(() => {
      sectionTabs[0].focus();
      sectionTabs[0].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
      );
    });
    expect(sectionTabs[1].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(sectionTabs[1]);

    // Select External API card inside Layout Engine tab and verify rounded-md (zero stray rounded-full pills)
    const layoutRadios = Array.from(
      settingsView.container.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    );
    expect(layoutRadios).toHaveLength(3);
    act(() => {
      layoutRadios[2].click();
    });
    const layoutPanel = layoutRadios[0].closest('[role="tabpanel"]')!;
    const strayPills = Array.from(layoutPanel.querySelectorAll<HTMLElement>('.rounded-full')).filter(
      (el) => el.getAttribute('aria-hidden') !== 'true',
    );
    expect(strayPills).toHaveLength(0);

    // ArrowLeft back to Translation tab & verify provider tablist ArrowRight navigation
    act(() => {
      sectionTabs[1].focus();
      sectionTabs[1].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
      );
    });
    expect(sectionTabs[0].getAttribute('aria-selected')).toBe('true');
    const providerTablist = settingsView.container.querySelectorAll<HTMLElement>('[role="tablist"]')[1];
    const providerTabs = Array.from(providerTablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(providerTabs).toHaveLength(3);
    act(() => {
      providerTabs[0].focus();
      providerTabs[0].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
      );
    });
    expect(providerTabs[1].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(providerTabs[1]);
    settingsView.unmount();
  });
});
