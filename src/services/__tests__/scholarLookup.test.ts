import { afterEach, expect, it, vi } from 'vitest';
import { desktopAdapter } from '../../platform/desktopAdapter';
import type { ReferenceEntry } from '../../types/paper';
import {
  buildFallbackBibtex,
  clearScholarCache,
  extractDoi,
  getCachedScholarMetadata,
  lookupScholarMetadata,
  reconstructAbstract,
  titleSimilarity,
} from '../scholarLookup';

const ref: ReferenceEntry = {
  key: 'ref-14',
  index: 14,
  pageNumber: 7,
  title: 'Attention Is All You Need',
  authors: 'A. Vaswani',
  year: '2017',
  rawText: '[14] A. Vaswani (2017). Attention Is All You Need.',
};

afterEach(() => {
  clearScholarCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps enrichment off by default and persists an explicit opt-in and opt-out', async () => {
  const values = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { usePreferencesStore } = await import('../../state/preferencesStore');
  expect(usePreferencesStore.getState().scholarLookupEnabled).toBe(false);
  usePreferencesStore.getState().setScholarLookupEnabled(true);
  await Promise.resolve();
  vi.resetModules();
  const restored = (await import('../../state/preferencesStore')).usePreferencesStore;
  await restored.getState().hydrate();
  expect(restored.getState().scholarLookupEnabled).toBe(true);
  restored.getState().setScholarLookupEnabled(false);
  expect(restored.getState().scholarLookupEnabled).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it('creates offline BibTeX with inferred fields and literal BibTeX punctuation', () => {
  const getJsonSpy = vi.spyOn(desktopAdapter, 'getJson');
  expect(buildFallbackBibtex({ ...ref, title: 'A {B} & C' })).toContain('title = {A \\{B\\} \\& C}');
  const raw = buildFallbackBibtex({ ...ref, title: undefined, year: undefined, authors: undefined });
  expect(raw).toContain('author = {A. Vaswani}');
  expect(raw).toContain('year = {2017}');
  expect(
    buildFallbackBibtex({
      ...ref,
      rawText: 'Anonymous note',
      title: undefined,
      authors: undefined,
      year: undefined,
    }),
  ).toMatch(/^@misc/);
  expect(getJsonSpy).not.toHaveBeenCalled();
});

it('extracts punctuated DOIs and reconstructs repeated abstract words in position order', () => {
  expect(extractDoi('(doi:10.5555/ABC(4)).')).toBe('10.5555/abc(4)');
  expect(reconstructAbstract({ model: [1, 3], A: [0], per: [2] })).toBe('A model per model');
  expect(titleSimilarity('Learning: With DATA', 'learning with data')).toBe(1);
  expect(titleSimilarity('Learning With Data', 'Completely unrelated work')).toBe(0);
});

it('routes OpenAlex lookup via desktopAdapter.getJson and reuses cached metadata with paper-local citation keys', async () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
  const payload = {
    results: [
      { title: 'A different paper' },
      {
        display_name: ref.title,
        doi: 'https://doi.org/10.5555/attention',
        cited_by_count: 0,
        best_oa_location: { pdf_url: 'https://publisher.org/a.pdf' },
        abstract_inverted_index: { attention: [1], With: [0] },
        primary_location: { source: { display_name: 'Proceedings' } },
      },
    ],
  };
  const getJsonSpy = vi.spyOn(desktopAdapter, 'getJson').mockResolvedValue({
    status: 200,
    ok: true,
    data: payload,
    body: JSON.stringify(payload),
  });

  const first = await lookupScholarMetadata(ref);
  expect(first).toMatchObject({
    title: ref.title,
    abstractText: 'With attention',
    source: 'openalex',
    citedByCount: 0,
    venue: 'Proceedings',
    openAccessPdfUrl: 'https://publisher.org/a.pdf',
  });
  expect(getJsonSpy).toHaveBeenCalledTimes(1);
  expect(getJsonSpy.mock.calls[0][0]).toContain('https://api.openalex.org/works?search=');
  expect(getJsonSpy.mock.calls[0][1]).toBeLessThanOrEqual(3200);

  expect(getCachedScholarMetadata(ref)?.venue).toBe('Proceedings');
  expect((await lookupScholarMetadata({ ...ref, key: 'ref-2' }))?.bibtex).toContain('{ref-2,');
  expect(getJsonSpy).toHaveBeenCalledTimes(1);

  // Verify localStorage rehydration after module reset
  vi.resetModules();
  const reloaded = await import('../scholarLookup');
  expect((await reloaded.lookupScholarMetadata(ref))?.title).toBe(ref.title);
  expect(getJsonSpy).toHaveBeenCalledTimes(1);
});

it('falls back to Crossref by DOI via desktopAdapter.getJson and handles offline, mismatches and cancellation', async () => {
  const crossrefPayload = {
    message: {
      DOI: '10.5555/test',
      title: ['A Paper'],
      author: [{ given: 'Ada', family: 'Doe' }],
      issued: { 'date-parts': [[2020]] },
      'container-title': ['J. Research'],
      license: [{ URL: 'https://creativecommons.org/licenses/by/4.0/', 'content-version': 'am' }],
      link: [
        {
          URL: 'https://publisher.org/subscriber.pdf',
          'content-type': 'application/pdf',
          'content-version': 'vor',
        },
        {
          URL: 'https://publisher.org/accepted.pdf',
          'content-type': 'application/pdf',
          'content-version': 'am',
        },
      ],
    },
  };
  const getJsonSpy = vi
    .spyOn(desktopAdapter, 'getJson')
    .mockResolvedValueOnce({ status: 429, ok: false, data: null, body: '' })
    .mockResolvedValueOnce({
      status: 200,
      ok: true,
      data: crossrefPayload,
      body: JSON.stringify(crossrefPayload),
    });

  const enriched = await lookupScholarMetadata({
    ...ref,
    title: 'A Paper',
    rawText: 'doi:10.5555/test',
  });
  expect(enriched).toMatchObject({
    source: 'crossref',
    authors: 'Ada Doe',
    year: '2020',
    venue: 'J. Research',
    openAccessPdfUrl: 'https://publisher.org/accepted.pdf',
  });
  expect(getJsonSpy.mock.calls[0][0]).toContain('https://api.openalex.org/works/https://doi.org/10.5555/test');
  expect(getJsonSpy.mock.calls[1][0]).toContain('https://api.crossref.org/works/10.5555/test');

  const other = { ...ref, title: 'Models of inference in vision', rawText: 'paper' };
  getJsonSpy
    .mockResolvedValueOnce({
      status: 200,
      ok: true,
      data: { results: [{ title: 'Inferential statistics' }] },
      body: '',
    })
    .mockRejectedValueOnce(new TypeError('offline'));
  expect(await lookupScholarMetadata(other)).toBeNull();

  const controller = new AbortController();
  controller.abort();
  expect(await lookupScholarMetadata(other, controller.signal)).toBeNull();
  expect(getJsonSpy).toHaveBeenCalledTimes(4);
});

it('deduplicates concurrent in-flight lookups for the same reference', async () => {
  let resolveReply!: (value: { status: number; ok: boolean; data: unknown; body: string }) => void;
  const pending = new Promise<{ status: number; ok: boolean; data: unknown; body: string }>((resolve) => {
    resolveReply = resolve;
  });
  const getJsonSpy = vi.spyOn(desktopAdapter, 'getJson').mockReturnValue(pending);

  const p1 = lookupScholarMetadata({ ...ref, key: 'ref-a' });
  const p2 = lookupScholarMetadata({ ...ref, key: 'ref-b' });

  resolveReply({
    status: 200,
    ok: true,
    data: { results: [{ title: ref.title, publication_year: 2017 }] },
    body: '',
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  expect(getJsonSpy).toHaveBeenCalledTimes(1);
  expect(r1?.bibtex).toContain('{ref-a,');
  expect(r2?.bibtex).toContain('{ref-b,');
});

it('keeps shared in-flight lookup alive when only one subscriber aborts', async () => {
  let resolveReply!: (value: { status: number; ok: boolean; data: unknown; body: string }) => void;
  const pending = new Promise<{ status: number; ok: boolean; data: unknown; body: string }>((resolve) => {
    resolveReply = resolve;
  });
  const getJsonSpy = vi.spyOn(desktopAdapter, 'getJson').mockReturnValue(pending);

  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = lookupScholarMetadata({ ...ref, key: 'ref-c1' }, c1.signal);
  const p2 = lookupScholarMetadata({ ...ref, key: 'ref-c2' }, c2.signal);

  c1.abort();
  expect(await p1).toBeNull();

  resolveReply({
    status: 200,
    ok: true,
    data: { results: [{ title: ref.title, publication_year: 2017 }] },
    body: '',
  });
  const r2 = await p2;
  expect(getJsonSpy).toHaveBeenCalledTimes(1);
  expect(r2?.title).toBe(ref.title);
  expect(r2?.bibtex).toContain('{ref-c2,');
});
