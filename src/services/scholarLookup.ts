import { parseReferenceFields } from '../engine/referenceParser';
import { desktopAdapter, type HttpGetJsonReply } from '../platform/desktopAdapter';
import type { ReferenceEntry } from '../types/paper';

export interface ScholarMetadata {
  title: string;
  authors?: string;
  year?: string;
  venue?: string;
  citedByCount?: number;
  doi?: string;
  openAccessPdfUrl?: string;
  abstractText?: string;
  bibtex: string;
  source: 'openalex' | 'crossref' | 'semantic_scholar' | 'arxiv' | 'unpaywall';
  fetchedAt: number;
}

export function referenceQuery(ref: ReferenceEntry) {
  const arxivId = ref.rawText.match(
    /(?:arxiv\s*:\s*|arxiv\.org\/(?:abs|pdf)\/)([\w.-]+\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i,
  )?.[1];
  return {
    title: ref.title || parseReferenceFields(ref.rawText).title || ref.rawText,
    doi: extractDoi(ref.rawText),
    arxivId,
  };
}
export function scheduleReferenceHydration(
  refs: Record<string, ReferenceEntry>,
  signal: AbortSignal,
) {
  if (signal.aborted || !Object.keys(refs).length) return;
  const requestId = crypto.randomUUID();
  let started = false;
  const cancel = () => void desktopAdapter.cancelHydration(requestId).catch(() => {});
  const timer = window.setTimeout(() => {
    started = true;
    void desktopAdapter
      .hydrateReferences(requestId, Object.values(refs).map(referenceQuery))
      .then(() => {
        if (signal.aborted) cancel();
      })
      .catch(() => {});
  }, 350);
  signal.addEventListener(
    'abort',
    () => {
      window.clearTimeout(timer);
      if (started) cancel();
    },
    { once: true },
  );
}
export function citationGraph(ref: ReferenceEntry, direction: 'references' | 'citations') {
  return desktopAdapter.citationGraph(referenceQuery(ref), direction);
}
export async function readCachedReference(ref: ReferenceEntry): Promise<ScholarMetadata | null> {
  if (!desktopAdapter.isDesktop()) return getCachedScholarMetadata(ref) ?? null;
  const hit = await desktopAdapter.cachedReference(referenceQuery(ref)).catch(() => null);
  return hit
    ? {
        title: hit.title,
        authors: hit.authors.join(' and '),
        year: hit.year?.toString(),
        venue: hit.venue ?? undefined,
        citedByCount: hit.citedByCount ?? undefined,
        doi: hit.doi ?? undefined,
        abstractText: hit.abstractSnippet ?? undefined,
        openAccessPdfUrl: hit.openAccessPdfUrl ?? undefined,
        bibtex: hit.bibtex,
        source: hit.sources[0],
        fetchedAt: Date.now(),
      }
    : (getCachedScholarMetadata(ref) ?? null);
}
export function extractDoi(text: string): string | undefined {
  let doi = text.match(/\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i)?.[0].replace(/[.;:]+$/, '');
  if (doi?.endsWith(')') && doi.split(')').length > doi.split('(').length) doi = doi.slice(0, -1);
  return doi?.toLowerCase();
}

function bibtex(
  ref: ReferenceEntry,
  fields: Pick<ScholarMetadata, 'title' | 'authors' | 'year' | 'venue' | 'doi'>,
) {
  const key = ref.key.replace(/[^a-zA-Z0-9:_-]/g, '') || 'ref' + ref.index;
  const values = {
    title: fields.title,
    author: fields.authors?.replace(/\s*(?:;|\s&\s)\s*/g, ' and '),
    year: fields.year,
    journal: fields.venue,
    doi: fields.doi,
  };
  const lines = Object.entries(values)
    .filter(([, value]) => value)
    .map(([name, value]) => {
      const escaped = value!
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[\\{}%&#_$]/g, (ch) => (ch === '\\' ? '\\textbackslash{}' : '\\' + ch));
      return '  ' + name + ' = {' + escaped + '}';
    });
  return (
    '@' +
    (fields.venue || (fields.authors && fields.year) ? 'article' : 'misc') +
    '{' +
    key +
    ',\n' +
    lines.join(',\n') +
    '\n}'
  );
}

export function buildFallbackBibtex(ref: ReferenceEntry): string {
  const parsed = parseReferenceFields(ref.rawText);
  return bibtex(ref, {
    title: ref.title || parsed.title || ref.rawText || '[' + ref.index + ']',
    authors: ref.authors || (parsed.authors !== parsed.title ? parsed.authors : undefined),
    year: ref.year || parsed.year,
    doi: extractDoi(ref.rawText),
  });
}

function normalized(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function titleSimilarity(a: string, b: string): number {
  const x = normalized(a);
  const y = normalized(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const left = new Set(x.split(' '));
  const right = new Set(y.split(' '));
  const shared = [...left].filter((word) => right.has(word)).length;
  return (2 * shared) / (left.size + right.size);
}

export function reconstructAbstract(index?: Record<string, number[]> | null): string | undefined {
  if (!index) return;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index)) {
    for (const position of positions) {
      if (Number.isInteger(position) && position >= 0 && position < 10000) words[position] = word;
    }
  }
  return words.filter(Boolean).join(' ').slice(0, 16000) || undefined;
}

const CACHE_KEY = 'refpin.scholar.cache.v1';
const MAX_CACHE_ENTRIES = 200;
const TOTAL_DEADLINE_MS = 6500;
const OPENALEX_TIMEOUT_MS = 3200;

interface InFlightEntry {
  promise: Promise<ScholarMetadata | null>;
  controller: AbortController;
  subscribers: number;
}

const cache = new Map<string, ScholarMetadata>();
const inFlight = new Map<string, InFlightEntry>();
let hydrated = false;

function cacheKey(ref: ReferenceEntry) {
  return (
    extractDoi(ref.rawText) ||
    [normalized(ref.title || ref.rawText), ref.year, normalized(ref.authors || '')].join('|')
  );
}

export function clearScholarCache(): void {
  cache.clear();
  inFlight.clear();
  hydrated = false;
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    // Storage is optional.
  }
}

export function getCachedScholarMetadata(ref: ReferenceEntry): ScholarMetadata | undefined {
  if (!hydrated) {
    hydrated = true;
    try {
      const records = JSON.parse(localStorage.getItem(CACHE_KEY) || '[]');
      if (Array.isArray(records)) {
        for (const [key, record] of records.slice(-MAX_CACHE_ENTRIES)) {
          if (
            typeof key === 'string' &&
            typeof record?.title === 'string' &&
            typeof record.bibtex === 'string' &&
            ['openalex', 'crossref', 'semantic_scholar', 'arxiv', 'unpaywall'].includes(record.source)
          ) {
            cache.set(key, record);
          }
        }
      }
    } catch {
      /* Storage is optional. */
    }
  }
  const hit = cache.get(cacheKey(ref));
  // Citation keys are paper-local even when metadata is shared across papers.
  return hit && { ...hit, bibtex: bibtex(ref, hit) };
}

interface OpenAlexWork {
  title?: string;
  display_name?: string;
  publication_year?: number;
  authorships?: { author?: { display_name?: string } }[];
  primary_location?: { source?: { display_name?: string } };
  best_oa_location?: { pdf_url?: string };
  abstract_inverted_index?: Record<string, number[]>;
  cited_by_count?: number;
  doi?: string;
}

interface OpenAlexSearchResponse {
  results?: OpenAlexWork[];
}

interface CrossrefWork {
  title?: string[];
  author?: { given?: string; family?: string; name?: string }[];
  published?: { 'date-parts'?: number[][] };
  issued?: { 'date-parts'?: number[][] };
  'container-title'?: string[];
  'is-referenced-by-count'?: number;
  DOI?: string;
  abstract?: string;
  link?: { URL?: string; 'content-type'?: string; 'content-version'?: string }[];
  license?: { URL?: string; 'content-version'?: string; start?: { timestamp?: number } }[];
}

interface CrossrefResponse {
  message?: CrossrefWork & { items?: CrossrefWork[] };
}

type Candidate = Omit<ScholarMetadata, 'source' | 'bibtex' | 'fetchedAt'>;

function openAlex(work: OpenAlexWork): Candidate {
  return {
    title: work.title || work.display_name || '',
    authors: work.authorships
      ?.map((row) => row.author?.display_name)
      .filter(Boolean)
      .join(' and '),
    year: work.publication_year?.toString(),
    venue: work.primary_location?.source?.display_name,
    openAccessPdfUrl: work.best_oa_location?.pdf_url,
    doi: extractDoi(work.doi || ''),
    citedByCount: work.cited_by_count,
    abstractText: reconstructAbstract(work.abstract_inverted_index),
  };
}

function crossref(work: CrossrefWork): Candidate {
  // Crossref also lists subscription/TDM links. Only expose a PDF covered by an active open license.
  const openLicenses = work.license?.filter(
    (license) =>
      /^https?:\/\/creativecommons\.org\/(?:licenses|publicdomain)\//i.test(license.URL || '') &&
      (license.start?.timestamp ?? 0) <= Date.now(),
  );
  const openPdf = work.link?.find(
    (link) =>
      link['content-type'] === 'application/pdf' &&
      openLicenses?.some(
        (license) =>
          license['content-version'] === 'unspecified' ||
          license['content-version'] === link['content-version'],
      ),
  );
  return {
    title: work.title?.[0] || '',
    authors: work.author
      ?.map((a) => a.name || [a.given, a.family].filter(Boolean).join(' '))
      .filter(Boolean)
      .join(' and '),
    year: (work.published || work.issued)?.['date-parts']?.[0]?.[0]?.toString(),
    venue: work['container-title']?.[0],
    citedByCount: work['is-referenced-by-count'],
    openAccessPdfUrl: openPdf?.URL,
    doi: extractDoi(work.DOI || ''),
    abstractText: work.abstract
      ?.replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 16000),
  };
}

