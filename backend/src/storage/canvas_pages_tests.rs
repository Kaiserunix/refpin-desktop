use super::*;
use serde_json::json;
use std::time::{Duration, Instant};
use tempfile::tempdir;

#[test]
fn version_zero_upgrade_preserves_rows_and_promotes_legacy_canvas_once() {
    check_legacy_upgrade(0);
}

#[test]
fn v010_schema_three_preserves_paper_data_across_upgrade_and_reopen() {
    check_legacy_upgrade(3);
}

fn check_legacy_upgrade(version: i64) {
    let dir = tempdir().unwrap();
    let path = dir.path().join("v010.sqlite");
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(include_str!("legacy.sql")).unwrap();
    conn.execute_batch(r#"CREATE TABLE app_settings(key TEXT PRIMARY KEY,value TEXT);
        INSERT INTO app_settings VALUES('theme','dark');
        INSERT INTO papers(paper_hash,file_name) VALUES('p','legacy.pdf');
        INSERT INTO pins VALUES('p','n','{"id":"n","noteText":"annotation"}',0);
        INSERT INTO highlights VALUES('p','h','{"id":"h","text":"highlight"}');
        INSERT INTO translations VALUES('p','block','provider','model','en','translation',13);
        INSERT INTO explanations VALUES('cache','p','explanation',14);
        INSERT INTO paper_terms VALUES('p','term','term definition',1,17);
        INSERT INTO kv VALUES('canvas.state.p','{"edges":[{"id":"e","fromId":"n","toId":"a","label":"connection"}],"groups":[{"id":"g","title":"Frame"}],"viewport":{"scale":2}}');
        CREATE VIRTUAL TABLE library_fts USING fts5(paper_hash UNINDEXED,file_name UNINDEXED,source_kind UNINDEXED,page_number UNINDEXED,snippet);
        INSERT INTO library_fts VALUES('p','legacy.pdf','legacy','','archival');
        "#).unwrap();
    conn.pragma_update(None, "user_version", version).unwrap();
    drop(conn);
    for _ in 0..2 {
        let db = SqliteStorage::open(&path).unwrap();
        let paper = db.load_paper_state("p").unwrap();
        assert_eq!(paper.record.unwrap().file_name, "legacy.pdf");
        assert_eq!(paper.pins_json.len(), 1);
        assert_eq!(paper.highlights_json.len(), 1);
        assert_eq!(
            db.get_explanation("cache").unwrap().as_deref(),
            Some("explanation")
        );
        assert_eq!(
            db.get_translations("p", "provider", "model", "en").unwrap()["block"],
            "translation"
        );
        assert!(db.list_paper_terms("p").unwrap()[0].locked);
        for (query, kind) in [
            ("archival", "legacy"),
            ("annotation", "pin"),
            ("Frame", "canvas_group"),
            ("connection", "canvas_edge"),
        ] {
            let hits = db.search_library(query, 5).unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].source_kind, kind);
        }
        assert_eq!(
            db.load_canvas("p").unwrap().viewport,
            Some(json!({"scale":2}))
        );
        let conn = db.lock_connection().unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT value FROM app_settings WHERE key='theme'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "dark"
        );
        assert_eq!(
            conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            SCHEMA_VERSION
        );
    }
}

