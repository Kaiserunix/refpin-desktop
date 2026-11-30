pub(crate) mod terminology;
mod timestamps;
mod translations;
pub use translations::{DraftEntry, PolishEntry, TranslationCacheKey, TranslationRecord};
pub(crate) mod transfer;
pub(crate) use timestamps::legacy_timestamps;
mod canvas;
mod layout_cache;
pub(crate) mod migrations;
pub use layout_cache::LayoutCacheKey;
#[cfg(test)]
mod canvas_pages_tests;
mod pages;
mod papers;
pub(crate) mod retrieval;
use crate::schema::{FullTextSearchHitDto, PaperTermRecordDto};
use crate::{BackendError, BackendResult};
pub(crate) use canvas::merge_legacy_canvases;
pub use canvas::CanvasState;
pub use migrations::SCHEMA_VERSION;
pub use pages::{PageHit, PageInput};
pub use papers::{ImportArchiveResult, PaperRecord, PaperStatePayload, TranslationEntryInput};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub(crate) fn configure_connection(connection: &Connection) -> BackendResult<()> {
    connection
        .execute_batch("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;")
        .map_err(sqlite_io("configure SQLite connection"))
}

pub trait PaperTermsStore: Send + Sync {
    fn list_paper_terms(&self, paper_hash: &str) -> BackendResult<Vec<PaperTermRecordDto>>;
    fn upsert_paper_term(&self, record: &PaperTermRecordDto) -> BackendResult<()>;
    fn delete_paper_term(&self, paper_hash: &str, term: &str) -> BackendResult<()>;
}

pub trait FullTextSearchStore: Send + Sync {
    fn reindex_paper(&self, paper_hash: &str) -> BackendResult<()>;
    fn search_library(&self, query: &str, limit: usize)
        -> BackendResult<Vec<FullTextSearchHitDto>>;
}

pub struct SqliteStorage {
    connection: Mutex<Connection>,
    db_path: Option<PathBuf>,
}

impl SqliteStorage {
    pub fn open(path: impl AsRef<Path>) -> BackendResult<Self> {
        let path = path.as_ref();
        if let Some(parent) = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)
                .map_err(|error| BackendError::Io(format!("create database directory: {error}")))?;
        }
        let connection = Connection::open(path)
            .map_err(|error| BackendError::Io(format!("open sqlite database: {error}")))?;
        let db_path = connection
            .path()
            .filter(|p| !p.is_empty())
            .map(PathBuf::from);
        Self::initialize(connection, db_path)
    }

    pub fn open_in_memory() -> BackendResult<Self> {
        let connection = Connection::open_in_memory()
            .map_err(|error| BackendError::Io(format!("open in-memory sqlite: {error}")))?;
        Self::from_connection(connection)
    }

    pub fn from_connection(connection: Connection) -> BackendResult<Self> {
        Self::initialize(connection, None)
    }

    fn initialize(mut connection: Connection, db_path: Option<PathBuf>) -> BackendResult<Self> {
        migrations::initialize(&mut connection)?;
        terminology::seed(&mut connection)?;
        Ok(Self {
            connection: Mutex::new(connection),
            db_path,
        })
    }

    pub(crate) fn with_reader<T>(
        &self,
        read: impl FnOnce(&Connection) -> BackendResult<T>,
    ) -> BackendResult<T> {
        if let Some(path) = &self.db_path {
            let reader = Connection::open_with_flags(
                path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .map_err(sqlite_io("open SQLite reader"))?;
            reader
                .execute_batch("PRAGMA busy_timeout=5000; PRAGMA query_only=ON;")
                .map_err(sqlite_io("configure SQLite reader"))?;
            read(&reader)
        } else {
            let connection = self.lock_connection()?;
            read(&connection)
        }
    }

    pub(crate) fn lock_connection(&self) -> BackendResult<MutexGuard<'_, Connection>> {
        self.connection
            .lock()
            .map_err(|_| BackendError::Io("sqlite connection lock poisoned".to_string()))
    }
}

