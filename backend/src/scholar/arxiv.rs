use super::ranker::{normalize_arxiv_id, normalize_doi, sanitize_https_url, RawScholarHit};
use crate::schema::ScholarSource;
use reqwest::blocking::Client;
use std::io::Read;
use std::time::Duration;
use url::Url;

const DEFAULT_BASE_URL: &str = "https://export.arxiv.org/api/query";
const MAX_ATOM_BYTES: usize = 2 * 1024 * 1024;

fn decode_xml_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let decoded = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn extract_tag_text(xml: &str, tag: &str) -> Option<String> {
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    let start = xml.find(&open_prefix)?;
    let after_open = &xml[start + open_prefix.len()..];
    // Ensure tag boundary (space, '>', or '/')
    let first = after_open.chars().next()?;
    if !matches!(first, '>' | ' ' | '\t' | '\n' | '\r') {
        return None;
    }
    let gt = after_open.find('>')?;
    let body_start = &after_open[gt + 1..];
    let end = body_start.find(&close_tag)?;
    let raw = &body_start[..end];
    let decoded = decode_xml_entities(raw);
    let collapsed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    (!collapsed.is_empty()).then_some(collapsed)
}

fn extract_all_authors(entry: &str) -> Vec<String> {
    let mut authors = Vec::new();
    let mut rest = entry;
    while let Some(start) = rest.find("<author>") {
        let after = &rest[start + "<author>".len()..];
        let Some(end) = after.find("</author>") else {
            break;
        };
        if let Some(name) = extract_tag_text(&after[..end], "name") {
            authors.push(name);
        }
        rest = &after[end + "</author>".len()..];
        if authors.len() >= 12 {
            break;
        }
    }
    authors
}

fn extract_pdf_link(entry: &str) -> Option<String> {
    let mut rest = entry;
    while let Some(start) = rest.find("<link") {
        let after = &rest[start + "<link".len()..];
        let Some(end) = after.find('>') else {
            break;
        };
        let attrs = &after[..end];
        let is_pdf = attrs.contains("title=\"pdf\"")
            || attrs.contains("title='pdf'")
            || attrs.contains("type=\"application/pdf\"");
        if is_pdf {
            if let Some(href) = extract_attr(attrs, "href") {
                if let Some(url) = sanitize_https_url(&decode_xml_entities(href)) {
                    return Some(url);
                }
            }
        }
        rest = &after[end + 1..];
    }
    None
}

fn extract_attr<'a>(attrs: &'a str, name: &str) -> Option<&'a str> {
    for quote in ['"', '\''] {
        let pattern = format!("{name}={quote}");
        if let Some(idx) = attrs.find(&pattern) {
            let value_start = &attrs[idx + pattern.len()..];
            if let Some(end) = value_start.find(quote) {
                return Some(&value_start[..end]);
            }
        }
    }
    None
}

pub fn parse_atom_entries(xml: &str) -> Vec<RawScholarHit> {
    let mut hits = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<entry>") {
        let after = &rest[start + "<entry>".len()..];
        let Some(end) = after.find("</entry>") else {
            break;
        };
        let entry = &after[..end];
        rest = &after[end + "</entry>".len()..];

        let Some(title) = extract_tag_text(entry, "title") else {
            continue;
        };
        let id_url = extract_tag_text(entry, "id");
        let arxiv_id = id_url.as_deref().and_then(normalize_arxiv_id);
        let doi = extract_tag_text(entry, "arxiv:doi")
            .as_deref()
            .and_then(normalize_doi)
            .or_else(|| arxiv_id.as_ref().map(|id| format!("10.48550/arxiv.{id}")));
        let year = extract_tag_text(entry, "published")
            .and_then(|s| s.get(0..4).and_then(|y| y.parse::<u16>().ok()));
        let pdf_url = extract_pdf_link(entry).or_else(|| {
            arxiv_id
                .as_ref()
                .map(|id| format!("https://arxiv.org/pdf/{id}.pdf"))
        });
        let landing_url = arxiv_id
            .as_ref()
            .map(|id| format!("https://arxiv.org/abs/{id}"))
            .or(id_url);
        let venue = extract_tag_text(entry, "arxiv:journal_ref")
            .unwrap_or_else(|| "arXiv".to_string());

        hits.push(RawScholarHit {
            title,
            authors: extract_all_authors(entry),
            year,
            venue: Some(venue),
            cited_by_count: None,
            doi,
            arxiv_id,
            open_access_pdf_url: pdf_url,
            landing_url,
            abstract_snippet: extract_tag_text(entry, "summary"),
            source: ScholarSource::Arxiv,
        });
    }
    hits
}

