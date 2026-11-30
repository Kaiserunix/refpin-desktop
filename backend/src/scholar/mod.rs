pub mod arxiv;
pub mod crossref;
pub mod openalex;
pub mod ranker;
pub mod references;
#[cfg(test)] mod reference_tests;
pub mod semantic_scholar;
pub mod unpaywall;

use crate::credentials::{CredentialSlot, CredentialVault};
use crate::schema::{
    ScholarOaResolutionDto, ScholarPaperHitDto, ScholarSearchMode, ScholarSearchRequestDto,
    ScholarSearchResponseDto, ScholarSortMode, ScholarSource, ScholarSourceStatusDto,
};
use crate::{BackendError, BackendResult};
use ranker::{merge_and_rank_hits, normalize_arxiv_id, normalize_doi, RawScholarHit};
use reqwest::blocking::Client;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const DEFAULT_CONTACT_EMAIL: &str = "refpin-desktop@users.noreply.github.com";
const USER_AGENT: &str = "RefPin-Desktop/0.1 (mailto:refpin-desktop@users.noreply.github.com)";
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const OA_CACHE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const S2_COOLDOWN: Duration = Duration::from_secs(60);
const MAX_SEARCH_CACHE_ENTRIES: usize = 64;
const MAX_OA_CACHE_ENTRIES: usize = 256;
const MAX_QUERY_CHARS: usize = 300;
const OPPORTUNISTIC_UNPAYWALL_CAP: usize = 3;

#[derive(Debug, Clone, Default)]
pub struct ScholarEndpoints {
    pub openalex: Option<String>,
    pub semantic_scholar: Option<String>,
    pub arxiv: Option<String>,
    pub crossref: Option<String>,
    pub unpaywall: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SearchCacheKey {
    query_lower: String,
    mode: ScholarSearchMode,
    sort: ScholarSortMode,
    limit: usize,
}

#[derive(Debug, Default)]
struct ScholarCache {
    searches: HashMap<SearchCacheKey, (Instant, ScholarSearchResponseDto)>,
    oa_resolutions: HashMap<String, (Instant, ScholarOaResolutionDto)>,
}

impl ScholarCache {
    fn get_search(&self, key: &SearchCacheKey) -> Option<ScholarSearchResponseDto> {
        let (ts, resp) = self.searches.get(key)?;
        if ts.elapsed() > SEARCH_CACHE_TTL {
            return None;
        }
        let mut cloned = resp.clone();
        cloned.from_cache = true;
        cloned.elapsed_ms = 0;
        Some(cloned)
    }

    fn put_search(&mut self, key: SearchCacheKey, value: ScholarSearchResponseDto) {
        if self.searches.len() >= MAX_SEARCH_CACHE_ENTRIES {
            let now = Instant::now();
            self.searches
                .retain(|_, (ts, _)| now.saturating_duration_since(*ts) <= SEARCH_CACHE_TTL);
            if self.searches.len() >= MAX_SEARCH_CACHE_ENTRIES {
                if let Some(oldest_key) = self
                    .searches
                    .iter()
                    .min_by_key(|(_, (ts, _))| *ts)
                    .map(|(k, _)| k.clone())
                {
                    self.searches.remove(&oldest_key);
                }
            }
        }
        self.searches.insert(key, (Instant::now(), value));
    }

    fn get_oa(&self, doi: &str) -> Option<ScholarOaResolutionDto> {
        let (ts, res) = self.oa_resolutions.get(doi)?;
        if ts.elapsed() > OA_CACHE_TTL {
            return None;
        }
        let mut cloned = res.clone();
        cloned.from_cache = true;
        Some(cloned)
    }

    fn put_oa(&mut self, doi: String, value: ScholarOaResolutionDto) {
        if self.oa_resolutions.len() >= MAX_OA_CACHE_ENTRIES {
            let now = Instant::now();
            self.oa_resolutions
                .retain(|_, (ts, _)| now.saturating_duration_since(*ts) <= OA_CACHE_TTL);
            if self.oa_resolutions.len() >= MAX_OA_CACHE_ENTRIES {
                if let Some(oldest_key) = self
                    .oa_resolutions
                    .iter()
                    .min_by_key(|(_, (ts, _))| *ts)
                    .map(|(k, _)| k.clone())
                {
                    self.oa_resolutions.remove(&oldest_key);
                }
            }
        }
        self.oa_resolutions.insert(doi, (Instant::now(), value));
    }
}

pub fn sanitize_contact_email(raw: Option<&str>) -> String {
    let Some(candidate) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return DEFAULT_CONTACT_EMAIL.to_string();
    };
    if candidate.len() <= 160
        && !candidate.chars().any(char::is_whitespace)
        && candidate.contains('@')
        && candidate.split('@').count() == 2
    {
        let (local, domain) = candidate.split_once('@').unwrap_or(("", ""));
        if !local.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.') {
            return candidate.to_string();
        }
    }
    DEFAULT_CONTACT_EMAIL.to_string()
}

