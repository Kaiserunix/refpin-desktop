use super::*;
use crate::{
    mock_http::{client, serve},
    storage::migrations::historical,
};
use serde_json::json;
use std::net::TcpListener;
use std::{sync::mpsc, thread, time::Duration};

#[test]
fn file_searches_read_committed_pages_while_writer_holds_transaction() {
    use crate::storage::{FullTextSearchStore, PageInput};
    use crate::sync::snapshots;

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("library.db");
    let db = SqliteStorage::open(&path).unwrap();
    db.lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO papers(paper_hash,file_name) VALUES('p','Original')",
            [],
        )
        .unwrap();
    db.index_paper_pages(
        "p",
        &[PageInput {
            page_number: 1,
            text: "attention".into(),
        }],
    )
    .unwrap();
    snapshots::save(&path).unwrap();
    let snapshot = snapshots::list(&path).unwrap().pop().unwrap();

    thread::scope(|scope| {
        let mut writer = db.lock_connection().unwrap();
        let tx = writer.transaction().unwrap();
        tx.execute(
            "UPDATE papers SET file_name='Renamed' WHERE paper_hash='p'",
            [],
        )
        .unwrap();
        let (done, received) = mpsc::channel();
        let db = &db;
        scope.spawn(move || {
            let hits = db
                .retrieve("attention", None, 1, &Default::default(), None)
                .unwrap();
            assert_eq!(hits[0].paper_title, "Original");
            assert_eq!(
                db.search_library("attention", 1).unwrap()[0].file_name,
                "Original"
            );
            assert_eq!(
                db.search_paper_pages("attention", 1).unwrap()[0].paper_title,
                "Original"
            );
            done.send(()).unwrap();
        });
        received
            .recv_timeout(Duration::from_secs(5))
            .expect("searches stalled behind writer");
        tx.commit().unwrap();
    });
    let title = || {
        db.retrieve("attention", None, 1, &Default::default(), None)
            .unwrap()
            .remove(0)
            .paper_title
    };
    assert_eq!(title(), "Renamed");
    snapshots::restore_into(&db, &path, &snapshot).unwrap();
    assert_eq!(title(), "Original");
}

