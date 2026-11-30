import type {
  ScholarOaResolution,
  ScholarPaperHit,
  ScholarSearchMode,
  ScholarSearchRequest,
  ScholarSearchResponse,
  ScholarSortMode,
  ScholarSource,
  ScholarSourceStatus,
} from '../domain/desktop';

const DEFAULT_POLITE_EMAIL = 'refpin-desktop@users.noreply.github.com';

export function extractScholarDoi(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lowered = trimmed.toLowerCase();
  const stripped = lowered
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  const match = stripped.match(/\b10\.\d{4,9}\/[^\s"'<>[\]{}]+/i);
  if (!match) return null;
  let doi = match[0].replace(/[.,;:]+$/, '');
  while (doi.endsWith(')') && doi.split(')').length > doi.split('(').length) {
    doi = doi.slice(0, -1);
  }
  return doi.includes('/') ? doi.toLowerCase() : null;
}

export function isStrictDoiInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const stripped = trimmed
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  return /^10\.\d{4,9}\/[^\s"'<>[\]{}]+$/i.test(stripped);
}

export function buildGoogleScholarUrl(query: string): string {
  const trimmed = query.trim().slice(0, 300);
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(trimmed)}`;
}

export function isValidEzproxyPrefix(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Safely wraps an external publisher landing URL with an optional institution EZproxy prefix
 * (e.g. `https://ezproxy.example.edu/login?url=`). Only `https://` prefixes are accepted.
 */
export function buildInstitutionalAccessUrl(
  targetUrl: string,
  ezproxyPrefix?: string,
): string | null {
  const trimmedTarget = targetUrl.trim();
  if (!trimmedTarget) return null;
  let safeTarget: string;
  try {
    const parsed = new URL(trimmedTarget);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    safeTarget = parsed.toString();
  } catch {
    return null;
  }

  const prefix = (ezproxyPrefix ?? '').trim();
  if (!prefix) return safeTarget;
  try {
    const parsedPrefix = new URL(prefix);
    if (parsedPrefix.protocol !== 'https:') return safeTarget;
  } catch {
    return safeTarget;
  }

  // Common EZproxy shapes:
  // 1) `https://ezproxy.uni.edu/login?url=` -> append URL directly (EZproxy expects raw URL or encoded depending on qurl=)
  // 2) `https://ezproxy.uni.edu/login?qurl=` -> URI-encode target URL
  // 3) `https://ezproxy.uni.edu/login` -> append `?url=...`
  if (/[?&]qurl=$/i.test(prefix)) {
    return `${prefix}${encodeURIComponent(safeTarget)}`;
  }
  if (/[?&]url=$/i.test(prefix)) {
    return `${prefix}${safeTarget}`;
  }
  const sep = prefix.includes('?') ? '&' : '?';
  return `${prefix}${sep}url=${encodeURIComponent(safeTarget)}`;
}

export function formatAuthorLine(authors: string[]): string {
  if (authors.length === 0) return '';
  if (authors.length === 1) return authors[0];
  if (authors.length === 2) return `${authors[0]}, ${authors[1]}`;
  return `${authors[0]} et al.`;
}

export function formatCitationCount(count: number | null | undefined, locale: 'zh' | 'en'): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return null;
  if (locale === 'zh') {
    if (count >= 10000) return `${(count / 10000).toFixed(1).replace(/\.0$/, '')}万`;
    return count.toLocaleString('en-US');
  }
  if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return count.toLocaleString('en-US');
}

function reconstructInvertedAbstract(index?: Record<string, number[]> | null): string | undefined {
  if (!index) return undefined;
  const positioned: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(index)) {
    for (const pos of positions) {
      if (Number.isInteger(pos) && pos >= 0 && pos < 4096) {
        positioned.push([pos, word]);
      }
    }
  }
  if (positioned.length === 0) return undefined;
  positioned.sort((a, b) => a[0] - b[0]);
  const text = positioned
    .slice(0, 80)
    .map(([, w]) => w)
    .join(' ');
  return text.length > 300 ? `${text.slice(0, 300).trimEnd()}…` : text;
}

