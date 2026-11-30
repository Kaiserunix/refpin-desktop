use super::{references::Reference, ScholarEndpoints, ScholarEngine};
use crate::{credentials::InMemoryCredentialVault, storage::SqliteStorage};
use rusqlite::Connection;

#[test]
fn arxiv_batches_title_matching_and_semantic_scholar_graph_fallback() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let engine = ScholarEngine::with_endpoints(
        Arc::new(InMemoryCredentialVault::new()),
        ScholarEndpoints {
            openalex: Some(base.clone()),
            arxiv: Some(format!("{base}/atom")),
            semantic_scholar: Some(base),
            ..Default::default()
        },
    )
    .unwrap();
    let db = SqliteStorage::open_in_memory().unwrap();
    let server = std::thread::spawn(move || {
        for step in 0..4 {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0; 4096];
            let n = stream.read(&mut buf).unwrap();
            let req = String::from_utf8_lossy(&buf[..n]);
            let (status, body) = match step {
                0 => {
                    assert!(req.contains("id_list=2001.12345%2C2002.12345"));
                    (
                        "200 OK",
                        r#"<feed><entry><title>First</title><id>http://arxiv.org/abs/2001.12345</id></entry><entry><title>Second</title><id>http://arxiv.org/abs/2002.12345</id></entry></feed>"#,
                    )
                }
                1 => {
                    assert!(req.contains("search="));
                    (
                        "200 OK",
                        r#"{"results":[{"title":"Unrelated item"},{"id":"https://openalex.org/W9","title":"Exact title","doi":"10.1000/example"}]}"#,
                    )
                }
                2 => {
                    assert!(req.contains("filter=cited_by"));
                    ("503 Service Unavailable", "{}")
                }
                _ => {
                    assert!(req.contains("/paper/DOI:10.1000%2Fexample/references"));
                    (
                        "200 OK",
                        r#"{"data":[{"citedPaper":{"title":"Prior work","externalIds":{"DOI":"10.1000/prior"}}}]}"#,
                    )
                }
            };
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    let refs = [
        Reference {
            title: String::new(),
            doi: None,
            arxiv_id: Some("2001.12345v3".into()),
        },
        Reference {
            title: String::new(),
            doi: None,
            arxiv_id: Some("2002.12345".into()),
        },
        Reference {
            title: "EXACT title".into(),
            doi: None,
            arxiv_id: None,
        },
    ];
    engine.hydrate(&db, &refs, || false).unwrap();
    assert_eq!(
        db.cached_reference(&refs[0]).unwrap().unwrap().title,
        "First"
    );
    assert_eq!(
        db.cached_reference(&refs[1]).unwrap().unwrap().title,
        "Second"
    );
    assert_eq!(
        db.cached_reference(&Reference {
            title: "exact   TITLE!!".into(),
            doi: None,
            arxiv_id: None
        })
        .unwrap()
        .unwrap()
        .doi
        .as_deref(),
        Some("10.1000/example")
    );
    assert_eq!(
        engine.graph(&db, &refs[2], false).unwrap()[0].title,
        "Prior work"
    );
    server.join().unwrap();
}
use serde_json::json;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::Arc,
};

#[test]
fn migrates_v5_batches_fifty_dois_and_reuses_ranked_graph_until_expiry() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("v5.db");
    let db = Connection::open(&path).unwrap();
    crate::storage::migrations::historical(&db,5);
    db.execute_batch(
        "CREATE TABLE preserved(value);INSERT INTO preserved VALUES(42);PRAGMA user_version=5",
    )
    .unwrap();
    drop(db);
    let db = SqliteStorage::open(path).unwrap();
    assert_eq!(db.pragma_i64("user_version").unwrap(), crate::storage::SCHEMA_VERSION);
    assert_eq!(
        db.lock_connection()
            .unwrap()
            .query_row("SELECT value FROM preserved", [], |r| r.get::<_, i32>(0))
            .unwrap(),
        42
    );
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let engine = ScholarEngine::with_endpoints(
        Arc::new(InMemoryCredentialVault::new()),
        ScholarEndpoints {
            openalex: Some(url.clone()),
            crossref: Some(url.clone()),
            semantic_scholar: Some(url),
            ..Default::default()
        },
    )
    .unwrap();
    let server = std::thread::spawn(move || {
        for i in 0..5 {
            let (mut socket, _) = listener.accept().unwrap();
            let mut buf = [0; 8192];
            let n = socket.read(&mut buf).unwrap();
            let req = String::from_utf8_lossy(&buf[..n]);
            let path = req.split_whitespace().nth(1).unwrap();
            let parsed = url::Url::parse(&format!("http://mock{path}")).unwrap();
            let filter = parsed
                .query_pairs()
                .find(|(k, _)| k == "filter")
                .unwrap()
                .1
                .to_string();
            let works = if i < 2 {
                let ids = filter
                    .strip_prefix("doi:")
                    .unwrap()
                    .split('|')
                    .collect::<Vec<_>>();
                assert_eq!(ids.len(), if i == 0 { 50 } else { 1 });
                ids.iter().map(|doi|json!({"id":"https://openalex.org/W123","doi":doi,"title":format!("Paper {doi}"),"publication_year":2020,"cited_by_count":8,
                    "abstract_inverted_index":{"First":[0],"result":[1]},"best_oa_location":{"pdf_url":"https://example.org/a.pdf"}})).collect()
            } else {
                assert_eq!(
                    filter,
                    if i == 3 {
                        "cited_by:W123"
                    } else {
                        "cites:W123"
                    }
                );
                vec![
                    json!({"title":"No available copy","doi":"10.1234/b","cited_by_count":999}),
                    json!({"title":"Public article","doi":"10.1234/a"}),
                    json!({"title":"Public article","doi":"10.1234/a","best_oa_location":{"pdf_url":"https://example.org/open.pdf"}}),
                ]
            };
            let body = json!({"results":works}).to_string();
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    let mut refs = (0..51)
        .map(|i| Reference {
            title: format!("Title {i}"),
            doi: Some(format!("https://doi.org/10.1234/Test{i}")),
            arxiv_id: None,
        })
        .collect::<Vec<_>>();
    refs.push(refs[0].clone());
    engine.hydrate(&db, &refs, || false).unwrap();
    let r = &refs[0];
    let hit = db.cached_reference(r).unwrap().unwrap();
    assert_eq!(hit.cited_by_count, Some(8));
    assert_eq!(hit.abstract_snippet.as_deref(), Some("First result"));
    assert_eq!(
        hit.open_access_pdf_url.as_deref(),
        Some("https://example.org/a.pdf")
    );
    let stored: String = db
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT bibtex FROM scholar_reference_cache WHERE lookup_key=?",
            [r.key()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored, hit.bibtex);
    assert!(stored.contains("10.1234/test0"));
    engine.hydrate(&db, &refs, || false).unwrap();
    for downstream in [true, true, false] {
        let rows = engine.graph(&db, r, downstream).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].title, "Public article");
    }
    db.lock_connection()
        .unwrap()
        .execute("UPDATE scholar_graph_cache SET updated_at=0", [])
        .unwrap();
    assert_eq!(engine.graph(&db, r, true).unwrap().len(), 2);
    server.join().unwrap();
}
