use super::{canvas, SqliteStorage};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;

const MAX_ARCHIVE_IMPORT_BYTES: usize = 64 * 1024 * 1024;
const PREFS_KV_KEY: &str = "preferences.v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperRecord {
    pub paper_hash: String,
    pub file_path: Option<String>,
    pub file_name: String,
    pub sample_id: Option<String>,
    pub num_pages: i64,
    pub last_page: i64,
    pub last_scroll_top: f64,
    pub scale: f64,
    pub last_opened_at: i64,
    pub pin_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperStatePayload {
    pub record: Option<PaperRecord>,
    pub pins_json: Vec<String>,
    pub highlights_json: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationEntryInput {
    pub block_hash: String,
    pub translated_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportArchiveResult {
    pub papers_imported: usize,
    pub translations_imported: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveBackupPaper {
    record: PaperRecord,
    #[serde(default)]
    pins: Vec<Value>,
    #[serde(default)]
    highlights: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveBackupTranslation {
    paper_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    block_hash: String,
    translated_text: String,
    #[serde(default)]
    encoded_text: Option<String>,
    #[serde(default)]
    stage: Option<String>,
    #[serde(default)]
    glossary_fingerprint: String,
    #[serde(default)]
    reviewed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveBackupPayload {
    version: u32,
    exported_at: i64,
    app: String,
    papers: Vec<ArchiveBackupPaper>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    translations: Vec<ArchiveBackupTranslation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    preferences: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kv: Option<Map<String, Value>>,
}

fn remap_identity(conn: &mut rusqlite::Connection, old: &str, new: &str) -> rusqlite::Result<()> {
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let exists = |hash: &str| {
        tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM papers WHERE paper_hash=?)",
            [hash],
            |r| r.get::<_, bool>(0),
        )
    };
    if old == new || !exists(old)? {
        return Ok(());
    }
    let already_synced = exists(new)?;
    tx.execute_batch("PRAGMA defer_foreign_keys=ON")?;
    if !already_synced {
        tx.execute(
            "UPDATE papers SET paper_hash=?2 WHERE paper_hash=?1",
            [old, new],
        )?;
    }
    for (table, identity, rank) in [
        ("pins", "id", "max(updated_at,coalesce(deleted_at,0))"),
        ("highlights", "id", "max(updated_at,coalesce(deleted_at,0))"),
        (
            "canvas_edges",
            "id",
            "max(updated_at,coalesce(deleted_at,0))",
        ),
        (
            "canvas_groups",
            "id",
            "max(updated_at,coalesce(deleted_at,0))",
        ),
        (
            "translations",
            "block_hash,provider_key,model,target_lang",
            "updated_at",
        ),
        ("paper_terms", "term", "updated_at"),
        ("term_deletions", "term", "updated_at"),
        ("translation_clears", "", "updated_at"),
    ] {
        if already_synced {
            let fields = identity
                .split(',')
                .filter(|s| !s.is_empty())
                .map(|col| format!("AND src.{col}={table}.{col}"))
                .collect::<Vec<_>>()
                .join(" ");
            let source_rank = rank
                .replace("updated_at", "src.updated_at")
                .replace("deleted_at", "src.deleted_at");
            let dest_rank = rank
                .replace("updated_at", &format!("{table}.updated_at"))
                .replace("deleted_at", &format!("{table}.deleted_at"));
            tx.execute(&format!("DELETE FROM {table} WHERE paper_hash=?2 AND EXISTS(SELECT 1 FROM {table} src WHERE src.paper_hash=?1 {fields} AND {source_rank}>{dest_rank})"),[old,new])?;
        }
        tx.execute(
            &format!("UPDATE OR IGNORE {table} SET paper_hash=?2 WHERE paper_hash=?1"),
            [old, new],
        )?;
        if already_synced {
            tx.execute(&format!("DELETE FROM {table} WHERE paper_hash=?1"), [old])?;
        }
    }
    for table in [
        "layout_zone_cache",
        "paper_chunks",
        "llm_usage_ledger",
        "library_fts",
    ] {
        tx.execute(
            &format!("UPDATE OR IGNORE {table} SET paper_hash=?2 WHERE paper_hash=?1"),
            [old, new],
        )?;
    }
    tx.execute("UPDATE OR IGNORE explanations SET paper_hash=?2, cache_key=replace(cache_key,json_quote(?1),json_quote(?2)) WHERE paper_hash=?1",[old,new])?;
    tx.execute(
        "UPDATE OR IGNORE paper_pages SET paper_id=?2 WHERE paper_id=?1",
        [old, new],
    )?;
    for table in ["pins", "cross_canvas_cards"] {
        tx.execute(&format!("UPDATE {table} SET payload_json=json_set(payload_json,'$.paperHash',?2) WHERE json_valid(payload_json) AND json_extract(payload_json,'$.paperHash')=?1"),[old,new])?;
    }
    tx.execute("UPDATE cross_canvas_cards SET payload_json=json_set(payload_json,'$.sourcePaperHash',?2) WHERE source_paper_hash=?1",[old,new])?;
    tx.execute(
        "UPDATE OR IGNORE kv SET key='canvas.viewport.'||?2 WHERE key='canvas.viewport.'||?1",
        [old, new],
    )?;
    if already_synced {
        tx.execute("DELETE FROM papers WHERE paper_hash=?1", [old])?;
        tx.execute("DELETE FROM kv WHERE key='canvas.viewport.'||?1", [old])?;
        tx.execute("DELETE FROM explanations WHERE paper_hash=?1", [old])?;
    }
    tx.commit()
}

impl SqliteStorage {
    pub fn remap_paper_identity(&self, old: &str, new: &str) -> Result<(), String> {
        let mut connection = self.connection.lock().map_err(|e| e.to_string())?;
        remap_identity(&mut connection, old, new)
            .map_err(|e| format!("Migrate paper identity: {e}"))
    }

    pub fn list_recent_papers(&self, limit: i64) -> Result<Vec<PaperRecord>, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let mut stmt = conn
            .prepare(
                "
                SELECT p.paper_hash, p.file_path, p.file_name, p.sample_id, p.num_pages,
                       p.last_page, p.last_scroll_top, p.scale, p.last_opened_at,
                       (SELECT COUNT(*) FROM pins WHERE pins.paper_hash = p.paper_hash AND deleted_at IS NULL) AS pin_count
                FROM papers p WHERE p.deleted_at IS NULL
                ORDER BY p.last_opened_at DESC
                LIMIT ?1
                ",
            )
            .map_err(|e| format!("prepare recent: {e}"))?;

        let rows = stmt
            .query_map(params![limit], |row| {
                Ok(PaperRecord {
                    paper_hash: row.get(0)?,
                    file_path: row.get(1)?,
                    file_name: row.get(2)?,
                    sample_id: row.get(3)?,
                    num_pages: row.get(4)?,
                    last_page: row.get(5)?,
                    last_scroll_top: row.get(6)?,
                    scale: row.get(7)?,
                    last_opened_at: row.get(8)?,
                    pin_count: row.get(9)?,
                })
            })
            .map_err(|e| format!("query recent: {e}"))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect recent: {e}"))
    }

    pub fn upsert_paper(&self, record: &PaperRecord) -> Result<(), String> {
        let mut conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "
            INSERT INTO papers (paper_hash, file_path, file_name, sample_id, num_pages, last_page, last_scroll_top, scale, last_opened_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(paper_hash) DO UPDATE SET
                file_path = COALESCE(excluded.file_path, papers.file_path),
                file_name = excluded.file_name,
                sample_id = COALESCE(excluded.sample_id, papers.sample_id),
                num_pages = excluded.num_pages,
                last_page = excluded.last_page,
                last_scroll_top = excluded.last_scroll_top,
                scale = excluded.scale,
                last_opened_at = MAX(excluded.last_opened_at, COALESCE(papers.deleted_at + 1, 0)), deleted_at=NULL
            ",
            params![
                record.paper_hash,
                record.file_path,
                record.file_name,
                record.sample_id,
                record.num_pages,
                record.last_page,
                record.last_scroll_top,
                record.scale,
                record.last_opened_at
            ],
        )
        .map_err(|e| format!("upsert paper: {e}"))?;
        super::reindex_paper_connection(&tx, &record.paper_hash).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn delete_paper(&self, paper_hash: &str) -> Result<(), String> {
        let mut conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
        tx.execute("UPDATE papers SET deleted_at=max(last_opened_at+1,?2) WHERE paper_hash=?1 AND deleted_at IS NULL",params![paper_hash,super::now_ms()])
            .map_err(|e| format!("delete paper: {e}"))?;
        let deleted = super::now_ms();
        tx.execute("INSERT INTO term_deletions(paper_hash,term,updated_at)
            SELECT paper_hash,term,max(?2,updated_at) FROM paper_terms WHERE paper_hash=?1 AND locked=1
            ON CONFLICT(paper_hash,term) DO UPDATE SET updated_at=max(updated_at,excluded.updated_at)",params![paper_hash,deleted]).map_err(|e|e.to_string())?;
        tx.execute("INSERT INTO translation_clears VALUES(?1,max(?2,coalesce((SELECT max(updated_at) FROM translations WHERE paper_hash=?1),0)))
            ON CONFLICT(paper_hash) DO UPDATE SET updated_at=max(updated_at,excluded.updated_at)",params![paper_hash,deleted]).map_err(|e|e.to_string())?;
        tx.execute(
            "DELETE FROM translations WHERE paper_hash = ?1",
            params![paper_hash],
        )
        .map_err(|e| format!("delete translations: {e}"))?;
        tx.execute(
            "DELETE FROM explanations WHERE paper_hash = ?1",
            params![paper_hash],
        )
        .map_err(|e| format!("delete explanations: {e}"))?;
        tx.execute(
            "DELETE FROM paper_terms WHERE paper_hash = ?1",
            params![paper_hash],
        )
        .map_err(|e| format!("delete paper_terms: {e}"))?;
        for table in ["pins", "highlights", "canvas_edges", "canvas_groups"] {
            canvas::replace_rows(&tx, table, paper_hash, &[]).map_err(|e| e.to_string())?;
        }
        tx.execute("DELETE FROM paper_pages WHERE paper_id=?", [paper_hash])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM kv WHERE key=?",
            [format!("canvas.viewport.{paper_hash}")],
        )
        .map_err(|e| e.to_string())?;
        super::reindex_paper_connection(&tx, paper_hash).map_err(|e| e.to_string())?;
        tx.commit()
            .map_err(|e| format!("commit delete paper: {e}"))?;
        Ok(())
    }

    pub fn load_paper_state(&self, paper_hash: &str) -> Result<PaperStatePayload, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let record = conn
            .query_row(
                "
                SELECT p.paper_hash, p.file_path, p.file_name, p.sample_id, p.num_pages,
                       p.last_page, p.last_scroll_top, p.scale, p.last_opened_at,
                       (SELECT COUNT(*) FROM pins WHERE pins.paper_hash = p.paper_hash AND deleted_at IS NULL) AS pin_count
                FROM papers p
                WHERE p.paper_hash = ?1 AND p.deleted_at IS NULL
                ",
                params![paper_hash],
                |row| {
                    Ok(PaperRecord {
                        paper_hash: row.get(0)?,
                        file_path: row.get(1)?,
                        file_name: row.get(2)?,
                        sample_id: row.get(3)?,
                        num_pages: row.get(4)?,
                        last_page: row.get(5)?,
                        last_scroll_top: row.get(6)?,
                        scale: row.get(7)?,
                        last_opened_at: row.get(8)?,
                        pin_count: row.get(9)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("load paper record: {e}"))?;

        let mut pin_stmt = conn
            .prepare("SELECT payload_json FROM pins WHERE paper_hash = ?1 AND deleted_at IS NULL ORDER BY sort_order ASC")
            .map_err(|e| format!("prepare pins: {e}"))?;
        let pins_json = pin_stmt
            .query_map(params![paper_hash], |row| row.get::<_, String>(0))
            .map_err(|e| format!("query pins: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect pins: {e}"))?;

        let mut hl_stmt = conn
            .prepare(
                "SELECT payload_json FROM highlights WHERE paper_hash = ?1 AND deleted_at IS NULL",
            )
            .map_err(|e| format!("prepare highlights: {e}"))?;
        let highlights_json = hl_stmt
            .query_map(params![paper_hash], |row| row.get::<_, String>(0))
            .map_err(|e| format!("query highlights: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect highlights: {e}"))?;

        Ok(PaperStatePayload {
            record,
            pins_json,
            highlights_json,
        })
    }

    pub fn save_pins(&self, paper_hash: &str, items: &[(String, String)]) -> Result<(), String> {
        self.save_note_changes("pins", paper_hash, items, None)
    }

    pub fn save_highlights(
        &self,
        paper_hash: &str,
        items: &[(String, String)],
    ) -> Result<(), String> {
        self.save_note_changes("highlights", paper_hash, items, None)
    }

    pub fn get_translations(
        &self,
        paper_hash: &str,
        provider_key: &str,
        model: &str,
        target_lang: &str,
    ) -> Result<HashMap<String, String>, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let mut stmt = conn
            .prepare(
                "
                SELECT block_hash, coalesce(encoded_text, translated_text)
                FROM translations
                WHERE paper_hash = ?1 AND provider_key = ?2 AND model = ?3 AND target_lang = ?4
                ",
            )
            .map_err(|e| format!("prepare translations: {e}"))?;

        let rows = stmt
            .query_map(
                params![paper_hash, provider_key, model, target_lang],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .map_err(|e| format!("query translations: {e}"))?;

        let mut map = HashMap::new();
        for pair in rows {
            let (k, v) = pair.map_err(|e| format!("row translation: {e}"))?;
            map.insert(k, v);
        }
        Ok(map)
    }

    pub fn put_translations(
        &self,
        paper_hash: &str,
        provider_key: &str,
        model: &str,
        target_lang: &str,
        entries: &[TranslationEntryInput],
        now_ms: i64,
    ) -> Result<(), String> {
        if entries.is_empty() {
            return Ok(());
        }
        let mut conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
        {
            let mut stmt = tx
                .prepare(
                    "
                    INSERT INTO translations (paper_hash, block_hash, provider_key, model, target_lang, translated_text, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, max(?7, coalesce((SELECT max(updated_at)+1 FROM translation_clears WHERE paper_hash IN ('',?1)),0)))
                    ON CONFLICT(paper_hash, block_hash, provider_key, model, target_lang) DO UPDATE SET
                        translated_text = excluded.translated_text,
                        updated_at = max(translations.updated_at+1,excluded.updated_at),
                        stage = 'draft', glossary_fingerprint = '', reviewed_at = NULL,
                        encoded_text = NULL, base_hash = ''
                    ",
                )
                .map_err(|e| format!("prepare put translation: {e}"))?;
            for entry in entries {
                stmt.execute(params![
                    paper_hash,
                    entry.block_hash,
                    provider_key,
                    model,
                    target_lang,
                    entry.translated_text,
                    now_ms
                ])
                .map_err(|e| format!("put translation: {e}"))?;
            }
        }
        super::reindex_paper_connection(&tx, paper_hash).map_err(|e| e.to_string())?;
        tx.commit()
            .map_err(|e| format!("commit translations: {e}"))?;
        Ok(())
    }

    pub fn clear_translations(&self, paper_hash: Option<&str>) -> Result<(), String> {
        let mut guard = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let conn = guard.transaction().map_err(|e| e.to_string())?;
        conn.execute("INSERT INTO translation_clears VALUES(?1,max(?2,coalesce((SELECT max(updated_at) FROM translations WHERE ?1='' OR paper_hash=?1),0))) ON CONFLICT(paper_hash) DO UPDATE SET updated_at=max(updated_at,excluded.updated_at)",params![paper_hash.unwrap_or("").trim(), super::now_ms()]).map_err(|e|e.to_string())?;
        match paper_hash.map(str::trim).filter(|s| !s.is_empty()) {
            Some(hash) => {
                conn.execute(
                    "DELETE FROM translations WHERE paper_hash = ?1",
                    params![hash],
                )
                .map_err(|e| format!("clear paper translations: {e}"))?;
            }
            None => {
                conn.execute("DELETE FROM translations", [])
                    .map_err(|e| format!("clear all translations: {e}"))?;
            }
        }
        conn.execute("DELETE FROM library_fts WHERE source_kind='translation' AND (?1 IS NULL OR paper_hash=?1)",params![paper_hash.map(str::trim).filter(|s|!s.is_empty())]).map_err(|e|e.to_string())?;
        conn.commit().map_err(|e| e.to_string())
    }

    pub fn get_explanation(&self, cache_key: &str) -> Result<Option<String>, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        conn.query_row(
            "SELECT markdown FROM explanations WHERE cache_key = ?1",
            params![cache_key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("get explanation: {e}"))
    }

    pub fn put_explanation(
        &self,
        cache_key: &str,
        paper_hash: &str,
        markdown: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        conn.execute(
            "
            INSERT INTO explanations (cache_key, paper_hash, markdown, updated_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(cache_key) DO UPDATE SET
                paper_hash = excluded.paper_hash,
                markdown = excluded.markdown,
                updated_at = excluded.updated_at
            ",
            params![cache_key, paper_hash, markdown, now_ms],
        )
        .map_err(|e| format!("put explanation: {e}"))?;
        Ok(())
    }

    #[allow(dead_code)]
    pub fn get_paper_terms(&self, paper_hash: &str) -> Result<HashMap<String, String>, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let mut stmt = conn
            .prepare("SELECT term, translation FROM paper_terms WHERE paper_hash = ?1")
            .map_err(|e| format!("prepare paper_terms: {e}"))?;
        let rows = stmt
            .query_map(params![paper_hash], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("query paper_terms: {e}"))?;
        let mut map = HashMap::new();
        for pair in rows {
            let (k, v) = pair.map_err(|e| format!("row paper_terms: {e}"))?;
            map.insert(k, v);
        }
        Ok(map)
    }

    pub fn put_paper_terms(
        &self,
        paper_hash: &str,
        terms: &[(String, String)],
    ) -> Result<(), String> {
        if terms.is_empty() {
            return Ok(());
        }
        let mut conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
        {
            let mut stmt = tx
                .prepare(
                    "
                    INSERT INTO paper_terms (paper_hash, term, translation, updated_at, origin)
                    SELECT ?1, ?2, ?3, ?4, 'llm'
                    WHERE NOT EXISTS (SELECT 1 FROM paper_terms WHERE paper_hash=?1 AND locked=1
                                      AND lower(trim(term))=lower(trim(?2)))
                    ON CONFLICT(paper_hash, term) DO UPDATE SET
                        translation = excluded.translation, updated_at = excluded.updated_at,
                        origin = 'llm'
                    WHERE paper_terms.locked=0
                    ",
                )
                .map_err(|e| format!("prepare put paper_terms: {e}"))?;
            for (term, translation) in terms {
                stmt.execute(params![paper_hash, term, translation, super::now_ms()])
                    .map_err(|e| format!("put paper_terms: {e}"))?;
            }
        }
        super::reindex_paper_connection(&tx, paper_hash).map_err(|e| e.to_string())?;
        tx.commit()
            .map_err(|e| format!("commit paper_terms: {e}"))?;
        Ok(())
    }

    pub fn export_archive(&self, _include_api_key: bool, now_ms: i64) -> Result<String, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;

        let mut paper_stmt = conn
            .prepare(
                "
                SELECT p.paper_hash, p.file_path, p.file_name, p.sample_id, p.num_pages,
                       p.last_page, p.last_scroll_top, p.scale, p.last_opened_at,
                       (SELECT COUNT(*) FROM pins WHERE pins.paper_hash = p.paper_hash AND deleted_at IS NULL) AS pin_count
                FROM papers p WHERE p.deleted_at IS NULL
                ORDER BY p.last_opened_at DESC
                ",
            )
            .map_err(|e| format!("prepare export papers: {e}"))?;

        let records = paper_stmt
            .query_map([], |row| {
                Ok(PaperRecord {
                    paper_hash: row.get(0)?,
                    file_path: row.get(1)?,
                    file_name: row.get(2)?,
                    sample_id: row.get(3)?,
                    num_pages: row.get(4)?,
                    last_page: row.get(5)?,
                    last_scroll_top: row.get(6)?,
                    scale: row.get(7)?,
                    last_opened_at: row.get(8)?,
                    pin_count: row.get(9)?,
                })
            })
            .map_err(|e| format!("query export papers: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect export papers: {e}"))?;

        let mut pin_stmt = conn
            .prepare("SELECT payload_json FROM pins WHERE paper_hash = ?1 AND deleted_at IS NULL ORDER BY sort_order ASC")
            .map_err(|e| format!("prepare export pins: {e}"))?;
        let mut hl_stmt = conn
            .prepare(
                "SELECT payload_json FROM highlights WHERE paper_hash = ?1 AND deleted_at IS NULL",
            )
            .map_err(|e| format!("prepare export highlights: {e}"))?;

        let mut papers = Vec::with_capacity(records.len());
        for record in records {
            let pins: Vec<Value> = pin_stmt
                .query_map(params![&record.paper_hash], |row| row.get::<_, String>(0))
                .map_err(|e| format!("query export pins: {e}"))?
                .filter_map(|r| r.ok())
                .filter_map(|raw| serde_json::from_str::<Value>(&raw).ok())
                .collect();
            let highlights: Vec<Value> = hl_stmt
                .query_map(params![&record.paper_hash], |row| row.get::<_, String>(0))
                .map_err(|e| format!("query export highlights: {e}"))?
                .filter_map(|r| r.ok())
                .filter_map(|raw| serde_json::from_str::<Value>(&raw).ok())
                .collect();
            papers.push(ArchiveBackupPaper {
                record,
                pins,
                highlights,
            });
        }

        let mut tr_stmt = conn
            .prepare(
                "
                SELECT paper_hash, provider_key, model, target_lang, block_hash, translated_text,
                       encoded_text,stage,glossary_fingerprint,reviewed_at
                FROM translations
                ORDER BY paper_hash ASC, updated_at DESC
                ",
            )
            .map_err(|e| format!("prepare export translations: {e}"))?;
        let translations = tr_stmt
            .query_map([], |row| {
                Ok(ArchiveBackupTranslation {
                    paper_hash: row.get(0)?,
                    provider_key: row.get(1)?,
                    model: row.get(2)?,
                    target_lang: row.get(3)?,
                    block_hash: row.get(4)?,
                    translated_text: row.get(5)?,
                    encoded_text: row.get(6)?,
                    stage: row.get(7)?,
                    glossary_fingerprint: row.get(8)?,
                    reviewed_at: row.get(9)?,
                })
            })
            .map_err(|e| format!("query export translations: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect export translations: {e}"))?;

        let mut kv_map = Map::new();
        let preferences = conn
            .query_row(
                "SELECT value_json FROM kv WHERE key=?",
                [PREFS_KV_KEY],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|raw| {
                serde_json::from_str(&raw)
                    .map(|prefs| crate::credentials::preferences::portable(&prefs))
            })
            .transpose()
            .map_err(|e| format!("Read preferences: {e}"))?;

        for scope in papers
            .iter()
            .map(|p| p.record.paper_hash.as_str())
            .chain(std::iter::once(""))
        {
            let canvas = canvas::read_canvas(&conn, scope).map_err(|e| e.to_string())?;
            kv_map.remove(&format!("canvas.viewport.{scope}"));
            if !canvas.cards.is_empty()
                || !canvas.edges.is_empty()
                || !canvas.groups.is_empty()
                || canvas.viewport.is_some()
            {
                let value = serde_json::to_value(canvas).map_err(|e| e.to_string())?;
                kv_map.insert(format!("canvas.state.{scope}"), value);
            }
        }
        let payload = ArchiveBackupPayload {
            version: 1,
            exported_at: now_ms,
            app: "refpin-desktop".to_string(),
            papers,
            translations,
            preferences,
            kv: if kv_map.is_empty() {
                None
            } else {
                Some(kv_map)
            },
        };

        serde_json::to_string_pretty(&payload).map_err(|e| format!("serialize archive: {e}"))
    }

    pub fn import_archive(&self, json: &str, now_ms: i64) -> Result<ImportArchiveResult, String> {
        self.import_archive_with_credentials(json, now_ms, None)
    }

    pub fn import_archive_with_credentials(
        &self,
        json: &str,
        now_ms: i64,
        vault: Option<&dyn crate::credentials::CredentialVault>,
    ) -> Result<ImportArchiveResult, String> {
        if json.len() > MAX_ARCHIVE_IMPORT_BYTES {
            return Err("Archive backup exceeds 64 MiB safety limit.".to_string());
        }

        let root: Value =
            serde_json::from_str(json).map_err(|e| format!("Invalid archive JSON: {e}"))?;
        let obj = root
            .as_object()
            .ok_or_else(|| "Invalid archive backup format: expected JSON object.".to_string())?;

        let version = obj.get("version").and_then(|v| v.as_u64());
        if version != Some(1) {
            return Err("Invalid archive backup format: unsupported version.".to_string());
        }
        if let Some(app_val) = obj.get("app") {
            if app_val.as_str() != Some("refpin-desktop") {
                return Err("Invalid archive backup format: unexpected app identifier.".to_string());
            }
        }
        let papers_val = obj
            .get("papers")
            .and_then(|v| v.as_array())
            .ok_or_else(|| "Invalid archive backup format: missing papers array.".to_string())?;
        if let Some(tr_val) = obj.get("translations") {
            if !tr_val.is_array() {
                return Err(
                    "Invalid archive backup format: translations must be an array.".to_string(),
                );
            }
        }

        let mut parsed_papers = Vec::with_capacity(papers_val.len());
        for raw_entry in papers_val {
            let entry: ArchiveBackupPaper = serde_json::from_value(raw_entry.clone())
                .map_err(|e| format!("Invalid paper entry in archive: {e}"))?;
            if entry.record.paper_hash.trim().is_empty() || entry.record.file_name.trim().is_empty()
            {
                return Err(
                    "Invalid paper entry in archive: missing paperHash or fileName.".to_string(),
                );
            }
            parsed_papers.push(entry);
        }

        let parsed_translations: Vec<ArchiveBackupTranslation> = match obj.get("translations") {
            Some(Value::Array(items)) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    let tr: ArchiveBackupTranslation = serde_json::from_value(item.clone())
                        .map_err(|e| format!("Invalid translation entry in archive: {e}"))?;
                    if tr.paper_hash.trim().is_empty() || tr.block_hash.trim().is_empty() {
                        continue;
                    }
                    out.push(tr);
                }
                out
            }
            _ => Vec::new(),
        };

        let mut conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;

        let mut papers_imported = 0usize;
        for entry in &parsed_papers {
            let existing_opened: Option<i64> = tx
                .query_row(
                    "SELECT MAX(last_opened_at,COALESCE(deleted_at,0)) FROM papers WHERE paper_hash = ?1",
                    params![&entry.record.paper_hash],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("check existing paper: {e}"))?;

            let should_apply = match existing_opened {
                None => true,
                Some(prev) => entry.record.last_opened_at >= prev,
            };

            if should_apply {
                tx.execute(
                    "
                    INSERT INTO papers (paper_hash, file_path, file_name, sample_id, num_pages, last_page, last_scroll_top, scale, last_opened_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                    ON CONFLICT(paper_hash) DO UPDATE SET
                        file_path = COALESCE(excluded.file_path, papers.file_path),
                        file_name = excluded.file_name,
                        sample_id = COALESCE(excluded.sample_id, papers.sample_id),
                        num_pages = excluded.num_pages,
                        last_page = excluded.last_page,
                        last_scroll_top = excluded.last_scroll_top,
                        scale = excluded.scale,
                        last_opened_at = MAX(excluded.last_opened_at, COALESCE(papers.deleted_at + 1, 0)), deleted_at=NULL
                    ",
                    params![
                        entry.record.paper_hash,
                        entry.record.file_path,
                        entry.record.file_name,
                        entry.record.sample_id,
                        entry.record.num_pages,
                        entry.record.last_page,
                        entry.record.last_scroll_top,
                        entry.record.scale,
                        entry.record.last_opened_at
                    ],
                )
                .map_err(|e| format!("import paper: {e}"))?;

                for (table, rows) in [("pins", &entry.pins), ("highlights", &entry.highlights)] {
                    let items = canvas::json_items(rows);
                    canvas::replace_rows(&tx, table, &entry.record.paper_hash, &items)
                        .map_err(|e| e.to_string())?;
                }
                papers_imported += 1;
            }
        }

        let mut translations_imported = 0usize;
        if !parsed_translations.is_empty() {
            let mut tr_stmt = tx
                .prepare(
                    "
                    INSERT INTO translations (paper_hash, block_hash, provider_key, model, target_lang, translated_text, updated_at,
                        encoded_text,stage,glossary_fingerprint,reviewed_at,base_hash)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, max(?7, coalesce((SELECT max(updated_at)+1 FROM translation_clears WHERE paper_hash IN ('',?1)),0)),
                        ?8,coalesce(?9,'draft'),?10,?11,CASE WHEN ?8 IS NULL THEN '' ELSE lower(hex(randomblob(32))) END)
                    ON CONFLICT(paper_hash, block_hash, provider_key, model, target_lang) DO UPDATE SET
                        translated_text = excluded.translated_text,
                        updated_at = max(translations.updated_at+1,excluded.updated_at),
                        encoded_text=excluded.encoded_text,stage=excluded.stage,glossary_fingerprint=excluded.glossary_fingerprint,
                        reviewed_at=excluded.reviewed_at,base_hash=excluded.base_hash
                    ",
                )
                .map_err(|e| format!("prepare import translation: {e}"))?;
            for tr in &parsed_translations {
                tr_stmt
                    .execute(params![
                        tr.paper_hash,
                        tr.block_hash,
                        tr.provider_key,
                        tr.model,
                        tr.target_lang,
                        tr.translated_text,
                        now_ms,
                        tr.encoded_text,
                        tr.stage,
                        tr.glossary_fingerprint,
                        tr.reviewed_at
                    ])
                    .map_err(|e| format!("insert imported translation: {e}"))?;
                translations_imported += 1;
            }
        }

        let kv = obj.get("kv").and_then(Value::as_object);
        if let Some(incoming) = obj
            .get("preferences")
            .or_else(|| kv.and_then(|k| k.get(PREFS_KV_KEY)))
        {
            let safe = crate::credentials::preferences::portable(incoming);
            // Merge portable fields while preserving this machine's saved service origins.
            let raw = tx
                .query_row(
                    "SELECT value_json FROM kv WHERE key=?",
                    [PREFS_KV_KEY],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or_else(|| "{}".into());
            let mut existing: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            for (k, v) in safe.as_object().unwrap() {
                if let (Some(dst), Some(src)) = (existing[k].as_object_mut(), v.as_object()) {
                    dst.extend(src.clone());
                } else {
                    existing[k] = v.clone();
                }
            }
            tx.execute(
                "INSERT OR REPLACE INTO kv VALUES(?,?)",
                params![PREFS_KV_KEY, existing.to_string()],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(kv) = kv {
            for (k, v) in kv.iter().filter(|(k, _)| k.starts_with("canvas.state.")) {
                tx.execute(
                    "INSERT OR REPLACE INTO kv VALUES(?,?)",
                    params![k, v.to_string()],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        if let Some(vault) = vault {
            for (section, raw) in obj
                .get("preferences")
                .map(|v| (PREFS_KV_KEY, v))
                .into_iter()
                .chain(
                    kv.into_iter()
                        .flat_map(|values| values.iter().map(|(k, v)| (k.as_str(), v)))
                        .filter(|(key, _)| {
                            matches!(*key, PREFS_KV_KEY | "network.proxy" | "llm.scheduler.v1")
                        }),
                )
            {
                let value = if let Some(json) = raw.as_str() {
                    serde_json::from_str(json).map_err(|_| "Invalid legacy settings")?
                } else {
                    raw.clone()
                };
                let mut envelope = serde_json::json!({section:value});
                crate::credentials::preferences::migrate(&mut envelope, vault)
                    .map_err(|e| e.to_string())?;
            }
        }
        canvas::migrate_legacy(&tx, true).map_err(|e| e.to_string())?;
        let mut stmt=tx.prepare("SELECT paper_hash FROM papers UNION SELECT paper_hash FROM translations UNION SELECT ''").map_err(|e|e.to_string())?;
        let scopes = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);
        for scope in scopes {
            super::reindex_paper_connection(&tx, &scope).map_err(|e| e.to_string())?;
        }
        tx.commit()
            .map_err(|e| format!("commit import archive: {e}"))?;
        Ok(ImportArchiveResult {
            papers_imported,
            translations_imported,
        })
    }

    pub fn get_kv(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        conn.query_row(
            "SELECT value_json FROM kv WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("get kv: {e}"))
    }

    pub fn set_kv(&self, key: &str, value_json: &str) -> Result<(), String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        conn.execute(
            "INSERT INTO kv (key, value_json) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![key, value_json],
        )
        .map_err(|e| format!("set kv: {e}"))?;
        Ok(())
    }

    pub fn list_paper_hashes(&self) -> Result<Vec<String>, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        let mut stmt = conn
            .prepare(
                "SELECT paper_hash FROM papers WHERE deleted_at IS NULL ORDER BY paper_hash ASC",
            )
            .map_err(|e| format!("prepare list paper hashes: {e}"))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| format!("query list paper hashes: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect list paper hashes: {e}"))
    }

    #[cfg(test)]
    pub fn pragma_i64(&self, pragma: &str) -> Result<i64, String> {
        let conn = self
            .connection
            .lock()
            .map_err(|e| format!("lock db: {e}"))?;
        conn.query_row(&format!("PRAGMA {pragma}"), [], |row| row.get(0))
            .map_err(|e| format!("pragma {pragma}: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_paper(hash: &str, opened_at: i64) -> PaperRecord {
        PaperRecord {
            paper_hash: hash.to_string(),
            file_path: Some("C:/papers/attention.pdf".to_string()),
            file_name: "attention.pdf".to_string(),
            sample_id: None,
            num_pages: 15,
            last_page: 3,
            last_scroll_top: 120.0,
            scale: 1.25,
            last_opened_at: opened_at,
            pin_count: 0,
        }
    }

    #[test]
    fn initializes_sqlite_pragmas_and_tables() {
        let db = SqliteStorage::open_in_memory().unwrap();
        assert_eq!(
            db.pragma_i64("user_version").unwrap(),
            super::super::SCHEMA_VERSION
        );
        assert_eq!(db.pragma_i64("busy_timeout").unwrap(), 5000);
        assert_eq!(db.pragma_i64("foreign_keys").unwrap(), 1);

        db.put_explanation("k1", "h1", "## Summary\nHello", 1000)
            .unwrap();
        assert_eq!(
            db.get_explanation("k1").unwrap(),
            Some("## Summary\nHello".to_string())
        );

        db.put_paper_terms("h1", &[("MHA".to_string(), "多头注意力".to_string())])
            .unwrap();
        let terms = db.get_paper_terms("h1").unwrap();
        assert_eq!(terms.get("MHA").map(String::as_str), Some("多头注意力"));
    }

    #[test]
    fn clears_translations_per_paper_and_globally() {
        let db = SqliteStorage::open_in_memory().unwrap();
        let entry = vec![TranslationEntryInput {
            block_hash: "b1".to_string(),
            translated_text: "译文".to_string(),
        }];
        db.put_translations("p1", "prov", "model", "zh-CN", &entry, 1)
            .unwrap();
        db.put_translations("p2", "prov", "model", "zh-CN", &entry, 1)
            .unwrap();

        db.clear_translations(Some("p1")).unwrap();
        assert!(db
            .get_translations("p1", "prov", "model", "zh-CN")
            .unwrap()
            .is_empty());
        assert_eq!(
            db.get_translations("p2", "prov", "model", "zh-CN")
                .unwrap()
                .len(),
            1
        );

        db.clear_translations(None).unwrap();
        assert!(db
            .get_translations("p2", "prov", "model", "zh-CN")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn remaps_legacy_paper_and_annotations_in_one_transaction() {
        let db = SqliteStorage::open_in_memory().unwrap();
        db.upsert_paper(&sample_paper("sampled", 1)).unwrap();
        db.connection.lock().unwrap().execute_batch("INSERT INTO pins(paper_hash,id,payload_json) VALUES('sampled','pin','{}');
        INSERT INTO highlights(paper_hash,id,payload_json) VALUES('sampled','highlight','{}');
        INSERT INTO translations(paper_hash,block_hash,provider_key,model,target_lang,translated_text,updated_at) VALUES('sampled','block','provider','model','en','text',123);
        INSERT INTO paper_terms(paper_hash,term,translation,locked,updated_at) VALUES('sampled','term','definition',1,123);
        INSERT INTO explanations VALUES('cache','sampled','analysis',123);
        INSERT INTO layout_zone_cache(paper_hash,page_number,parser_key,render_fingerprint,zones_json,parser_version,source) VALUES('sampled',1,'parser','render','[]','1','external');").unwrap();
        db.upsert_paper(&sample_paper("v2-full", 2)).unwrap();
        db.remap_paper_identity("sampled", "v2-full").unwrap();
        db.remap_paper_identity("sampled", "v2-full").unwrap();
        let conn = db.connection.lock().unwrap();
        for table in [
            "papers",
            "pins",
            "highlights",
            "paper_terms",
            "explanations",
            "translations",
            "layout_zone_cache",
        ] {
            assert_eq!(
                conn.query_row(&format!("SELECT paper_hash FROM {table}"), [], |r| r
                    .get::<_, String>(0))
                    .unwrap(),
                "v2-full"
            );
        }
        assert_eq!(
            conn.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }

    #[test]
    fn exports_and_imports_archive_with_api_key_stripping_and_preservation() {
        let db = SqliteStorage::open_in_memory().unwrap();
        db.upsert_paper(&sample_paper("hash-1", 5000)).unwrap();
        db.save_pins(
            "hash-1",
            &[(
                "pin-1".to_string(),
                r#"{"id":"pin-1","title":"Fig. 1"}"#.to_string(),
            )],
        )
        .unwrap();
        db.save_highlights(
            "hash-1",
            &[(
                "hl-1".to_string(),
                r#"{"id":"hl-1","text":"Attention"}"#.to_string(),
            )],
        )
        .unwrap();
        db.put_translations(
            "hash-1",
            "https://api.deepseek.com/v1",
            "deepseek-chat",
            "zh-CN",
            &[TranslationEntryInput {
                block_hash: "blk-1".to_string(),
                translated_text: "注意力机制".to_string(),
            }],
            5000,
        )
        .unwrap();
        db.set_kv(
            PREFS_KV_KEY,
            r#"{"theme":"dark","translateProfile":{"apiKey":"sk-secret-123","model":"deepseek-chat"}}"#,
        )
        .unwrap();

        // Export without API key strips secret from both preferences and kv
        let safe_json = db.export_archive(false, 9000).unwrap();
        assert!(!safe_json.contains("sk-secret-123"));

        // Legacy include flag cannot export credentials
        let full_json = db.export_archive(true, 9000).unwrap();
        assert!(!full_json.contains("sk-secret-123"));

        // Import into fresh DB with existing local API key preserves local key when backup stripped it
        let target = SqliteStorage::open_in_memory().unwrap();
        target
            .set_kv(
                PREFS_KV_KEY,
                r#"{"theme":"light","translateProfile":{"apiKey":"sk-local-keep","model":"deepseek-chat"}}"#,
            )
            .unwrap();

        let imported = target.import_archive(&safe_json, 9500).unwrap();
        assert_eq!(
            imported,
            ImportArchiveResult {
                papers_imported: 1,
                translations_imported: 1,
            }
        );

        let loaded = target.load_paper_state("hash-1").unwrap();
        assert_eq!(loaded.record.unwrap().pin_count, 1);
        assert_eq!(loaded.pins_json.len(), 1);
        assert_eq!(loaded.highlights_json.len(), 1);
        let trs = target
            .get_translations(
                "hash-1",
                "https://api.deepseek.com/v1",
                "deepseek-chat",
                "zh-CN",
            )
            .unwrap();
        assert_eq!(trs.get("blk-1").map(String::as_str), Some("注意力机制"));

        let prefs_after = target.get_kv(PREFS_KV_KEY).unwrap().unwrap();
        assert!(prefs_after.contains("sk-local-keep"));
        assert!(prefs_after.contains("\"dark\""));

        // Invalid schema rejection
        assert!(target.import_archive("not json", 1).is_err());
        assert!(target
            .import_archive(r#"{"version":2,"papers":[]}"#, 1)
            .is_err());
        assert!(target
            .import_archive(r#"{"version":1,"papers":"bad"}"#, 1)
            .is_err());
    }

    #[test]
    fn imports_all_legacy_credential_slots_into_vault() {
        use crate::credentials::{CredentialSlot::*, CredentialVault, InMemoryCredentialVault};
        let db = SqliteStorage::open_in_memory().unwrap();
        let vault = InMemoryCredentialVault::new();
        let cases = [
            ("apiKey", LlmApiKey),
            ("externalApiKey", ExternalParserToken),
            ("semanticScholarApiKey", SemanticScholarApiKey),
            ("embeddingApiKey", EmbeddingApiKey),
            ("openAlexApiKey", OpenalexApiKey),
            ("webdavPassword", WebdavPassword),
            ("s3AccessKeyId", S3AccessKeyId),
            ("s3SecretAccessKey", S3SecretAccessKey),
            ("syncE2ePassphrase", SyncE2ePassphrase),
            ("proxyUsername", ProxyUsername),
            ("proxyPassword", ProxyPassword),
        ];
        let mut prefs = serde_json::json!({"theme":"dark"});
        for (key, slot) in cases {
            prefs[key] = Value::String(format!("fixture-{}", slot.account_name()));
        }
        let archive = serde_json::json!({"version":1,"papers":[],"preferences":prefs}).to_string();
        db.import_archive_with_credentials(&archive, 123, Some(&vault))
            .unwrap();
        let stored = db.get_kv(PREFS_KV_KEY).unwrap().unwrap();
        let exported = db.export_archive(true, 456).unwrap();
        for (key, slot) in cases {
            assert_eq!(
                vault.get_secret(slot).unwrap().unwrap(),
                format!("fixture-{}", slot.account_name())
            );
            assert!(!stored.contains(key) && !exported.contains(key));
        }
        assert!(!stored.contains("fixture-") && !exported.contains("fixture-"));
    }

    #[test]
    fn export_archive_scrubs_extended_secrets_and_never_exports_sync_credentials() {
        let db = SqliteStorage::open_in_memory().unwrap();
        db.set_kv(
            PREFS_KV_KEY,
            r#"{
                "translateProfile": { "apiKey": "sk-llm-1", "api_key": "sk-llm-2" },
                "layoutParserConfig": {
                    "externalApiKey": "ext-key-1",
                    "external_api_key": "ext-key-2",
                    "externalParserToken": "ext-tok-1",
                    "external_parser_token": "ext-tok-2"
                },
                "cloudSyncConfig": {
                    "webdavPassword": "dav-pass-1",
                    "webdav_password": "dav-pass-2",
                    "syncE2ePassphrase": "e2e-phrase-1",
                    "sync_e2e_passphrase": "e2e-phrase-2",
                    "webdavUrl": "https://dav.example.com/"
                }
            }"#,
        )
        .unwrap();

        let safe_json = db.export_archive(false, 9000).unwrap();
        for secret in [
            "sk-llm-1",
            "sk-llm-2",
            "ext-key-1",
            "ext-key-2",
            "ext-tok-1",
            "ext-tok-2",
            "dav-pass-1",
            "dav-pass-2",
            "e2e-phrase-1",
            "e2e-phrase-2",
        ] {
            assert!(
                !safe_json.contains(secret),
                "safe archive leaked secret: {secret}"
            );
        }
        assert!(!safe_json.contains("webdavPassword"));

        let with_api_key_json = db.export_archive(true, 9000).unwrap();
        assert!(!with_api_key_json.contains("sk-llm-1"));
        assert!(!with_api_key_json.contains("ext-key-1"));
        assert!(!with_api_key_json.contains("ext-tok-1"));
        for sync_secret in ["dav-pass-1", "dav-pass-2", "e2e-phrase-1", "e2e-phrase-2"] {
            assert!(
                !with_api_key_json.contains(sync_secret),
                "archive with include_api_key=true leaked sync secret: {sync_secret}"
            );
        }
    }
}
