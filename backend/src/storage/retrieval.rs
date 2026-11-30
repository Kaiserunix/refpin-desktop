use super::sqlite_io;
use crate::rag::{cosine, descending, Citation};
use crate::BackendResult;
use rusqlite::{params, Connection};
use std::collections::HashMap;

#[derive(Default)]
pub(crate) struct Candidates {
    pub lexical: Vec<i64>,
    pub semantic: Vec<i64>,
    pub chunks: HashMap<i64, Citation>,
    pub page_ranks: HashMap<(String, u32), usize>,
}

impl Candidates {
    pub fn load(
        conn: &Connection,
        query: &str,
        papers: Option<&str>,
        embedding: Option<(&str, &[f32])>,
    ) -> BackendResult<Self> {
        let tx = conn
            .unchecked_transaction()
            .map_err(sqlite_io("begin retrieval"))?;
        let result = Self::query(&tx, query, papers, embedding)
            .map_err(sqlite_io("query retrieval candidates"))?;
        tx.commit().map_err(sqlite_io("finish retrieval"))?;
        Ok(result)
    }

    fn query(
        conn: &Connection,
        query: &str,
        papers: Option<&str>,
        embedding: Option<(&str, &[f32])>,
    ) -> rusqlite::Result<Self> {
        let mut fts = conn.prepare(
            "SELECT f.rowid FROM paper_chunks_fts f JOIN paper_chunks c ON c.id=f.rowid
             JOIN papers p ON p.paper_hash=c.paper_hash WHERE paper_chunks_fts MATCH ?1
             AND p.deleted_at IS NULL AND (?2 IS NULL OR c.paper_hash IN (SELECT value FROM json_each(?2)))
             ORDER BY rank,f.rowid LIMIT 250",
        )?;
        let lexical: Vec<i64> = fts
            .query_map(params![query, papers], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let semantic = match embedding {
            Some((model, vector)) => semantic_candidates(conn, papers, model, vector)?,
            None => Vec::new(),
        };
        if lexical.is_empty() && semantic.is_empty() {
            return Ok(Self::default());
        }

        let ids: Vec<_> = lexical.iter().chain(&semantic).collect();
        let mut stmt = conn.prepare(
            "SELECT c.id,c.paper_hash,p.file_name,c.page_number,c.asset_id,c.asset_label,c.chunk_text
             FROM paper_chunks c JOIN papers p USING(paper_hash)
             WHERE c.id IN (SELECT value FROM json_each(?1))",
        )?;
        let chunks = stmt
            .query_map([serde_json::json!(ids).to_string()], |row| {
                Ok((
                    row.get(0)?,
                    Citation {
                        paper_hash: row.get(1)?,
                        paper_title: row.get(2)?,
                        page_number: row.get(3)?,
                        asset_id: row.get(4)?,
                        asset_label: row.get(5)?,
                        excerpt: row.get(6)?,
                        score: 0.,
                    },
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut pages = conn.prepare(
            "SELECT p.paper_id,p.page_number FROM paper_pages_fts
             JOIN paper_pages p ON p.rowid=paper_pages_fts.rowid WHERE paper_pages_fts MATCH ?1
             AND (?2 IS NULL OR p.paper_id IN (SELECT value FROM json_each(?2)))
             ORDER BY rank,p.rowid LIMIT 100",
        )?;
        let page_ranks = pages
            .query_map(params![query, papers], |row| Ok((row.get(0)?, row.get(1)?)))?
            .enumerate()
            .map(|(rank, row)| row.map(|page| (page, rank)))
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self {
            lexical,
            semantic,
            chunks,
            page_ranks,
        })
    }
}

fn semantic_candidates(
    conn: &Connection,
    papers: Option<&str>,
    model: &str,
    vector: &[f32],
) -> rusqlite::Result<Vec<i64>> {
    const TOP_K: usize = 200;
    let mut stmt = conn.prepare(
        "SELECT e.chunk_id,e.embedding_blob FROM paper_chunk_embeddings e
         JOIN paper_chunks c ON c.id=e.chunk_id JOIN papers p USING(paper_hash)
         WHERE e.embedding_model=?1 AND e.embedding_dim=?2 AND p.deleted_at IS NULL
         AND (?3 IS NULL OR c.paper_hash IN (SELECT value FROM json_each(?3)))",
    )?;
    let mut rows = stmt.query(params![model, vector.len(), papers])?;
    let mut best = Vec::with_capacity(2 * TOP_K);
    while let Some(row) = rows.next()? {
        let blob = row.get_ref(1)?.as_blob()?;
        let values = blob
            .as_chunks::<4>()
            .0
            .iter()
            .map(|bytes| f32::from_le_bytes(*bytes));
        let score = cosine(vector, values);
        if score > 0. {
            best.push((row.get(0)?, score));
            if best.len() == 2 * TOP_K {
                best.select_nth_unstable_by(TOP_K, descending);
                best.truncate(TOP_K);
            }
        }
    }
    best.sort_unstable_by(descending);
    Ok(best.into_iter().take(TOP_K).map(|(id, _)| id).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{FullTextSearchStore, PageInput, SqliteStorage};
    use std::{sync::mpsc, thread, time::Duration};

    #[test]
    fn pin_save_commits_while_retrieval_snapshot_is_open() {
        let directory = tempfile::tempdir().unwrap();
        let db = SqliteStorage::open(directory.path().join("library.db")).unwrap();
        db.lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO papers(paper_hash,file_name) VALUES('p','Paper')",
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

        thread::scope(|scope| {
            db.with_reader(|reader| {
                let tx = reader.unchecked_transaction().unwrap();
                let candidates = Candidates::query(&tx, "attention", None, None).unwrap();
                assert_eq!(candidates.chunks.len(), 1);
                let (done, received) = mpsc::channel();
                let db = &db;
                scope.spawn(move || {
                    db.save_pins("p", &[("pin".into(), r#"{"title":"bookmark"}"#.into())])
                        .unwrap();
                    done.send(()).unwrap();
                });
                received
                    .recv_timeout(Duration::from_secs(5))
                    .expect("pin save stalled behind reader");
                assert_eq!(
                    tx.query_row("SELECT count(*) FROM pins", [], |r| r.get::<_, usize>(0))
                        .unwrap(),
                    0
                );
                Ok(())
            })
            .unwrap();
        });
        assert_eq!(
            db.search_library("bookmark", 1).unwrap()[0].source_kind,
            "pin"
        );
    }

    #[test]
    fn only_best_lexical_and_semantic_chunks_are_loaded() {
        let db = SqliteStorage::open_in_memory().unwrap();
        let conn = db.lock_connection().unwrap();
        conn.execute_batch(
            "INSERT INTO papers(paper_hash,file_name) VALUES('p','Paper');
             WITH RECURSIVE pages(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM pages WHERE n<800)
             INSERT INTO paper_chunks(paper_hash,page_number,chunk_index,chunk_text,text_hash)
             SELECT 'p',n,0,CASE WHEN n<=300 THEN 'match' ELSE 'other' END,'hash' FROM pages;
             INSERT INTO paper_chunks_fts(rowid,tokens) SELECT id,chunk_text FROM paper_chunks;",
        )
        .unwrap();
        let local = Candidates::load(&conn, "match", None, None).unwrap();
        assert_eq!(local.lexical, (1..=250).collect::<Vec<_>>());
        assert_eq!(local.chunks.len(), 250);
        assert!(local.semantic.is_empty());

        let blob = |v: [f32; 2]| v.into_iter().flat_map(f32::to_le_bytes).collect::<Vec<_>>();
        conn.execute(
            "INSERT INTO paper_chunk_embeddings(chunk_id,embedding_model,embedding_dim,embedding_blob)
             SELECT id,'model',2,CASE WHEN id=800 THEN ?1 ELSE ?2 END FROM paper_chunks WHERE id>=250",
            params![blob([1., 0.]), blob([1., 1.])],
        ).unwrap();
        let hybrid = Candidates::load(&conn, "match", None, Some(("model", &[1., 0.]))).unwrap();
        assert_eq!(
            hybrid.semantic,
            std::iter::once(800).chain(250..449).collect::<Vec<_>>()
        );
        assert_eq!(hybrid.chunks.len(), 449);
        assert!(hybrid.chunks.contains_key(&800));
    }
}