pub struct ScholarEngine {
    client: std::sync::RwLock<Client>,
    vault: Arc<dyn CredentialVault>,
    cache: Mutex<ScholarCache>,
    s2_cooldown_until: Mutex<Option<Instant>>,
    openalex_retry_at: Mutex<Option<Instant>>,
    arxiv_batch_after: Mutex<Option<Instant>>,
    endpoints: ScholarEndpoints,
}

impl ScholarEngine {
    pub fn new(vault: Arc<dyn CredentialVault>) -> BackendResult<Self> {
        Self::with_endpoints(vault, ScholarEndpoints::default())
    }

    pub fn with_endpoints(
        vault: Arc<dyn CredentialVault>,
        endpoints: ScholarEndpoints,
    ) -> BackendResult<Self> {
        let client = Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(2))
            .build()
            .map_err(|e| BackendError::Network(format!("build scholar http client: {e}")))?;
        Ok(Self {
            client: std::sync::RwLock::new(client),
            vault,
            cache: Mutex::new(ScholarCache::default()),
            s2_cooldown_until: Mutex::new(None),
            openalex_retry_at: Mutex::new(None),
            arxiv_batch_after: Mutex::new(None),
            endpoints,
        })
    }

    fn client(&self)->Client {self.client.read().unwrap_or_else(|e|e.into_inner()).clone()}
    pub fn configure_proxy(&self,config:&crate::proxy::ProxyConfig)->BackendResult<()>{
        let mut builder=Client::builder().user_agent(USER_AGENT).connect_timeout(Duration::from_secs(3));
        if let Some(proxy)=config.manual(self.vault.as_ref())? {builder=builder.proxy(proxy);}
        else if config.mode==crate::proxy::Mode::None {builder=builder.no_proxy();}
        let client=builder.build().map_err(|_|BackendError::Network("Could not configure scholar client".into()))?;
        *self.client.write().unwrap_or_else(|e|e.into_inner())=client;
        Ok(())
    }
    fn is_s2_cooling_down(&self) -> bool {
        let Ok(mut guard) = self.s2_cooldown_until.lock() else {
            return false;
        };
        if let Some(until) = *guard {
            if Instant::now() < until {
                return true;
            }
            *guard = None;
        }
        false
    }

    fn trigger_s2_cooldown(&self) {
        if let Ok(mut guard) = self.s2_cooldown_until.lock() {
            *guard = Some(Instant::now() + S2_COOLDOWN);
        }
    }

    fn read_s2_api_key(&self) -> Option<String> {
        self.vault
            .get_secret(CredentialSlot::SemanticScholarApiKey)
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    pub fn clear_cache(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            guard.searches.clear();
            guard.oa_resolutions.clear();
        }
    }

    pub fn search(&self, req: &ScholarSearchRequestDto) -> BackendResult<ScholarSearchResponseDto> {
        let trimmed = req.query.trim();
        if trimmed.is_empty() {
            return Err(BackendError::InvalidInput(
                "search query must not be empty".to_string(),
            ));
        }
        let query: String = trimmed.chars().take(MAX_QUERY_CHARS).collect();
        let limit = req.limit.unwrap_or(12).clamp(1, 25);
        let contact_email = sanitize_contact_email(req.contact_email.as_deref());

        let detected_doi = normalize_doi(&query);
        let effective_mode = match req.mode {
            ScholarSearchMode::Auto => {
                if detected_doi.is_some() {
                    ScholarSearchMode::Doi
                } else {
                    ScholarSearchMode::Keywords
                }
            }
            other => other,
        };

        let cache_key = SearchCacheKey {
            query_lower: query.to_ascii_lowercase(),
            mode: effective_mode,
            sort: req.sort,
            limit,
        };

        if let Ok(guard) = self.cache.lock() {
            if let Some(cached) = guard.get_search(&cache_key) {
                return Ok(cached);
            }
        }

        let started = Instant::now();
        let s2_api_key = self.read_s2_api_key();
        let s2_skip = self.is_s2_cooling_down();

        let (mut hits, mut source_statuses) = match (effective_mode, detected_doi.as_deref()) {
            (ScholarSearchMode::Doi, Some(doi)) => {
                self.search_by_doi(doi, &contact_email, s2_api_key.as_deref(), s2_skip)
            }
            _ => self.search_by_keywords(
                &query,
                limit,
                req.sort,
                &contact_email,
                s2_api_key.as_deref(),
                s2_skip,
            ),
        };

        // Opportunistic Unpaywall enrichment for top missing-OA DOI hits in Keywords mode
        if effective_mode == ScholarSearchMode::Keywords && started.elapsed() < Duration::from_millis(2400) {
            self.enrich_top_hits_with_unpaywall(&mut hits, &contact_email, &mut source_statuses);
        }

        let response = ScholarSearchResponseDto {
            query,
            mode: effective_mode,
            hits,
            source_statuses,
            from_cache: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
        };

        // Only cache when at least one source succeeded
        if response.source_statuses.iter().any(|s| s.ok) {
            if let Ok(mut guard) = self.cache.lock() {
                guard.put_search(cache_key, response.clone());
            }
        }

        Ok(response)
    }

    fn search_by_keywords(
        &self,
        query: &str,
        limit: usize,
        sort: ScholarSortMode,
        contact_email: &str,
        s2_api_key: Option<&str>,
        s2_skip: bool,
    ) -> (Vec<ScholarPaperHitDto>, Vec<ScholarSourceStatusDto>) {
        let per_source_limit = limit.clamp(6, 15);
        let client = &self.client();
        let endpoints = &self.endpoints;

        let (oa_res, s2_res, ax_res, cr_res) = std::thread::scope(|scope| {
            let h_oa = scope.spawn(|| {
                openalex::search_keywords(
                    client,
                    endpoints.openalex.as_deref(),
                    query,
                    per_source_limit,
                    contact_email,
                    Duration::from_millis(2800),
                )
            });

            let h_s2 = scope.spawn(|| {
                if s2_skip {
                    Err((true, "semantic scholar cooling down after 429".to_string()))
                } else {
                    semantic_scholar::search_keywords(
                        client,
                        endpoints.semantic_scholar.as_deref(),
                        query,
                        per_source_limit,
                        s2_api_key,
                        Duration::from_millis(2500),
                    )
                }
            });

            let h_ax = scope.spawn(|| {
                arxiv::search_keywords(
                    client,
                    endpoints.arxiv.as_deref(),
                    query,
                    per_source_limit.min(10),
                    Duration::from_millis(2500),
                )
            });

            let h_cr = scope.spawn(|| {
                crossref::search_keywords(
                    client,
                    endpoints.crossref.as_deref(),
                    query,
                    per_source_limit.min(8),
                    contact_email,
                    Duration::from_millis(2800),
                )
            });

            (
                h_oa.join()
                    .unwrap_or_else(|_| Err((false, "openalex worker panicked".to_string()))),
                h_s2.join()
                    .unwrap_or_else(|_| Err((false, "semantic scholar worker panicked".to_string()))),
                h_ax.join()
                    .unwrap_or_else(|_| Err((false, "arxiv worker panicked".to_string()))),
                h_cr.join()
                    .unwrap_or_else(|_| Err((false, "crossref worker panicked".to_string()))),
            )
        });

        let mut raw_hits: Vec<RawScholarHit> = Vec::new();
        let mut statuses = Vec::with_capacity(5);

        let mut collect = |source: ScholarSource, res: Result<Vec<RawScholarHit>, (bool, String)>| {
            match res {
                Ok(items) => {
                    statuses.push(ScholarSourceStatusDto {
                        source,
                        ok: true,
                        hit_count: items.len(),
                        rate_limited: false,
                        error: None,
                    });
                    raw_hits.extend(items);
                }
                Err((rate_limited, msg)) => {
                    if source == ScholarSource::SemanticScholar && rate_limited && !s2_skip {
                        self.trigger_s2_cooldown();
                    }
                    statuses.push(ScholarSourceStatusDto {
                        source,
                        ok: false,
                        hit_count: 0,
                        rate_limited,
                        error: Some(msg),
                    });
                }
            }
        };

        collect(ScholarSource::Openalex, oa_res);
        collect(ScholarSource::SemanticScholar, s2_res);
        collect(ScholarSource::Arxiv, ax_res);
        collect(ScholarSource::Crossref, cr_res);

        let hits = merge_and_rank_hits(raw_hits, query, sort, limit);
        (hits, statuses)
    }

    fn search_by_doi(
        &self,
        doi: &str,
        contact_email: &str,
        s2_api_key: Option<&str>,
        s2_skip: bool,
    ) -> (Vec<ScholarPaperHitDto>, Vec<ScholarSourceStatusDto>) {
        let client = &self.client();
        let endpoints = &self.endpoints;
        let arxiv_from_doi = normalize_arxiv_id(doi);

        let (oa_res, s2_res, cr_res, up_res, ax_res) = std::thread::scope(|scope| {
            let h_oa = scope.spawn(|| {
                openalex::lookup_doi(
                    client,
                    endpoints.openalex.as_deref(),
                    doi,
                    contact_email,
                    Duration::from_millis(2800),
                )
            });

            let h_s2 = scope.spawn(|| {
                if s2_skip {
                    Err((true, "semantic scholar cooling down after 429".to_string()))
                } else {
                    semantic_scholar::lookup_doi(
                        client,
                        endpoints.semantic_scholar.as_deref(),
                        doi,
                        s2_api_key,
                        Duration::from_millis(2500),
                    )
                }
            });

            let h_cr = scope.spawn(|| {
                crossref::lookup_doi(
                    client,
                    endpoints.crossref.as_deref(),
                    doi,
                    contact_email,
                    Duration::from_millis(2800),
                )
            });

            let h_up = scope.spawn(|| {
                unpaywall::lookup_doi(
                    client,
                    endpoints.unpaywall.as_deref(),
                    doi,
                    contact_email,
                    Duration::from_millis(2200),
                )
            });

            let h_ax = scope.spawn(|| match arxiv_from_doi.as_deref() {
                Some(ax_id) => arxiv::search_keywords(
                    client,
                    endpoints.arxiv.as_deref(),
                    ax_id,
                    1,
                    Duration::from_millis(2200),
                ),
                None => Ok(Vec::new()),
            });

            (
                h_oa.join()
                    .unwrap_or_else(|_| Err((false, "openalex worker panicked".to_string()))),
                h_s2.join()
                    .unwrap_or_else(|_| Err((false, "semantic scholar worker panicked".to_string()))),
                h_cr.join()
                    .unwrap_or_else(|_| Err((false, "crossref worker panicked".to_string()))),
                h_up.join()
                    .unwrap_or_else(|_| Err((false, "unpaywall worker panicked".to_string()))),
                h_ax.join()
                    .unwrap_or_else(|_| Err((false, "arxiv worker panicked".to_string()))),
            )
        });

        let mut raw_hits: Vec<RawScholarHit> = Vec::new();
        let mut statuses = Vec::with_capacity(5);

        let mut collect_opt =
            |source: ScholarSource, res: Result<Option<RawScholarHit>, (bool, String)>| match res {
                Ok(Some(item)) => {
                    statuses.push(ScholarSourceStatusDto {
                        source,
                        ok: true,
                        hit_count: 1,
                        rate_limited: false,
                        error: None,
                    });
                    raw_hits.push(item);
                }
                Ok(None) => {
                    statuses.push(ScholarSourceStatusDto {
                        source,
                        ok: true,
                        hit_count: 0,
                        rate_limited: false,
                        error: None,
                    });
                }
                Err((rate_limited, msg)) => {
                    if source == ScholarSource::SemanticScholar && rate_limited && !s2_skip {
                        self.trigger_s2_cooldown();
                    }
                    statuses.push(ScholarSourceStatusDto {
                        source,
                        ok: false,
                        hit_count: 0,
                        rate_limited,
                        error: Some(msg),
                    });
                }
            };

        collect_opt(ScholarSource::Openalex, oa_res);
        collect_opt(ScholarSource::SemanticScholar, s2_res);
        collect_opt(ScholarSource::Crossref, cr_res);

        if arxiv_from_doi.is_some() {
            match ax_res {
                Ok(items) => {
                    statuses.push(ScholarSourceStatusDto {
                        source: ScholarSource::Arxiv,
                        ok: true,
                        hit_count: items.len(),
                        rate_limited: false,
                        error: None,
                    });
                    raw_hits.extend(items);
                }
                Err((rate_limited, msg)) => statuses.push(ScholarSourceStatusDto {
                    source: ScholarSource::Arxiv,
                    ok: false,
                    hit_count: 0,
                    rate_limited,
                    error: Some(msg),
                }),
            }
        }

        let mut hits = merge_and_rank_hits(raw_hits, doi, ScholarSortMode::Relevance, 5);

        match up_res {
            Ok(Some(up)) => {
                statuses.push(ScholarSourceStatusDto {
                    source: ScholarSource::Unpaywall,
                    ok: true,
                    hit_count: usize::from(up.open_access_pdf_url.is_some()),
                    rate_limited: false,
                    error: None,
                });
                if let Some(first) = hits.first_mut() {
                    if first.open_access_pdf_url.is_none() {
                        first.open_access_pdf_url = up.open_access_pdf_url.clone();
                    }
                    if first.landing_url.is_none() {
                        first.landing_url = up.landing_url.clone();
                    }
                    if up.open_access_pdf_url.is_some()
                        && !first.sources.contains(&ScholarSource::Unpaywall)
                    {
                        first.sources.push(ScholarSource::Unpaywall);
                    }
                }
                if let Ok(mut guard) = self.cache.lock() {
                    guard.put_oa(
                        doi.to_string(),
                        ScholarOaResolutionDto {
                            doi: doi.to_string(),
                            open_access_pdf_url: up.open_access_pdf_url,
                            landing_url: up.landing_url,
                            source: Some(ScholarSource::Unpaywall),
                            is_oa: up.is_oa,
                            from_cache: false,
                        },
                    );
                }
            }
            Ok(None) => statuses.push(ScholarSourceStatusDto {
                source: ScholarSource::Unpaywall,
                ok: true,
                hit_count: 0,
                rate_limited: false,
                error: None,
            }),
            Err((rate_limited, msg)) => statuses.push(ScholarSourceStatusDto {
                source: ScholarSource::Unpaywall,
                ok: false,
                hit_count: 0,
                rate_limited,
                error: Some(msg),
            }),
        }

        (hits, statuses)
    }

    fn enrich_top_hits_with_unpaywall(
        &self,
        hits: &mut [ScholarPaperHitDto],
        contact_email: &str,
        statuses: &mut Vec<ScholarSourceStatusDto>,
    ) {
        let candidates: Vec<(usize, String)> = hits
            .iter()
            .enumerate()
            .filter_map(|(idx, hit)| {
                if hit.open_access_pdf_url.is_some() {
                    return None;
                }
                hit.doi.as_ref().map(|doi| (idx, doi.clone()))
            })
            .take(OPPORTUNISTIC_UNPAYWALL_CAP)
            .collect();

        if candidates.is_empty() {
            return;
        }

        let client = &self.client();
        let base_url = self.endpoints.unpaywall.as_deref();
        let mut resolved_count = 0usize;
        let mut any_ok = false;
        let mut any_rate_limited = false;
        let mut last_error: Option<String> = None;

        // Check OA cache first; query remaining in parallel
        let mut to_fetch = Vec::new();
        if let Ok(guard) = self.cache.lock() {
            for (idx, doi) in candidates {
                if let Some(cached) = guard.get_oa(&doi) {
                    any_ok = true;
                    if let Some(pdf) = cached.open_access_pdf_url {
                        hits[idx].open_access_pdf_url = Some(pdf);
                        if !hits[idx].sources.contains(&ScholarSource::Unpaywall) {
                            hits[idx].sources.push(ScholarSource::Unpaywall);
                        }
                        resolved_count += 1;
                    }
                    if hits[idx].landing_url.is_none() {
                        hits[idx].landing_url = cached.landing_url;
                    }
                } else {
                    to_fetch.push((idx, doi));
                }
            }
        } else {
            to_fetch = candidates;
        }

        if !to_fetch.is_empty() {
            type UnpaywallFetchItem = (
                usize,
                String,
                Result<Option<unpaywall::UnpaywallResult>, (bool, String)>,
            );
            let fetched: Vec<UnpaywallFetchItem> =
                std::thread::scope(|scope| {
                    let handles: Vec<_> = to_fetch
                        .into_iter()
                        .map(|(idx, doi)| {
                            scope.spawn(move || {
                                let res = unpaywall::lookup_doi(
                                    client,
                                    base_url,
                                    &doi,
                                    contact_email,
                                    Duration::from_millis(1600),
                                );
                                (idx, doi, res)
                            })
                        })
                        .collect();
                    handles
                        .into_iter()
                        .filter_map(|h| h.join().ok())
                        .collect()
                });

            let mut cache_guard = self.cache.lock().ok();
            for (idx, doi, res) in fetched {
                match res {
                    Ok(Some(up)) => {
                        any_ok = true;
                        if let Some(pdf) = up.open_access_pdf_url.clone() {
                            hits[idx].open_access_pdf_url = Some(pdf);
                            if !hits[idx].sources.contains(&ScholarSource::Unpaywall) {
                                hits[idx].sources.push(ScholarSource::Unpaywall);
                            }
                            resolved_count += 1;
                        }
                        if hits[idx].landing_url.is_none() {
                            hits[idx].landing_url = up.landing_url.clone();
                        }
                        if let Some(guard) = cache_guard.as_mut() {
                            guard.put_oa(
                                doi.clone(),
                                ScholarOaResolutionDto {
                                    doi,
                                    open_access_pdf_url: up.open_access_pdf_url,
                                    landing_url: up.landing_url,
                                    source: Some(ScholarSource::Unpaywall),
                                    is_oa: up.is_oa,
                                    from_cache: false,
                                },
                            );
                        }
                    }
                    Ok(None) => {
                        any_ok = true;
                        if let Some(guard) = cache_guard.as_mut() {
                            guard.put_oa(
                                doi.clone(),
                                ScholarOaResolutionDto {
                                    doi,
                                    open_access_pdf_url: None,
                                    landing_url: None,
                                    source: None,
                                    is_oa: false,
                                    from_cache: false,
                                },
                            );
                        }
                    }
                    Err((rate_limited, msg)) => {
                        any_rate_limited |= rate_limited;
                        last_error = Some(msg);
                    }
                }
            }
        }

        statuses.push(ScholarSourceStatusDto {
            source: ScholarSource::Unpaywall,
            ok: any_ok,
            hit_count: resolved_count,
            rate_limited: any_rate_limited,
            error: if any_ok { None } else { last_error },
        });
    }

    pub fn resolve_oa(
        &self,
        doi_raw: &str,
        contact_email: Option<&str>,
    ) -> BackendResult<ScholarOaResolutionDto> {
        let doi = normalize_doi(doi_raw).ok_or_else(|| {
            BackendError::InvalidInput("invalid DOI for open-access resolution".to_string())
        })?;
        if let Ok(guard) = self.cache.lock() {
            if let Some(cached) = guard.get_oa(&doi) {
                return Ok(cached);
            }
        }
        let email = sanitize_contact_email(contact_email);

        // 1. Primary: Unpaywall
        if let Ok(Some(up)) = unpaywall::lookup_doi(
            &self.client(),
            self.endpoints.unpaywall.as_deref(),
            &doi,
            &email,
            Duration::from_millis(2400),
        ) {
            if up.open_access_pdf_url.is_some() {
                let res = ScholarOaResolutionDto {
                    doi: doi.clone(),
                    open_access_pdf_url: up.open_access_pdf_url,
                    landing_url: up.landing_url,
                    source: Some(ScholarSource::Unpaywall),
                    is_oa: true,
                    from_cache: false,
                };
                if let Ok(mut guard) = self.cache.lock() {
                    guard.put_oa(doi, res.clone());
                }
                return Ok(res);
            }
        }

        // 2. Fallback: OpenAlex + Semantic Scholar in parallel
        let s2_api_key = self.read_s2_api_key();
        let s2_skip = self.is_s2_cooling_down();
        let (oa_res, s2_res) = std::thread::scope(|scope| {
            let h_oa = scope.spawn(|| {
                openalex::lookup_doi(
                    &self.client(),
                    self.endpoints.openalex.as_deref(),
                    &doi,
                    &email,
                    Duration::from_millis(2400),
                )
            });
            let h_s2 = scope.spawn(|| {
                if s2_skip {
                    Err((true, "cooling down".to_string()))
                } else {
                    semantic_scholar::lookup_doi(
                        &self.client(),
                        self.endpoints.semantic_scholar.as_deref(),
                        &doi,
                        s2_api_key.as_deref(),
                        Duration::from_millis(2200),
                    )
                }
            });
            (
                h_oa.join().unwrap_or(Ok(None)),
                h_s2.join().unwrap_or(Ok(None)),
            )
        });

        let mut pdf_url: Option<String> = None;
        let mut landing_url: Option<String> = None;
        let mut source: Option<ScholarSource> = None;

        if let Ok(Some(hit)) = oa_res {
            if hit.open_access_pdf_url.is_some() {
                pdf_url = hit.open_access_pdf_url;
                source = Some(ScholarSource::Openalex);
            }
            landing_url = hit.landing_url;
        }
        if pdf_url.is_none() {
            match s2_res {
                Ok(Some(hit)) => {
                    if hit.open_access_pdf_url.is_some() {
                        pdf_url = hit.open_access_pdf_url;
                        source = Some(ScholarSource::SemanticScholar);
                    }
                    if landing_url.is_none() {
                        landing_url = hit.landing_url;
                    }
                }
                Err((true, _)) if !s2_skip => self.trigger_s2_cooldown(),
                _ => {}
            }
        }

        let res = ScholarOaResolutionDto {
            doi: doi.clone(),
            is_oa: pdf_url.is_some(),
            open_access_pdf_url: pdf_url,
            landing_url: landing_url.or_else(|| Some(format!("https://doi.org/{doi}"))),
            source,
            from_cache: false,
        };
        if let Ok(mut guard) = self.cache.lock() {
            guard.put_oa(doi, res.clone());
        }
        Ok(res)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::InMemoryCredentialVault;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct MockScholarServer {
        base_url: String,
        req_count: Arc<AtomicUsize>,
        seen_headers: Arc<Mutex<Vec<String>>>,
        handle: std::thread::JoinHandle<()>,
    }

    fn spawn_mock_scholar_server(s2_return_429: bool) -> MockScholarServer {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let addr = listener.local_addr().unwrap();
        let req_count = Arc::new(AtomicUsize::new(0));
        let seen_headers = Arc::new(Mutex::new(Vec::<String>::new()));

        let req_count_bg = Arc::clone(&req_count);
        let seen_headers_bg = Arc::clone(&seen_headers);

        let handle = std::thread::spawn(move || {
            listener
                .set_nonblocking(false)
                .expect("set blocking");
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    continue;
                }
                let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                let first_line = raw.lines().next().unwrap_or("");
                let path = first_line.split_whitespace().nth(1).unwrap_or("/");
                if path == "/__shutdown" {
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
                    break;
                }
                req_count_bg.fetch_add(1, Ordering::SeqCst);
                if let Ok(mut guard) = seen_headers_bg.lock() {
                    guard.push(raw.clone());
                }

                let (status, content_type, body) = if path.starts_with("/openalex/works/https://doi.org/") {
                    (
                        "200 OK",
                        "application/json",
                        r#"{"title":"Observation of Gravitational Waves","publication_year":2016,"cited_by_count":18500,"doi":"https://doi.org/10.1103/physrevlett.116.061102","authorships":[{"author":{"display_name":"B. P. Abbott"}}],"primary_location":{"landing_page_url":"https://journals.aps.org/prl/abstract/10.1103/PhysRevLett.116.061102","source":{"display_name":"Physical Review Letters"}}}"#.to_string(),
                    )
                } else if path.starts_with("/openalex/works") {
                    (
                        "200 OK",
                        "application/json",
                        r#"{"results":[
                            {"title":"Attention Is All You Need","publication_year":2017,"cited_by_count":125000,"doi":"https://doi.org/10.48550/arXiv.1706.03762","authorships":[{"author":{"display_name":"Ashish Vaswani"}}],"primary_location":{"landing_page_url":"https://arxiv.org/abs/1706.03762","source":{"display_name":"NeurIPS"}},"best_oa_location":{"pdf_url":"https://arxiv.org/pdf/1706.03762.pdf"}},
                            {"title":"Paywalled Attention Study","publication_year":2024,"cited_by_count":42,"doi":"https://doi.org/10.1000/paywalled-attn","authorships":[{"author":{"display_name":"Jane Doe"}}],"primary_location":{"landing_page_url":"https://publisher.example.org/paper/1","source":{"display_name":"IEEE TPAMI"}}}
                        ]}"#.to_string(),
                    )
                } else if path.starts_with("/s2/") {
                    if s2_return_429 {
                        ("429 Too Many Requests", "application/json", r#"{"message":"Too Many Requests"}"#.to_string())
                    } else if path.contains("DOI:") {
                        (
                            "200 OK",
                            "application/json",
                            r#"{"title":"Observation of Gravitational Waves","authors":[{"name":"B. P. Abbott"}],"year":2016,"venue":"PRL","citationCount":19200,"externalIds":{"DOI":"10.1103/PhysRevLett.116.061102"}}"#.to_string(),
                        )
                    } else {
                        (
                            "200 OK",
                            "application/json",
                            r#"{"data":[{"title":"Attention Is All You Need","authors":[{"name":"Ashish Vaswani"},{"name":"Noam Shazeer"}],"year":2017,"venue":"NeurIPS","citationCount":142000,"externalIds":{"DOI":"10.48550/arXiv.1706.03762","ArXiv":"1706.03762"},"openAccessPdf":{"url":"https://semanticscholar.org/paper/1706.03762.pdf"}}]}"#.to_string(),
                        )
                    }
                } else if path.starts_with("/arxiv") {
                    (
                        "200 OK",
                        "application/atom+xml",
                        r#"<feed><entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T17:57:34Z</published><title>Attention Is All You Need</title><summary>Transformer architecture.</summary><author><name>Ashish Vaswani</name></author><link title="pdf" href="http://arxiv.org/pdf/1706.03762v7"/></entry></feed>"#.to_string(),
                    )
                } else if path.starts_with("/crossref/works/10.") {
                    (
                        "200 OK",
                        "application/json",
                        r#"{"message":{"title":["Observation of Gravitational Waves"],"author":[{"given":"B. P.","family":"Abbott"}],"published":{"date-parts":[[2016]]},"container-title":["Physical Review Letters"],"is-referenced-by-count":18000,"DOI":"10.1103/PhysRevLett.116.061102"}}"#.to_string(),
                    )
                } else if path.starts_with("/crossref/works") {
                    (
                        "200 OK",
                        "application/json",
                        r#"{"message":{"items":[]}}"#.to_string(),
                    )
                } else if path.starts_with("/unpaywall/10.1000/paywalled-attn") {
                    (
                        "200 OK",
                        "application/json",
                        r#"{"is_oa":true,"best_oa_location":{"url_for_pdf":"https://europepmc.org/articles/pmc12345/pdf/attn.pdf","url_for_landing_page":"https://europepmc.org/articles/pmc12345"}}"#.to_string(),
                    )
                } else if path.starts_with("/unpaywall/10.1103/physrevlett.116.061102") {
                    (
                        "200 OK",
                        "application/json",
                        r#"{"is_oa":true,"best_oa_location":{"url_for_pdf":"https://journals.aps.org/prl/pdf/10.1103/PhysRevLett.116.061102","url_for_landing_page":"https://journals.aps.org/prl/abstract/10.1103/PhysRevLett.116.061102"}}"#.to_string(),
                    )
                } else {
                    ("404 Not Found", "application/json", r#"{"error":"not found"}"#.to_string())
                };

                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes());
            }
        });

        MockScholarServer {
            base_url: format!("http://{addr}"),
            req_count,
            seen_headers,
            handle,
        }
    }

    fn shutdown_mock(base: &str) {
        let _ = reqwest::blocking::get(format!("{base}/__shutdown"));
    }

    #[test]
    fn aggregates_deduplicates_enriches_unpaywall_and_injects_s2_key() {
        let MockScholarServer {
            base_url: base,
            req_count,
            seen_headers,
            handle,
        } = spawn_mock_scholar_server(false);
        let vault = Arc::new(InMemoryCredentialVault::new());
        vault
            .set_secret(CredentialSlot::SemanticScholarApiKey, "s2-secret-key-999")
            .unwrap();

        let engine = ScholarEngine::with_endpoints(
            vault,
            ScholarEndpoints {
                openalex: Some(format!("{base}/openalex")),
                semantic_scholar: Some(format!("{base}/s2")),
                arxiv: Some(format!("{base}/arxiv")),
                crossref: Some(format!("{base}/crossref")),
                unpaywall: Some(format!("{base}/unpaywall")),
            },
        )
        .unwrap();

        let resp = engine
            .search(&ScholarSearchRequestDto {
                query: "Attention Is All You Need".to_string(),
                mode: ScholarSearchMode::Auto,
                sort: ScholarSortMode::Relevance,
                limit: Some(10),
                contact_email: Some("researcher@example.edu".to_string()),
            })
            .unwrap();

        assert_eq!(resp.mode, ScholarSearchMode::Keywords);
        assert!(!resp.from_cache);
        // Attention from OpenAlex + S2 + arXiv deduplicated into 1 paper + 1 paywalled paper
        assert_eq!(resp.hits.len(), 2);
        let top = &resp.hits[0];
        assert_eq!(top.title, "Attention Is All You Need");
        // Max cited_by_count across OpenAlex (125k) and S2 (142k)
        assert_eq!(top.cited_by_count, Some(142000));
        // arXiv PDF beats S2 mirror PDF by priority
        assert!(top
            .open_access_pdf_url
            .as_deref()
            .unwrap()
            .starts_with("https://arxiv.org/pdf/1706.03762"));
        assert!(top.sources.contains(&ScholarSource::Openalex));
        assert!(top.sources.contains(&ScholarSource::SemanticScholar));
        assert!(top.sources.contains(&ScholarSource::Arxiv));

        // Second hit originally lacked OA PDF and was opportunistically enriched by Unpaywall
        let second = &resp.hits[1];
        assert_eq!(second.title, "Paywalled Attention Study");
        assert_eq!(
            second.open_access_pdf_url.as_deref(),
            Some("https://europepmc.org/articles/pmc12345/pdf/attn.pdf")
        );
        assert!(second.sources.contains(&ScholarSource::Unpaywall));

        // Verify x-api-key header reached S2
        let headers = seen_headers.lock().unwrap();
        assert!(headers
            .iter()
            .any(|h| h.to_ascii_lowercase().contains("x-api-key: s2-secret-key-999")));
        drop(headers);

        // Repeat search hits TTL cache with zero new upstream HTTP requests
        let count_before_cached = req_count.load(Ordering::SeqCst);
        let cached = engine
            .search(&ScholarSearchRequestDto {
                query: "attention is all you need".to_string(),
                mode: ScholarSearchMode::Auto,
                sort: ScholarSortMode::Relevance,
                limit: Some(10),
                contact_email: None,
            })
            .unwrap();
        assert!(cached.from_cache);
        assert_eq!(req_count.load(Ordering::SeqCst), count_before_cached);

        shutdown_mock(&base);
        let _ = handle.join();
    }

    #[test]
    fn doi_search_and_429_graceful_degradation_succeed() {
        let MockScholarServer {
            base_url: base,
            handle,
            ..
        } = spawn_mock_scholar_server(true);
        let vault = Arc::new(InMemoryCredentialVault::new());
        let engine = ScholarEngine::with_endpoints(
            vault,
            ScholarEndpoints {
                openalex: Some(format!("{base}/openalex")),
                semantic_scholar: Some(format!("{base}/s2")),
                arxiv: Some(format!("{base}/arxiv")),
                crossref: Some(format!("{base}/crossref")),
                unpaywall: Some(format!("{base}/unpaywall")),
            },
        )
        .unwrap();

        let resp = engine
            .search(&ScholarSearchRequestDto {
                query: "https://doi.org/10.1103/PhysRevLett.116.061102".to_string(),
                mode: ScholarSearchMode::Auto,
                sort: ScholarSortMode::Relevance,
                limit: Some(5),
                contact_email: None,
            })
            .unwrap();

        assert_eq!(resp.mode, ScholarSearchMode::Doi);
        assert_eq!(resp.hits.len(), 1);
        assert_eq!(resp.hits[0].title, "Observation of Gravitational Waves");
        assert_eq!(
            resp.hits[0].open_access_pdf_url.as_deref(),
            Some("https://journals.aps.org/prl/pdf/10.1103/PhysRevLett.116.061102")
        );
        // S2 429 was captured cleanly without breaking OpenAlex/Crossref/Unpaywall
        let s2_status = resp
            .source_statuses
            .iter()
            .find(|s| s.source == ScholarSource::SemanticScholar)
            .unwrap();
        assert!(!s2_status.ok);
        assert!(s2_status.rate_limited);
        assert!(engine.is_s2_cooling_down());

        // Cached OA resolution works immediately
        let oa = engine
            .resolve_oa("10.1103/PhysRevLett.116.061102", None)
            .unwrap();
        assert!(oa.from_cache);
        assert!(oa.is_oa);

        shutdown_mock(&base);
        let _ = handle.join();
    }

    #[test]
    fn normalize_helpers_handle_edge_cases() {
        assert_eq!(
            normalize_doi("https://doi.org/10.1109/CVPR.2016.90.").as_deref(),
            Some("10.1109/cvpr.2016.90")
        );
        assert_eq!(
            normalize_arxiv_id("https://arxiv.org/abs/2305.12345v2").as_deref(),
            Some("2305.12345")
        );
        assert_eq!(
            normalize_arxiv_id("10.48550/arXiv.1706.03762").as_deref(),
            Some("1706.03762")
        );
        assert_eq!(
            sanitize_contact_email(Some("bad email@foo")).as_str(),
            DEFAULT_CONTACT_EMAIL
        );
        assert_eq!(
            sanitize_contact_email(Some("alice@mit.edu")).as_str(),
            "alice@mit.edu"
        );
    }
}