function safeHttps(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    const normalized = raw.replace(/^http:\/\/(?:export\.)?arxiv\.org\//i, 'https://arxiv.org/');
    const url = new URL(normalized);
    return url.protocol === 'https:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

interface OpenAlexWorkLite {
  title?: string;
  display_name?: string;
  publication_year?: number;
  cited_by_count?: number;
  doi?: string;
  authorships?: Array<{ author?: { display_name?: string } }>;
  primary_location?: {
    pdf_url?: string;
    landing_page_url?: string;
    source?: { display_name?: string };
  };
  best_oa_location?: { pdf_url?: string };
  locations?: Array<{ pdf_url?: string; landing_page_url?: string }>;
  abstract_inverted_index?: Record<string, number[]>;
}

/**
 * Browser-only dev-preview fallback when running `vite` outside the Tauri desktop runtime.
 * Uses CORS-friendly OpenAlex + Crossref + Unpaywall endpoints directly.
 */
export async function searchScholarWebFallback(
  request: ScholarSearchRequest,
): Promise<ScholarSearchResponse> {
  const started = Date.now();
  const query = request.query.trim();
  const limit = Math.min(25, Math.max(1, request.limit ?? 12));
  const sort: ScholarSortMode = request.sort ?? 'relevance';
  const email = (request.contactEmail ?? '').trim() || DEFAULT_POLITE_EMAIL;
  const detectedDoi = extractScholarDoi(query);
  const mode: ScholarSearchMode =
    request.mode && request.mode !== 'auto'
      ? request.mode
      : detectedDoi
        ? 'doi'
        : 'keywords';

  const statuses: ScholarSourceStatus[] = [];
  const hits: ScholarPaperHit[] = [];

  try {
    const url =
      mode === 'doi' && detectedDoi
        ? `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(detectedDoi)}?mailto=${encodeURIComponent(email)}`
        : `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${limit}&mailto=${encodeURIComponent(email)}`;
    const resp = await fetch(url);
    if (resp.ok) {
      const json = (await resp.json()) as OpenAlexWorkLite & { results?: OpenAlexWorkLite[] };
      const rows = mode === 'doi' ? (json?.title || json?.display_name ? [json] : []) : (json.results ?? []);
      for (const work of rows) {
        const title = (work.title || work.display_name || '').trim();
        if (!title) continue;
        const doi = extractScholarDoi(work.doi || '') ?? undefined;
        const pdfUrl =
          safeHttps(work.best_oa_location?.pdf_url) ||
          safeHttps(work.primary_location?.pdf_url) ||
          (work.locations ?? [])
            .map((loc) => safeHttps(loc.pdf_url))
            .find((u): u is string => Boolean(u));
        const authors = (work.authorships ?? [])
          .map((a) => a.author?.display_name?.trim() || '')
          .filter(Boolean)
          .slice(0, 12);
        const venue = work.primary_location?.source?.display_name?.trim() || undefined;
        hits.push({
          id: doi ? `doi:${doi}` : `openalex:${title.toLowerCase().slice(0, 48)}:${work.publication_year ?? 0}`,
          title,
          authors,
          year: work.publication_year,
          venue,
          citedByCount: work.cited_by_count,
          doi,
          openAccessPdfUrl: pdfUrl,
          landingUrl: work.primary_location?.landing_page_url || (doi ? `https://doi.org/${doi}` : undefined),
          abstractSnippet: reconstructInvertedAbstract(work.abstract_inverted_index),
          bibtex: `@article{ref,\n  title = {${title}}\n}`,
          sources: ['openalex'],
          relevanceScore: 50,
        });
      }
      statuses.push({ source: 'openalex', ok: true, hitCount: hits.length, rateLimited: false });
    } else {
      statuses.push({
        source: 'openalex',
        ok: false,
        hitCount: 0,
        rateLimited: resp.status === 429,
        error: `HTTP ${resp.status}`,
      });
    }
  } catch (err) {
    statuses.push({
      source: 'openalex',
      ok: false,
      hitCount: 0,
      rateLimited: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  if (sort === 'citations') {
    hits.sort((a, b) => (b.citedByCount ?? 0) - (a.citedByCount ?? 0));
  } else if (sort === 'newest') {
    hits.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  }

  return {
    query,
    mode,
    hits: hits.slice(0, limit),
    sourceStatuses: statuses,
    fromCache: false,
    elapsedMs: Date.now() - started,
  };
}

export async function resolveScholarOaWebFallback(
  doiRaw: string,
  contactEmail?: string,
): Promise<ScholarOaResolution> {
  const doi = extractScholarDoi(doiRaw) ?? doiRaw.trim().toLowerCase();
  const email = (contactEmail ?? '').trim() || DEFAULT_POLITE_EMAIL;
  try {
    const resp = await fetch(
      `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(email)}`,
    );
    if (resp.ok) {
      const data = (await resp.json()) as {
        is_oa?: boolean;
        best_oa_location?: { url_for_pdf?: string; url_for_landing_page?: string };
        oa_locations?: Array<{ url_for_pdf?: string }>;
        doi_url?: string;
      };
      const pdfUrl =
        safeHttps(data.best_oa_location?.url_for_pdf) ??
        data.oa_locations?.map((l) => safeHttps(l.url_for_pdf)).find(Boolean);
      const source: ScholarSource | undefined = pdfUrl ? 'unpaywall' : undefined;
      return {
        doi,
        openAccessPdfUrl: pdfUrl,
        landingUrl: data.best_oa_location?.url_for_landing_page || data.doi_url || `https://doi.org/${doi}`,
        source,
        isOa: Boolean(data.is_oa || pdfUrl),
        fromCache: false,
      };
    }
  } catch {
    // Graceful fallback
  }
  return {
    doi,
    landingUrl: `https://doi.org/${doi}`,
    isOa: false,
    fromCache: false,
  };
}
