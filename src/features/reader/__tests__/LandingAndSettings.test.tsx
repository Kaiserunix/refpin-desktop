// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { LandingView } from '../LandingView';
import { TranslateSettingsDialog } from '../../translation/TranslateSettingsDialog';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { isProfileReadyForTranslation } from '../../../services/desktopTranslator';
import { DEFAULT_TRANSLATE_PROFILE } from '../../../domain/desktop';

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

  it('switches Settings tabs between Translation, Layout Engine (3-card picker), and Cloud Sync (3-card picker) and persists choices', () => {
    const onClose = vi.fn();
    const { container, unmount } = render(
      <TranslateSettingsDialog open={true} initialTab="layout" onClose={onClose} />,
    );

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('.refpin-tab-btn'));
    expect(tabs.length).toBe(3);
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
      tabs[2].click();
    });
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');
    const syncRadios = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(syncRadios.length).toBe(3);
    act(() => {
      syncRadios[2].click();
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
});