async function getJsonWithAbort<T>(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<HttpGetJsonReply<T> | null> {
  if (signal?.aborted) return null;
  const request = desktopAdapter.getJson<T>(url, timeoutMs).catch(() => null);
  if (!signal) return request;

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const reply = await Promise.race([request, abortPromise]);
    return signal.aborted ? null : reply;
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function raceWithAbort<T>(
  promise: Promise<T | null>,
  signal?: AbortSignal,
): Promise<T | null> {
  if (signal?.aborted) return null;
  if (!signal) return promise;

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const value = await Promise.race([promise, abortPromise]);
    return signal.aborted ? null : value;
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function fetchScholarMetadata(
  ref: ReferenceEntry,
  key: string,
  signal?: AbortSignal,
): Promise<ScholarMetadata | null> {
  const doi = extractDoi(ref.rawText);
  const title = (ref.title || ref.rawText)
    .replace(/^\s*\[\d+\]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
  const matchTitle = ref.title || parseReferenceFields(ref.rawText).title || title;
  if (!doi && !title) return null;

  // In Tauri desktop runtime, prefer the Rust 5-source parallel aggregator
  // (OpenAlex + Semantic Scholar + arXiv + Crossref + Unpaywall) for higher OA PDF recall.
  if (desktopAdapter.isDesktop() && !signal?.aborted) {
    try {
      const resp = await raceWithAbort(
        desktopAdapter
          .searchScholar({
            query: doi ?? matchTitle,
            mode: doi ? 'doi' : 'keywords',
            sort: 'relevance',
            limit: 5,
          })
          .catch(() => null),
        signal,
      );
      if (resp && resp.hits.length > 0 && !signal?.aborted) {
        const bestHit = resp.hits
          .filter(
            (h) =>
              h.title &&
              (doi
                ? h.doi?.toLowerCase() === doi.toLowerCase()
                : titleSimilarity(matchTitle, h.title) >= 0.78),
          )
          .sort((a, b) => titleSimilarity(matchTitle, b.title) - titleSimilarity(matchTitle, a.title))[0];

        if (bestHit) {
          const openAccessPdfUrl =
            bestHit.openAccessPdfUrl && /^https:\/\//i.test(bestHit.openAccessPdfUrl)
              ? bestHit.openAccessPdfUrl
              : undefined;
          const authors = bestHit.authors.length > 0 ? bestHit.authors.join(' and ') : undefined;
          const fields = {
            title: bestHit.title,
            authors,
            year: bestHit.year ? String(bestHit.year) : undefined,
            venue: bestHit.venue ?? undefined,
            citedByCount: bestHit.citedByCount ?? undefined,
            doi: bestHit.doi ?? undefined,
            openAccessPdfUrl,
            abstractText: bestHit.abstractSnippet ?? undefined,
          };
          const result: ScholarMetadata = {
            ...fields,
            source: bestHit.sources[0] ?? 'openalex',
            bibtex: bibtex(ref, fields),
            fetchedAt: Date.now(),
          };
          cache.set(key, result);
          while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
          try {
            localStorage.setItem(CACHE_KEY, JSON.stringify([...cache]));
          } catch {
            /* Memory cache remains available. */
          }
          return result;
        }
      }
    } catch {
      // Fall through to legacy OpenAlex/Crossref direct path
    }
  }

  const deadline = Date.now() + TOTAL_DEADLINE_MS;
  for (const source of ['openalex', 'crossref'] as const) {
    if (signal?.aborted || Date.now() >= deadline) return null;
    const remaining = Math.max(1, deadline - Date.now());
    const timeoutMs = Math.min(
      source === 'openalex' ? OPENALEX_TIMEOUT_MS : TOTAL_DEADLINE_MS,
      remaining,
    );

    const api =
      source === 'openalex' ? 'https://api.openalex.org/works' : 'https://api.crossref.org/works';
    const path = doi
      ? '/' +
        (source === 'openalex' ? 'https://doi.org/' : '') +
        doi.split('/').map(encodeURIComponent).join('/')
      : '?' +
        new URLSearchParams(
          source === 'openalex'
            ? { search: title, 'per-page': '3' }
            : { 'query.bibliographic': title, rows: '3' },
        ).toString();

    const reply = await getJsonWithAbort<OpenAlexWork & OpenAlexSearchResponse & CrossrefResponse>(
      api + path,
      timeoutMs,
      signal,
    );
    if (!reply || !reply.ok || !reply.data || signal?.aborted) continue;

    const body = reply.data;
    const candidates: Candidate[] =
      source === 'openalex'
        ? (doi ? [body as OpenAlexWork] : body.results || []).map(openAlex)
        : (doi
            ? body.message
              ? [body.message]
              : []
            : body.message?.items || []
          ).map(crossref);

    const best = candidates
      .filter(
        (c) => c.title && (doi ? doi === c.doi : titleSimilarity(matchTitle, c.title) >= 0.78),
      )
      .sort((a, b) => titleSimilarity(matchTitle, b.title) - titleSimilarity(matchTitle, a.title))[0];

    if (!best || signal?.aborted) continue;
    if (!/^https:\/\//i.test(best.openAccessPdfUrl || '')) delete best.openAccessPdfUrl;

    const result: ScholarMetadata = {
      ...best,
      source,
      bibtex: bibtex(ref, best),
      fetchedAt: Date.now(),
    };
    cache.set(key, result);
    while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify([...cache]));
    } catch {
      /* Memory cache remains available. */
    }
    return result;
  }
  return null;
}

// Called only after the reader enables online enrichment. Routes through desktopAdapter.getJson
// to avoid CORS issues inside Tauri WebView2 while sharing in-flight and session cache entries.
export async function lookupScholarMetadata(
  ref: ReferenceEntry,
  signal?: AbortSignal,
  online = true,
): Promise<ScholarMetadata | null> {
  if (signal?.aborted) return null;
  const cached = desktopAdapter.isDesktop()
    ? await readCachedReference(ref)
    : getCachedScholarMetadata(ref);
  if (signal?.aborted) return null;
  if (cached) return cached;
  if (!online) return null;

  const key = cacheKey(ref);
  let entry = inFlight.get(key);
  if (!entry) {
    const controller = new AbortController();
    const promise = fetchScholarMetadata(ref, key, controller.signal).finally(() => {
      if (inFlight.get(key) === entry) {
        inFlight.delete(key);
      }
    });
    entry = { promise, controller, subscribers: 0 };
    inFlight.set(key, entry);
  }

  entry.subscribers += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    entry!.subscribers -= 1;
    if (entry!.subscribers <= 0) {
      entry!.controller.abort();
    }
  };

  signal?.addEventListener('abort', release, { once: true });
  try {
    const shared = await raceWithAbort(entry.promise, signal);
    return shared ? { ...shared, bibtex: bibtex(ref, shared) } : null;
  } finally {
    signal?.removeEventListener('abort', release);
    release();
  }
}