impl PaperTermsStore for SqliteStorage {
    fn list_paper_terms(&self, paper_hash: &str) -> BackendResult<Vec<PaperTermRecordDto>> {
        validate_nonblank("paper hash", paper_hash)?;
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT paper_hash, term, translation, locked, updated_at, origin
                 FROM paper_terms WHERE paper_hash = ?1 ORDER BY term COLLATE NOCASE",
            )
            .map_err(sqlite_io("prepare paper terms query"))?;
        let rows = statement
            .query_map(params![paper_hash], |row| {
                Ok(PaperTermRecordDto {
                    paper_hash: row.get(0)?,
                    term: row.get(1)?,
                    translation: row.get(2)?,
                    locked: row.get::<_, i64>(3)? != 0,
                    updated_at: row.get(4)?,
                    origin: row.get(5)?,
                })
            })
            .map_err(sqlite_io("query paper terms"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(sqlite_io("read paper terms"))
    }

    fn upsert_paper_term(&self, record: &PaperTermRecordDto) -> BackendResult<()> {
        validate_nonblank("paper hash", &record.paper_hash)?;
        validate_nonblank("term", &record.term)?;
        if record.origin.as_deref() == Some("llm") {
            return self
                .put_paper_terms(
                    &record.paper_hash,
                    &[(record.term.clone(), record.translation.clone())],
                )
                .map_err(BackendError::Io);
        }
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction()
            .map_err(sqlite_io("start paper term transaction"))?;
        if !record.locked {
            transaction.execute("INSERT INTO term_deletions(paper_hash,term,updated_at)
                SELECT paper_hash,term,max(updated_at,?3) FROM paper_terms WHERE paper_hash=?1 AND term=?2 AND locked=1
                ON CONFLICT(paper_hash,term) DO UPDATE SET updated_at=max(updated_at,excluded.updated_at)",
                params![record.paper_hash, record.term,record.updated_at]).map_err(sqlite_io("record unlocked term"))?;
        }
        transaction
            .execute(
                "INSERT INTO paper_terms (paper_hash, term, translation, locked, updated_at, origin)
                 VALUES (?1, ?2, ?3, ?4, max(?5,coalesce((SELECT updated_at+1 FROM term_deletions WHERE paper_hash=?1 AND term=?2),0)), 'user')
                 ON CONFLICT(paper_hash, term) DO UPDATE SET
                    translation = excluded.translation,
                    locked = excluded.locked,
                    origin = 'user',
                    updated_at = excluded.updated_at",
                params![
                    record.paper_hash,
                    record.term,
                    record.translation,
                    i64::from(record.locked),
                    record.updated_at
                ],
            )
            .map_err(sqlite_io("upsert paper term"))?;
        reindex_paper_connection(&transaction, &record.paper_hash)?;
        transaction
            .commit()
            .map_err(sqlite_io("commit paper term transaction"))
    }

    fn delete_paper_term(&self, paper_hash: &str, term: &str) -> BackendResult<()> {
        validate_nonblank("paper hash", paper_hash)?;
        validate_nonblank("term", term)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction()
            .map_err(sqlite_io("start paper term transaction"))?;
        transaction.execute("INSERT INTO term_deletions SELECT paper_hash,term,max(?3,updated_at) FROM paper_terms WHERE paper_hash=?1 AND term=?2 AND locked=1 ON CONFLICT(paper_hash,term) DO UPDATE SET updated_at=max(updated_at,excluded.updated_at)",params![paper_hash,term,now_ms()]).map_err(sqlite_io("record deleted term"))?;
        transaction
            .execute(
                "DELETE FROM paper_terms WHERE paper_hash = ?1 AND term = ?2",
                params![paper_hash, term],
            )
            .map_err(sqlite_io("delete paper term"))?;
        reindex_paper_connection(&transaction, paper_hash)?;
        transaction
            .commit()
            .map_err(sqlite_io("commit paper term transaction"))
    }
}

impl FullTextSearchStore for SqliteStorage {
    fn reindex_paper(&self, paper_hash: &str) -> BackendResult<()> {
        validate_nonblank("paper hash", paper_hash)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction()
            .map_err(sqlite_io("start full-text reindex transaction"))?;
        reindex_paper_connection(&transaction, paper_hash)?;
        transaction
            .commit()
            .map_err(sqlite_io("commit full-text reindex transaction"))
    }