#[test]
fn migration_backfills_read_pages_and_cascades_on_paper_deletion() {
    let file = tempfile::NamedTempFile::new().unwrap();
    let conn = Connection::open(file.path()).unwrap();
    historical(&conn, 6);
    conn.execute(
        "INSERT INTO papers(paper_hash,file_name) VALUES('legacy','Legacy PDF')",
        [],
    )
    .unwrap();
    conn.execute("INSERT INTO paper_pages(paper_id,page_number,raw_text,text_hash,updated_at) VALUES('legacy',4,'spectral analysis','hash',1)",[]).unwrap();
    drop(conn);
    let db = SqliteStorage::open(file.path()).unwrap();
    assert_eq!(
        db.pragma_i64("user_version").unwrap(),
        crate::storage::SCHEMA_VERSION
    );
    assert!(db.usage_summary().unwrap().per_model.is_empty());
    let hits = db
        .retrieve("spectral", None, 5, &Default::default(), None)
        .unwrap();
    assert_eq!(
        (&*hits[0].paper_title, hits[0].page_number),
        ("Legacy PDF", 4)
    );
    let conn = db.lock_connection().unwrap();
    conn.execute("INSERT INTO paper_chunk_embeddings(chunk_id,embedding_model,embedding_dim,embedding_blob) SELECT id,'fixture',1,zeroblob(4) FROM paper_chunks",[]).unwrap();
    conn.execute("DELETE FROM papers WHERE paper_hash='legacy'", [])
        .unwrap();
    for table in ["paper_chunks", "paper_chunk_embeddings", "paper_chunks_fts"] {
        assert_eq!(
            conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, usize>(0))
                .unwrap(),
            0
        );
    }
}
#[test]
fn unicode_chunks_overlap_and_fusion_preserves_consensus() {
    let text = "细胞与蛋白质。".repeat(400);
    let parts = chunks(&text);
    assert!(parts.len() > 2);
    for pair in parts.windows(2) {
        let suffix = pair[0].chars().rev().take(100).collect::<Vec<_>>();
        let prefix = pair[1].chars().take(100).collect::<Vec<_>>();
        assert!(suffix.into_iter().rev().eq(prefix));
    }
    assert_eq!(cosine(&[1., 0.], [0., 1.].into_iter()), 0.);
    assert_eq!(cosine(&[1.], [2.].into_iter()), 1.);
    assert_eq!(cosine(&[1.], [].into_iter()), 0.);
    let mut scores = HashMap::new();
    fuse(&mut scores, [1, 2]);
    fuse(&mut scores, [3, 2]);
    assert!(scores[&2] > scores[&1] && scores[&2] > scores[&3]);
}
#[tokio::test]
async fn embeddings_clients_modern_legacy_and_openai_return_ordered_vectors() {
    for (provider, replies, paths) in [
        (
            Provider::Ollama,
            vec![(200, json!({"embeddings":[[1.,0.],[0.,1.]]}))],
            vec!["/api/embed"],
        ),
        (
            Provider::Ollama,
            vec![
                (404, json!({})),
                (200, json!({"embedding":[1.,0.]})),
                (200, json!({"embedding":[0.,1.]})),
            ],
            vec!["/api/embed", "/api/embeddings", "/api/embeddings"],
        ),
        (
            Provider::Openai,
            vec![(
                200,
                json!({"data":[{"index":1,"embedding":[0.,1.]},{"index":0,"embedding":[1.,0.]}]}),
            )],
            vec!["/v1/embeddings"],
        ),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let config = EmbeddingConfig {
            endpoint: format!("http://{}", listener.local_addr().unwrap()),
            provider,
            ..Default::default()
        };
        let server = serve(listener, replies);
        let vectors = config
            .embed(&client(), None, &["A".into(), "B".into()])
            .await
            .unwrap();
        assert_eq!(vectors, vec![vec![1., 0.], vec![0., 1.]]);
        let requests = server.join().unwrap();
        assert_eq!(
            requests.iter().map(|r| r.0.as_str()).collect::<Vec<_>>(),
            paths
        );
        assert_eq!(requests[0].1["model"], "nomic-embed-text");
    }
}
#[tokio::test]
async fn lexical_fallback_and_vector_only_hits_keep_exact_asset_backlinks_and_scope() {
    let db = SqliteStorage::open_in_memory().unwrap();
    for hash in ["p", "q"] {
        db.lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO papers(paper_hash,file_name) VALUES(?,?)",
                [hash, hash],
            )
            .unwrap();
        db.index_sources(
            hash,
            &[Source {
                page_number: 9,
                asset_id: Some("fig-3".into()),
                asset_label: Some("Figure 3".into()),
                text: "caption antigen binding résumé".into(),
            }],
        )
        .unwrap();
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let config = EmbeddingConfig {
        endpoint: format!("http://{}", listener.local_addr().unwrap()),
        provider: Provider::Ollama,
        ..Default::default()
    };
    let server = serve(listener, vec![(200, json!({"embeddings":[[1.,0.]]}))]);
    db.embed_paper("p", &config, &client(), None).await.unwrap();
    server.join().unwrap();
    let v = db
        .retrieve("immunity", None, 2, &config, Some(&[1., 0.]))
        .unwrap();
    assert_eq!(v.len(), 1);
    assert_eq!(v[0].paper_hash, "p");
    assert_eq!(v[0].asset_label.as_deref(), Some("Figure 3"));
    let folded = db
        .retrieve("resume", Some(&["q".into()]), 2, &config, None)
        .unwrap();
    assert_eq!(folded.len(), 1);
    assert_eq!(folded[0].asset_id.as_deref(), Some("fig-3"));
    assert!(db.embed_paper("q", &config, &client(), None).await.is_err());
    let hits = db
        .retrieve(
            "what about antigen binding?",
            Some(&["q".into()]),
            6,
            &config,
            None,
        )
        .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].paper_hash, "q");
    assert_eq!(hits[0].page_number, 9);
    assert_eq!(hits[0].asset_id.as_deref(), Some("fig-3"));
    db.rag_clear(Some("p")).unwrap();
    assert_eq!(db.rag_status().unwrap().embeddings, 0);
}
