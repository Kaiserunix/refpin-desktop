use super::{canvas, reindex_paper_connection, sqlite_io};
use crate::BackendResult;
use rusqlite::{Connection, TransactionBehavior};

pub const SCHEMA_VERSION: i64 = MIGRATIONS[MIGRATIONS.len() - 1].0;

pub(super) fn initialize(conn: &mut Connection) -> BackendResult<()> {
    check_version(conn)?;
    super::configure_connection(conn)?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")
        .map_err(sqlite_io("configure database"))?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sqlite_io("begin migration"))?;
    let version: i64 = tx
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(sqlite_io("read schema version"))?;
    check_version(&tx)?;
    for &(target, migrate) in MIGRATIONS {
        if version < target {
            migrate(&tx)?;
            tx.pragma_update(None, "user_version", target)
                .map_err(sqlite_io("advance schema version"))?;
        }
    }
    tx.commit().map_err(sqlite_io("commit migration"))
}

pub(crate) fn check_version(conn: &Connection) -> BackendResult<()> {
    let version = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(sqlite_io("inspect schema version"))?;
    if version > SCHEMA_VERSION {
        return Err(crate::BackendError::SchemaTooNew(version));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn historical(conn: &Connection, version: i64) {
    for &(target, migrate) in MIGRATIONS.iter().take_while(|m| m.0 <= version) {
        migrate(conn).unwrap();
        conn.pragma_update(None, "user_version", target).unwrap();
    }
}

type Migration = (i64, fn(&Connection) -> BackendResult<()>);
const MIGRATIONS: &[Migration] = &[
    (4, migrate_to_v4),
    (5, migrate_to_v5),
    (6, migrate_to_v6),
    (7, migrate_to_v7),
    (8, |tx| {
        tx.execute_batch("CREATE TABLE term_deletions(paper_hash TEXT NOT NULL, term TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(paper_hash,term)); CREATE TABLE translation_clears(paper_hash TEXT PRIMARY KEY, updated_at INTEGER NOT NULL);").map_err(sqlite_io("create sync deletion history"))
    }),
    (9, |tx| {
        tx.execute_batch(include_str!("terminology.sql"))
            .map_err(sqlite_io("migrate glossary and translation drafts"))
    }),
];

fn migrate_to_v7(tx: &Connection) -> BackendResult<()> {
    tx.execute_batch(include_str!("llm.sql"))
        .map_err(sqlite_io("create retrieval and usage tables"))?;
    let mut stmt = tx.prepare("SELECT paper_id,page_number,raw_text FROM paper_pages JOIN papers ON paper_hash=paper_id WHERE deleted_at IS NULL").map_err(sqlite_io("prepare chunk backfill"))?;
    let mut rows = stmt.query([]).map_err(sqlite_io("query chunk backfill"))?;
    while let Some(row) = rows.next().map_err(sqlite_io("read chunk backfill"))? {
        let (hash, page, text): (String, u32, String) = (
            row.get(0).map_err(sqlite_io("paper"))?,
            row.get(1).map_err(sqlite_io("page"))?,
            row.get(2).map_err(sqlite_io("text"))?,
        );
        crate::rag::replace_source(tx, &hash, page, None, None, &text)
            .map_err(sqlite_io("backfill chunks"))?;
    }
    Ok(())
}

fn migrate_to_v6(tx: &Connection) -> BackendResult<()> {
    tx.execute_batch(include_str!("scholar.sql"))
        .map_err(sqlite_io("create scholar cache"))
}

fn migrate_to_v5(tx: &Connection) -> BackendResult<()> {
    tx.execute_batch("CREATE TABLE layout_zone_cache (
        paper_hash TEXT NOT NULL REFERENCES papers(paper_hash) ON DELETE CASCADE,
        page_number INTEGER NOT NULL CHECK(page_number > 0),
        parser_key TEXT NOT NULL, render_fingerprint TEXT NOT NULL,
        zones_json TEXT NOT NULL, parser_version TEXT NOT NULL, source TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY(paper_hash,page_number,parser_key,render_fingerprint)
    ) WITHOUT ROWID;
    CREATE TRIGGER layout_cache_on_soft_delete AFTER UPDATE OF deleted_at ON papers
    WHEN NEW.deleted_at IS NOT NULL BEGIN DELETE FROM layout_zone_cache WHERE paper_hash=NEW.paper_hash; END;")
    .map_err(sqlite_io("create layout cache"))
}

fn migrate_to_v4(tx: &Connection) -> BackendResult<()> {
    tx.execute_batch(include_str!("legacy.sql"))
        .map_err(sqlite_io("initialize legacy schema"))?;
    for (table, column, definition) in [
        ("paper_terms", "locked", "INTEGER NOT NULL DEFAULT 0"),
        ("paper_terms", "updated_at", "INTEGER NOT NULL DEFAULT 0"),
        ("papers", "deleted_at", "INTEGER"),
        ("highlights", "sort_order", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        add_column(tx, table, column, definition)?;
    }
    for table in ["pins", "highlights"] {
        for (name, def) in [
            ("created_at", "INTEGER NOT NULL DEFAULT 0"),
            ("updated_at", "INTEGER NOT NULL DEFAULT 0"),
            ("deleted_at", "INTEGER"),
        ] {
            add_column(tx, table, name, def)?;
        }
        backfill_note_timestamps(tx, table)?;
    }
    tx.execute_batch(include_str!("canvas_pages.sql"))
        .map_err(sqlite_io("create canvas and page tables"))?;
    canvas::migrate_legacy(tx, false)?;
    // Preserve existing FTS rows, including snippets without a corresponding source row.
    let mut stmt = tx
        .prepare(
            "SELECT paper_hash,file_name,EXISTS(
        SELECT 1 FROM library_fts f WHERE f.paper_hash=p.paper_hash) FROM papers p",
        )
        .map_err(sqlite_io("prepare backfill"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
            ))
        })
        .map_err(sqlite_io("query legacy papers"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sqlite_io("read legacy papers"))?;
    drop(stmt);
    for (hash, title, indexed) in rows {
        if indexed {
            canvas::index_canvas(tx, &hash, &title)?;
            super::index_json_rows(
                tx,
                &hash,
                &title,
                "pin",
                "SELECT payload_json FROM pins WHERE paper_hash=?1 AND deleted_at IS NULL",
                &["noteText"],
            )?;
        } else {
            reindex_paper_connection(tx, &hash)?;
        }
    }
    Ok(())
}

fn backfill_note_timestamps(conn: &Connection, table: &str) -> BackendResult<()> {
    let mut read = conn
        .prepare(&format!(
            "SELECT rowid,payload_json FROM {table} WHERE updated_at=0"
        ))
        .map_err(sqlite_io("prepare legacy timestamps"))?;
    let mut write = conn
        .prepare(&format!(
            "UPDATE {table} SET created_at=?1,updated_at=?2 WHERE rowid=?3"
        ))
        .map_err(sqlite_io("prepare timestamp backfill"))?;
    let rows = read
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
        .map_err(sqlite_io("query legacy timestamps"))?;
    for row in rows {
        let (id, payload) = row.map_err(sqlite_io("read legacy timestamp"))?;
        let (created, updated) = super::legacy_timestamps(&payload);
        if updated != 0 {
            write
                .execute(rusqlite::params![created, updated, id])
                .map_err(sqlite_io("backfill legacy timestamps"))?;
        }
    }
    Ok(())
}

fn add_column(conn: &Connection, table: &str, name: &str, definition: &str) -> BackendResult<()> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
            [table, name],
            |r| r.get(0),
        )
        .map_err(sqlite_io("inspect legacy columns"))?;
    if !exists {
        conn.execute_batch(&format!(
            "ALTER TABLE {table} ADD COLUMN {name} {definition}"
        ))
        .map_err(sqlite_io("add column"))?;
    }
    Ok(())
}
