use super::{
    arxiv, openalex, ranker, semantic_scholar as s2, ScholarEngine, DEFAULT_CONTACT_EMAIL,
};
use crate::schema::{ScholarPaperHitDto as Hit, ScholarSortMode};
use crate::storage::SqliteStorage;
use crate::{BackendError, BackendResult};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, time::Duration};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub title: String,
    pub doi: Option<String>,
    pub arxiv_id: Option<String>,
}
impl Reference {
    fn doi(&self) -> Option<String> {
        self.doi.as_deref().and_then(ranker::normalize_doi)
    }
    fn arxiv(&self) -> Option<String> {
        self.arxiv_id
            .as_deref()
            .and_then(ranker::normalize_arxiv_id)
    }
    pub fn key(&self) -> String {
        self.doi()
            .map(|s| format!("doi:{s}"))
            .or_else(|| self.arxiv().map(|s| format!("arxiv:{s}")))
            .unwrap_or_else(|| {
                let title = self
                    .title
                    .to_lowercase()
                    .split(|c: char| !c.is_alphanumeric())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ");
                format!("title:{:x}", Sha256::digest(title))
            })
    }
}

fn cache_error(e: impl std::fmt::Display) -> BackendError {
    BackendError::Io(format!("scholar cache: {e}"))
}
fn network(e: reqwest::Error) -> BackendError {
    BackendError::Network(e.without_url().to_string())
}

impl SqliteStorage {
    pub fn cached_reference(&self, reference: &Reference) -> BackendResult<Option<Hit>> {
        let raw: Option<String> = self
            .lock_connection()?
            .query_row(
                "SELECT record FROM scholar_reference_cache WHERE lookup_key=?1",
                [reference.key()],
                |r| r.get(0),
            )
            .optional()
            .map_err(cache_error)?;
        raw.map(|s| serde_json::from_str(&s).map_err(cache_error))
            .transpose()
    }
    fn save_reference(
        &self,
        reference: &Reference,
        raw: ranker::RawScholarHit,
        id: Option<String>,
    ) -> BackendResult<()> {
        let abstract_text = raw.abstract_snippet.clone();
        if let Some(mut hit) =
            ranker::merge_and_rank_hits(vec![raw], &reference.title, ScholarSortMode::Relevance, 1)
                .pop()
        {
            hit.abstract_snippet = abstract_text;
            let canonical = Reference {
                doi: hit.doi.clone(),
                arxiv_id: hit.arxiv_id.clone(),
                title: hit.title.clone(),
            };
            let json = serde_json::to_string(&hit).map_err(cache_error)?;
            let mut conn = self.lock_connection()?;
            let tx = conn.transaction().map_err(cache_error)?;
            for key in [reference.key(), canonical.key()]
                .into_iter()
                .collect::<HashSet<_>>()
            {
                tx.execute("INSERT OR REPLACE INTO scholar_reference_cache(lookup_key,record,openalex_id) VALUES(?,?,?)",params![key,json,id]).map_err(cache_error)?;
            }
            tx.commit().map_err(cache_error)?;
        }
        Ok(())
    }
}

const TIMEOUT: Duration = Duration::from_secs(8);
#[derive(Deserialize)]
struct Works {
    results: Vec<openalex::OpenAlexWork>,
}

