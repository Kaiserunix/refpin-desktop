// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import {
  readCachedReference,
  scheduleReferenceHydration,
  referenceQuery,
} from '../../../services/scholarLookup';
import { CitationGraph } from '../../peek/CitationGraph';
import { NetworkActivity } from '../NetworkActivity';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { useCrossCanvasStore } from '../../../state/crossCanvasStore';
import type { ScholarPaperHit } from '../../../domain/desktop';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ref = {
  key: 'ref-1',
  index: 1,
  title: 'Paper',
  pageNumber: 6,
  rawText: 'Paper. DOI: 10.1000/Test; arXiv:2401.12345v2',
};
const hit: ScholarPaperHit = {
  id: 'doi:10.1000/test',
  title: 'Paper',
  authors: ['A. Author'],
  sources: ['openalex'],
  bibtex: '@misc{paper}',
  relevanceScore: 1,
  openAccessPdfUrl: 'https://example.org/file.pdf',
};
const prev = usePreferencesStore.getState().cloudSyncConfig;
afterEach(() => {
  usePreferencesStore.setState({ cloudSyncConfig: prev });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('hydrates parsed references after idle, reads exact cached BibTeX and cancels on tab close', async () => {
  vi.useFakeTimers();
  vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true);
  const hydrate = vi.spyOn(desktopAdapter, 'hydrateReferences').mockResolvedValue([]);
  const cancel = vi.spyOn(desktopAdapter, 'cancelHydration').mockResolvedValue();
  vi.spyOn(desktopAdapter, 'cachedReference').mockResolvedValue(hit);
  const query = { title: 'Paper', doi: '10.1000/test', arxivId: '2401.12345' };
  expect(referenceQuery(ref)).toEqual(query);
  const controller = new AbortController();
  scheduleReferenceHydration({ [ref.key]: ref }, controller.signal);
  expect(hydrate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(400);
  const id = hydrate.mock.calls[0][0];
  expect(hydrate).toHaveBeenCalledWith(id, [query]);
  expect((await readCachedReference(ref))?.bibtex).toBe(hit.bibtex);
  controller.abort();
  expect(cancel).toHaveBeenCalledWith(id);
  const early = new AbortController();
  scheduleReferenceHydration({ [ref.key]: ref }, early.signal);
  early.abort();
  await vi.runAllTimersAsync();
  expect(hydrate).toHaveBeenCalledTimes(1);
});

it('requests the chosen graph direction and sends the selected work to the comparison desk', async () => {
  const graph = vi.spyOn(desktopAdapter, 'citationGraph').mockResolvedValue([hit]);
  const send = vi.spyOn(useCrossCanvasStore.getState(), 'sendCardToCross').mockReturnValue('card');
  const div = document.createElement('div'),
    root = createRoot(div);
  try {
    await act(async () =>
      root.render(
        <CitationGraph reference={ref} tabId="paper-tab" paperHash="hash" paperTitle="Original" />,
      ),
    );
    await act(async () => div.querySelectorAll('button')[0].click());
    expect(graph).toHaveBeenLastCalledWith(referenceQuery(ref), 'references');
    await act(async () => div.querySelectorAll('button')[1].click());
    expect(graph).toHaveBeenLastCalledWith(referenceQuery(ref), 'citations');
    expect(div.querySelector('article')?.textContent).toContain('Paper');
    await act(async () =>
      div
        .querySelectorAll('article button')[1]
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceTabId: 'paper-tab',
        card: expect.objectContaining({ title: 'Paper', kind: 'reference' }),
      }),
    );
  } finally {
    act(() => root.unmount());
  }
});

it('debounces syncable writes for 30s, waits for a drag to end, and backs off on error', async () => {
  vi.useFakeTimers();
  vi.spyOn(desktopAdapter, 'isDesktop').mockReturnValue(true);
  vi.spyOn(desktopAdapter, 'onDownloadProgress').mockResolvedValue(() => {});
  const sync = vi
    .spyOn(desktopAdapter, 'syncNow')
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValue({
      syncedAt: 1,
      papersMerged: 0,
      termsMerged: 0,
      translationsMerged: 0,
      conflictsResolved: 0,
    });
  usePreferencesStore.setState({
    cloudSyncConfig: { ...prev, autoSync: true, mode: 'folder', syncNotes: false },
  });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<NetworkActivity />));
    window.dispatchEvent(new Event('refpin-sync-write'));
    await vi.advanceTimersByTimeAsync(25000);
    window.dispatchEvent(new Event('refpin-sync-write'));
    await vi.advanceTimersByTimeAsync(29999);
    expect(sync).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(sync).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pointerup'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(sync).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(59000));
    expect(sync).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(sync).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
  }
});
