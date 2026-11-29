// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { setLocale } from '../../../i18n';
import { PdfViewport, type PdfViewportHandle } from '../PdfViewport';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../PdfPageSheet', () => ({
  PdfPageSheet: ({
    pageNumber,
    pageWidth,
    pageHeight,
  }: {
    pageNumber: number;
    pageWidth: number;
    pageHeight: number;
  }) => (
    <div
      data-page={pageNumber}
      style={{ width: `${pageWidth}px`, height: `${pageHeight}px` }}
    />
  ),
}));

const MOCK_PDF = {
  numPages: 15,
  destroy: vi.fn(),
  getPage: vi.fn(async (pageNumber: number) => ({
    pageNumber,
    getViewport: () => ({ width: 612, height: 792, scale: 1, transform: [1, 0, 0, 1, 0, 0] }),
  })),
} as unknown as PDFDocumentProxy;

const cleanups: Array<() => void> = [];

function render(node: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    act(() => root.unmount());
    container.remove();
  };
  cleanups.push(unmount);
  act(() => {
    root.render(node);
  });
  return {
    container,
    rerender(next: React.ReactNode) {
      act(() => {
        root.render(next);
      });
    },
    unmount,
  };
}

class MockIntersectionObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

beforeEach(() => {
  setLocale('en');
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver =
    MockIntersectionObserver;
});

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

describe('PdfViewport scroll-anchored zoom (#279, #296)', () => {
  it('keeps page 11 squarely anchored in view and re-syncs detectCurrentPage across 102% -> 117% -> 132% zoom', async () => {
    const viewportRef = createRef<PdfViewportHandle>();
    const onPageChange = vi.fn();
    const onScaleChange = vi.fn();
    const onScrollTopChange = vi.fn();

    let currentScale = 1.02;
    const baseProps = () => ({
      pdfDoc: MOCK_PDF,
      scale: currentScale,
      initialPage: 11,
      initialScrollTop: 8330,
      citationsByPage: {},
      glossaryMentionsByPage: {},
      highlights: [],
      searchMatches: [],
      showTranslationOverlay: false,
      onPageChange,
      onScaleChange,
      onScrollTopChange,
      onMentionHover: vi.fn(),
      onMentionLeave: vi.fn(),
      onMentionClick: vi.fn(),
    });

    const { container, rerender } = render(<PdfViewport ref={viewportRef} {...baseProps()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const scrollEl = container.querySelector('[data-pdf-viewer]') as HTMLDivElement;
    expect(scrollEl).toBeTruthy();

    // Wire dynamic layout geometry reflecting real browser page stack: py-7 (28px) + gap-6 (24px)
    const wireGeometry = (scale: number) => {
      const pageH = 792 * scale;
      const totalH = 28 * 2 + 15 * pageH + 14 * 24;
      Object.defineProperty(scrollEl, 'clientHeight', { value: 820, configurable: true });
      Object.defineProperty(scrollEl, 'scrollHeight', { value: Math.round(totalH), configurable: true });
      scrollEl.getBoundingClientRect = () => ({
        top: 80,
        left: 0,
        right: 700,
        bottom: 900,
        width: 700,
        height: 820,
        x: 0,
        y: 80,
        toJSON: () => ({}),
      });
      const pages = Array.from(scrollEl.querySelectorAll<HTMLElement>('[data-page]'));
      pages.forEach((el, idx) => {
        const pageTopInScroll = 28 + idx * (pageH + 24);
        Object.defineProperty(el, 'offsetHeight', { value: pageH, configurable: true });
        el.getBoundingClientRect = () => ({
          top: 80 + pageTopInScroll - scrollEl.scrollTop,
          left: 44,
          right: 44 + 612 * scale,
          bottom: 80 + pageTopInScroll + pageH - scrollEl.scrollTop,
          width: 612 * scale,
          height: pageH,
          x: 44,
          y: 80 + pageTopInScroll - scrollEl.scrollTop,
          toJSON: () => ({}),
        });
      });
    };

    wireGeometry(1.02);
    // Re-sync initial scroll on p.11
    scrollEl.scrollTop = 8330;
    viewportRef.current?.captureScrollAnchor?.();

    // Zoom 1: 1.02 -> 1.17
    currentScale = 1.17;
    wireGeometry(1.17);
    rerender(<PdfViewport ref={viewportRef} {...baseProps()} />);

    const page11At117 = scrollEl.querySelector<HTMLElement>('[data-page="11"]')!;
    const p11TopAt117 = page11At117.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
    // Page 11 stays squarely at the top of the viewport (never drifting back to p.8-9!)
    expect(p11TopAt117).toBeGreaterThan(-40);
    expect(p11TopAt117).toBeLessThan(96);
    expect(onPageChange).toHaveBeenLastCalledWith(11);

    // Zoom 2: 1.17 -> 1.32 (consecutive click without manual scroll)
    viewportRef.current?.captureScrollAnchor?.();
    currentScale = 1.32;
    wireGeometry(1.32);
    rerender(<PdfViewport ref={viewportRef} {...baseProps()} />);

    const page11At132 = scrollEl.querySelector<HTMLElement>('[data-page="11"]')!;
    const p11TopAt132 = page11At132.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top;
    expect(p11TopAt132).toBeGreaterThan(-40);
    expect(p11TopAt132).toBeLessThan(96);
    expect(scrollEl.scrollTop).toBeGreaterThan(10650);
    expect(scrollEl.scrollTop).toBeLessThan(10800);
    expect(onPageChange).toHaveBeenLastCalledWith(11);
  });
});
