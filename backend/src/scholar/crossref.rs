use super::ranker::{normalize_doi, sanitize_external_url, sanitize_https_url, RawScholarHit};
use crate::schema::ScholarSource;
use reqwest::blocking::Client;
use serde::Deserialize;
use std::time::Duration;
use url::Url;

const DEFAULT_BASE_URL: &str = "https://api.crossref.org";

#[derive(Debug, Deserialize)]
struct CrossrefSearchResponse {
    message: Option<CrossrefSearchMessage>,
}

#[derive(Debug, Deserialize)]
struct CrossrefSearchMessage {
    items: Option<Vec<CrossrefWork>>,
}

#[derive(Debug, Deserialize)]
struct CrossrefSingleResponse {
    message: Option<CrossrefWork>,
}

#[derive(Debug, Deserialize)]
struct CrossrefWork {
    title: Option<Vec<String>>,
    author: Option<Vec<CrossrefAuthor>>,
    published: Option<CrossrefDate>,
    issued: Option<CrossrefDate>,
    #[serde(rename = "container-title")]
    container_title: Option<Vec<String>>,
    #[serde(rename = "is-referenced-by-count")]
    is_referenced_by_count: Option<u64>,
    #[serde(rename = "DOI")]
    doi: Option<String>,
    #[serde(rename = "URL")]
    url: Option<String>,
    #[serde(rename = "abstract")]
    abstract_text: Option<String>,
    link: Option<Vec<CrossrefLink>>,
    license: Option<Vec<CrossrefLicense>>,
}

#[derive(Debug, Deserialize)]
struct CrossrefAuthor {
    given: Option<String>,
    family: Option<String>,
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CrossrefDate {
    #[serde(rename = "date-parts")]
    date_parts: Option<Vec<Vec<i32>>>,
}

#[derive(Debug, Deserialize)]
struct CrossrefLink {
    #[serde(rename = "URL")]
    url: Option<String>,
    #[serde(rename = "content-type")]
    content_type: Option<String>,
    #[serde(rename = "content-version")]
    content_version: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CrossrefLicense {
    #[serde(rename = "URL")]
    url: Option<String>,
    #[serde(rename = "content-version")]
    content_version: Option<String>,
}

fn map_work(work: CrossrefWork) -> Option<RawScholarHit> {
    let title = work
        .title
        .and_then(|mut list| (!list.is_empty()).then(|| list.remove(0)))?
        .trim()
        .to_string();
    if title.is_empty() {
        return None;
    }

    let doi = work.doi.as_deref().and_then(normalize_doi);
    let year = work
        .published
        .or(work.issued)
        .and_then(|d| d.date_parts)
        .and_then(|parts| parts.first().and_then(|row| row.first().copied()))
        .and_then(|y| u16::try_from(y).ok());

    let authors = work
        .author
        .unwrap_or_default()
        .into_iter()
        .filter_map(|a| {
            if let Some(name) = a.name.filter(|s| !s.trim().is_empty()) {
                return Some(name);
            }
            let joined = [a.given.unwrap_or_default(), a.family.unwrap_or_default()]
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            (!joined.is_empty()).then_some(joined)
        })
        .collect();

    // Only expose a Crossref PDF link if backed by a Creative Commons / public domain license.
    let open_licenses: Vec<&CrossrefLicense> = work
        .license
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|lic| {
            let lower = lic.url.as_deref().unwrap_or("").to_ascii_lowercase();
            lower.starts_with("https://creativecommons.org/licenses/")
                || lower.starts_with("http://creativecommons.org/licenses/")
                || lower.starts_with("https://creativecommons.org/publicdomain/")
                || lower.starts_with("http://creativecommons.org/publicdomain/")
        })
        .collect();

    let open_pdf = if open_licenses.is_empty() {
        None
    } else {
        work.link.as_deref().unwrap_or(&[]).iter().find_map(|link| {
            if link.content_type.as_deref() != Some("application/pdf") {
                return None;
            }
            let matches_version = open_licenses.iter().any(|lic| {
                matches!(
                    lic.content_version.as_deref(),
                    None | Some("unspecified")
                ) || lic.content_version == link.content_version
            });
            if !matches_version {
                return None;
            }
            link.url.as_deref().and_then(sanitize_https_url)
        })
    };

    let venue = work
        .container_title
        .and_then(|mut v| (!v.is_empty()).then(|| v.remove(0)));
    let landing_url = work
        .url
        .as_deref()
        .and_then(sanitize_external_url)
        .or_else(|| doi.as_ref().map(|d| format!("https://doi.org/{d}")));

    Some(RawScholarHit {
        title,
        authors,
        year,
        venue,
        cited_by_count: work.is_referenced_by_count,
        doi,
        arxiv_id: None,
        open_access_pdf_url: open_pdf,
        landing_url,
        abstract_snippet: work.abstract_text,
        source: ScholarSource::Crossref,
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
        .map_err(|e| (false, format!("crossref url error: {e}")))?;
    url.query_pairs_mut()
        .append_pair("query.bibliographic", query)
        .append_pair("rows", &limit.clamp(1, 12).to_string())
        .append_pair("mailto", contact_email);

    let resp = client
        .get(url)
        .timeout(timeout)
        .send()
        .map_err(|e| (false, format!("crossref request failed: {e}")))?;

    if resp.status().as_u16() == 429 {
        return Err((true, "crossref rate limited".to_string()));
    }
    if !resp.status().is_success() {
        return Err((false, format!("crossref HTTP {}", resp.status().as_u16())));
    }
    let body: CrossrefSearchResponse = resp
        .json()
        .map_err(|e| (false, format!("crossref decode failed: {e}")))?;

    Ok(body
        .message
        .and_then(|m| m.items)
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
    let mut url = Url::parse(&format!("{base}/works/{doi}"))
        .map_err(|e| (false, format!("crossref doi url error: {e}")))?;
    url.query_pairs_mut().append_pair("mailto", contact_email);

    let resp = client
        .get(url)
        .timeout(timeout)
        .send()
        .map_err(|e| (false, format!("crossref doi request failed: {e}")))?;

    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if resp.status().as_u16() == 429 {
        return Err((true, "crossref rate limited".to_string()));
    }
    if !resp.status().is_success() {
        return Err((false, format!("crossref HTTP {}", resp.status().as_u16())));
    }
    let body: CrossrefSingleResponse = resp
        .json()
        .map_err(|e| (false, format!("crossref doi decode failed: {e}")))?;
    Ok(body.message.and_then(map_work))
}