    fn search_library(
        &self,
        query: &str,
        limit: usize,
    ) -> BackendResult<Vec<FullTextSearchHitDto>> {
        let match_query = sanitize_fts_query(query)?;
        if limit == 0 {
            return Ok(Vec::new());
        }
        self.with_reader(|connection| {
            let mut statement = connection
                .prepare_cached(&format!(
                    "SELECT * FROM (SELECT paper_hash, file_name, source_kind,
                        CASE WHEN page_number = '' THEN NULL ELSE CAST(page_number AS INTEGER) END,
                        snippet(library_fts, 4, '<b>', '</b>', '…', 24), rank AS score
                 FROM library_fts
                 WHERE library_fts MATCH ?1
                 ORDER BY rank LIMIT ?2) UNION ALL SELECT * FROM ({}) ORDER BY score LIMIT ?2",
                    pages::SEARCH
                ))
                .map_err(sqlite_io("prepare full-text search"))?;
            let rows = statement
                .query_map(
                    params![match_query, limit.min(i64::MAX as usize) as i64],
                    |row| {
                        let page: Option<i64> = row.get(3)?;
                        Ok(FullTextSearchHitDto {
                            paper_hash: row.get(0)?,
                            file_name: row.get(1)?,
                            source_kind: row.get(2)?,
                            page_number: page.and_then(|value| u32::try_from(value).ok()),
                            snippet: collapse_cjk_spacing(&row.get::<_, String>(4)?),
                        })
                    },
                )
                .map_err(|error| {
                    BackendError::InvalidInput(format!("invalid search query: {error}"))
                })?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(sqlite_io("read full-text search results"))
        })
    }
}

pub(crate) fn reindex_paper_connection(
    connection: &Connection,
    paper_hash: &str,
) -> BackendResult<()> {
    connection
        .execute(
            "DELETE FROM library_fts WHERE paper_hash = ?1",
            params![paper_hash],
        )
        .map_err(sqlite_io("clear full-text index"))?;
    if connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM papers WHERE paper_hash=? AND deleted_at IS NOT NULL)",
            [paper_hash],
            |r| r.get::<_, bool>(0),
        )
        .map_err(sqlite_io("check paper tombstone"))?
    {
        return Ok(());
    }
    let file_name = connection
        .query_row(
            "SELECT file_name FROM papers WHERE paper_hash = ?1",
            params![paper_hash],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(sqlite_io("read paper for full-text indexing"))?
        .unwrap_or_default();
    if !file_name.is_empty() {
        insert_fts(
            connection, paper_hash, &file_name, "paper", None, &file_name,
        )?;
    }

    let mut translations = connection
        .prepare("SELECT translated_text FROM translations WHERE paper_hash = ?1")
        .map_err(sqlite_io("prepare translation indexing"))?;
    let translation_rows = translations
        .query_map(params![paper_hash], |row| row.get::<_, String>(0))
        .map_err(sqlite_io("query translations for indexing"))?;
    for text in translation_rows {
        let text = text.map_err(sqlite_io("read translation for indexing"))?;
        if text.trim().is_empty() {
            continue;
        }
        insert_fts(
            connection,
            paper_hash,
            &file_name,
            "translation",
            None,
            &text,
        )?;
    }

    index_json_rows(
        connection,
        paper_hash,
        &file_name,
        "highlight",
        "SELECT payload_json FROM highlights WHERE paper_hash = ?1 AND deleted_at IS NULL",
        &["text", "note"],
    )?;
    index_json_rows(
        connection,
        paper_hash,
        &file_name,
        "pin",
        "SELECT payload_json FROM pins WHERE paper_hash = ?1 AND deleted_at IS NULL",
        &["title", "subtitle", "textPreview", "noteText"],
    )?;

    canvas::index_canvas(connection, paper_hash, &file_name)?;
    let mut terms = connection
        .prepare("SELECT term, translation FROM paper_terms WHERE paper_hash = ?1")
        .map_err(sqlite_io("prepare term indexing"))?;
    let term_rows = terms
        .query_map(params![paper_hash], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(sqlite_io("query terms for indexing"))?;
    for row in term_rows {
        let (term, translation) = row.map_err(sqlite_io("read term for indexing"))?;
        insert_fts(
            connection,
            paper_hash,
            &file_name,
            "term",
            None,
            &format!("{term} {translation}"),
        )?;
    }
    Ok(())
}

fn index_json_rows(
    connection: &Connection,
    paper_hash: &str,
    file_name: &str,
    source_kind: &str,
    sql: &str,
    text_keys: &[&str],
) -> BackendResult<()> {
    let mut statement = connection
        .prepare(sql)
        .map_err(sqlite_io("prepare JSON indexing"))?;
    let rows = statement
        .query_map(params![paper_hash], |row| row.get::<_, String>(0))
        .map_err(sqlite_io("query JSON rows for indexing"))?;
    for raw in rows {
        let raw = raw.map_err(sqlite_io("read JSON row for indexing"))?;
        let Ok(value) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let mut texts = Vec::new();
        collect_named_strings(&value, text_keys, &mut texts);
        if texts.is_empty() {
            continue;
        }
        let page = find_page_number(&value);
        insert_fts(
            connection,
            paper_hash,
            file_name,
            source_kind,
            page,
            &texts.join(" "),
        )?;
    }
    Ok(())
}

fn collect_named_strings(value: &Value, keys: &[&str], output: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                if keys.contains(&key.as_str()) {
                    if let Some(text) = child.as_str().filter(|text| !text.trim().is_empty()) {
                        output.push(text.to_string());
                    }
                }
                collect_named_strings(child, keys, output);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_named_strings(item, keys, output);
            }
        }
        _ => {}
    }
}

