// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DEFAULT_TRANSLATE_PROFILE } from '../../domain/desktop';
import { setLocale } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useDesktopTranslation } from '../../services/useDesktopTranslation';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import { useTranslationStore } from '../../state/translationStore';
import * as highlightsUtils from '../../utils/highlights';
import { SelectionToolbar } from '../../features/annotations/SelectionToolbar';
import { CommandPaletteDialog } from '../../features/overlays/CommandPaletteDialog';
import { TranslateSettingsDialog } from '../../features/translation/TranslateSettingsDialog';
import { ModalDialog } from '../ModalDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MountedView {
  container: HTMLDivElement;
  rerender: (el: ReactElement) => void;
  unmount: () => void;
}

const activeViews: MountedView[] = [];

function renderIntoDom(element: ReactElement): MountedView {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
  const view: MountedView = {
    container,
    rerender: (nextEl: ReactElement) => {
      act(() => {
        root?.render(nextEl);
      });
    },
    unmount: () => {
      act(() => {
        root?.unmount();
      });
      container.remove();
    },
  };
  activeViews.push(view);
  return view;
}

function firePointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointerup',
  init: { clientX: number; clientY: number },
) {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  const ev = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
  });
  act(() => {
    target.dispatchEvent(ev);
  });
}

beforeEach(() => {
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
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
  setLocale('en');
  useOverlayStore.setState({ toast: null, explainRequest: null, lightboxItem: null });
  useTranslationStore.getState().clearAllTranslations();
  usePreferencesStore.setState({
    theme: 'dark',
    translateProfile: { ...DEFAULT_TRANSLATE_PROFILE },
    credentialStatus: {
      llmApiKey: false,
      externalParserToken: false,
      webdavPassword: false,
      syncE2ePassphrase: false,
    },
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

afterEach(() => {
  while (activeViews.length > 0) {
    activeViews.pop()!.unmount();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave-4 Hydrogen Canvas/Modal/Settings/Selection/Translation fixes', () => {
  it('guards ModalDialog backdrop dismissal for 280ms after opening while keeping Escape immediate', () => {
    vi.useFakeTimers();
    const onClose = vi.fn();

    const { container } = renderIntoDom(
      <ModalDialog open={true} onClose={onClose} ariaLabel="Lightbox">
        <div className="p-4">Content</div>
      </ModalDialog>,
    );

    const dialog = container.querySelector<HTMLDialogElement>('dialog')!;
    expect(dialog).not.toBeNull();
    // Native closedby starts as 'closerequest' during the 280ms guard
    expect(dialog.getAttribute('closedby')).toBe('closerequest');

    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      x: 140,
      y: 80,
      left: 140,
      top: 80,
      right: 1300,
      bottom: 820,
      width: 1160,
      height: 740,
      toJSON: () => ({}),
    } as DOMRect);

    // Click 2 of a double-click landing on the outer backdrop at 100ms is ignored
    act(() => {
      vi.advanceTimersByTime(100);
    });
    firePointer(dialog, 'pointerdown', { clientX: 1312, clientY: 120 });
    firePointer(dialog, 'pointerup', { clientX: 1312, clientY: 120 });
    expect(onClose).not.toHaveBeenCalled();

    // After 280ms guard elapses, closedby arms to 'any' and outer backdrop click dismisses cleanly
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(dialog.getAttribute('closedby')).toBe('any');
    firePointer(dialog, 'pointerdown', { clientX: 1312, clientY: 120 });
    firePointer(dialog, 'pointerup', { clientX: 1312, clientY: 120 });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape still closes immediately even right after opening
    const onEscapeClose = vi.fn();
    const view2 = renderIntoDom(
      <ModalDialog open={true} onClose={onEscapeClose} ariaLabel="Immediate Esc">
        <button type="button">OK</button>
      </ModalDialog>,
    );
    const dialog2 = view2.container.querySelector<HTMLDialogElement>('dialog')!;
    act(() => {
      dialog2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onEscapeClose).toHaveBeenCalledTimes(1);
  });

  it('uses text-[var(--paper-ink-2)] for active CommandPaletteDialog subtitle contrast in Dark mode', () => {
    const { container } = renderIntoDom(
      <CommandPaletteDialog
        open={true}
        onClose={vi.fn()}
        outline={[]}
        assets={[
          {
            key: 'fig-1',
            kind: 'figure',
            label: 'Figure 1',
            caption: 'The Transformer model architecture',
            pageNumber: 3,
            cropRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 },
          },
          {
            key: 'fig-2',
            kind: 'figure',
            label: 'Figure 2',
            caption: 'Scaled Dot-Product Attention',
            pageNumber: 4,
            cropRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.4 },
          },
        ]}
        references={[]}
        glossary={[]}
        highlights={[]}
        numPages={15}
        actions={[]}
        onJumpPage={vi.fn()}
        onPinAsset={vi.fn()}
        onPinReference={vi.fn()}
        onPinGlossary={vi.fn()}
      />,
    );

    const options = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options.length).toBeGreaterThanOrEqual(2);
    const activeSubtitle = options[0].querySelector('p')!;
    const inactiveSubtitle = options[1].querySelector('p')!;
    expect(activeSubtitle.className).toContain('text-[var(--paper-ink-2)]');
    expect(activeSubtitle.className).not.toContain('text-paper-muted');
    expect(inactiveSubtitle.className).toContain('text-paper-muted');
  });

  it('validates TranslateSettingsDialog via noValidate, saves untouched Layout/Sync when Custom API URL is empty, and redirects with inline error when user clears URL', async () => {
    vi.spyOn(desktopAdapter, 'getJson').mockResolvedValue({
      ok: true,
      status: 200,
      body: JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }),
      data: { models: [{ name: 'qwen2.5:7b' }] },
    });

    // Case 1: Stored profile already has empty Custom API URL, user opens Layout tab and saves cleanly
    usePreferencesStore.setState({
      translateProfile: {
        ...DEFAULT_TRANSLATE_PROFILE,
        providerKind: 'openai_compat',
        apiBaseUrl: '',
        model: 'custom-model',
      },
    });
    const onClose1 = vi.fn();
    const view1 = renderIntoDom(
      <TranslateSettingsDialog open={true} initialTab="layout" onClose={onClose1} />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const form1 = view1.container.querySelector('form')!;
    expect(form1.noValidate).toBe(true);

    // Ollama count badge uses rounded-md (not rounded-full)
    const ollamaBadge = Array.from(view1.container.querySelectorAll('span')).find(
      (el) => el.textContent?.trim() === '1' && el.className.includes('bg-[var(--amber-soft)]'),
    );
    expect(ollamaBadge).toBeTruthy();
    expect(ollamaBadge!.className).toContain('rounded-md');
    expect(ollamaBadge!.className).not.toContain('rounded-full');

    // Selected radio card description in Layout Engine uses text-[var(--paper-ink-2)] for Dark AA
    const layoutRadios = Array.from(view1.container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(layoutRadios[0].querySelector('span.block')?.className).toContain('text-[var(--paper-ink-2)]');
    expect(layoutRadios[1].querySelector('span.block')?.className).toContain('text-paper-muted');

    // Select External API, clear endpoint, click Probe endpoint -> shows endpoint-only EN message
    act(() => {
      layoutRadios[2].click();
    });
    const endpointInput = view1.container.querySelector<HTMLInputElement>(
      'input[placeholder="http://127.0.0.1:8000"]',
    )!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(endpointInput, '');
      endpointInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const probeBtn = Array.from(view1.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Test') || b.textContent?.includes('Probe') || b.textContent?.includes('测试'),
    )!;
    await act(async () => {
      probeBtn.click();
    });
    expect(view1.container.textContent).toContain('Enter a valid HTTP(S) endpoint URL.');
    expect(view1.container.textContent).not.toContain('model name');

    // An invalid parser destination must keep the settings draft open.
    act(() => { form1.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(onClose1).not.toHaveBeenCalled();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(endpointInput,'http://127.0.0.1:8000');
      endpointInput.dispatchEvent(new Event('input',{bubbles:true}));
    });

    // Switch to Cloud Sync tab -> selected radio card description uses text-[var(--paper-ink-2)]
    const tabs1 = Array.from(view1.container.querySelectorAll<HTMLButtonElement>('.refpin-tab-btn'));
    act(() => {
      tabs1[3].click();
    });
    const syncRadios = Array.from(view1.container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(syncRadios[0].querySelector('span.leading-relaxed')?.className).toContain('text-[var(--paper-ink-2)]');
    expect(syncRadios[1].querySelector('span.leading-relaxed')?.className).toContain('text-paper-muted');
    act(() => {
      syncRadios[2].click();
    });

    const dav = view1.container.querySelector<HTMLInputElement>('input[placeholder^="https://dav."]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(dav,'https://dav.example.com/papers');
      dav.dispatchEvent(new Event('input',{bubbles:true}));
    });
    // Save from Sync tab succeeds cleanly without stalling on hidden empty Translation URL
    act(() => {
      form1.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onClose1).toHaveBeenCalledTimes(1);
    expect(usePreferencesStore.getState().cloudSyncConfig.mode).toBe('webdav');
    view1.unmount();

    // Case 2: User actively clicks Custom API (clearing URL) on Translation tab, switches to Layout, clicks Save -> switches back & shows inline alert
    usePreferencesStore.setState({
      translateProfile: { ...DEFAULT_TRANSLATE_PROFILE },
    });
    const onClose2 = vi.fn();
    const view2 = renderIntoDom(
      <TranslateSettingsDialog open={true} initialTab="translation" onClose={onClose2} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const customBtn = Array.from(view2.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Custom'),
    )!;
    act(() => {
      customBtn.click();
    });
    const tabs2 = Array.from(view2.container.querySelectorAll<HTMLButtonElement>('.refpin-tab-btn'));
    act(() => {
      tabs2[1].click(); // switch to Layout Engine
    });
    expect(tabs2[1].getAttribute('aria-selected')).toBe('true');

    const form2 = view2.container.querySelector('form')!;
    act(() => {
      form2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onClose2).not.toHaveBeenCalled();
    expect(tabs2[0].getAttribute('aria-selected')).toBe('true');
    const alert = view2.container.querySelector('[data-settings-validation-error="true"]');
    expect(alert).not.toBeNull();
    expect(alert!.getAttribute('role')).toBe('alert');
  });

  it('clears DOM selection after SelectionToolbar Clean copy so next click never ghost-reopens toolbar', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const removeAllRanges = vi.fn();
    vi.spyOn(window, 'getSelection').mockReturnValue({
      removeAllRanges,
    } as unknown as Selection);

    let selectionCleared = false;
    removeAllRanges.mockImplementation(() => {
      selectionCleared = true;
    });

    const extractSpy = vi.spyOn(highlightsUtils, 'extractSelectionFromContainer').mockImplementation(() =>
      selectionCleared
        ? null
        : {
            rawText: 'Attention Is All You Need',
            cleanText: 'Attention Is All You Need',
            pages: [
              {
                pageNumber: 1,
                text: 'Attention Is All You Need',
                rects: [{ x: 0.1, y: 0.1, width: 0.4, height: 0.03 }],
              },
            ],
            anchorRect: {
              left: 120,
              top: 160,
              right: 300,
              bottom: 180,
              width: 180,
              height: 20,
            },
          },
    );

    const containerEl = document.createElement('div');
    document.body.appendChild(containerEl);
    const containerRef = { current: containerEl };
    const tabId = useTabsStore.getState().createTab({ fileName: 'Attention.pdf', persist: false });

    renderIntoDom(
      <SelectionToolbar
        tabId={tabId}
        paperHash="hash-attention"
        paperTitle="Attention Is All You Need"
        containerRef={containerRef}
      />,
    );

    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
    });

    expect(extractSpy).toHaveBeenCalled();
    const toolbar = document.body.querySelector<HTMLElement>('[data-selection-toolbar]');
    expect(toolbar).not.toBeNull();
    const copyBtn = Array.from(toolbar!.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.includes('Clean copy'),
    )!;
    expect(copyBtn).toBeTruthy();

    await act(async () => {
      copyBtn.click();
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith('Attention Is All You Need');
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[data-selection-toolbar]')).toBeNull();

    // Subsequent mouseup elsewhere does NOT ghost-reopen SelectionToolbar
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
    });
    expect(document.body.querySelector('[data-selection-toolbar]')).toBeNull();
    containerEl.remove();
  });

  it('skips setting missingConfigPrompt error in unconfigured split (bilingual) mode so TopBar avoids amber error hairline', async () => {
    const tabId = useTabsStore.getState().createTab({ fileName: 'Attention.pdf', persist: false });
    const fakePdf = { numPages: 15 } as unknown as PDFDocumentProxy;

    function TranslationHarness() {
      useDesktopTranslation({
        tabId,
        pdfDoc: fakePdf,
        paperHash: 'hash-unconfigured-split',
        paperTitle: 'Attention Is All You Need',
        numPages: 15,
        currentPage: 1,
        mode: 'split',
        profile: { ...DEFAULT_TRANSLATE_PROFILE, apiKey: '' },
        glossaryMap: {},
        allowOfflineFallback: false,
      });
      return null;
    }

    renderIntoDom(<TranslationHarness />);
    await act(async () => {
      await Promise.resolve();
    });

    const tabState = useTranslationStore.getState().getTabState(tabId);
    expect(tabState.running).toBe(false);
    expect(tabState.error).toBeNull();
  });
});
