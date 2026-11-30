use super::ranker::{normalize_arxiv_id, normalize_doi, sanitize_external_url, sanitize_https_url, RawScholarHit};
use crate::schema::ScholarSource;
use reqwest::blocking::Client;
use serde::Deserialize;
use std::collections::HashMap;
use std::time::Duration;
use url::Url;

const DEFAULT_BASE_URL: &str = "https://api.openalex.org";

#[derive(Debug, Deserialize)]
struct OpenAlexSearchResponse {
    results: Option<Vec<OpenAlexWork>>,
}

#[derive(Debug, Deserialize)]
pub(super) struct OpenAlexWork {
    pub(super) id: Option<String>,
    title: Option<String>,
    display_name: Option<String>,
    publication_year: Option<u16>,
    cited_by_count: Option<u64>,
    doi: Option<String>,
    ids: Option<OpenAlexIds>,
    authorships: Option<Vec<OpenAlexAuthorship>>,
    primary_location: Option<OpenAlexLocation>,
    best_oa_location: Option<OpenAlexLocation>,
    locations: Option<Vec<OpenAlexLocation>>,
    abstract_inverted_index: Option<HashMap<String, Vec<usize>>>,
}

#[derive(Debug, Deserialize)]
struct OpenAlexIds {
    doi: Option<String>,
    openalex: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenAlexAuthorship {
    author: Option<OpenAlexAuthor>,
}

#[derive(Debug, Deserialize)]
struct OpenAlexAuthor {
    display_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenAlexLocation {
    pdf_url: Option<String>,
    landing_page_url: Option<String>,
    source: Option<OpenAlexVenue>,
}

#[derive(Debug, Deserialize)]
struct OpenAlexVenue {
    display_name: Option<String>,
}

fn reconstruct_abstract(index: &HashMap<String, Vec<usize>>) -> Option<String> {
    let mut positioned: Vec<(usize, &str)> = Vec::new();
    for (word, positions) in index {
        for &pos in positions {
            if pos < 4096 {
                positioned.push((pos, word.as_str()));
            }
        }
    }
    if positioned.is_empty() {
        return None;
    }
    positioned.sort_unstable_by_key(|(pos, _)| *pos);
    let mut out = String::new();
    for (_, word) in positioned {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    (!out.is_empty()).then_some(out)
}

pub(super) fn map_work(work: OpenAlexWork) -> Option<RawScholarHit> {
    let title = work.title.or(work.display_name)?.trim().to_string();
    if title.is_empty() {
        return None;
    }
    let doi = work
        .doi
        .as_deref()
        .and_then(normalize_doi)
        .or_else(|| {
            work.ids
                .as_ref()
                .and_then(|ids| ids.doi.as_deref())
                .and_then(normalize_doi)
        });

    let mut arxiv_id = doi.as_deref().and_then(normalize_arxiv_id);
    let mut pdf_url = work
        .best_oa_location
        .as_ref()
        .and_then(|loc| loc.pdf_url.as_deref())
        .and_then(sanitize_https_url);

    if let Some(locations) = &work.locations {
        for loc in locations {
            if arxiv_id.is_none() {
                arxiv_id = loc
                    .landing_page_url
                    .as_deref()
                    .and_then(normalize_arxiv_id)
                    .or_else(|| loc.pdf_url.as_deref().and_then(normalize_arxiv_id));
            }
            if pdf_url.is_none() {
                pdf_url = loc.pdf_url.as_deref().and_then(sanitize_https_url);
            }
        }
    }
    if arxiv_id.is_none() {
        arxiv_id = work
            .primary_location
            .as_ref()
            .and_then(|loc| loc.landing_page_url.as_deref())
            .and_then(normalize_arxiv_id);
    }

    let landing_url = work
        .primary_location
        .as_ref()
        .and_then(|loc| loc.landing_page_url.as_deref())
        .and_then(sanitize_external_url)
        .or_else(|| {
            work.ids
                .as_ref()
                .and_then(|ids| ids.openalex.as_deref())
                .and_then(sanitize_external_url)
        });

    let venue = work
        .primary_location
        .as_ref()
        .and_then(|loc| loc.source.as_ref())
        .and_then(|src| src.display_name.clone());

    let authors = work
        .authorships
        .unwrap_or_default()
        .into_iter()
        .filter_map(|row| row.author.and_then(|a| a.display_name))
        .collect();

    let abstract_snippet = work
        .abstract_inverted_index
        .as_ref()
        .and_then(reconstruct_abstract);

    Some(RawScholarHit {
        title,
        authors,
        year: work.publication_year,
        venue,
        cited_by_count: work.cited_by_count,
        doi,
        arxiv_id,
        open_access_pdf_url: pdf_url,
        landing_url,
        abstract_snippet,
        source: ScholarSource::Openalex,
    })
}

pub fn search_keywords(
    client: &Client,
    base_url: Option<&str>,
    query: &str,
    limit: usize,
    contact_email: &str,
    timeout: Duration,
) -> Result<Vec<RawScholarHit>, (bool, String)> {
    let base = base_url.unwrap_or(DEFAULT_BASE_URL).trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/works"))
        .map_err(|e| (false, format!("openalex url error: {e}")))?;
    url.query_pairs_mut()
        .append_pair("search", query)
        .append_pair("per-page", &limit.clamp(1, 20).to_string())
        .append_pair("mailto", contact_email)
        .append_pair(
            "select",
            "title,display_name,publication_year,cited_by_count,doi,ids,authorships,primary_location,best_oa_location,locations,abstract_inverted_index",
        );

    let resp = client
        .get(url)
        .timeout(timeout)
        .send()
        .map_err(|e| (false, format!("openalex request failed: {e}")))?;

    if resp.status().as_u16() == 429 {
        return Err((true, "openalex rate limited".to_string()));
    }
    if !resp.status().is_success() {
        return Err((false, format!("openalex HTTP {}", resp.status().as_u16())));
    }
    let body: OpenAlexSearchResponse = resp
        .json()
        .map_err(|e| (false, format!("openalex decode failed: {e}")))?;

    Ok(body
        .results
        .unwrap_or_default()
        .into_iter()
        .filter_map(map_work)
        .collect())
}

pub fn lookup_doi(
    client: &Client,
    base_url: Option<&str>,
    doi: &str,
    contact_email: &str,
    timeout: Duration,
) -> Result<Option<RawScholarHit>, (bool, String)> {
    let base = base_url.unwrap_or(DEFAULT_BASE_URL).trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/works/https://doi.org/{doi}"))
        .map_err(|e| (false, format!("openalex doi url error: {e}")))?;
    url.query_pairs_mut().append_pair("mailto", contact_email);

    let resp = client
        .get(url)
        .timeout(timeout)
        .send()
        .map_err(|e| (false, format!("openalex doi request failed: {e}")))?;

    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if resp.status().as_u16() == 429 {
        return Err((true, "openalex rate limited".to_string()));
    }
    if !resp.status().is_success() {
        return Err((false, format!("openalex HTTP {}", resp.status().as_u16())));
    }
    let work: OpenAlexWork = resp
        .json()
        .map_err(|e| (false, format!("openalex doi decode failed: {e}")))?;
    Ok(map_work(work))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openalex_work_with_inverted_abstract_and_oa_pdf() {
        let raw = r#"{
            "results": [{
                "title": "Attention Is All You Need",
                "publication_year": 2017,
                "cited_by_count": 120000,
                "doi": "https://doi.org/10.48550/arXiv.1706.03762",
                "authorships": [
                    {"author": {"display_name": "Ashish Vaswani"}},
                    {"author": {"display_name": "Noam Shazeer"}}
                ],
                "primary_location": {
                    "landing_page_url": "https://arxiv.org/abs/1706.03762",
                    "source": {"display_name": "NeurIPS"}
                },
                "best_oa_location": {
                    "pdf_url": "https://arxiv.org/pdf/1706.03762.pdf"
                },
                "abstract_inverted_index": {
                    "The": [0],
                    "dominant": [1],
                    "sequence": [2],
                    "models": [3]
                }
            }]
        }"#;
        let parsed: OpenAlexSearchResponse = serde_json::from_str(raw).unwrap();
        let hit = map_work(parsed.results.unwrap().remove(0)).unwrap();
        assert_eq!(hit.title, "Attention Is All You Need");
        assert_eq!(hit.year, Some(2017));
        assert_eq!(hit.cited_by_count, Some(120000));
        assert_eq!(hit.arxiv_id.as_deref(), Some("1706.03762"));
        assert_eq!(
            hit.open_access_pdf_url.as_deref(),
            Some("https://arxiv.org/pdf/1706.03762.pdf")
        );
        assert_eq!(
            hit.abstract_snippet.as_deref(),
            Some("The dominant sequence models")
        );
    }
}