#[test]
fn canvas_edits_index_only_live_rows_and_ignore_stale_unchanged_entities() {
    let db = SqliteStorage::open_in_memory().unwrap();
    db.lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO papers(paper_hash,file_name) VALUES('p','paper.pdf')",
            [],
        )
        .unwrap();
    for scope in ["p", ""] {
        let state = CanvasState {
            edges: vec![
                json!({"id":"e","fromId":"a","toId":"b","fromPort":"r","toPort":"l","label":"Relationship"}),
            ],
            groups: vec![json!({"id":"g","title":"Architecture","width":14})],
            cards: if scope.is_empty() {
                vec![
                    json!({"id":"a","sourcePaperHash":"p","noteText":"Observation","title":"Sample","pageNumber":9}),
                ]
            } else {
                vec![]
            },
            viewport: Some(json!({"scale":1})),
        };
        db.save_canvas(scope, &state, None).unwrap();
        for query in ["Relationship", "Architecture"] {
            assert_eq!(db.search_library(query, 4).unwrap().len(), 1);
        }
        if scope.is_empty() {
            let hit = &db.search_library("Observation", 4).unwrap()[0];
            assert_eq!(hit.source_kind, "cross_canvas_card");
            assert_eq!(hit.page_number, Some(9));
        }
        let mut edited = state.clone();
        edited.edges[0]["label"] = json!("Dependency");
        db.save_canvas(scope, &edited, Some(&state)).unwrap();
        assert!(db.search_library("Relationship", 4).unwrap().is_empty());
        assert_eq!(db.search_library("Dependency", 4).unwrap().len(), 1);
        let mut removed = std::collections::HashMap::from([
            ("edges".into(), vec!["e".into()]),
            ("groups".into(), vec!["g".into()]),
        ]);
        if scope.is_empty() {
            removed.insert("cards".into(), vec!["a".into()]);
        }
        db.delete_canvas_entities(scope, &removed, None).unwrap();
        // Moving the stale viewport must not restore any deleted entity.
        db.save_canvas(scope, &state, Some(&state)).unwrap();
        let saved = db.load_canvas(scope).unwrap();
        assert!(saved.edges.is_empty() && saved.groups.is_empty() && saved.cards.is_empty());
        for query in ["Architecture", "Observation", "Dependency"] {
            assert!(db.search_library(query, 4).unwrap().is_empty());
        }
        let conn = db.lock_connection().unwrap();
        for table in if scope.is_empty() {
            vec!["cross_canvas_edges", "cross_canvas_cards", "canvas_groups"]
        } else {
            vec!["canvas_edges", "canvas_groups"]
        } {
            assert!(conn.query_row(&format!("SELECT created_at<updated_at AND deleted_at=updated_at FROM {table} WHERE paper_hash=?"),[scope],|r|r.get::<_,bool>(0)).unwrap());
        }
    }
}

#[test]
fn page_index_is_atomic_idempotent_ranked_and_searchable_within_latency_budget() {
    let directory = tempdir().unwrap();
    let db = SqliteStorage::open(directory.path().join("pages.db")).unwrap();
    db.lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO papers(paper_hash,file_name) VALUES('p','Attention.pdf')",
            [],
        )
        .unwrap();
    let mut pages: Vec<_> = (1..=4096)
        .map(|page_number| PageInput {
            page_number,
            text: format!("Experimental design and results {page_number}. ").repeat(12),
        })
        .collect();
    pages[16].text = "We use scaled dot-product attention. 通过自注意力机制整合上下文。".into();
    pages[18].text = "注意各个独立因素的作用力和机制".into();
    assert_eq!(db.index_paper_pages("p", &pages).unwrap(), 4096);
    assert_eq!(db.index_paper_pages("p", &pages[15..20]).unwrap(), 0);
    for (query, highlight) in [
        ("注意力机制", "<b>注意力机制</b>"),
        ("scaled dot-product attention", "<b>scaled</b>"),
    ] {
        let mut elapsed = Vec::new();
        for _ in 0..31 {
            let start = Instant::now();
            let hits = db.search_paper_pages(query, 10).unwrap();
            elapsed.push(start.elapsed());
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].paper_title, "Attention.pdf");
            assert_eq!(hits[0].page_number, 17);
            assert!(hits[0].snippet.contains(highlight), "{}", hits[0].snippet);
        }
        elapsed.sort();
        eprintln!("{query} p95 over 4096 pages: {:?}", elapsed[29]);
        assert!(elapsed[29] < Duration::from_millis(20));
        assert_eq!(
            db.search_library(query, 10).unwrap()[0].source_kind,
            "page_text"
        );
    }
    let replacement = PageInput {
        page_number: 17,
        text: "Replacement".into(),
    };
    assert!(db
        .index_paper_pages(
            "p",
            &[
                replacement,
                PageInput {
                    page_number: 0,
                    text: "invalid".into()
                }
            ]
        )
        .is_err());
    assert_eq!(db.search_paper_pages("注意力机制", 1).unwrap().len(), 1);
    pages[16].text = "Replacement".into();
    assert_eq!(db.index_paper_pages("p", &pages[16..17]).unwrap(), 1);
    assert!(db.search_paper_pages("注意力机制", 1).unwrap().is_empty());
    db.delete_paper("p").unwrap();
    assert!(db.search_library("Replacement", 1).unwrap().is_empty());
    assert_eq!(
        db.lock_connection()
            .unwrap()
            .query_row("SELECT count(*) FROM paper_pages_fts", [], |r| r
                .get::<_, usize>(0))
            .unwrap(),
        0
    );
}