fn find_page_number(value: &Value) -> Option<u32> {
    match value {
        Value::Object(map) => {
            for key in ["pageNumber", "page_number", "page"] {
                if let Some(page) = map
                    .get(key)
                    .and_then(Value::as_u64)
                    .and_then(|page| u32::try_from(page).ok())
                {
                    return Some(page);
                }
            }
            map.values().find_map(find_page_number)
        }
        Value::Array(items) => items.iter().find_map(find_page_number),
        _ => None,
    }
}

fn insert_fts(
    connection: &Connection,
    paper_hash: &str,
    file_name: &str,
    source_kind: &str,
    page_number: Option<u32>,
    snippet: &str,
) -> BackendResult<()> {
    let tokenized_snippet = tokenize_for_fts(snippet);
    connection
        .execute(
            "INSERT INTO library_fts
                (paper_hash, file_name, source_kind, page_number, snippet)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                paper_hash,
                file_name,
                source_kind,
                page_number.map(|page| page.to_string()).unwrap_or_default(),
                tokenized_snippet
            ],
        )
        .map_err(sqlite_io("insert full-text index row"))?;
    Ok(())
}

fn sanitize_fts_query(query: &str) -> BackendResult<String> {
    if query.contains('\0') {
        return Err(BackendError::InvalidInput(
            "search query contains a null byte".to_string(),
        ));
    }
    if query.len() > 1024 {
        return Err(BackendError::InvalidInput(
            "search query exceeds 1024 bytes".to_string(),
        ));
    }
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(BackendError::InvalidInput(
            "search query must not be blank".to_string(),
        ));
    }
    if !trimmed.chars().any(char::is_alphanumeric) {
        return Err(BackendError::InvalidInput(
            "search query contains no searchable text".to_string(),
        ));
    }
    let tokenized_parts = trimmed
        .split_whitespace()
        .map(tokenize_for_fts)
        .filter(|part| part.chars().any(char::is_alphanumeric))
        .collect::<Vec<_>>();
    if tokenized_parts.is_empty() {
        return Err(BackendError::InvalidInput(
            "search query contains no searchable text".to_string(),
        ));
    }
    let token_count = tokenized_parts
        .iter()
        .map(|part| count_fts_tokens(part))
        .fold(0usize, usize::saturating_add);
    if token_count > 32 {
        return Err(BackendError::InvalidInput(
            "search query exceeds 32 tokens".to_string(),
        ));
    }
    let phrases = tokenized_parts
        .into_iter()
        .map(|part| format!("\"{}\"", part.replace('"', "\"\"")))
        .collect::<Vec<_>>();
    Ok(phrases.join(" AND "))
}

