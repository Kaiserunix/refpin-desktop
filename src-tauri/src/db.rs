use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

const MAX_ARCHIVE_IMPORT_BYTES: usize = 64 * 1024 * 1024;
const PREFS_KV_KEY: &str = "preferences.v1";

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

fn is_always_stripped_secret_key(key: &str) -> bool {
    matches!(
        key,
        "webdavPassword"
            | "webdav_password"
            | "syncE2ePassphrase"
            | "sync_e2e_passphrase"
    )
}

fn is_api_secret_key(key: &str) -> bool {
    matches!(
        key,
        "apiKey"
            | "api_key"
            | "externalApiKey"
            | "external_api_key"
            | "externalParserToken"
            | "external_parser_token"
    )
}

fn strip_secrets_recursive(value: &mut Value, strip_api_keys: bool) {
    match value {
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if is_always_stripped_secret_key(k) || (strip_api_keys && is_api_secret_key(k)) {
                    *v = Value::String(String::new());
                } else {
                    strip_secrets_recursive(v, strip_api_keys);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_secrets_recursive(item, strip_api_keys);
            }
        }
        _ => {}
    }
}

fn merge_preferences_preserving_local_api_key(existing: Option<Value>, incoming: Value) -> Value {
    let existing_key = existing
        .as_ref()
        .and_then(|v| v.pointer("/translateProfile/apiKey"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut merged = incoming;
    if let Some(local_key) = existing_key {
        let incoming_key_empty = merged
            .pointer("/translateProfile/apiKey")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().is_empty())
            .unwrap_or(true);
        if incoming_key_empty {
            if let Some(tp) = merged
                .as_object_mut()
                .and_then(|obj| obj.get_mut("translateProfile"))
                .and_then(|v| v.as_object_mut())
            {
                tp.insert("apiKey".to_string(), Value::String(local_key));
            }
        }
    }
    merged
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("create db dir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("open sqlite: {e}"))?;
        Self::init_connection(conn)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| format!("open memory sqlite: {e}"))?;
        Self::init_connection(conn)
    }

    fn init_connection(conn: Connection) -> Result<Self, String> {
        conn.execute_batch(
            "
            PRAGMA busy_timeout = 5000;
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

            CREATE TABLE IF NOT EXISTS explanations (
                cache_key TEXT PRIMARY KEY,
                paper_hash TEXT NOT NULL,
                markdown TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS paper_terms (
                paper_hash TEXT NOT NULL,
                term TEXT NOT NULL,
                translation TEXT NOT NULL,
                PRIMARY KEY (paper_hash, term)
            );

            CREATE INDEX IF NOT EXISTS idx_papers_last_opened ON papers(last_opened_at DESC);
            CREATE INDEX IF NOT EXISTS idx_translations_lookup
                ON translations(paper_hash, provider_key, model, target_lang);
            CREATE INDEX IF NOT EXISTS idx_explanations_paper ON explanations(paper_hash);

            CREATE TABLE IF NOT EXISTS kv (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("init schema: {e}"))?;

        let current_version: i32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|e| format!("read user_version: {e}"))?;
        if current_version < 2 {
            conn.execute_batch("PRAGMA user_version = 2;")
                .map_err(|e| format!("set user_version = 2: {e}"))?;
        }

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
        let mut conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
        tx.execute("DELETE FROM papers WHERE paper_hash = ?1", params![paper_hash])
            .map_err(|e| format!("delete paper: {e}"))?;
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
        tx.commit().map_err(|e| format!("commit delete paper: {e}"))?;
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

    pub fn clear_translations(&self, paper_hash: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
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
        Ok(())
    }

    pub fn get_explanation(&self, cache_key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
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
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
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
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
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

    #[allow(dead_code)]
    pub fn put_paper_terms(
        &self,
        paper_hash: &str,
        terms: &[(String, String)],
    ) -> Result<(), String> {
        if terms.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
        {
            let mut stmt = tx
                .prepare(
                    "
                    INSERT INTO paper_terms (paper_hash, term, translation)
                    VALUES (?1, ?2, ?3)
                    ON CONFLICT(paper_hash, term) DO UPDATE SET
                        translation = excluded.translation
                    ",
                )
                .map_err(|e| format!("prepare put paper_terms: {e}"))?;
            for (term, translation) in terms {
                stmt.execute(params![paper_hash, term, translation])
                    .map_err(|e| format!("put paper_terms: {e}"))?;
            }
        }
        tx.commit().map_err(|e| format!("commit paper_terms: {e}"))?;
        Ok(())
    }

    pub fn export_archive(&self, include_api_key: bool, now_ms: i64) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;

        let mut paper_stmt = conn
            .prepare(
                "
                SELECT p.paper_hash, p.file_path, p.file_name, p.sample_id, p.num_pages,
                       p.last_page, p.last_scroll_top, p.scale, p.last_opened_at,
                       (SELECT COUNT(*) FROM pins WHERE pins.paper_hash = p.paper_hash) AS pin_count
                FROM papers p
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
            .prepare("SELECT payload_json FROM pins WHERE paper_hash = ?1 ORDER BY sort_order ASC")
            .map_err(|e| format!("prepare export pins: {e}"))?;
        let mut hl_stmt = conn
            .prepare("SELECT payload_json FROM highlights WHERE paper_hash = ?1")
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
                SELECT paper_hash, provider_key, model, target_lang, block_hash, translated_text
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
                })
            })
            .map_err(|e| format!("query export translations: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect export translations: {e}"))?;

        let mut kv_stmt = conn
            .prepare("SELECT key, value_json FROM kv ORDER BY key ASC")
            .map_err(|e| format!("prepare export kv: {e}"))?;
        let kv_rows = kv_stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("query export kv: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect export kv: {e}"))?;

        let mut kv_map = Map::new();
        let mut preferences: Option<Value> = None;
        for (k, raw_json) in kv_rows {
            let mut val = serde_json::from_str::<Value>(&raw_json)
                .unwrap_or(Value::String(raw_json));
            strip_secrets_recursive(&mut val, !include_api_key);
            if k == PREFS_KV_KEY {
                preferences = Some(val.clone());
            }
            kv_map.insert(k, val);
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

        let mut conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;

        let mut papers_imported = 0usize;
        for entry in &parsed_papers {
            let existing_opened: Option<i64> = tx
                .query_row(
                    "SELECT last_opened_at FROM papers WHERE paper_hash = ?1",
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
                        last_opened_at = excluded.last_opened_at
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

                tx.execute(
                    "DELETE FROM pins WHERE paper_hash = ?1",
                    params![&entry.record.paper_hash],
                )
                .map_err(|e| format!("clear imported pins: {e}"))?;
                {
                    let mut pin_stmt = tx
                        .prepare("INSERT INTO pins (paper_hash, id, payload_json, sort_order) VALUES (?1, ?2, ?3, ?4)")
                        .map_err(|e| format!("prepare import pin: {e}"))?;
                    for (idx, pin_val) in entry.pins.iter().enumerate() {
                        let Some(id) = pin_val.get("id").and_then(|v| v.as_str()) else {
                            continue;
                        };
                        let payload_json = serde_json::to_string(pin_val)
                            .map_err(|e| format!("serialize pin: {e}"))?;
                        pin_stmt
                            .execute(params![
                                &entry.record.paper_hash,
                                id,
                                payload_json,
                                idx as i64
                            ])
                            .map_err(|e| format!("insert imported pin: {e}"))?;
                    }
                }

                tx.execute(
                    "DELETE FROM highlights WHERE paper_hash = ?1",
                    params![&entry.record.paper_hash],
                )
                .map_err(|e| format!("clear imported highlights: {e}"))?;
                {
                    let mut hl_stmt = tx
                        .prepare(
                            "INSERT INTO highlights (paper_hash, id, payload_json) VALUES (?1, ?2, ?3)",
                        )
                        .map_err(|e| format!("prepare import highlight: {e}"))?;
                    for hl_val in &entry.highlights {
                        let Some(id) = hl_val.get("id").and_then(|v| v.as_str()) else {
                            continue;
                        };
                        let payload_json = serde_json::to_string(hl_val)
                            .map_err(|e| format!("serialize highlight: {e}"))?;
                        hl_stmt
                            .execute(params![&entry.record.paper_hash, id, payload_json])
                            .map_err(|e| format!("insert imported highlight: {e}"))?;
                    }
                }

                papers_imported += 1;
            }
        }

        let mut translations_imported = 0usize;
        if !parsed_translations.is_empty() {
            let mut tr_stmt = tx
                .prepare(
                    "
                    INSERT INTO translations (paper_hash, block_hash, provider_key, model, target_lang, translated_text, updated_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                    ON CONFLICT(paper_hash, block_hash, provider_key, model, target_lang) DO UPDATE SET
                        translated_text = excluded.translated_text,
                        updated_at = excluded.updated_at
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
                        now_ms
                    ])
                    .map_err(|e| format!("insert imported translation: {e}"))?;
                translations_imported += 1;
            }
        }

        let existing_prefs_val: Option<Value> = tx
            .query_row(
                "SELECT value_json FROM kv WHERE key = ?1",
                params![PREFS_KV_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| format!("read existing prefs: {e}"))?
            .and_then(|raw| serde_json::from_str(&raw).ok());

        let mut handled_prefs = false;
        if let Some(prefs) = obj.get("preferences").filter(|v| v.is_object()) {
            let merged =
                merge_preferences_preserving_local_api_key(existing_prefs_val.clone(), prefs.clone());
            let raw = serde_json::to_string(&merged)
                .map_err(|e| format!("serialize imported prefs: {e}"))?;
            tx.execute(
                "INSERT INTO kv (key, value_json) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params![PREFS_KV_KEY, raw],
            )
            .map_err(|e| format!("import prefs kv: {e}"))?;
            handled_prefs = true;
        }

        if let Some(kv_obj) = obj.get("kv").and_then(|v| v.as_object()) {
            let mut kv_stmt = tx
                .prepare(
                    "INSERT INTO kv (key, value_json) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                )
                .map_err(|e| format!("prepare import kv: {e}"))?;
            for (k, v) in kv_obj {
                if k == PREFS_KV_KEY {
                    if handled_prefs {
                        continue;
                    }
                    let merged = merge_preferences_preserving_local_api_key(
                        existing_prefs_val.clone(),
                        v.clone(),
                    );
                    let raw = serde_json::to_string(&merged)
                        .map_err(|e| format!("serialize kv prefs: {e}"))?;
                    kv_stmt
                        .execute(params![k, raw])
                        .map_err(|e| format!("import kv prefs: {e}"))?;
                } else {
                    let raw = serde_json::to_string(v)
                        .map_err(|e| format!("serialize kv entry: {e}"))?;
                    kv_stmt
                        .execute(params![k, raw])
                        .map_err(|e| format!("import kv entry: {e}"))?;
                }
            }
        }

        tx.commit().map_err(|e| format!("commit import archive: {e}"))?;
        Ok(ImportArchiveResult {
            papers_imported,
            translations_imported,
        })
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

    pub fn list_paper_hashes(&self) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
        let mut stmt = conn
            .prepare("SELECT paper_hash FROM papers ORDER BY paper_hash ASC")
            .map_err(|e| format!("prepare list paper hashes: {e}"))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| format!("query list paper hashes: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("collect list paper hashes: {e}"))
    }

    #[cfg(test)]
    pub fn pragma_i64(&self, pragma: &str) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| format!("lock db: {e}"))?;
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
    fn initializes_sqlite_v2_pragmas_and_tables() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.pragma_i64("user_version").unwrap(), 2);
        assert_eq!(db.pragma_i64("busy_timeout").unwrap(), 5000);
        assert_eq!(db.pragma_i64("foreign_keys").unwrap(), 1);

        db.put_explanation("k1", "h1", "## Summary\nHello", 1000).unwrap();
        assert_eq!(
            db.get_explanation("k1").unwrap(),
            Some("## Summary\nHello".to_string())
        );

        db.put_paper_terms(
            "h1",
            &[("MHA".to_string(), "多头注意力".to_string())],
        )
        .unwrap();
        let terms = db.get_paper_terms("h1").unwrap();
        assert_eq!(terms.get("MHA").map(String::as_str), Some("多头注意力"));
    }

    #[test]
    fn clears_translations_per_paper_and_globally() {
        let db = Database::open_in_memory().unwrap();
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
    fn exports_and_imports_archive_with_api_key_stripping_and_preservation() {
        let db = Database::open_in_memory().unwrap();
        db.upsert_paper(&sample_paper("hash-1", 5000)).unwrap();
        db.save_pins(
            "hash-1",
            &[("pin-1".to_string(), r#"{"id":"pin-1","title":"Fig. 1"}"#.to_string())],
        )
        .unwrap();
        db.save_highlights(
            "hash-1",
            &[("hl-1".to_string(), r#"{"id":"hl-1","text":"Attention"}"#.to_string())],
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

        // Export with API key includes secret
        let full_json = db.export_archive(true, 9000).unwrap();
        assert!(full_json.contains("sk-secret-123"));

        // Import into fresh DB with existing local API key preserves local key when backup stripped it
        let target = Database::open_in_memory().unwrap();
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
            .get_translations("hash-1", "https://api.deepseek.com/v1", "deepseek-chat", "zh-CN")
            .unwrap();
        assert_eq!(trs.get("blk-1").map(String::as_str), Some("注意力机制"));

        let prefs_after = target.get_kv(PREFS_KV_KEY).unwrap().unwrap();
        assert!(prefs_after.contains("sk-local-keep"));
        assert!(prefs_after.contains("\"dark\""));

        // Invalid schema rejection
        assert!(target.import_archive("not json", 1).is_err());
        assert!(target.import_archive(r#"{"version":2,"papers":[]}"#, 1).is_err());
        assert!(target.import_archive(r#"{"version":1,"papers":"bad"}"#, 1).is_err());
    }

    #[test]
    fn export_archive_scrubs_extended_secrets_and_never_exports_sync_credentials() {
        let db = Database::open_in_memory().unwrap();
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
        assert!(safe_json.contains("https://dav.example.com/"));

        let with_api_key_json = db.export_archive(true, 9000).unwrap();
        assert!(with_api_key_json.contains("sk-llm-1"));
        assert!(with_api_key_json.contains("ext-key-1"));
        assert!(with_api_key_json.contains("ext-tok-1"));
        for sync_secret in ["dav-pass-1", "dav-pass-2", "e2e-phrase-1", "e2e-phrase-2"] {
            assert!(
                !with_api_key_json.contains(sync_secret),
                "archive with include_api_key=true leaked sync secret: {sync_secret}"
            );
        }
    }
}