impl ScholarEngine {
    fn works(
        &self,
        field: &str,
        query: &str,
        limit: usize,
    ) -> BackendResult<Vec<openalex::OpenAlexWork>> {
        let base = self
            .endpoints
            .openalex
            .as_deref()
            .unwrap_or("https://api.openalex.org")
            .trim_end_matches('/');
        let now = std::time::Instant::now();
        if self
            .openalex_retry_at
            .lock()
            .unwrap()
            .is_some_and(|at| at > now)
        {
            return Err(BackendError::Network("OpenAlex is rate limited".into()));
        }
        const FIELDS:&str="id,title,publication_year,cited_by_count,doi,ids,authorships,primary_location,best_oa_location,locations,abstract_inverted_index";
        let mut request = self.client().get(format!("{base}/works")).query(&[
            (field, query),
            ("per_page", &limit.to_string()),
            ("mailto", DEFAULT_CONTACT_EMAIL),
            ("select", FIELDS),
        ]);
        if let Some(key) = self
            .vault
            .get_secret(crate::credentials::CredentialSlot::OpenalexApiKey)?
        {
            request = request.query(&[("api_key", key)])
        }
        let reply = request.timeout(TIMEOUT).send().map_err(network)?;
        if reply.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            let seconds = reply
                .headers()
                .get("Retry-After")
                .and_then(|h| h.to_str().ok()?.parse::<u64>().ok())
                .unwrap_or(60)
                .clamp(1, 86400);
            *self.openalex_retry_at.lock().unwrap() =
                Some(std::time::Instant::now() + Duration::from_secs(seconds));
        }
        Ok(reply
            .error_for_status()
            .and_then(|r| r.json::<Works>())
            .map_err(network)?
            .results)
    }

    pub fn hydrate(
        &self,
        db: &SqliteStorage,
        refs: &[Reference],
        cancelled: impl Fn() -> bool,
    ) -> BackendResult<()> {
        let mut seen = HashSet::new();
        let mut misses = Vec::new();
        for r in refs {
            if seen.insert(r.key()) && db.cached_reference(r)?.is_none() {
                misses.push(r);
            }
        }
        let dois: Vec<_> = misses
            .iter()
            .filter_map(|r| r.doi().map(|d| (d, *r)))
            .collect();
        for batch in dois.chunks(50) {
            if cancelled() {
                return Ok(());
            }
            let filter = format!(
                "doi:{}",
                batch
                    .iter()
                    .map(|(d, _)| d.as_str())
                    .collect::<Vec<_>>()
                    .join("|")
            );
            if let Ok(works) = self.works("filter", &filter, 50) {
                for work in works {
                    if cancelled() {
                        return Ok(());
                    }
                    let id = work.id.clone();
                    if let Some(hit) = openalex::map_work(work) {
                        if let Some((_, r)) =
                            batch.iter().find(|(d, _)| Some(d) == hit.doi.as_ref())
                        {
                            db.save_reference(r, hit, id)?;
                        }
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        let mut arxiv_ids = Vec::new();
        for r in &misses {
            if let Some(id) = r.arxiv() {
                if db.cached_reference(r)?.is_none() {
                    arxiv_ids.push((id, *r));
                }
            }
        }
        for batch in arxiv_ids.chunks(50) {
            loop {
                if cancelled() {
                    return Ok(());
                }
                let mut next = self.arxiv_batch_after.lock().unwrap();
                let now = std::time::Instant::now();
                if next.is_none_or(|at| at <= now) {
                    *next = Some(now + Duration::from_secs(3));
                    break;
                }
                drop(next);
                std::thread::sleep(Duration::from_millis(100));
            }
            let ids = batch.iter().map(|(s, _)| s.as_str()).collect::<Vec<_>>();
            match arxiv::lookup_ids(
                &self.client(),
                self.endpoints.arxiv.as_deref(),
                &ids,
                TIMEOUT,
            ) {
                Ok(rows) => {
                    for hit in rows {
                        if cancelled() {
                            return Ok(());
                        }
                        if let Some((_, r)) = batch
                            .iter()
                            .find(|(id, _)| Some(id) == hit.arxiv_id.as_ref())
                        {
                            db.save_reference(r, hit, None)?;
                        }
                    }
                }
                Err((true, _)) => break,
                Err(_) => {}
            }
        }
        for r in misses {
            if cancelled() {
                break;
            }
            if db.cached_reference(r)?.is_some() {
                continue;
            }
            if let Some(doi) = r.doi() {
                if let Ok(Some(hit)) = super::crossref::lookup_doi(
                    &self.client(),
                    self.endpoints.crossref.as_deref(),
                    &doi,
                    DEFAULT_CONTACT_EMAIL,
                    TIMEOUT,
                ) {
                    if hit.doi.as_ref() == Some(&doi) {
                        db.save_reference(r, hit, None)?;
                    }
                }
            } else if !r.title.trim().is_empty() {
                if let Ok(works) = self.works("search", &r.title, 3) {
                    for work in works {
                        let id = work.id.clone();
                        if let Some(hit) = openalex::map_work(work) {
                            if ranker::title_similarity(&hit.title, &r.title) >= 0.88 {
                                db.save_reference(r, hit, id)?;
                                break;
                            }
                        }
                    }
                } else if let Ok(rows) = super::crossref::search_keywords(
                    &self.client(),
                    self.endpoints.crossref.as_deref(),
                    &r.title,
                    3,
                    DEFAULT_CONTACT_EMAIL,
                    TIMEOUT,
                ) {
                    if let Some(hit) = rows
                        .into_iter()
                        .find(|h| ranker::title_similarity(&r.title, &h.title) >= 0.88)
                    {
                        db.save_reference(r, hit, None)?;
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(350));
        }
        Ok(())
    }

    pub fn graph(
        &self,
        db: &SqliteStorage,
        r: &Reference,
        downstream: bool,
    ) -> BackendResult<Vec<Hit>> {
        let direction = if downstream {
            "citations"
        } else {
            "references"
        };
        let key = r.key();
        let cached:Option<String>=db.lock_connection()?.query_row("SELECT works_json FROM scholar_graph_cache WHERE work_key=? AND direction=? AND updated_at>unixepoch()-86400",params![key,direction],|r|r.get(0)).optional().map_err(cache_error)?;
        if let Some(raw) = cached {
            return serde_json::from_str(&raw).map_err(cache_error);
        }
        let oa_id: Option<String> = db
            .lock_connection()?
            .query_row(
                "SELECT openalex_id FROM scholar_reference_cache WHERE lookup_key=?",
                [&key],
                |r| r.get(0),
            )
            .optional()
            .map_err(cache_error)?
            .flatten();
        let openalex = (|| {
            let id = match oa_id {
                Some(id) => id,
                None => {
                    let works = if let Some(doi) = r.doi() {
                        self.works("filter", &format!("doi:{doi}"), 1)?
                    } else {
                        self.works("search", &r.title, 3)?
                    };
                    works
                        .into_iter()
                        .find_map(|w| {
                            let id = w.id.clone()?;
                            let hit = openalex::map_work(w)?;
                            (r.doi().is_some_and(|doi| Some(doi) == hit.doi)
                                || ranker::title_similarity(&r.title, &hit.title) >= 0.88)
                                .then_some(id)
                        })
                        .ok_or_else(|| BackendError::Network("OpenAlex work unavailable".into()))?
                }
            };
            let id = id.rsplit('/').next().unwrap_or("");
            let relation = if downstream { "cites" } else { "cited_by" };
            Ok::<_, BackendError>(
                self.works("filter", &format!("{relation}:{id}"), 100)?
                    .into_iter()
                    .filter_map(openalex::map_work)
                    .collect::<Vec<_>>(),
            )
        })();
        let raw = match openalex {
            Ok(rows) => rows,
            Err(e) => {
                let cached = db.cached_reference(r)?;
                let mut id = r
                    .doi()
                    .or_else(|| cached.as_ref()?.doi.clone())
                    .map(|s| format!("DOI:{s}"))
                    .or_else(|| {
                        r.arxiv()
                            .or_else(|| cached.as_ref()?.arxiv_id.clone())
                            .map(|s| format!("ARXIV:{s}"))
                    });
                let base = self
                    .endpoints
                    .semantic_scholar
                    .as_deref()
                    .unwrap_or("https://api.semanticscholar.org/graph/v1");
                if id.is_none() && !r.title.is_empty() {
                    #[derive(Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Match {
                        paper_id: String,
                        title: String,
                    }
                    #[derive(Deserialize)]
                    struct Matches {
                        data: Vec<Match>,
                    }
                    let mut request = self
                        .client()
                        .get(format!("{base}/paper/search"))
                        .query(&[
                            ("query", r.title.as_str()),
                            ("limit", "3"),
                            ("fields", "title"),
                        ])
                        .timeout(TIMEOUT);
                    if let Some(key) = self.read_s2_api_key() {
                        request = request.header("x-api-key", key)
                    }
                    let candidates = request
                        .send()
                        .and_then(|r| r.error_for_status())
                        .and_then(|r| r.json::<Matches>())
                        .map_err(network)?;
                    id = candidates
                        .data
                        .into_iter()
                        .find(|p| ranker::title_similarity(&p.title, &r.title) >= 0.88)
                        .map(|p| p.paper_id);
                }
                let id = id.ok_or(e)?;
                let mut url = url::Url::parse(base).map_err(cache_error)?;
                url.path_segments_mut()
                    .map_err(|_| cache_error("invalid S2 endpoint"))?
                    .extend(["paper", &id, direction]);
                let mut request = self
                    .client()
                    .get(url)
                    .query(&[("fields", s2::S2_FIELDS), ("limit", "100")])
                    .timeout(TIMEOUT);
                if let Some(key) = self.read_s2_api_key() {
                    request = request.header("x-api-key", key)
                }
                #[derive(Deserialize)]
                struct Edges {
                    data: Vec<Edge>,
                }
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Edge {
                    cited_paper: Option<s2::S2Paper>,
                    citing_paper: Option<s2::S2Paper>,
                }
                request
                    .send()
                    .and_then(|r| r.error_for_status())
                    .and_then(|r| r.json::<Edges>())
                    .map_err(network)?
                    .data
                    .into_iter()
                    .filter_map(|e| {
                        if downstream {
                            e.citing_paper
                        } else {
                            e.cited_paper
                        }
                    })
                    .filter_map(s2::map_paper)
                    .collect()
            }
        };
        let mut hits = ranker::merge_and_rank_hits(raw, "", ScholarSortMode::Relevance, 100);
        hits.sort_by_key(|h| h.open_access_pdf_url.is_none());
        db.lock_connection()?.execute("INSERT OR REPLACE INTO scholar_graph_cache(work_key,direction,works_json) VALUES(?,?,?)",params![key,direction,serde_json::to_string(&hits).map_err(cache_error)?]).map_err(cache_error)?;
        Ok(hits)
    }
}