fn count_fts_tokens(text: &str) -> usize {
    let mut count = 0usize;
    let mut in_token = false;
    for character in text.chars() {
        if character.is_alphanumeric() {
            if !in_token {
                count = count.saturating_add(1);
                in_token = true;
            }
        } else {
            in_token = false;
        }
    }
    count
}

// FTS5 retains token positions. A quoted sequence of individual CJK characters
// therefore matches an infix in order, including single-character searches.
// Latin words and punctuation keep unicode61's native token boundaries.
pub(crate) fn tokenize_for_fts(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut previous_was_cjk = false;
    let mut previous_was_word = false;
    for character in text.chars() {
        if is_cjk(character) {
            if previous_was_word {
                output.push(' ');
            }
            output.push(character);
            previous_was_cjk = true;
        } else {
            if previous_was_cjk && character.is_alphanumeric() {
                output.push(' ');
            }
            output.push(character);
            previous_was_cjk = false;
        }
        previous_was_word = previous_was_cjk || character.is_alphanumeric();
    }
    output
}

fn collapse_cjk_spacing(text: &str) -> String {
    let characters = text.chars().collect::<Vec<_>>();
    let mut output = String::with_capacity(text.len());
    for (index, character) in characters.iter().copied().enumerate() {
        let synthetic_space = character == ' '
            && previous_snippet_character(&characters, index).is_some_and(is_cjk)
            && next_snippet_character(&characters, index + 1).is_some_and(is_cjk);
        if !synthetic_space {
            output.push(character);
        }
    }
    output
}

fn previous_snippet_character(characters: &[char], mut cursor: usize) -> Option<char> {
    loop {
        if cursor >= 4 && characters[cursor - 4..cursor] == ['<', '/', 'b', '>'] {
            cursor -= 4;
        } else if cursor >= 3 && characters[cursor - 3..cursor] == ['<', 'b', '>'] {
            cursor -= 3;
        } else {
            return cursor.checked_sub(1).map(|index| characters[index]);
        }
    }
}

fn next_snippet_character(characters: &[char], mut cursor: usize) -> Option<char> {
    loop {
        if characters.get(cursor..cursor + 4) == Some(&['<', '/', 'b', '>']) {
            cursor += 4;
        } else if characters.get(cursor..cursor + 3) == Some(&['<', 'b', '>']) {
            cursor += 3;
        } else {
            return characters.get(cursor).copied();
        }
    }
}

fn is_cjk(character: char) -> bool {
    matches!(
        character as u32,
        0x1100..=0x11ff
            | 0x2e80..=0x2fff
            | 0x3040..=0x30ff
            | 0x3130..=0x318f
            | 0x31f0..=0x31ff
            | 0x3400..=0x4dbf
            | 0x4e00..=0x9fff
            | 0xa960..=0xa97f
            | 0xac00..=0xd7af
            | 0xd7b0..=0xd7ff
            | 0xf900..=0xfaff
            | 0xff65..=0xff9f
            | 0x20000..=0x2fa1f
            | 0x30000..=0x323af
    )
}

fn validate_nonblank(label: &str, value: &str) -> BackendResult<()> {
    if value.trim().is_empty() {
        return Err(BackendError::InvalidInput(format!(
            "{label} must not be blank"
        )));
    }
    Ok(())
}