fn build_arxiv_search_query(query: &str) -> String {
    let terms: Vec<&str> = query
        .split_whitespace()
        .map(|t| t.trim_matches(|c: char| !c.is_alphanumeric() && c != '-' && c != '_'))
        .filter(|t| !t.is_empty())
        .take(8)
        .collect();
    if terms.is_empty() {
        return format!("all:{query}");
    }
    terms
        .into_iter()
        .map(|t| format!("all:{t}"))
        .collect::<Vec<_>>()
        .join(" AND ")
}

pub fn search_keywords(
    client: &Client,
    base_url: Option<&str>,
    query: &str,
    limit: usize,
    timeout: Duration,
) -> Result<Vec<RawScholarHit>, (bool, String)> {
    let base = base_url.unwrap_or(DEFAULT_BASE_URL);
    let mut url =
        Url::parse(base).map_err(|e| (false, format!("arxiv url error: {e}")))?;

    if let Some(arxiv_id) = normalize_arxiv_id(query) {
        url.query_pairs_mut().append_pair("id_list", &arxiv_id);
    } else {
        url.query_pairs_mut()
            .append_pair("search_query", &build_arxiv_search_query(query))
            .append_pair("start", "0")
            .append_pair("max_results", &limit.clamp(1, 15).to_string())
            .append_pair("sortBy", "relevance")
            .append_pair("sortOrder", "descending");
    }

    fetch(client,url,timeout)
}

pub(super) fn lookup_ids(client:&Client,base:Option<&str>,ids:&[&str],timeout:Duration)->Result<Vec<RawScholarHit>,(bool,String)>{
    let mut url=Url::parse(base.unwrap_or(DEFAULT_BASE_URL)).map_err(|e|(false,e.to_string()))?;
    url.query_pairs_mut().append_pair("id_list",&ids.join(",")).append_pair("max_results",&ids.len().to_string());
    fetch(client,url,timeout)
}

fn fetch(client:&Client,url:Url,timeout:Duration)->Result<Vec<RawScholarHit>,(bool,String)>{
    let resp = client
        .get(url)
        .timeout(timeout)
        .send()
        .map_err(|e| (false, format!("arxiv request failed: {e}")))?;

    if resp.status().as_u16() == 429 {
        return Err((true, "arxiv rate limited".to_string()));
    }
    if !resp.status().is_success() {
        return Err((false, format!("arxiv HTTP {}", resp.status().as_u16())));
    }

    let mut bytes = Vec::new();
    resp.take((MAX_ATOM_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| (false, format!("arxiv read failed: {e}")))?;
    if bytes.len() > MAX_ATOM_BYTES {
        return Err((false, "arxiv response exceeded size limit".to_string()));
    }
    let xml = String::from_utf8_lossy(&bytes);
    Ok(parse_atom_entries(&xml))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_arxiv_atom_feed_with_entities_and_pdf_link() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <published>2017-06-12T17:57:34Z</published>
    <title>Attention Is All You Need &amp; Beyond</title>
    <summary>We propose a new simple network architecture, the Transformer.</summary>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
    <link title="pdf" href="http://arxiv.org/pdf/1706.03762v7" rel="related" type="application/pdf"/>
  </entry>
</feed>"#;
        let hits = parse_atom_entries(xml);
        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        assert_eq!(hit.title, "Attention Is All You Need & Beyond");
        assert_eq!(hit.authors, vec!["Ashish Vaswani", "Noam Shazeer"]);
        assert_eq!(hit.year, Some(2017));
        assert_eq!(hit.arxiv_id.as_deref(), Some("1706.03762"));
        assert_eq!(
            hit.open_access_pdf_url.as_deref(),
            Some("https://arxiv.org/pdf/1706.03762v7")
        );
    }
}
