// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { LandingView } from '../LandingView';
import { TermInspectorPane } from '../../terms/TermInspectorPane';
import { ErrorBoundary } from '../../../ui/ErrorBoundary';
import { renderFtsSnippet } from '../../../ui/FtsSnippet';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import { buildLockedTermAnchorLines } from '../../../services/desktopTranslator';
import { mapParsedLayoutToPageZones } from '../../../services/visualLayoutParser';
import { useTabsStore } from '../../../state/tabsStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(node: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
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
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('End-to-End Desktop Vertical Slices (FTS5, Locked Terms, Visual Layout, ErrorBoundary)', () => {
  beforeEach(() => {
    useTabsStore.setState({ tabs: [], activeTabId: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('renders FTS5 <b> highlights safely into <mark> without XSS execution', () => {
    const { container, unmount } = mount(
      <div>{renderFtsSnippet('prefix <b>自注意力</b> <script>alert(1)</script> suffix')}</div>,
    );
    const marks = container.querySelectorAll('mark');
    expect(marks.length).toBe(1);
    expect(marks[0].textContent).toBe('自注意力');
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
    unmount();
  });

  it('queries desktopAdapter.searchLibrary from LandingView Spotlight and opens clicked hit', async () => {
    vi.useFakeTimers();
    const searchSpy = vi.spyOn(desktopAdapter, 'searchLibrary').mockResolvedValue([
      {
        paperHash: 'hash-1',
        fileName: 'Attention.pdf',
        sourceKind: 'translation',
        pageNumber: 3,
        snippet: '采用<b>自注意力</b>机制建模依赖',
      },
    ]);
    const onOpenLibraryHit = vi.fn();

    const { container, unmount } = mount(
      <LandingView
        recent={[]}
        onPickLocal={vi.fn()}
        onDropFile={vi.fn()}
        onOpenSample={vi.fn()}
        onOpenRecent={vi.fn()}
        onOpenLibraryHit={onOpenLibraryHit}
        onDeleteRecent={vi.fn()}
        onOpenRemote={vi.fn().mockResolvedValue(undefined)}
        onOpenTranslateSettings={vi.fn()}
        onOpenBackup={vi.fn()}
      />,
    );

    const input = container.querySelector('input') as HTMLInputElement;
    const nativeSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    act(() => {
      nativeSetter?.call(input, '自注意力');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      vi.advanceTimersByTime(220);
      await Promise.resolve();
    });

    expect(searchSpy).toHaveBeenCalledWith('自注意力', 10);
    const hitPanel = container.querySelector('[data-library-search-results="true"]');
    expect(hitPanel).toBeTruthy();
    expect(hitPanel?.querySelector('mark')?.textContent).toBe('自注意力');

    const hitBtn = hitPanel?.querySelector('li button') as HTMLButtonElement;
    expect(hitBtn).toBeTruthy();
    act(() => {
      hitBtn.click();
    });
    expect(onOpenLibraryHit).toHaveBeenCalledWith(
      expect.objectContaining({ paperHash: 'hash-1', pageNumber: 3 }),
    );
    unmount();
  });

  it('builds locked-term prompt overrides and persists lock/unlock in TermInspectorPane', () => {
    const promptLines = buildLockedTermAnchorLines(
      ['We replace recurrence with Multi-Head Attention and LayerNorm.'],
      [
        {
          paperHash: 'p1',
          term: 'Multi-Head Attention',
          translation: '多头注意力',
          locked: true,
          updatedAt: 1,
        },
        {
          paperHash: 'p1',
          term: 'LayerNorm',
          translation: '层归一化',
          locked: false,
          updatedAt: 1,
        },
        {
          paperHash: 'p1',
          term: 'UnmentionedTerm',
          translation: '未提及术语',
          locked: true,
          updatedAt: 1,
        },
      ],
    );
    expect(promptLines).toBe('- Multi-Head Attention => 多头注意力');

    const upsertSpy = vi.spyOn(desktopAdapter, 'upsertPaperTerm').mockResolvedValue();
    const deleteSpy = vi.spyOn(desktopAdapter, 'deletePaperTerm').mockResolvedValue();

    const tabId = useTabsStore.getState().createTab({ fileName: 'demo.pdf', persist: false });
    useTabsStore.setState((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === tabId
          ? {
              ...tab,
              paperHash: 'hash-demo',
              activeTermLookup: {
                key: 'id:attention',
                sourceKind: 'lexicon',
                zh: '注意力',
                en: 'Attention',
                sourcePage: 2,
              },
            }
          : tab,
      ),
    }));

    const { container, unmount } = mount(
      <TermInspectorPane tabId={tabId} paperHash="hash-demo" onJump={vi.fn()} />,
    );

    const toggleBtn = container.querySelector(
      '[data-term-lock-toggle="true"]',
    ) as HTMLButtonElement;
    expect(toggleBtn).toBeTruthy();
    act(() => {
      toggleBtn.click();
    });

    const lockPanel = container.querySelector('[data-term-lock-panel="true"]')!;
    const input = lockPanel.querySelector('input') as HTMLInputElement;
    const nativeSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    act(() => {
      nativeSetter?.call(input, '自注意力机制');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const saveBtn = lockPanel.querySelector('button[type="button"]') as HTMLButtonElement;
    act(() => {
      saveBtn.click();
    });

    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        paperHash: 'hash-demo',
        term: 'Attention',
        translation: '自注意力机制',
        locked: true,
      }),
    );
    expect(useTabsStore.getState().tabs[0].paperTerms?.[0]?.translation).toBe('自注意力机制');

    // Unlock removes term from tab store and calls deletePaperTerm
    const unlockBtn = container.querySelector(
      '[data-term-lock-panel="true"] button',
    ) as HTMLButtonElement;
    act(() => {
      unlockBtn.click();
    });
    expect(deleteSpy).toHaveBeenCalledWith('hash-demo', 'Attention');
    expect(useTabsStore.getState().tabs[0].paperTerms).toEqual([]);
    unmount();
  });

  it('maps ParsedPageLayout visual zones cleanly into PageLayoutZones with clamping', () => {
    const mapped = mapParsedLayoutToPageZones(
      {
        paperHash: 'p1',
        pageNumber: 4,
        engine: 'external_api',
        elapsedMs: 42,
        zones: [
          { kind: 'figure', rect: { x: -0.1, y: 0.1, width: 0.5, height: 0.3 }, confidence: 0.95 },
          { kind: 'table', rect: { x: 0.1, y: 0.5, width: 0.8, height: 0.25 }, confidence: 0.9 },
          { kind: 'footnote', rect: { x: 0.05, y: 0.92, width: 0.9, height: 0.05 }, confidence: 0.8 },
          { kind: 'body', rect: { x: 0.1, y: 0.4, width: 0.8, height: 0.1 }, confidence: 0.99 },
          { kind: 'chart', rect: { x: 0.999, y: 0.999, width: 0.001, height: 0.001 }, confidence: 0.7 },
        ],
      },
      { pageNumber: 4, isTwoCol: true, zones: [], figureRects: [] },
    );

    expect(mapped.pageNumber).toBe(4);
    expect(mapped.isTwoCol).toBe(true);
    expect(mapped.zones.map((z) => z.kind)).toEqual(['figure', 'table', 'header_footer']);
    expect(mapped.zones[0].rect.x).toBe(0);
    expect(mapped.figureRects.length).toBe(2);
  });

  it('isolates crashing tab children inside ErrorBoundary and recovers on retry', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldThrow = true;
    function FlakyTab() {
      if (shouldThrow) throw new Error('Corrupt PDF stream');
      return <div data-recovered="true">Recovered Tab</div>;
    }
    const onCloseTab = vi.fn();

    const { container, unmount } = mount(
      <ErrorBoundary scope="tab" tabName="broken.pdf" onCloseTab={onCloseTab}>
        <FlakyTab />
      </ErrorBoundary>,
    );

    const fallback = container.querySelector('[data-error-boundary="tab"]');
    expect(fallback).toBeTruthy();
    expect(fallback?.textContent).toContain('Corrupt PDF stream');

    shouldThrow = false;
    const retryBtn = fallback?.querySelector('button') as HTMLButtonElement;
    act(() => {
      retryBtn.click();
    });
    expect(container.querySelector('[data-recovered="true"]')).toBeTruthy();
    expect(consoleErrorSpy).toHaveBeenCalled();
    unmount();
  });
});
