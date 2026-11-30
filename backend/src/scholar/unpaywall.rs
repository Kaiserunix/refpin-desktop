use super::ranker::{sanitize_external_url, sanitize_https_url};
use reqwest::blocking::Client;
use serde::Deserialize;
use std::time::Duration;
use url::Url;

const DEFAULT_BASE_URL: &str = "https://api.unpaywall.org/v2";

#[derive(Debug, Clone)]
pub struct UnpaywallResult {
    pub is_oa: bool,
    pub open_access_pdf_url: Option<String>,
    pub landing_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UnpaywallResponse {
    is_oa: Option<bool>,
    best_oa_location: Option<UnpaywallLocation>,
    oa_locations: Option<Vec<UnpaywallLocation>>,
    doi_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UnpaywallLocation {
    url_for_pdf: Option<String>,
    url_for_landing_page: Option<String>,
}

pub fn lookup_doi(
    client: &Client,
    base_url: Option<&str>,
    doi: &str,
    contact_email: &str,
    timeout: Duration,
) -> Result<Option<UnpaywallResult>, (bool, String)> {
    let base = base_url.unwrap_or(DEFAULT_BASE_URL).trim_end_matches('/');
    let mut url = Url::parse(&format!("{base}/{doi}"))
        .map_err(|e| (false, format!("unpaywall url error: {e}")))?;
    url.query_pairs_mut().append_pair("email", contact_email);

    let resp = client
        .get(url)
        .timeout(timeout)
        .send()
        .map_err(|e| (false, format!("unpaywall request failed: {e}")))?;

    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if resp.status().as_u16() == 429 {
        return Err((true, "unpaywall rate limited".to_string()));
    }
    if !resp.status().is_success() {
        return Err((false, format!("unpaywall HTTP {}", resp.status().as_u16())));
    }

    let body: UnpaywallResponse = resp
        .json()
        .map_err(|e| (false, format!("unpaywall decode failed: {e}")))?;

    let mut pdf_url = body
        .best_oa_location
        .as_ref()
        .and_then(|loc| loc.url_for_pdf.as_deref())
        .and_then(sanitize_https_url);

    if pdf_url.is_none() {
        if let Some(locs) = &body.oa_locations {
            for loc in locs {
                if let Some(url) = loc.url_for_pdf.as_deref().and_then(sanitize_https_url) {
                    pdf_url = Some(url);
                    break;
                }
            }
        }
    }

    let landing_url = body
        .best_oa_location
        .as_ref()
        .and_then(|loc| loc.url_for_landing_page.as_deref())
        .and_then(sanitize_external_url)
        .or_else(|| body.doi_url.as_deref().and_then(sanitize_external_url));

    Ok(Some(UnpaywallResult {
        is_oa: body.is_oa.unwrap_or(false) || pdf_url.is_some(),
        open_access_pdf_url: pdf_url,
        landing_url,
    }))
}
