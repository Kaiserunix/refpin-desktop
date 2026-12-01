// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslatedBlock } from '../../../engine/pdfParagraphs';
import type { DesktopTranslationController } from '../../../services/useDesktopTranslation';
import { DEFAULT_TRANSLATE_PROFILE } from '../../../domain/desktop';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { BilingualSidePane } from '../BilingualSidePane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MountedView {
  container: HTMLDivElement;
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

function makeController(
  blocksByPage: Record<number, TranslatedBlock[]>,
): DesktopTranslationController {
  return {
    blocksByPage,
    donePages: Object.keys(blocksByPage).length,
    running: false,
    error: null,
    retryBlock: vi.fn(async () => {}),
    clearCacheAndRetranslate: vi.fn(async () => {}),
    resume: vi.fn(),
    stop: vi.fn(),
  };
}

beforeEach(() => {
  usePreferencesStore.getState().setTranslateProfile({
    ...DEFAULT_TRANSLATE_PROFILE,
    providerKind: 'deterministic_eval',
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (activeViews.length > 0) {
    activeViews.pop()?.unmount();
  }
});

describe('BilingualSidePane deduplication, AA contrast, and intra-page scroll sync', () => {
  it('defaults to clean translation-only mode beside the PDF, streamlines header to 2 modes, reveals per-card original on demand, and suppresses duplicate originals for Chinese-source blocks', () => {
    const zhBlock: TranslatedBlock = {
      id: 'zh-p1-1',
      pageNumber: 1,
      text: '然而 ，中文长句中的指代与语序问题仍然突出，其总体结构如图 1 所示，d_k 为维度。',
      translated: '然而，中文长句中的指代与语序问题仍然突出，其总体结构如图1所示，dk为维度。',
      rect: { x: 0.08, y: 0.15, width: 0.4, height: 0.1 },
      lineCount: 3,
      isHeading: false,
      isCaption: false,
    };
    const enBlock: TranslatedBlock = {
      id: 'en-p1-2',
      pageNumber: 1,
      text: 'The Transformer relies entirely on self-attention.',
      translated: 'Transformer 完全依赖自注意力机制。',
      rect: { x: 0.08, y: 0.35, width: 0.4, height: 0.08 },
      lineCount: 2,
      isHeading: false,
      isCaption: false,
    };

    const { container } = renderIntoDom(
      <BilingualSidePane
        currentPage={1}
        numPages={2}
        tabId="tab-bilingual-1"
        translation={makeController({ 1: [zhBlock, enBlock] })}
        onJumpToRect={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    // Header exposes only the 2 streamlined modes ('only' active by default, 'bilingual' opt-in)
    const modeBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-bilingual-mode-btn]'),
    );
    expect(modeBtns.map((b) => b.dataset.bilingualModeBtn)).toEqual(['only', 'bilingual']);
    expect(modeBtns[0].getAttribute('aria-pressed')).toBe('true');
    expect(modeBtns[1].getAttribute('aria-pressed')).toBe('false');

    // Chinese block never renders duplicate original passage or per-card Original button
    expect(container.querySelector('[data-bilingual-original-text="zh-p1-1"]')).toBeNull();
    expect(container.querySelector('[data-bilingual-flip-btn="zh-p1-1"]')).toBeNull();

    // Default clean translation-only mode hides duplicate English beside the left PDF
    expect(container.querySelector('[data-bilingual-original-text="en-p1-2"]')).toBeNull();
    const flipBtn = container.querySelector<HTMLButtonElement>('[data-bilingual-flip-btn="en-p1-2"]');
    expect(flipBtn).not.toBeNull();
    expect(flipBtn?.getAttribute('aria-pressed')).toBe('false');

    // Clicking per-card Original button reveals source text on demand and collapses on second click
    act(() => {
      flipBtn?.click();
    });
    expect(container.querySelector('[data-bilingual-original-text="en-p1-2"]')?.textContent).toContain(
      'Transformer relies entirely',
    );
    expect(flipBtn?.getAttribute('aria-pressed')).toBe('true');

    act(() => {
      flipBtn?.click();
    });
    expect(container.querySelector('[data-bilingual-original-text="en-p1-2"]')).toBeNull();

    // Switching global mode to 'bilingual' shows original on EN->ZH while keeping ZH-source deduped
    act(() => {
      modeBtns[1].click();
    });
    expect(container.querySelector('[data-bilingual-original-text="zh-p1-1"]')).toBeNull();
    expect(container.querySelector('[data-bilingual-original-text="en-p1-2"]')?.textContent).toContain(
      'Transformer relies entirely',
    );

    // Card footer #1 / #2 index uses WCAG AA text-paper-muted (not sub-AA --paper-faint)
    const card1 = container.querySelector<HTMLElement>('[data-bilingual-block-id="zh-p1-1"]')!;
    const idxSpan = Array.from(card1.querySelectorAll('span')).find((s) => s.textContent === '#1');
    expect(idxSpan?.className).toContain('text-paper-muted');
    expect(idxSpan?.className).not.toContain('paper-faint');
  });

  it('syncs intra-page scrollTop on refpin:pdf-page-scroll events with tab/page filtering and 800ms user-scroll guard', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T05:00:00Z'));

    const blocks: TranslatedBlock[] = [
      {
        id: 'p2-b1',
        pageNumber: 2,
        text: 'Dense paragraph 1.',
        translated: '密集段落一。',
        rect: { x: 0.1, y: 0.1, width: 0.8, height: 0.1 },
        lineCount: 3,
        isHeading: false,
        isCaption: false,
      },
    ];

    const { container } = renderIntoDom(
      <BilingualSidePane
        currentPage={2}
        numPages={8}
        tabId="tab-alpha"
        translation={makeController({ 2: blocks })}
        onJumpToRect={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const listEl = container.querySelector<HTMLDivElement>('[data-bilingual-scroll-list="true"]')!;
    expect(listEl).not.toBeNull();
    Object.defineProperty(listEl, 'scrollHeight', { value: 2400, configurable: true });
    Object.defineProperty(listEl, 'clientHeight', { value: 400, configurable: true });
    listEl.scrollTop = 0;

    // 1. Matching page & tabId scrolls proportionally: 0.5 * (2400 - 400) = 1000
    window.dispatchEvent(
      new CustomEvent('refpin:pdf-page-scroll', {
        detail: { tabId: 'tab-alpha', page: 2, ratio: 0.5 },
      }),
    );
    expect(listEl.scrollTop).toBe(1000);

    // 2. Different page is ignored
    window.dispatchEvent(
      new CustomEvent('refpin:pdf-page-scroll', {
        detail: { tabId: 'tab-alpha', page: 3, ratio: 0.9 },
      }),
    );
    expect(listEl.scrollTop).toBe(1000);

    // 3. Different tabId is ignored (multi-tab isolation)
    window.dispatchEvent(
      new CustomEvent('refpin:pdf-page-scroll', {
        detail: { tabId: 'tab-other', page: 2, ratio: 0.9 },
      }),
    );
    expect(listEl.scrollTop).toBe(1000);

    // 4. Manual user wheel scroll suppresses sync for 800ms
    act(() => {
      listEl.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 80 }));
    });
    listEl.scrollTop = 1234;
    vi.advanceTimersByTime(400);
    window.dispatchEvent(
      new CustomEvent('refpin:pdf-page-scroll', {
        detail: { tabId: 'tab-alpha', page: 2, ratio: 0.2 },
      }),
    );
    expect(listEl.scrollTop).toBe(1234);

    // 5. After 800ms cooldown expires, sync resumes cleanly
    vi.advanceTimersByTime(450);
    window.dispatchEvent(
      new CustomEvent('refpin:pdf-page-scroll', {
        detail: { tabId: 'tab-alpha', page: 2, ratio: 0.75 },
      }),
    );
    expect(listEl.scrollTop).toBe(1500);
  });
});