fn sqlite_io(context: &'static str) -> impl FnOnce(rusqlite::Error) -> BackendError {
    move |error| BackendError::Io(format!("{context}: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn migrates_and_backfills_legacy_v2_database() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("legacy.db");
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE papers (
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
                 CREATE TABLE pins (
                    paper_hash TEXT NOT NULL,
                    id TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (paper_hash, id)
                 );
                 CREATE TABLE highlights (
                    paper_hash TEXT NOT NULL,
                    id TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    PRIMARY KEY (paper_hash, id)
                 );
                 CREATE TABLE translations (
                    paper_hash TEXT NOT NULL,
                    block_hash TEXT NOT NULL,
                    provider_key TEXT NOT NULL,
                    model TEXT NOT NULL,
                    target_lang TEXT NOT NULL,
                    translated_text TEXT NOT NULL,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY (paper_hash, block_hash, provider_key, model, target_lang)
                 );
                 CREATE TABLE paper_terms (
                    paper_hash TEXT NOT NULL,
                    term TEXT NOT NULL,
                    translation TEXT NOT NULL,
                    PRIMARY KEY (paper_hash, term)
                 );
                 INSERT INTO papers (paper_hash, file_name) VALUES ('p1', 'legacy.pdf');
                 INSERT INTO translations VALUES
                    ('p1', 'b1', 'provider', 'model', 'zh-CN', '这是一个自注意力机制', 1),
                    ('p1', 'b2', 'provider', 'model', 'zh-CN', '   ', 2);
                 INSERT INTO highlights VALUES
                    ('p1', 'h1', '{\"text\":\"重点段落\",\"pageNumber\":2}');
                 INSERT INTO paper_terms VALUES ('p1', 'embedding', '嵌入');
                 PRAGMA user_version = 2;",
            )
            .unwrap();
        drop(connection);

        let storage = SqliteStorage::open(&path).unwrap();
        let terms = storage.list_paper_terms("p1").unwrap();
        assert_eq!(terms.len(), 1);
        assert!(!terms[0].locked);
        assert_eq!(terms[0].updated_at, 0);
        let connection = storage.lock_connection().unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let translation_rows: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM library_fts WHERE source_kind = 'translation'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(translation_rows, 1);
        drop(connection);
        assert_eq!(storage.search_library("注意力", 10).unwrap().len(), 1);
        assert_eq!(storage.search_library("重点", 10).unwrap().len(), 1);
        assert_eq!(storage.search_library("嵌入", 10).unwrap().len(), 1);
        let filename_hits = storage.search_library("legacy", 10).unwrap();
        assert_eq!(filename_hits.len(), 1);
        assert_eq!(filename_hits[0].source_kind, "paper");
    }

    #[test]
    fn refuses_newer_database_user_version() {
        let directory = tempdir().unwrap();
        let path = directory.path().join("newer.db");
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch("PRAGMA user_version = 99;")
            .unwrap();
        drop(connection);

        assert!(matches!(
            SqliteStorage::open(&path),
            Err(BackendError::SchemaTooNew(99))
        ));
        let connection = Connection::open(&path).unwrap();
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 99);
    }

    #[test]
    fn paper_terms_crud_reindexes_terms() {
        let storage = SqliteStorage::open_in_memory().unwrap();
        let connection = storage.lock_connection().unwrap();
        connection
            .execute(
                "INSERT INTO papers (paper_hash, file_name) VALUES ('p1', 'paper.pdf')",
                [],
            )
            .unwrap();
        drop(connection);
        let record = PaperTermRecordDto {
            paper_hash: "p1".into(),
            term: "transformer".into(),
            translation: "变换器".into(),
            locked: true,
            updated_at: 42,
            origin: Some("user".into()),
        };
        storage.upsert_paper_term(&record).unwrap();
        assert_eq!(storage.list_paper_terms("p1").unwrap(), vec![record]);
        assert_eq!(storage.search_library("变换器", 10).unwrap().len(), 1);
        storage.delete_paper_term("p1", "transformer").unwrap();
        assert!(storage.list_paper_terms("p1").unwrap().is_empty());
    }

    #[test]
    fn indexes_all_sources_and_handles_cjk_english_and_special_characters() {
        let storage = SqliteStorage::open_in_memory().unwrap();
        let connection = storage.lock_connection().unwrap();
        connection
            .execute_batch(
                "INSERT INTO papers (paper_hash, file_name) VALUES ('p1', 'Attention Is All You Need.pdf');
                 INSERT INTO translations
                    (paper_hash, block_hash, provider_key, model, target_lang, translated_text, updated_at)
                    VALUES ('p1', 'b1', 'provider', 'model', 'zh-CN', '自注意力机制', 1);
                 INSERT INTO highlights (paper_hash, id, payload_json)
                    VALUES ('p1', 'h1', '{\"text\":\"scaled dot product\",\"note\":\"important\",\"pageNumber\":3}');
                 INSERT INTO pins (paper_hash, id, payload_json, sort_order)
                    VALUES ('p1', 'pin1', '{\"title\":\"Figure 1\",\"subtitle\":\"encoder-decoder\",\"textPreview\":\"multi-head\"}', 0);
                 INSERT INTO paper_terms (paper_hash, term, translation, locked, updated_at)
                    VALUES ('p1', 'embedding', '嵌入', 0, 1);",
            )
            .unwrap();
        drop(connection);
        storage.reindex_paper("p1").unwrap();

        assert_eq!(storage.search_library("Attention", 10).unwrap().len(), 1);
        let cjk_hit = storage.search_library("注意力", 10).unwrap().remove(0);
        assert!(!cjk_hit.snippet.contains("注 意 力"));
        assert!(!cjk_hit.snippet.contains(" <b>"));
        assert!(!cjk_hit.snippet.contains("</b> "));
        let hit = storage.search_library("dot", 10).unwrap().remove(0);
        assert_eq!(hit.source_kind, "highlight");
        assert_eq!(hit.page_number, Some(3));
        assert_eq!(
            storage.search_library("encoder-decoder", 10).unwrap().len(),
            1
        );
        assert_eq!(storage.search_library("*** OR NEAR(", 10).unwrap(), vec![]);
        assert!(matches!(
            storage.search_library("*** () ^ :", 10),
            Err(BackendError::InvalidInput(_))
        ));
        assert!(matches!(
            storage.search_library("   ", 10),
            Err(BackendError::InvalidInput(_))
        ));
    }

    #[test]
    fn cjk_and_mixed_text_support_substring_queries() {
        let storage = SqliteStorage::open_in_memory().unwrap();
        let connection = storage.lock_connection().unwrap();
        connection
            .execute_batch(
                "INSERT INTO papers (paper_hash, file_name) VALUES ('p1', 'mixed.pdf');
                 INSERT INTO translations
                    (paper_hash, block_hash, provider_key, model, target_lang, translated_text, updated_at)
                 VALUES
                    ('p1', 'b1', 'provider', 'model', 'zh-CN', '这是一个自注意力机制', 1),
                    ('p1', 'b2', 'provider', 'model', 'zh-CN', 'Transformer模型', 2);",
            )
            .unwrap();
        drop(connection);
        storage.reindex_paper("p1").unwrap();

        assert_eq!(storage.search_library("注意力", 10).unwrap().len(), 1);
        assert_eq!(storage.search_library("Transformer", 10).unwrap().len(), 1);
        assert_eq!(storage.search_library("模型", 10).unwrap().len(), 1);
    }

    #[test]
    fn search_query_limits_are_enforced() {
        let storage = SqliteStorage::open_in_memory().unwrap();
        let oversized = "x".repeat(1025);
        let too_many_tokens = vec!["x"; 33].join(" ");
        let too_many_punctuation_tokens = vec!["x"; 33].join(",");
        for query in [
            "contains\0null",
            &oversized,
            &too_many_tokens,
            &too_many_punctuation_tokens,
        ] {
            assert!(matches!(
                storage.search_library(query, 10),
                Err(BackendError::InvalidInput(_))
            ));
        }
    }
}
