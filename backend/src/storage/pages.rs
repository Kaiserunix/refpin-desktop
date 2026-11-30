use super::{
    collapse_cjk_spacing, sanitize_fts_query, sqlite_io, tokenize_for_fts, validate_nonblank,
    SqliteStorage,
};
use crate::BackendResult;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInput {
    pub page_number: u32,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageHit {
    pub paper_id: String,
    pub paper_title: String,
    pub page_number: u32,
    pub snippet: String,
    pub score: f64,
}

pub(super) const SEARCH: &str = "SELECT p.paper_id, papers.file_name, 'page_text' AS source_kind, p.page_number,
    snippet(paper_pages_fts,0,'<b>','</b>','…',32) AS snippet, rank AS score
    FROM paper_pages_fts JOIN paper_pages p ON p.rowid=paper_pages_fts.rowid
    JOIN papers ON papers.paper_hash=p.paper_id WHERE papers.deleted_at IS NULL AND paper_pages_fts MATCH ?1 ORDER BY rank LIMIT ?2";

impl SqliteStorage {
    pub fn index_paper_pages(&self, paper_id: &str, pages: &[PageInput]) -> BackendResult<usize> {
        validate_nonblank("paper id", paper_id)?;
        let mut conn = self.lock_connection()?;
        let tx = conn
            .transaction()
            .map_err(sqlite_io("begin page indexing"))?;
        let mut changed = 0;
        {
            let mut upsert=tx.prepare_cached("INSERT INTO paper_pages(paper_id,page_number,raw_text,text_hash,updated_at)
              VALUES(?1,?2,?3,?4,?5) ON CONFLICT(paper_id,page_number) DO UPDATE SET raw_text=excluded.raw_text,
              text_hash=excluded.text_hash,updated_at=max(updated_at+1,excluded.updated_at) WHERE text_hash!=excluded.text_hash RETURNING rowid")
              .map_err(sqlite_io("prepare page upsert"))?;
            let mut index = tx
                .prepare_cached(
                    "INSERT OR REPLACE INTO paper_pages_fts(rowid,tokens) VALUES(?1,?2)",
                )
                .map_err(sqlite_io("prepare page tokens"))?;
            for page in pages {
                let hash = format!("{:x}", Sha256::digest(page.text.as_bytes()));
                if let Some(id) = upsert
                    .query_row(
                        params![paper_id, page.page_number, page.text, hash, super::now_ms()],
                        |r| r.get::<_, i64>(0),
                    )
                    .optional()
                    .map_err(sqlite_io("upsert PDF page"))?
                {
                    index
                        .execute(params![id, tokenize_for_fts(&page.text)])
                        .map_err(sqlite_io("index PDF page"))?;
                    crate::rag::replace_source(&tx, paper_id, page.page_number, None, None, &page.text)
                        .map_err(sqlite_io("chunk PDF page"))?;
                    changed += 1;
                }
            }
        }
        tx.commit().map_err(sqlite_io("commit page index"))?;
        Ok(changed)
    }
    pub fn search_paper_pages(&self, query: &str, limit: usize) -> BackendResult<Vec<PageHit>> {
        let query = sanitize_fts_query(query)?;
        self.with_reader(|conn| {
            let mut stmt = conn
                .prepare_cached(SEARCH)
                .map_err(sqlite_io("prepare page search"))?;
            let rows = stmt
                .query_map(params![query, limit.min(200)], |r| {
                    Ok(PageHit {
                        paper_id: r.get(0)?,
                        paper_title: r.get(1)?,
                        page_number: r.get(3)?,
                        snippet: collapse_cjk_spacing(&r.get::<_, String>(4)?),
                        score: r.get(5)?,
                    })
                })
                .map_err(sqlite_io("search PDF pages"))?;
            rows.collect::<Result<_, _>>()
                .map_err(sqlite_io("read page search"))
        })
    }
}
