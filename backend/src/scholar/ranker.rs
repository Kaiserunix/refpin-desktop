use crate::schema::{ScholarPaperHitDto, ScholarSortMode, ScholarSource};
use std::collections::{HashMap, HashSet};
use url::Url;

#[derive(Debug, Clone)]
pub struct RawScholarHit {
    pub title: String,
    pub authors: Vec<String>,
    pub year: Option<u16>,
    pub venue: Option<String>,
    pub cited_by_count: Option<u64>,
    pub doi: Option<String>,
    pub arxiv_id: Option<String>,
    pub open_access_pdf_url: Option<String>,
    pub landing_url: Option<String>,
    pub abstract_snippet: Option<String>,
    pub source: ScholarSource,
}

pub fn normalize_doi(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lowered = trimmed.to_ascii_lowercase();
    let without_prefix = lowered
        .strip_prefix("https://doi.org/")
        .or_else(|| lowered.strip_prefix("http://doi.org/"))
        .or_else(|| lowered.strip_prefix("https://dx.doi.org/"))
        .or_else(|| lowered.strip_prefix("http://dx.doi.org/"))
        .or_else(|| lowered.strip_prefix("doi:"))
        .unwrap_or(&lowered)
        .trim();

    let start = without_prefix.find("10.")?;
    let candidate = &without_prefix[start..];
    let mut end = 0usize;
    for (idx, ch) in candidate.char_indices() {
        if ch.is_whitespace() || matches!(ch, '"' | '\'' | '<' | '>' | '[' | ']' | '{' | '}') {
            break;
        }
        end = idx + ch.len_utf8();
    }
    let mut doi = candidate[..end]
        .trim_end_matches(['.', ',', ';', ':'])
        .to_string();
    while doi.ends_with(')') && doi.matches(')').count() > doi.matches('(').count() {
        doi.pop();
    }

    let (prefix, suffix) = doi.split_once('/')?;
    let registrant = prefix.strip_prefix("10.")?;
    if !(4..=9).contains(&registrant.len())
        || !registrant.bytes().all(|b| b.is_ascii_digit())
        || suffix.is_empty()
    {
        return None;
    }
    Some(doi)
}

pub fn normalize_arxiv_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let tail = if let Some(rest) = lower.strip_prefix("arxiv:") {
        rest
    } else if let Some(idx) = lower.find("arxiv.org/") {
        let after = &lower[idx + "arxiv.org/".len()..];
        after
            .strip_prefix("abs/")
            .or_else(|| after.strip_prefix("pdf/"))
            .or_else(|| after.strip_prefix("html/"))
            .unwrap_or(after)
    } else if let Some(rest) = lower.strip_prefix("10.48550/arxiv.") {
        rest
    } else {
        lower.as_str()
    };

    let clean = tail
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .trim_end_matches(".pdf")
        .trim();
    if clean.is_empty() {
        return None;
    }

    // Strip optional version suffix like `v2`
    let base = match clean.rsplit_once('v') {
        Some((head, ver))
            if !head.is_empty() && !ver.is_empty() && ver.bytes().all(|b| b.is_ascii_digit()) =>
        {
            head
        }
        _ => clean,
    };

    // Modern format: YYMM.NNNN or YYMM.NNNNN
    if let Some((yymm, num)) = base.split_once('.') {
        if yymm.len() == 4
            && yymm.bytes().all(|b| b.is_ascii_digit())
            && (4..=5).contains(&num.len())
            && num.bytes().all(|b| b.is_ascii_digit())
        {
            return Some(base.to_string());
        }
    }

    // Legacy format: archive/YYMMNNN (e.g., cs/0112017 or hep-th/9901001)
    if let Some((cat, num)) = base.split_once('/') {
        if !cat.is_empty()
            && cat
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b == b'-' || b == b'.')
            && num.len() == 7
            && num.bytes().all(|b| b.is_ascii_digit())
        {
            return Some(base.to_string());
        }
    }

    None
}

pub fn sanitize_https_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return None;
    }
    let normalized = if let Some(rest) = trimmed.strip_prefix("http://arxiv.org/") {
        format!("https://arxiv.org/{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://export.arxiv.org/") {
        format!("https://arxiv.org/{rest}")
    } else {
        trimmed.to_string()
    };
    let parsed = Url::parse(&normalized).ok()?;
    if parsed.scheme() != "https" || parsed.host().is_none() {
        return None;
    }
    Some(parsed.to_string())
}

pub fn sanitize_external_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return None;
    }
    let parsed = Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host().is_none() {
        return None;
    }
    Some(parsed.to_string())
}

