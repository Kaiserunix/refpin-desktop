mod embedding;
#[cfg(test)]
mod tests;
use crate::storage::{tokenize_for_fts, SqliteStorage};
pub use embedding::{EmbeddingConfig, Provider};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub page_number: u32,
    pub asset_id: Option<String>,
    pub asset_label: Option<String>,
    pub text: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Citation {
    pub paper_hash: String,
    pub paper_title: String,
    pub page_number: u32,
    pub asset_id: Option<String>,
    pub asset_label: Option<String>,
    pub excerpt: String,
    pub score: f64,
}
#[derive(Serialize)]
pub struct Stats {
    pub papers: u64,
    pub chunks: u64,
    pub embeddings: u64,
}

fn chunks(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.trim().chars().collect();
    let mut result = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let mut end = (start + 900).min(chars.len());
        if end < chars.len() {
            if let Some(boundary) = (start + 450..end)
                .rev()
                .find(|&i| matches!(chars[i], '.' | '?' | '!' | '。' | '！' | '？' | '\n'))
            {
                end = boundary + 1
            } else if let Some(space) = (start + 450..end).rev().find(|&i| chars[i].is_whitespace())
            {
                end = space + 1
            }
        }
        let part: String = chars[start..end].iter().collect();
        if !part.trim().is_empty() {
            result.push(part.trim().to_owned());
        }
        if end == chars.len() {
            break;
        }
        start = end - 100;
    }
    result
}
pub(crate) fn replace_source(
    conn: &Connection,
    hash: &str,
    page: u32,
    asset: Option<&str>,
    label: Option<&str>,
    text: &str,
) -> rusqlite::Result<()> {
    let parts = chunks(text);
    let mut existing=conn.prepare_cached("SELECT chunk_text,asset_label FROM paper_chunks WHERE paper_hash=? AND page_number=? AND asset_id IS ? ORDER BY chunk_index")?;
    let rows = existing
        .query_map(params![hash, page, asset], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if rows.len() == parts.len()
        && rows
            .iter()
            .zip(&parts)
            .all(|((old, old_label), part)| old == part && old_label.as_deref() == label)
    {
        return Ok(());
    }
    conn.execute(
        "DELETE FROM paper_chunks WHERE paper_hash=? AND page_number=? AND asset_id IS ?",
        params![hash, page, asset],
    )?;
    for (i, part) in parts.into_iter().enumerate() {
        let digest = format!("{:x}", Sha256::digest(part.as_bytes()));
        conn.execute("INSERT INTO paper_chunks(paper_hash,page_number,chunk_index,asset_id,asset_label,chunk_text,text_hash) VALUES(?,?,?,?,?,?,?)",params![hash,page,i,asset,label,part,digest])?;
        conn.execute(
            "INSERT INTO paper_chunks_fts(rowid,tokens) VALUES(?,?)",
            params![conn.last_insert_rowid(), tokenize_for_fts(&part)],
        )?;
    }
    Ok(())
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn cosine(a: &[f32], b: &[f32]) -> f64 {
    if a.len() != b.len() {
        return 0.;
    }
    let (mut dot, mut aa, mut bb) = (0., 0., 0.);
    for (&x, &y) in a.iter().zip(b) {
        let (x, y) = (f64::from(x), f64::from(y));
        dot += x * y;
        aa += x * x;
        bb += y * y;
    }
    if aa * bb > 0. {
        dot / (aa * bb).sqrt()
    } else {
        0.
    }
}
fn fuse(scores: &mut HashMap<i64, f64>, ranked: impl IntoIterator<Item = i64>) {
    for (rank, id) in ranked.into_iter().enumerate() {
        *scores.entry(id).or_default() += 1. / (61. + rank as f64);
    }
}
fn descending(a: &(i64, f64), b: &(i64, f64)) -> std::cmp::Ordering {
    b.1.total_cmp(&a.1).then(a.0.cmp(&b.0))
}
impl SqliteStorage {
    pub fn indexed_papers(&self) -> Result<Vec<String>, String> {
        let conn = self.lock_connection().map_err(err)?;
        let mut stmt = conn
            .prepare("SELECT DISTINCT paper_hash FROM paper_chunks ORDER BY paper_hash")
            .map_err(err)?;
        let rows = stmt.query_map([], |r| r.get(0)).map_err(err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(err)
    }
    pub fn rag_status(&self) -> Result<Stats, String> {
        self.lock_connection().map_err(err)?.query_row("SELECT count(distinct paper_hash),count(*),(SELECT count(*) FROM paper_chunk_embeddings) FROM paper_chunks",[],|r|Ok(Stats{papers:r.get(0)?,chunks:r.get(1)?,embeddings:r.get(2)?})).map_err(err)
    }
    pub fn rag_clear(&self, paper: Option<&str>) -> Result<(), String> {
        self.lock_connection()
            .map_err(err)?
            .execute(
                "DELETE FROM paper_chunks WHERE ?1 IS NULL OR paper_hash=?1",
                [paper],
            )
            .map_err(err)?;
        Ok(())
    }
    pub fn index_sources(&self, hash: &str, sources: &[Source]) -> Result<(), String> {
        let mut conn = self.lock_connection().map_err(err)?;
        let tx = conn.transaction().map_err(err)?;
        // A completed parse supplies the authoritative caption set.
        let active = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM papers WHERE paper_hash=? AND deleted_at IS NULL)",
                [hash],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?;
        if !active {
            return Err("Paper is unavailable".into());
        }
        let assets = serde_json::json!(sources
            .iter()
            .filter_map(|s| s.asset_id.as_ref().map(|id| (s.page_number, id)))
            .collect::<Vec<_>>())
        .to_string();
        tx.execute("DELETE FROM paper_chunks WHERE paper_hash=? AND asset_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM json_each(?) WHERE json_extract(value,'$[0]')=page_number AND json_extract(value,'$[1]')=asset_id)",params![hash,assets]).map_err(err)?;
        {
            let mut stmt=tx.prepare("SELECT page_number,raw_text FROM paper_pages WHERE paper_id=?1 AND NOT EXISTS(SELECT 1 FROM paper_chunks c WHERE c.paper_hash=?1 AND c.page_number=paper_pages.page_number AND c.asset_id IS NULL)").map_err(err)?;
            let mut rows = stmt.query([hash]).map_err(err)?;
            while let Some(r) = rows.next().map_err(err)? {
                replace_source(
                    &tx,
                    hash,
                    r.get(0).map_err(err)?,
                    None,
                    None,
                    &r.get::<_, String>(1).map_err(err)?,
                )
                .map_err(err)?;
            }
        }
        for s in sources {
            replace_source(
                &tx,
                hash,
                s.page_number,
                s.asset_id.as_deref(),
                s.asset_label.as_deref(),
                &s.text,
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)
    }
    pub async fn embed_paper(
        &self,
        hash: &str,
        config: &EmbeddingConfig,
        client: &reqwest::Client,
        key: Option<&str>,
    ) -> Result<(), String> {
        if config.provider == Provider::Local {
            return Ok(());
        }
        let model = config.identity();
        let mut cursor = 0;
        loop {
            let batch = {
                let conn = self.lock_connection().map_err(err)?;
                let mut stmt=conn.prepare("SELECT id,chunk_text FROM paper_chunks c WHERE paper_hash=? AND id>? AND NOT EXISTS(SELECT 1 FROM paper_chunk_embeddings WHERE chunk_id=c.id AND embedding_model=?) ORDER BY id LIMIT 16").map_err(err)?;
                let rows = stmt
                    .query_map(params![hash, cursor, model], |r| {
                        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                    })
                    .map_err(err)?;
                rows.collect::<Result<Vec<_>, _>>().map_err(err)?
            };
            if batch.is_empty() {
                break;
            }
            cursor = batch.last().unwrap().0;
            let texts = batch.iter().map(|(_, s)| s.clone()).collect::<Vec<_>>();
            let vectors = config.embed(client, key, &texts).await?;
            let mut conn = self.lock_connection().map_err(err)?;
            let tx = conn.transaction().map_err(err)?;
            for ((id, _), v) in batch.iter().zip(vectors) {
                let blob: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
                tx.execute("INSERT OR REPLACE INTO paper_chunk_embeddings(chunk_id,embedding_model,embedding_dim,embedding_blob) SELECT id,?,?,? FROM paper_chunks WHERE id=?",params![model,v.len(),blob,id]).map_err(err)?;
            }
            tx.commit().map_err(err)?;
        }
        Ok(())
    }
    pub fn retrieve(
        &self,
        query: &str,
        papers: Option<&[String]>,
        limit: usize,
        config: &EmbeddingConfig,
        vector: Option<&[f32]>,
    ) -> Result<Vec<Citation>, String> {
        if query.len() > 4096 {
            return Err("Question too long".into());
        }
        let tokens = tokenize_for_fts(&query.to_lowercase());
        let terms: HashSet<&str> = tokens
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .take(128)
            .collect();
        if terms.is_empty() || limit == 0 {
            return Ok(vec![]);
        }
        let expr = terms
            .iter()
            .map(|t| format!("\"{t}\""))
            .collect::<Vec<_>>()
            .join(" OR ");
        let conn = self.lock_connection().map_err(err)?;
        let subset = papers.map(|p| serde_json::json!(p).to_string());
        let mut fts = conn.prepare(
            "SELECT f.rowid FROM paper_chunks_fts f JOIN paper_chunks c ON c.id=f.rowid
             JOIN papers p ON p.paper_hash=c.paper_hash WHERE paper_chunks_fts MATCH ?1
             AND p.deleted_at IS NULL AND (?2 IS NULL OR c.paper_hash IN (SELECT value FROM json_each(?2)))
             ORDER BY rank,f.rowid"
        ).map_err(err)?;
        let lexical_ids = fts
            .query_map(params![expr, subset], |r| r.get::<_, i64>(0))
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        let lexical_matches: HashSet<_> = lexical_ids.iter().copied().collect();
        let mut stmt=conn.prepare("SELECT c.id,c.paper_hash,p.file_name,c.page_number,c.asset_id,c.asset_label,c.chunk_text,e.embedding_blob FROM paper_chunks c JOIN papers p USING(paper_hash) LEFT JOIN paper_chunk_embeddings e ON e.chunk_id=c.id AND e.embedding_model=? WHERE p.deleted_at IS NULL AND (?2 IS NULL OR c.paper_hash IN (SELECT value FROM json_each(?2))) ORDER BY c.id").map_err(err)?;
        let mut rows = stmt
            .query(params![config.identity(), subset])
            .map_err(err)?;
        let mut matches = HashMap::new();
        let mut semantic = vec![];
        let mut frequencies = HashMap::new();
        let mut documents = vec![];
        let mut count = 0.;
        while let Some(row) = rows.next().map_err(err)? {
            count += 1.;
            let id = row.get::<_, i64>(0).map_err(err)?;
            let excerpt: String = row.get(6).map_err(err)?;
            let normalized = tokenize_for_fts(&excerpt.to_lowercase());
            let mut tf = HashMap::new();
            let mut length = 0usize;
            for word in normalized
                .split(|c: char| !c.is_alphanumeric())
                .filter(|w| !w.is_empty())
            {
                length += 1;
                if let Some(&term) = terms.get(word) {
                    *tf.entry(term).or_insert(0u32) += 1;
                }
            }
            for term in tf.keys() {
                *frequencies.entry(*term).or_insert(0u32) += 1;
            }
            let score = if let (Some(v), Some(blob)) =
                (vector, row.get::<_, Option<Vec<u8>>>(7).map_err(err)?)
            {
                let values = blob
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|b| f32::from_le_bytes(*b))
                    .collect::<Vec<_>>();
                cosine(v, &values)
            } else {
                0.
            };
            if score > 0. {
                semantic.push((id, score));
            }
            if !tf.is_empty() || score > 0. || lexical_matches.contains(&id) {
                documents.push((id, length, tf));
                matches.insert(
                    id,
                    Citation {
                        paper_hash: row.get(1).map_err(err)?,
                        paper_title: row.get(2).map_err(err)?,
                        page_number: row.get(3).map_err(err)?,
                        asset_id: row.get(4).map_err(err)?,
                        asset_label: row.get(5).map_err(err)?,
                        excerpt,
                        score: 0.,
                    },
                );
            }
        }
        let mut tfidf: Vec<_> = documents
            .into_iter()
            .filter(|(_, _, tf)| !tf.is_empty())
            .map(|(id, len, tf)| {
                let score = tf
                    .iter()
                    .map(|(term, n)| {
                        (1. + (*n as f64).ln())
                            * (1. + ((1. + count) / (1. + frequencies[term] as f64)).ln())
                    })
                    .sum::<f64>()
                    / (len.max(1) as f64).sqrt();
                (id, score)
            })
            .collect();
        tfidf.sort_by(descending);
        semantic.sort_by(descending);
        let mut scores = HashMap::new();
        fuse(&mut scores, tfidf.into_iter().map(|r| r.0));
        fuse(&mut scores, semantic.into_iter().map(|r| r.0));
        fuse(&mut scores, lexical_ids);
        let mut pages=conn.prepare("SELECT p.paper_id,p.page_number FROM paper_pages_fts JOIN paper_pages p ON p.rowid=paper_pages_fts.rowid WHERE paper_pages_fts MATCH ?1 AND (?2 IS NULL OR p.paper_id IN (SELECT value FROM json_each(?2))) ORDER BY rank,p.rowid LIMIT 100").map_err(err)?;
        let page_ranks = pages
            .query_map(params![expr, subset], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, u32>(1)?))
            })
            .map_err(err)?
            .enumerate()
            .map(|(rank, row)| row.map(|page| (page, rank)))
            .collect::<Result<HashMap<_, _>, _>>()
            .map_err(err)?;
        for (id, hit) in &matches {
            if let Some(rank) = page_ranks.get(&(hit.paper_hash.clone(), hit.page_number)) {
                *scores.entry(*id).or_default() += 1. / (61. + *rank as f64);
            }
        }
        let mut order = scores.into_iter().collect::<Vec<_>>();
        order.sort_by(descending);
        Ok(order
            .into_iter()
            .take(limit.min(50))
            .filter_map(|(id, score)| {
                matches.remove(&id).map(|mut c| {
                    c.score = score;
                    c
                })
            })
            .collect())
    }
}
