use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
}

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

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("create db dir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("open sqlite: {e}"))?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS papers (
                paper_hash TEXT PRIMARY KEY,
                file_path TEXT,
                file_name TEXT NOT NULL,
                sample_id TEXT,
                num_pages INTEGER NOT NULL DEFAULT 0,
                last_page INTEGER NOT NULL DEFAULT 1,
                last_scroll_top REAL NOT NULL DEFAULT 0,
                scale REAL NOT NULL DEFAULT 1.25,
                last_opened_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS pins (
                paper_hash TEXT NOT NULL,
                id TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (paper_hash, id),
                FOREIGN KEY (paper_hash) REFERENCES papers(paper_hash) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS highlights (
                paper_hash TEXT NOT NULL,
                id TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY (paper_hash, id),
                FOREIGN KEY (paper_hash) REFERENCES papers(paper_hash) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS translations (
                paper_hash TEXT NOT NULL,
                block_hash TEXT NOT NULL,
                provider_key TEXT NOT NULL,
                model TEXT NOT NULL,
                target_lang TEXT NOT NULL,
                translated_text TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (paper_hash, block_hash, provider_key, model, target_lang)
            );

            CREATE INDEX IF NOT EXISTS idx_papers_last_opened ON papers(last_opened_at DESC);
            CREATE INDEX IF NOT EXISTS idx_translations_lookup
                ON translations(paper_hash, provider_key, model, target_lang);

            CREATE TABLE IF NOT EXISTS kv (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("init schema: {e}"))?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn list_recent_papers(&self, limit: i64) -> Result<Vec<PaperRecord>, String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let mut stmt = conn
            .prepare(
                "
                SELECT p.paper_hash, p.file_path, p.file_name, p.sample_id, p.num_pages,
                       p.last_page, p.last_scroll_top, p.scale, p.last_opened_at,
                       (SELECT COUNT(*) FROM pins WHERE pins.paper_hash = p.paper_hash) AS pin_count
                FROM papers p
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
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        conn.execute(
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
                last_opened_at = excluded.last_opened_at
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
        Ok(())
    }

    pub fn delete_paper(&self, paper_hash: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        conn.execute("DELETE FROM papers WHERE paper_hash = ?1", params![paper_hash])
            .map_err(|e| format!("delete paper: {e}"))?;
        conn.execute(
            "DELETE FROM translations WHERE paper_hash = ?1",
            params![paper_hash],
        )
        .map_err(|e| format!("delete translations: {e}"))?;
        Ok(())
    }

    pub fn load_paper_state(&self, paper_hash: &str) -> Result<PaperStatePayload, String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let record = conn
            .query_row(
                "
                SELECT p.paper_hash, p.file_path, p.file_name, p.sample_id, p.num_pages,
                       p.last_page, p.last_scroll_top, p.scale, p.last_opened_at,
                       (SELECT COUNT(*) FROM pins WHERE pins.paper_hash = p.paper_hash) AS pin_count
                FROM papers p
                WHERE p.paper_hash = ?1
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
            .prepare("SELECT payload_json FROM pins WHERE paper_hash = ?1 ORDER BY sort_order ASC")
            .map_err(|e| format!("prepare pins: {e}"))?;
        let pins_json = pin_stmt
            .query_map(params![paper_hash], |row| row.get::<_, String>(0))
            .map_err(|e| format!("query pins: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect pins: {e}"))?;

        let mut hl_stmt = conn
            .prepare("SELECT payload_json FROM highlights WHERE paper_hash = ?1")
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
        let mut conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
        tx.execute("DELETE FROM pins WHERE paper_hash = ?1", params![paper_hash])
            .map_err(|e| format!("clear pins: {e}"))?;
        {
            let mut stmt = tx
                .prepare("INSERT INTO pins (paper_hash, id, payload_json, sort_order) VALUES (?1, ?2, ?3, ?4)")
                .map_err(|e| format!("prepare insert pin: {e}"))?;
            for (idx, (id, payload)) in items.iter().enumerate() {
                stmt.execute(params![paper_hash, id, payload, idx as i64])
                    .map_err(|e| format!("insert pin: {e}"))?;
            }
        }
        tx.commit().map_err(|e| format!("commit pins: {e}"))?;
        Ok(())
    }

    pub fn save_highlights(
        &self,
        paper_hash: &str,
        items: &[(String, String)],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
        tx.execute(
            "DELETE FROM highlights WHERE paper_hash = ?1",
            params![paper_hash],
        )
        .map_err(|e| format!("clear highlights: {e}"))?;
        {
            let mut stmt = tx
                .prepare("INSERT INTO highlights (paper_hash, id, payload_json) VALUES (?1, ?2, ?3)")
                .map_err(|e| format!("prepare insert highlight: {e}"))?;
            for (id, payload) in items {
                stmt.execute(params![paper_hash, id, payload])
                    .map_err(|e| format!("insert highlight: {e}"))?;
            }
        }
        tx.commit().map_err(|e| format!("commit highlights: {e}"))?;
        Ok(())
    }

    pub fn get_translations(
        &self,
        paper_hash: &str,
        provider_key: &str,
        model: &str,
        target_lang: &str,
    ) -> Result<HashMap<String, String>, String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let mut stmt = conn
            .prepare(
                "
                SELECT block_hash, translated_text
                FROM translations
                WHERE paper_hash = ?1 AND provider_key = ?2 AND model = ?3 AND target_lang = ?4
                ",
            )
            .map_err(|e| format!("prepare translations: {e}"))?;

        let rows = stmt
            .query_map(params![paper_hash, provider_key, model, target_lang], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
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
        let mut conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
        {
            let mut stmt = tx
                .prepare(
                    "
                    INSERT INTO translations (paper_hash, block_hash, provider_key, model, target_lang, translated_text, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                    ON CONFLICT(paper_hash, block_hash, provider_key, model, target_lang) DO UPDATE SET
                        translated_text = excluded.translated_text,
                        updated_at = excluded.updated_at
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
        tx.commit().map_err(|e| format!("commit translations: {e}"))?;
        Ok(())
    }

    pub fn get_kv(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        conn.query_row(
            "SELECT value_json FROM kv WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("get kv: {e}"))
    }

    pub fn set_kv(&self, key: &str, value_json: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        conn.execute(
            "INSERT INTO kv (key, value_json) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![key, value_json],
        )
        .map_err(|e| format!("set kv: {e}"))?;
        Ok(())
    }
}
