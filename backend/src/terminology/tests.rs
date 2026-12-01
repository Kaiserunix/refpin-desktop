use super::*;
use crate::schema::PaperTermRecordDto;
use crate::storage::{PaperTermsStore, SqliteStorage};

#[test]
fn ambiguous_titles_use_taxonomy_and_multiple_independent_signals() {
    let classify = |cat, title, ab| {
        classify_paper_domains(cat, title, ab, &[])
            .into_iter()
            .map(|c| c.domain)
            .collect::<Vec<_>>()
    };
    assert_eq!(classify("cs.CL", "Transformer", ""), ["nlp"]);
    assert_eq!(
        classify("", "Analysis of transformer winding in a microgrid", ""),
        ["ee_power"]
    );
    assert_eq!(
        classify(
            "",
            "Power-grid LLM for substation planning",
            "Bus voltage prediction with tokenization."
        ),
        ["ee_power", "nlp"]
    );
    assert_eq!(classify("", "Unspecified topic", ""), ["general"]);
    assert_eq!(classify("q-fin.PR", "Bond yield", ""), ["econ_finance"]);
}

#[test]
fn seeds_are_compact_and_resolution_preserves_layer_precedence() {
    assert!(SEED.len() < 32 * 1024);
    assert!((560..=640).contains(&SEED.lines().count()));
    let db = SqliteStorage::open_in_memory().unwrap();
    assert_eq!(db.list_packs().unwrap().len(), DOMAINS.len());
    let gloss = || {
        db.resolve_glossary("p", &["ee_power".into(), "nlp".into()], "en", "zh-CN")
            .unwrap()
    };
    let get = || {
        gloss()
            .into_iter()
            .find(|t| t.term.eq_ignore_ascii_case("transformer"))
            .unwrap()
    };
    db.put_paper_terms("p", &[("Transformer".into(), "machine".into())])
        .unwrap();
    assert_eq!(get().translation, "变压器");
    assert_eq!(
        get().alternatives,
        [Alternative {
            domain: "nlp".into(),
            translation: "Transformer".into()
        }]
    );
    db.upsert_domain_term("nlp", "en", "zh-CN", "Transformer", "自定译名", false)
        .unwrap();
    assert_eq!(get().translation, "自定译名");
    assert!(get().alternatives.is_empty());
    db.upsert_paper_term(&PaperTermRecordDto {
        paper_hash: "p".into(),
        term: "Transformer".into(),
        translation: "论文译名".into(),
        locked: true,
        updated_at: 123,
        origin: Some("user".into()),
    })
    .unwrap();
    db.put_paper_terms("p", &[("transformer".into(), "machine retry".into())])
        .unwrap();
    assert_eq!(get().translation, "论文译名");
    assert!(get().locked);
    db.delete_paper_term("p", "Transformer").unwrap();
    db.delete_domain_term("nlp", "en", "zh-CN", "Transformer")
        .unwrap();
    assert_eq!(get().translation, "变压器");
    assert!(db
        .list_domain_terms("nlp", "en", "zh-CN")
        .unwrap()
        .iter()
        .all(|r| r.layer == "standard"));
}

#[test]
fn block_matching_respects_boundaries_and_prefers_specific_phrases_and_locks() {
    let db = SqliteStorage::open_in_memory().unwrap();
    let terms = db
        .resolve_glossary("p", &["ee_power".into(), "nlp".into()], "en", "zh-CN")
        .unwrap();
    let hits = match_block_terms(
        &terms,
        "A transformer winding failed near the substation.",
        "",
    );
    assert!(hits.iter().any(|t| t.term == "transformer winding"));
    assert!(!hits
        .iter()
        .any(|t| t.term.eq_ignore_ascii_case("transformer")));
    let hits = match_block_terms(
        &terms,
        "A Transformer learned useful representations.",
        "The language model uses tokenization.",
    );
    assert_eq!(
        hits.iter()
            .find(|t| t.term.eq_ignore_ascii_case("transformer"))
            .unwrap()
            .translation,
        "Transformer"
    );
    assert!(match_block_terms(&terms, "Business tokenized embeddings.", "").is_empty());
    db.upsert_domain_term("nlp", "en", "zh", "Transformer", "锁定", true)
        .unwrap();
    let terms = db
        .resolve_glossary("p", &["ee_power".into(), "nlp".into()], "en", "zh")
        .unwrap();
    let hits = match_block_terms(&terms, "transformer winding", "reactive power");
    assert!(hits[0].locked);
    assert_eq!(hits[0].translation, "锁定");
}
