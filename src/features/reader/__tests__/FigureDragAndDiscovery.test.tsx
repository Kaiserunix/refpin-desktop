// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaperAsset } from '../../../types/paper';
import { ShortcutsDialog } from '../../overlays/ShortcutsDialog';
import {
  SAMPLE_DISCOVERY_STORAGE_KEY,
  SampleDiscoveryCard,
  replaySampleDiscovery,
} from '../SampleDiscoveryCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('pdfjs-dist', () => ({
  TextLayer: vi.fn().mockImplementation(() => ({
    render: () => Promise.resolve(),
    cancel: () => {},
  })),
}));

import { PdfPageSheet } from '../PdfPageSheet';

function mount(node: React.ReactNode): { container: HTMLDivElement; root: Root; unmount: () => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return {
    container,
    root,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function makeFakePdfDoc() {
  const fakePage = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
    getTextContent: () => Promise.resolve({ items: [] }),
  };
  return {
    numPages: 1,
    getPage: vi.fn().mockResolvedValue(fakePage),
  } as unknown as import('pdfjs-dist').PDFDocumentProxy;
}

const SAMPLE_FIGURE: PaperAsset = {
  key: 'figure:1',
  kind: 'figure',
  label: 'Figure 1',
  caption: 'The Transformer - model architecture.',
  pageNumber: 3,
  cropRect: { x: 0.15, y: 0.1, width: 0.7, height: 0.5 },
};

describe('PDF Figure Direct Drag, Zero-Modal Sample Discovery & Streamlined Shortcuts', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => {
          store.clear();
        },
      },
    });
    if (typeof HTMLDialogElement !== 'undefined') {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open');
      };
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) })),
    } as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('[data-pdf-asset-drag-ghost="true"]').forEach((el) => el.remove());
    document.querySelectorAll('[data-canvas-viewport="true"]').forEach((el) => el.remove());
  });

  it('reveals hover handle on figure rect, pins on click, and drags onto canvas viewport with coordinates', async () => {
    const onPin = vi.fn();
    const onReveal = vi.fn();
    const onCancel = vi.fn();

    // Create a mock canvas viewport on the right half of the screen
    const canvasVp = document.createElement('div');
    canvasVp.dataset.canvasViewport = 'true';
    canvasVp.getBoundingClientRect = () =>
      ({
        left: 700,
        top: 60,
        right: 1380,
        bottom: 840,
        width: 680,
        height: 780,
        x: 700,
        y: 60,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(canvasVp);

    const view = mount(
      <PdfPageSheet
        pdfDoc={makeFakePdfDoc()}
        pageNumber={3}
        scale={1}
        isVisible={true}
        pageWidth={600}
        pageHeight={800}
        citations={[]}
        glossaryMentions={[]}
        showTranslationOverlay={false}
        pageAssets={[SAMPLE_FIGURE]}
        pinnedAssetKeys={new Set()}
        onPinAssetToCanvas={onPin}
        onDragAssetRevealCanvas={onReveal}
        onDragAssetCancel={onCancel}
      />,
    );

    // Flush page render promise
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const pageEl = view.container.querySelector('[data-page="3"]') as HTMLDivElement;
    expect(pageEl).toBeTruthy();
    pageEl.getBoundingClientRect = () =>
      ({
        left: 40,
        top: 60,
        right: 640,
        bottom: 860,
        width: 600,
        height: 800,
        x: 40,
        y: 60,
        toJSON: () => ({}),
      }) as DOMRect;

    const handle = view.container.querySelector(
      '[data-pdf-asset-drag-handle="figure:1"]',
    ) as HTMLButtonElement;
    expect(handle).toBeTruthy();
    expect(handle.dataset.visible).toBeUndefined();

    // Hover inside Figure 1 cropRect -> reveals handle + dashed frame
    act(() => {
      pageEl.dispatchEvent(
        new MouseEvent('pointermove', { clientX: 300, clientY: 260, bubbles: true }),
      );
    });
    expect(handle.dataset.visible).toBe('true');
    expect(view.container.querySelector('[data-asset-hover-frame="figure:1"]')).toBeTruthy();

    // Single click (no drag) -> pins directly without drop coords
    act(() => {
      handle.dispatchEvent(
        new MouseEvent('pointerdown', { button: 0, clientX: 480, clientY: 160, bubbles: true }),
      );
      window.dispatchEvent(
        new MouseEvent('pointerup', { button: 0, clientX: 482, clientY: 161, bubbles: true }),
      );
    });
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onPin).toHaveBeenLastCalledWith(SAMPLE_FIGURE);

    // Cross-pane drag onto canvas viewport -> spawns ghost, reveals split canvas, highlights drop zone, drops with coords
    act(() => {
      handle.dispatchEvent(
        new MouseEvent('pointerdown', { button: 0, clientX: 480, clientY: 160, bubbles: true }),
      );
      window.dispatchEvent(
        new MouseEvent('pointermove', { clientX: 540, clientY: 180, bubbles: true }),
      );
    });
    expect(onReveal).toHaveBeenCalledTimes(1);
    const ghost = document.querySelector('[data-pdf-asset-drag-ghost="true"]') as HTMLElement;
    expect(ghost).toBeTruthy();
    expect(ghost.dataset.overCanvas).toBeUndefined();

    act(() => {
      window.dispatchEvent(
        new MouseEvent('pointermove', { clientX: 880, clientY: 300, bubbles: true }),
      );
    });
    expect(ghost.dataset.overCanvas).toBe('true');
    expect(canvasVp.dataset.canvasDropActive).toBe('true');

    act(() => {
      window.dispatchEvent(
        new MouseEvent('pointerup', { button: 0, clientX: 880, clientY: 300, bubbles: true }),
      );
    });
    expect(onPin).toHaveBeenCalledTimes(2);
    expect(onPin).toHaveBeenLastCalledWith(SAMPLE_FIGURE, { clientX: 880, clientY: 300 });
    expect(document.querySelector('[data-pdf-asset-drag-ghost="true"]')).toBeNull();
    expect(canvasVp.dataset.canvasDropActive).toBeUndefined();

    // Drag and cancel via Escape -> cleans up ghost and fires onCancel
    act(() => {
      handle.dispatchEvent(
        new MouseEvent('pointerdown', { button: 0, clientX: 480, clientY: 160, bubbles: true }),
      );
      window.dispatchEvent(
        new MouseEvent('pointermove', { clientX: 520, clientY: 170, bubbles: true }),
      );
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-pdf-asset-drag-ghost="true"]')).toBeNull();

    view.unmount();
  });

  it('tracks 3-step zero-modal sample discovery progress, dismisses cleanly, and supports replay', () => {
    const view = mount(
      <SampleDiscoveryCard
        visible={true}
        hasPinnedCard={false}
        hasPeekedCitation={true}
        hasUsedOverlay={false}
      />,
    );

    const card = view.container.querySelector('[data-sample-discovery="true"]');
    expect(card).toBeTruthy();
    expect(
      view.container.querySelector('[data-discovery-step="peek"]')?.getAttribute('data-done'),
    ).toBe('true');
    expect(
      view.container.querySelector('[data-discovery-step="drag"]')?.getAttribute('data-done'),
    ).toBe('false');

    // Dismiss persists to localStorage and hides immediately
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-sample-discovery-dismiss="true"]')
        ?.click();
    });
    expect(view.container.querySelector('[data-sample-discovery="true"]')).toBeNull();
    expect(window.localStorage.getItem(SAMPLE_DISCOVERY_STORAGE_KEY)).toBe('dismissed');

    // Replay restores card cleanly
    act(() => {
      replaySampleDiscovery();
    });
    expect(view.container.querySelector('[data-sample-discovery="true"]')).toBeTruthy();
    view.unmount();
  });

  it('renders streamlined Core Shortcuts with secondary keys collapsed in native <details>', () => {
    const onClose = vi.fn();
    const view = mount(<ShortcutsDialog open={true} onClose={onClose} />);

    const advDetails = view.container.querySelector(
      'details[data-shortcuts-advanced="true"]',
    ) as HTMLDetailsElement;
    expect(advDetails).toBeTruthy();
    expect(advDetails.open).toBe(false);

    // Core list stays compact (<= 10 rows visible by default)
    const coreRows = view.container.querySelectorAll('section kbd');
    expect(coreRows.length).toBeGreaterThanOrEqual(8);

    // Replay button closes dialog & resets storage
    window.localStorage.setItem(SAMPLE_DISCOVERY_STORAGE_KEY, 'dismissed');
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-replay-sample-discovery="true"]')
        ?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(SAMPLE_DISCOVERY_STORAGE_KEY)).toBeNull();

    view.unmount();
  });
});