pub fn normalize_title_tokens(title: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in title.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                current.push(lc);
            }
        } else if !current.is_empty() {
            tokens.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

pub fn title_similarity(a: &str, b: &str) -> f64 {
    let ta = normalize_title_tokens(a);
    let tb = normalize_title_tokens(b);
    if ta.is_empty() || tb.is_empty() {
        return 0.0;
    }
    if ta == tb {
        return 1.0;
    }
    let set_a: HashSet<&str> = ta.iter().map(String::as_str).collect();
    let set_b: HashSet<&str> = tb.iter().map(String::as_str).collect();
    let shared = set_a.iter().filter(|w| set_b.contains(*w)).count();
    (2.0 * shared as f64) / ((set_a.len() + set_b.len()) as f64)
}

pub fn clean_abstract_snippet(raw: &str) -> Option<String> {
    // Strip basic XML/HTML tags (Crossref JATS abstracts)
    let mut plain = String::with_capacity(raw.len().min(600));
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => {
                in_tag = true;
                plain.push(' ');
            }
            '>' => {
                in_tag = false;
            }
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    let collapsed = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    let max_chars = 360;
    if collapsed.chars().count() <= max_chars {
        return Some(collapsed);
    }
    let truncated: String = collapsed.chars().take(max_chars).collect();
    let cut = truncated
        .rfind(char::is_whitespace)
        .filter(|pos| *pos > 160)
        .unwrap_or(truncated.len());
    Some(format!("{}…", truncated[..cut].trim_end()))
}

fn pdf_source_priority(url: &str, source: ScholarSource) -> u8 {
    let lower = url.to_ascii_lowercase();
    if lower.contains("arxiv.org/pdf/") {
        return 60;
    }
    if lower.contains("ncbi.nlm.nih.gov/pmc/") || lower.contains("europepmc.org/") {
        return 52;
    }
    match source {
        ScholarSource::Arxiv => 58,
        ScholarSource::Unpaywall => 50,
        ScholarSource::Openalex => 42,
        ScholarSource::SemanticScholar => 38,
        ScholarSource::Crossref => 30,
    }
}

struct MergedPaper {
    title: String,
    authors: Vec<String>,
    year: Option<u16>,
    venue: Option<String>,
    cited_by_count: Option<u64>,
    doi: Option<String>,
    arxiv_id: Option<String>,
    open_access_pdf_url: Option<(String, u8)>,
    landing_url: Option<String>,
    abstract_snippet: Option<String>,
    sources: Vec<ScholarSource>,
}

impl MergedPaper {
    fn from_raw(mut raw: RawScholarHit) -> Self {
        let doi = raw.doi.as_deref().and_then(normalize_doi);
        let arxiv_id = raw
            .arxiv_id
            .as_deref()
            .and_then(normalize_arxiv_id)
            .or_else(|| doi.as_deref().and_then(normalize_arxiv_id));
        let pdf = raw
            .open_access_pdf_url
            .as_deref()
            .and_then(sanitize_https_url)
            .or_else(|| {
                arxiv_id
                    .as_ref()
                    .map(|id| format!("https://arxiv.org/pdf/{id}.pdf"))
            })
            .map(|url| {
                let prio = pdf_source_priority(&url, raw.source);
                (url, prio)
            });
        let landing = raw
            .landing_url
            .as_deref()
            .and_then(sanitize_external_url)
            .or_else(|| doi.as_ref().map(|d| format!("https://doi.org/{d}")))
            .or_else(|| {
                arxiv_id
                    .as_ref()
                    .map(|id| format!("https://arxiv.org/abs/{id}"))
            });

        raw.title = raw.title.split_whitespace().collect::<Vec<_>>().join(" ");
        let authors = raw
            .authors
            .into_iter()
            .map(|a| a.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|a| !a.is_empty())
            .take(12)
            .collect();
        let venue = raw
            .venue
            .map(|v| v.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|v| !v.is_empty());

        Self {
            title: raw.title,
            authors,
            year: raw.year.filter(|y| (1800..=2100).contains(y)),
            venue,
            cited_by_count: raw.cited_by_count,
            doi,
            arxiv_id,
            open_access_pdf_url: pdf,
            landing_url: landing,
            abstract_snippet: raw
                .abstract_snippet
                .as_deref()
                .and_then(clean_abstract_snippet),
            sources: vec![raw.source],
        }
    }

    fn merge(&mut self, incoming: RawScholarHit) {
        let other = Self::from_raw(incoming);
        if !self.sources.contains(&other.sources[0]) {
            self.sources.push(other.sources[0]);
        }
        // Prefer cleaner/longer non-all-caps title
        if self.title.is_empty()
            || (other.title.len() > self.title.len()
                && !other.title.chars().all(|c| !c.is_lowercase()))
        {
            self.title = other.title;
        }
        if other.authors.len() > self.authors.len() {
            self.authors = other.authors;
        }
        if self.year.is_none() {
            self.year = other.year;
        }
        if self.venue.is_none() {
            self.venue = other.venue;
        } else if let (Some(cur), Some(cand)) = (&self.venue, &other.venue) {
            // Prefer real journal/conference name over generic "arXiv"
            if cur.eq_ignore_ascii_case("arxiv") && !cand.eq_ignore_ascii_case("arxiv") {
                self.venue = Some(cand.clone());
            }
        }
        self.cited_by_count = match (self.cited_by_count, other.cited_by_count) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        if self.doi.is_none() {
            self.doi = other.doi;
        }
        if self.arxiv_id.is_none() {
            self.arxiv_id = other.arxiv_id;
        }
        if let Some((cand_url, cand_prio)) = other.open_access_pdf_url {
            match &self.open_access_pdf_url {
                None => self.open_access_pdf_url = Some((cand_url, cand_prio)),
                Some((_, cur_prio)) if cand_prio > *cur_prio => {
                    self.open_access_pdf_url = Some((cand_url, cand_prio));
                }
                _ => {}
            }
        }
        if self.landing_url.is_none() {
            self.landing_url = other.landing_url;
        }
        if self.abstract_snippet.is_none() {
            self.abstract_snippet = other.abstract_snippet;
        }
    }

    fn build_bibtex(&self) -> String {
        let first_surname = self
            .authors
            .first()
            .and_then(|a| a.split_whitespace().last())
            .unwrap_or("paper")
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        let surname = if first_surname.is_empty() {
            "paper".to_string()
        } else {
            first_surname
        };
        let year_str = self.year.map(|y| y.to_string()).unwrap_or_default();
        let first_word = normalize_title_tokens(&self.title)
            .into_iter()
            .find(|w| w.len() > 3 && !matches!(w.as_str(), "with" | "from" | "that" | "this"))
            .unwrap_or_else(|| "work".to_string());
        let key = format!("{surname}{year_str}{first_word}");

        let escape = |s: &str| {
            let mut out = String::with_capacity(s.len());
            for ch in s.chars() {
                match ch {
                    '\\' => out.push_str("\\textbackslash{}"),
                    '{' | '}' | '%' | '&' | '#' | '_' | '$' => {
                        out.push('\\');
                        out.push(ch);
                    }
                    _ => out.push(ch),
                }
            }
            out
        };

        let mut fields = Vec::new();
        fields.push(format!("  title = {{{}}}", escape(&self.title)));
        if !self.authors.is_empty() {
            fields.push(format!(
                "  author = {{{}}}",
                escape(&self.authors.join(" and "))
            ));
        }
        if let Some(year) = self.year {
            fields.push(format!("  year = {{{year}}}"));
        }
        if let Some(venue) = &self.venue {
            fields.push(format!("  journal = {{{}}}", escape(venue)));
        }
        if let Some(doi) = &self.doi {
            fields.push(format!("  doi = {{{}}}", escape(doi)));
        } else if let Some(arxiv) = &self.arxiv_id {
            fields.push(format!("  eprint = {{{}}}", escape(arxiv)));
            fields.push("  archivePrefix = {arXiv}".to_string());
        }
        let kind = if self.venue.is_some() {
            "article"
        } else {
            "misc"
        };
        format!("@{kind}{{{key},\n{}\n}}", fields.join(",\n"))
    }
}

fn compute_relevance(paper: &MergedPaper, query: &str, query_doi: Option<&str>) -> f64 {
    if let (Some(qd), Some(pd)) = (query_doi, paper.doi.as_deref()) {
        if qd.eq_ignore_ascii_case(pd) {
            return 100.0;
        }
    }
    let query_tokens = normalize_title_tokens(query);
    let title_tokens = normalize_title_tokens(&paper.title);
    let title_set: HashSet<&str> = title_tokens.iter().map(String::as_str).collect();

    let query_lower = query.trim().to_ascii_lowercase();
    let title_lower = paper.title.to_ascii_lowercase();

    let mut text_score = 0.0;
    if !query_lower.is_empty() && title_lower == query_lower {
        text_score += 55.0;
    } else if !query_lower.is_empty() && title_lower.contains(&query_lower) {
        text_score += 36.0;
    }

    if !query_tokens.is_empty() {
        let matched_in_title = query_tokens
            .iter()
            .filter(|t| title_set.contains(t.as_str()))
            .count();
        let coverage = matched_in_title as f64 / query_tokens.len() as f64;
        text_score += coverage * 30.0;
        text_score += title_similarity(query, &paper.title) * 18.0;

        // Small boost if author surname matches query tokens
        let author_text = paper.authors.join(" ").to_ascii_lowercase();
        let author_hits = query_tokens
            .iter()
            .filter(|t| t.len() >= 3 && author_text.contains(t.as_str()))
            .count();
        text_score += (author_hits as f64).min(2.0) * 4.5;
    }

    // Citation impact (log scale so seminal papers rise naturally without drowning exact title matches)
    let citation_boost = paper
        .cited_by_count
        .map(|c| (1.0 + c as f64).log10() * 4.2)
        .unwrap_or(0.0);

    // Multi-source corroboration & OA availability tie-breakers
    let source_boost = ((paper.sources.len().saturating_sub(1)) as f64) * 3.0;
    let oa_boost = if paper.open_access_pdf_url.is_some() {
        2.5
    } else {
        0.0
    };

    ((text_score + citation_boost + source_boost + oa_boost) * 100.0).round() / 100.0
}

pub fn merge_and_rank_hits(
    raw_hits: Vec<RawScholarHit>,
    query: &str,
    sort: ScholarSortMode,
    limit: usize,
) -> Vec<ScholarPaperHitDto> {
    let query_doi = normalize_doi(query);
    let mut merged: Vec<MergedPaper> = Vec::new();
    let mut doi_index: HashMap<String, usize> = HashMap::new();
    let mut arxiv_index: HashMap<String, usize> = HashMap::new();

    for raw in raw_hits {
        if raw.title.trim().is_empty() {
            continue;
        }
        let cand_doi = raw.doi.as_deref().and_then(normalize_doi);
        let cand_arxiv = raw
            .arxiv_id
            .as_deref()
            .and_then(normalize_arxiv_id)
            .or_else(|| cand_doi.as_deref().and_then(normalize_arxiv_id));

        let existing_idx = cand_doi
            .as_ref()
            .and_then(|d| doi_index.get(d).copied())
            .or_else(|| cand_arxiv.as_ref().and_then(|a| arxiv_index.get(a).copied()))
            .or_else(|| {
                merged.iter().position(|entry| {
                    let sim = title_similarity(&entry.title, &raw.title);
                    if sim < 0.88 {
                        return false;
                    }
                    match (entry.year, raw.year) {
                        (Some(a), Some(b)) => a.abs_diff(b) <= 1,
                        _ => true,
                    }
                })
            });

        if let Some(idx) = existing_idx {
            merged[idx].merge(raw);
            if let Some(d) = merged[idx].doi.clone() {
                doi_index.insert(d, idx);
            }
            if let Some(a) = merged[idx].arxiv_id.clone() {
                arxiv_index.insert(a, idx);
            }
        } else {
            let idx = merged.len();
            let entry = MergedPaper::from_raw(raw);
            if let Some(d) = entry.doi.clone() {
                doi_index.insert(d, idx);
            }
            if let Some(a) = entry.arxiv_id.clone() {
                arxiv_index.insert(a, idx);
            }
            merged.push(entry);
        }
    }

    let mut ranked: Vec<ScholarPaperHitDto> = merged
        .into_iter()
        .map(|paper| {
            let relevance = compute_relevance(&paper, query, query_doi.as_deref());
            let bibtex = paper.build_bibtex();
            let id = paper
                .doi
                .as_ref()
                .map(|d| format!("doi:{d}"))
                .or_else(|| paper.arxiv_id.as_ref().map(|a| format!("arxiv:{a}")))
                .unwrap_or_else(|| {
                    let slug = normalize_title_tokens(&paper.title)
                        .into_iter()
                        .take(6)
                        .collect::<Vec<_>>()
                        .join("-");
                    format!("title:{slug}:{}", paper.year.unwrap_or(0))
                });
            ScholarPaperHitDto {
                id,
                title: paper.title,
                authors: paper.authors,
                year: paper.year,
                venue: paper.venue,
                cited_by_count: paper.cited_by_count,
                doi: paper.doi,
                arxiv_id: paper.arxiv_id,
                open_access_pdf_url: paper.open_access_pdf_url.map(|(url, _)| url),
                landing_url: paper.landing_url,
                abstract_snippet: paper.abstract_snippet,
                bibtex,
                sources: paper.sources,
                relevance_score: relevance,
            }
        })
        .collect();

    ranked.sort_by(|a, b| match sort {
        ScholarSortMode::Citations => b
            .cited_by_count
            .unwrap_or(0)
            .cmp(&a.cited_by_count.unwrap_or(0))
            .then_with(|| b.relevance_score.total_cmp(&a.relevance_score)),
        ScholarSortMode::Newest => b
            .year
            .unwrap_or(0)
            .cmp(&a.year.unwrap_or(0))
            .then_with(|| b.relevance_score.total_cmp(&a.relevance_score)),
        ScholarSortMode::Relevance => b
            .relevance_score
            .total_cmp(&a.relevance_score)
            .then_with(|| {
                b.cited_by_count
                    .unwrap_or(0)
                    .cmp(&a.cited_by_count.unwrap_or(0))
            }),
    });

    ranked.truncate(limit);
    ranked
}
