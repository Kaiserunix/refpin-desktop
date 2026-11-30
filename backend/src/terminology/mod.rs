pub mod packs;

use crate::{BackendError, BackendResult};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub(crate) const SEED: &str = include_str!("seed.tsv");
pub(crate) const DOMAINS: &[&str] = &[
    "nlp",
    "cv",
    "physics",
    "ee_power",
    "econ_finance",
    "bio_pharma",
    "math",
    "general",
];

pub(crate) fn validate_domain(domain: &str) -> BackendResult<()> {
    if DOMAINS.contains(&domain) {
        Ok(())
    } else {
        Err(BackendError::InvalidInput(
            "unknown terminology domain".into(),
        ))
    }
}

pub(crate) fn normalize(term: &str) -> String {
    term.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub(crate) fn validate_text(value: &str, max: usize) -> BackendResult<()> {
    if value.trim().is_empty() || value.len() > max || value.chars().any(char::is_control) {
        return Err(BackendError::InvalidInput(
            "invalid terminology text".into(),
        ));
    }
    Ok(())
}

pub(crate) fn language(value: &str) -> BackendResult<String> {
    if value.is_empty()
        || value.len() > 35
        || !value
            .split('-')
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        return Err(BackendError::InvalidInput(
            "invalid terminology language".into(),
        ));
    }
    let lower = value.to_ascii_lowercase();
    Ok(match lower.as_str() {
        "zh" | "zh-hans" | "zh-cn" => "zh-CN".into(),
        "en-us" | "en-gb" => "en".into(),
        _ => lower,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct Candidate {
    pub domain: String,
    pub confidence: f32,
}

fn word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}
fn spans<'a>(text: &'a str, term: &'a str) -> impl Iterator<Item = (usize, usize)> + 'a {
    text.match_indices(term).filter_map(move |(start, found)| {
        let end = start + found.len();
        let left = text[..start].chars().next_back();
        let right = text[end..].chars().next();
        let bounded = !(found.starts_with(word) && left.is_some_and(word)
            || found.ends_with(word) && right.is_some_and(word));
        bounded.then_some((start, end))
    })
}

fn fingerprints(domain: &str) -> &'static [&'static str] {
    match domain {
        "nlp" => &[
            "natural language",
            "language model",
            "language models",
            "llm",
            "llms",
            "tokenization",
            "tokenizer",
            "machine translation",
            "self attention",
            "transformer encoder",
            "attention mechanism",
            "word embedding",
            "transformer architecture",
        ],
        "cv" => &[
            "computer vision",
            "image segmentation",
            "object detection",
            "semantic segmentation",
            "image recognition",
            "optical flow",
            "image classification",
            "pixel",
            "pixels",
        ],
        "physics" => &[
            "quantum",
            "photon",
            "photons",
            "particle physics",
            "condensed matter",
            "superconductivity",
            "phase transition",
            "magnetic field",
            "electron spin",
        ],
        "ee_power" => &[
            "power grid",
            "electric grid",
            "power system",
            "power systems",
            "microgrid",
            "substation",
            "transformer winding",
            "windings",
            "reactive power",
            "bus voltage",
            "inverter",
            "power transformer",
        ],
        "econ_finance" => &[
            "asset pricing",
            "stock market",
            "interest rate",
            "bond yield",
            "monetary policy",
            "portfolio",
            "econometric",
            "inflation",
            "capital market",
        ],
        "bio_pharma" => &[
            "pharmacokinetics",
            "clinical trial",
            "receptor",
            "drug discovery",
            "protein",
            "genome",
            "pharmacology",
            "bioavailability",
        ],
        "math" => &[
            "manifold",
            "finite field",
            "differential geometry",
            "topology",
            "algebraic",
            "theorem",
            "eigenvalue",
            "proof",
        ],
        _ => &[],
    }
}

fn evidence(text: &str, domain: &str) -> usize {
    fingerprints(domain)
        .iter()
        .filter(|term| spans(text, term).next().is_some())
        .count()
}

fn prior(category: &str) -> Option<&'static str> {
    match category {
        "cs.cl" => Some("nlp"),
        "cs.cv" => Some("cv"),
        "eess.sy" => Some("ee_power"),
        x if x.starts_with("econ.") || x.starts_with("q-fin.") => Some("econ_finance"),
        x if x.starts_with("q-bio.") => Some("bio_pharma"),
        x if x.starts_with("math.") => Some("math"),
        x if x.starts_with("physics.")
            || x.starts_with("cond-mat")
            || x.starts_with("hep-")
            || x.starts_with("astro-ph")
            || x.starts_with("nucl-")
            || x == "quant-ph"
            || x == "gr-qc" =>
        {
            Some("physics")
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests;

pub fn classify_paper_domains(
    category: &str,
    title: &str,
    abstract_text: &str,
    headings: &[String],
) -> Vec<Candidate> {
    let text = |s: &str| normalize(s).replace(['-', '–'], " ");
    let title = text(title);
    let abstract_text = text(abstract_text);
    let headings = text(&headings.join(" "));
    let categories: Vec<_> = category
        .to_ascii_lowercase()
        .split([',', ' ', ';'])
        .filter_map(prior)
        .collect();
    let mut scores: Vec<_> = DOMAINS
        .iter()
        .filter_map(|&domain| {
            let score = 4 * evidence(&title, domain)
                + 2 * evidence(&headings, domain)
                + evidence(&abstract_text, domain)
                + 4 * usize::from(categories.contains(&domain));
            (score > 0).then_some((domain, score))
        })
        .collect();
    scores.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    let Some(&(_, best)) = scores.first() else {
        return vec![Candidate {
            domain: "general".into(),
            confidence: 0.5,
        }];
    };
    scores
        .into_iter()
        .take(2)
        .filter(|(_, score)| *score == best || *score >= 2 && score * 5 >= best)
        .map(|(domain, score)| Candidate {
            domain: domain.into(),
            confidence: score as f32 / (score as f32 + 2.0),
        })
        .collect()
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DomainTerm {
    pub domain: String,
    pub src_lang: String,
    pub dst_lang: String,
    pub norm: String,
    pub term: String,
    pub translation: String,
    pub layer: String,
    pub locked: bool,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Alternative {
    pub domain: String,
    pub translation: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct ResolvedTerm {
    pub term: String,
    pub translation: String,
    pub domain: Option<String>,
    pub layer: String,
    pub locked: bool,
    pub alternatives: Vec<Alternative>,
}

pub(crate) fn resolve(rows: Vec<ResolvedTerm>) -> Vec<ResolvedTerm> {
    let mut resolved: BTreeMap<String, ResolvedTerm> = BTreeMap::new();
    // Inputs are sorted by layer precedence, then candidate-domain order.
    for row in rows {
        let key = normalize(&row.term);
        if let Some(existing) = resolved.get_mut(&key) {
            if !existing.locked
                && existing.layer == row.layer
                && existing.translation != row.translation
            {
                if let Some(domain) = row.domain {
                    existing.alternatives.push(Alternative {
                        domain,
                        translation: row.translation,
                    });
                }
            }
        } else {
            resolved.insert(key, row);
        }
    }
    resolved.into_values().collect()
}

pub fn match_block_terms(terms: &[ResolvedTerm], block: &str, context: &str) -> Vec<ResolvedTerm> {
    let block = normalize(block);
    let context = normalize(context);
    let text = format!("{block}\n{context}");
    let mut hits: Vec<_> = terms
        .iter()
        .filter_map(|term| {
            let norm = normalize(&term.term);
            if norm.is_empty() {
                return None;
            }
            let ranges: Vec<_> = spans(&text, &norm).collect();
            (!ranges.is_empty()).then_some((term, norm.len(), ranges))
        })
        .collect();
    hits.sort_by_key(|(t, n, ranges)| (!t.locked, std::cmp::Reverse(*n), ranges[0].0));
    let mut used = Vec::new();
    let mut matched = Vec::new();
    let mut bytes = 0;
    for (term, _, ranges) in hits {
        if !ranges
            .iter()
            .any(|&(a, b)| used.iter().all(|&(x, y)| b <= x || y <= a))
        {
            continue;
        }
        let mut chosen = term.clone();
        let score = |domain: &str| 3 * evidence(&block, domain) + evidence(&context, domain);
        let mut best = term.domain.as_deref().map(score).unwrap_or_default();
        for alternate in &term.alternatives {
            let s = score(&alternate.domain);
            if s > best {
                best = s;
                chosen.domain = Some(alternate.domain.clone());
                chosen.translation = alternate.translation.clone();
            }
        }
        chosen.alternatives.clear();
        let cost = chosen.term.len() + chosen.translation.len() + 8;
        if bytes + cost > 2048 {
            continue;
        }
        bytes += cost;
        used.extend(ranges);
        matched.push(chosen);
        if matched.len() >= 24 {
            break;
        }
    }
    matched
}
