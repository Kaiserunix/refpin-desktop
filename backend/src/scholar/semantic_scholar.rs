use super::ranker::{normalize_arxiv_id, normalize_doi, sanitize_external_url, sanitize_https_url, RawScholarHit};
use crate::schema::ScholarSource;
use reqwest::blocking::Client;
use serde::Deserialize;
use std::time::Duration;
use url::Url;

const DEFAULT_BASE_URL: &str = "https://api.semanticscholar.org/graph/v1";
pub(super) const S2_FIELDS: &str =
    "title,authors,year,venue,citationCount,externalIds,openAccessPdf,url,abstract";

#[derive(Debug, Deserialize)]
struct S2SearchResponse {
    data: Option<Vec<S2Paper>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct S2Paper {
    title: Option<String>,
    authors: Option<Vec<S2Author>>,
    year: Option<u16>,
    venue: Option<String>,
    citation_count: Option<u64>,
    external_ids: Option<S2ExternalIds>,
    open_access_pdf: Option<S2OpenAccessPdf>,
    url: Option<String>,
    #[serde(rename = "abstract")]
    abstract_text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct S2Author {
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct S2ExternalIds {
    #[serde(rename = "DOI")]
    doi: Option<String>,
    #[serde(rename = "ArXiv")]
    arxiv: Option<String>,
}

#[derive(Debug, Deserialize)]
struct S2OpenAccessPdf {
    url: Option<String>,
}

pub(super) fn map_paper(paper: S2Paper) -> Option<RawScholarHit> {
    let title = paper.title?.trim().to_string();
    if title.is_empty() {
        return None;
    }
    let doi = paper
        .external_ids
        .as_ref()
        .and_then(|e| e.doi.as_deref())
        .and_then(normalize_doi);
    let arxiv_id = paper
        .external_ids
        .as_ref()
        .and_then(|e| e.arxiv.as_deref())
        .and_then(normalize_arxiv_id);
    let pdf_url = paper
        .open_access_pdf
        .as_ref()
        .and_then(|p| p.url.as_deref())
        .and_then(sanitize_https_url);
    let landing_url = paper.url.as_deref().and_then(sanitize_external_url);

    let authors = paper
        .authors
        .unwrap_or_default()
        .into_iter()
        .filter_map(|a| a.name)
        .collect();

    Some(RawScholarHit {
        title,
        authors,
        year: paper.year,
        venue: paper.venue.filter(|v| !v.trim().is_empty()),
        cited_by_count: paper.citation_count,
        doi,
        arxiv_id,
        open_access_pdf_url: pdf_url,
        landing_url,
        abstract_snippet: paper.abstract_text,
        source: ScholarSource::SemanticScholar,
    })
}

pub fn search_keywords(
    client: &Client,
    base_url: Option<&str>,
    query: &str,
    limit: usize,
    api_key: Option<&str>,
    timeout: Duration,
) -> Result<Vec<RawScholarHit>, (bool, String)> {
    let base = base_url.unwrap_or(DEFAULT_BASE_URL).trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/paper/search"))
        .map_err(|e| (false, format!("semantic scholar url error: {e}")))?;
    url.query_pairs_mut()
        .append_pair("query", query)
        .append_pair("limit", &limit.clamp(1, 20).to_string())
        .append_pair("fields", S2_FIELDS);

    let mut req = client.get(url).timeout(timeout);
    if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
        req = req.header("x-api-key", key);
    }

    let resp = req
        .send()
        .map_err(|e| (false, format!("semantic scholar request failed: {e}")))?;

    if resp.status().as_u16() == 429 {
        return Err((true, "semantic scholar rate limited".to_string()));
    }
    if !resp.status().is_success() {
        return Err((
            false,
            format!("semantic scholar HTTP {}", resp.status().as_u16()),
        ));
    }
    let body: S2SearchResponse = resp
        .json()
        .map_err(|e| (false, format!("semantic scholar decode failed: {e}")))?;
    Ok(body
        .data
        .unwrap_or_default()
        .into_iter()
        .filter_map(map_paper)
        .collect())
}

pub fn lookup_doi(
    client: &Client,
    base_url: Option<&str>,
    doi: &str,
    api_key: Option<&str>,
    timeout: Duration,
) -> Result<Option<RawScholarHit>, (bool, String)> {
    let base = base_url.unwrap_or(DEFAULT_BASE_URL).trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/paper/DOI:{doi}"))
        .map_err(|e| (false, format!("semantic scholar doi url error: {e}")))?;
    url.query_pairs_mut().append_pair("fields", S2_FIELDS);

    let mut req = client.get(url).timeout(timeout);
    if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
        req = req.header("x-api-key", key);
    }

    let resp = req
        .send()
        .map_err(|e| (false, format!("semantic scholar doi request failed: {e}")))?;

    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if resp.status().as_u16() == 429 {
        return Err((true, "semantic scholar rate limited".to_string()));
    }
    if !resp.status().is_success() {
        return Err((
            false,
            format!("semantic scholar HTTP {}", resp.status().as_u16()),
        ));
    }
    let paper: S2Paper = resp
        .json()
        .map_err(|e| (false, format!("semantic scholar doi decode failed: {e}")))?;
    Ok(map_paper(paper))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_semantic_scholar_response() {
        let raw = r#"{
            "data": [{
                "title": "Deep Residual Learning for Image Recognition",
                "authors": [{"name": "Kaiming He"}, {"name": "Xiangyu Zhang"}],
                "year": 2016,
                "venue": "CVPR",
                "citationCount": 210000,
                "externalIds": {"DOI": "10.1109/CVPR.2016.90", "ArXiv": "1512.03385"},
                "openAccessPdf": {"url": "https://arxiv.org/pdf/1512.03385.pdf"},
                "url": "https://www.semanticscholar.org/paper/abc",
                "abstract": "Deeper neural networks are more difficult to train."
            }]
        }"#;
        let parsed: S2SearchResponse = serde_json::from_str(raw).unwrap();
        let hit = map_paper(parsed.data.unwrap().remove(0)).unwrap();
        assert_eq!(hit.title, "Deep Residual Learning for Image Recognition");
        assert_eq!(hit.cited_by_count, Some(210000));
        assert_eq!(hit.doi.as_deref(), Some("10.1109/cvpr.2016.90"));
        assert_eq!(hit.arxiv_id.as_deref(), Some("1512.03385"));
    }
}
