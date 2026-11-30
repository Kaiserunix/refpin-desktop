use super::{index_json_rows, reindex_paper_connection, sqlite_io, SqliteStorage};
use crate::{BackendError, BackendResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// Empty scope denotes the comparison canvas. Groups there use the same schema as paper groups.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct CanvasState {
    #[serde(default)]
    pub edges: Vec<Value>,
    #[serde(default)]
    pub groups: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cards: Vec<Value>,
    pub viewport: Option<Value>,
}

pub(super) fn json_items(values: &[Value]) -> Vec<(String, String)> {
    values
        .iter()
        .filter_map(|v| Some((v.get("id")?.as_str()?.to_owned(), v.to_string())))
        .collect()
}

pub(super) fn replace_rows(
    conn: &Connection,
    table: &str,
    scope: &str,
    items: &[(String, String)],
) -> BackendResult<()> {
    write_rows(conn, table, scope, items, None)
}

// With a client baseline, only apply edits made since that client read the canvas.
// This keeps a stale tab save from deleting or reviving entities changed by sync.
fn write_rows(
    conn: &Connection,
    table: &str,
    scope: &str,
    items: &[(String, String)],
    previous: Option<&[(String, String)]>,
) -> BackendResult<()> {
    let mut insert = conn.prepare_cached(&format!("INSERT INTO {table}
        (paper_hash,id,payload_json,sort_order,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?5)
        ON CONFLICT(paper_hash,id) DO UPDATE SET payload_json=excluded.payload_json, sort_order=excluded.sort_order,
          updated_at=max(excluded.updated_at,updated_at+1),deleted_at=NULL
        WHERE (deleted_at IS NULL OR ?6) AND (payload_json != excluded.payload_json OR sort_order != excluded.sort_order OR deleted_at IS NOT NULL)")).map_err(sqlite_io("prepare entity save"))?;
    let baseline: HashMap<_, _> = previous
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, (id, data))| (id.as_str(), (data, i)))
        .collect();
    let now = super::now_ms();
    let mut ids = HashSet::new();
    for (order, (id, data)) in items.iter().enumerate() {
        if id.is_empty() || !ids.insert(id.as_str()) {
            return Err(BackendError::InvalidInput(
                "missing or duplicate entity id".into(),
            ));
        }
        if let Some((prior, prior_order)) = baseline.get(id.as_str()) {
            if *prior == data {
                if *prior_order != order {
                    conn.execute(&format!("UPDATE {table} SET sort_order=?3,updated_at=max(?4,updated_at+1) WHERE paper_hash=?1 AND id=?2 AND deleted_at IS NULL AND sort_order!=?3"),
                        params![scope,id,order,now]).map_err(sqlite_io("reorder entity"))?;
                }
                continue;
            }
        }
        insert
            .execute(params![
                scope,
                id,
                data,
                order,
                now,
                !baseline.contains_key(id.as_str())
            ])
            .map_err(sqlite_io("save entity"))?;
    }
    let known = match previous {
        Some(rows) => rows.iter().map(|(id, _)| id.clone()).collect(),
        None => {
            let mut stmt = conn
                .prepare(&format!(
                    "SELECT id FROM {table} WHERE paper_hash=? AND deleted_at IS NULL"
                ))
                .map_err(sqlite_io("prepare entity ids"))?;
            let rows = stmt
                .query_map([scope], |r| r.get::<_, String>(0))
                .map_err(sqlite_io("query entity ids"))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(sqlite_io("read entity ids"))?
        }
    };
    for id in known.into_iter().filter(|id| !ids.contains(id.as_str())) {
        tombstone(conn, table, scope, &id, now)?;
    }
    Ok(())
}

fn tombstone(conn: &Connection, table: &str, scope: &str, id: &str, now: i64) -> BackendResult<()> {
    conn.execute(
        &format!(
            "UPDATE {table} SET updated_at=max(?3,updated_at+1),deleted_at=max(?3,updated_at+1)
             WHERE paper_hash=?1 AND id=?2 AND deleted_at IS NULL"
        ),
        params![scope, id, now],
    )
    .map_err(sqlite_io("delete entity"))?;
    Ok(())
}

fn tables(scope: &str) -> &'static [(&'static str, &'static str)] {
    if scope.is_empty() {
        &[
            ("edges", "cross_canvas_edges"),
            ("groups", "canvas_groups"),
            ("cards", "cross_canvas_cards"),
        ]
    } else {
        &[("edges", "canvas_edges"), ("groups", "canvas_groups")]
    }
}
impl CanvasState {
    fn rows(&self, key: &str) -> &[Value] {
        match key {
            "edges" => &self.edges,
            "cards" => &self.cards,
            _ => &self.groups,
        }
    }
}

fn save(
    conn: &Connection,
    scope: &str,
    state: &CanvasState,
    previous: Option<&CanvasState>,
) -> BackendResult<()> {
    for &(key, table) in tables(scope) {
        if previous.is_some_and(|s| s.rows(key) == state.rows(key)) {
            continue;
        }
        let items = json_items(state.rows(key));
        if items.len() != state.rows(key).len() {
            return Err(BackendError::InvalidInput(
                "canvas entity requires an id".into(),
            ));
        }
        let baseline = previous.map(|s| json_items(s.rows(key)));
        write_rows(conn, table, scope, &items, baseline.as_deref())?;
    }
    save_viewport(conn, scope, &state.viewport)
}

fn save_viewport(conn: &Connection, scope: &str, viewport: &Option<Value>) -> BackendResult<()> {
    conn.execute("INSERT INTO kv(key,value_json) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
        params![format!("canvas.viewport.{scope}"),serde_json::to_string(viewport).unwrap()]).map_err(sqlite_io("save canvas viewport"))?;
    Ok(())
}

pub(super) fn read_canvas(conn: &Connection, scope: &str) -> BackendResult<CanvasState> {
    let mut state = CanvasState::default();
    for &(key, table) in tables(scope) {
        let mut stmt=conn.prepare(&format!("SELECT payload_json FROM {table} WHERE paper_hash=? AND deleted_at IS NULL ORDER BY sort_order,id")).map_err(sqlite_io("prepare canvas rows"))?;
        let rows = stmt
            .query_map([scope], |r| r.get::<_, String>(0))
            .map_err(sqlite_io("query canvas rows"))?;
        let out = match key {
            "edges" => &mut state.edges,
            "cards" => &mut state.cards,
            _ => &mut state.groups,
        };
        for row in rows {
            out.push(
                serde_json::from_str(&row.map_err(sqlite_io("read canvas row"))?)
                    .map_err(|e| BackendError::Io(e.to_string()))?,
            );
        }
    }
    let raw = conn
        .query_row(
            "SELECT value_json FROM kv WHERE key=?",
            [format!("canvas.viewport.{scope}")],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(sqlite_io("read canvas viewport"))?;
    state.viewport = raw
        .and_then(|s| serde_json::from_str(&s).ok())
        .filter(|v: &Value| !v.is_null());
    Ok(state)
}

fn import_legacy_rows(conn: &Connection, scope: &str, legacy: &CanvasState) -> BackendResult<()> {
    for &(key, table) in tables(scope) {
        for (i, (id, data)) in json_items(legacy.rows(key)).into_iter().enumerate() {
            let (created, updated) = super::legacy_timestamps(&data);
            // Import only missing IDs. Keep newer native edits and tombstones.
            conn.execute(&format!("INSERT INTO {table}(paper_hash,id,payload_json,sort_order,created_at,updated_at)
              VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(paper_hash,id) DO NOTHING"),params![scope,id,data,i,created,updated]).map_err(sqlite_io("import legacy entity"))?;
        }
    }
    Ok(())
}

pub(crate) fn merge_legacy_canvases(
    source: &Connection,
    target: &Connection,
) -> BackendResult<Vec<String>> {
    let mut stmt = source
        .prepare("SELECT substr(key,length('canvas.state.')+1),value_json FROM kv WHERE key GLOB 'canvas.state.*'")
        .map_err(sqlite_io("prepare legacy canvas snapshot"))?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(sqlite_io("query legacy canvas snapshot"))?;
    let mut changed = Vec::new();
    for row in rows {
        let (scope, raw) = row.map_err(sqlite_io("read legacy canvas snapshot"))?;
        if let Ok(state) = serde_json::from_str(&raw) {
            import_legacy_rows(target, &scope, &state)?;
            changed.push(scope);
        }
    }
    Ok(changed)
}

pub(super) fn migrate_legacy(conn: &Connection, restore: bool) -> BackendResult<()> {
    let mut stmt = conn
        .prepare("SELECT key,value_json FROM kv WHERE key GLOB 'canvas.state.*'")
        .map_err(sqlite_io("prepare legacy canvases"))?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(sqlite_io("query legacy canvases"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sqlite_io("read legacy canvases"))?;
    for (key, raw) in rows {
        if let Ok(state) = serde_json::from_str(&raw) {
            let scope = &key["canvas.state.".len()..];
            if restore {
                save(conn, scope, &state, None)?;
            } else {
                import_legacy_rows(conn, scope, &state)?;
                conn.execute(
                    "INSERT OR IGNORE INTO kv(key,value_json) VALUES(?1,?2)",
                    params![
                        format!("canvas.viewport.{scope}"),
                        serde_json::to_string(&state.viewport).unwrap()
                    ],
                )
                .map_err(sqlite_io("migrate canvas viewport"))?;
            }
            conn.execute("DELETE FROM kv WHERE key=?", [key])
                .map_err(sqlite_io("finish canvas migration"))?;
        }
    }
    Ok(())
}

pub(super) fn index_canvas(conn: &Connection, scope: &str, title: &str) -> BackendResult<()> {
    for &(key, table) in tables(scope) {
        let (kind, fields): (_, &[&str]) = match key {
            "edges" => (
                if scope.is_empty() {
                    "cross_canvas_edge"
                } else {
                    "canvas_edge"
                },
                &["label"],
            ),
            "cards" => (
                "cross_canvas_card",
                &["title", "noteText", "textPreview", "subtitle"],
            ),
            _ => (
                if scope.is_empty() {
                    "cross_canvas_group"
                } else {
                    "canvas_group"
                },
                &["title"],
            ),
        };
        index_json_rows(
            conn,
            scope,
            title,
            kind,
            &format!("SELECT payload_json FROM {table} WHERE paper_hash=?1 AND deleted_at IS NULL"),
            fields,
        )?;
    }
    Ok(())
}

fn reindex_canvas(tx: &Connection, scope: &str) -> BackendResult<()> {
    tx.execute("DELETE FROM library_fts WHERE paper_hash=? AND source_kind IN ('canvas_group','canvas_edge','cross_canvas_card','cross_canvas_group','cross_canvas_edge')",[scope]).map_err(sqlite_io("clear canvas index"))?;
    let title = tx
        .query_row(
            "SELECT file_name FROM papers WHERE paper_hash=?",
            [scope],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(sqlite_io("read canvas title"))?
        .unwrap_or_default();
    index_canvas(tx, scope, &title)
}

impl SqliteStorage {
    pub fn delete_canvas_entities(
        &self,
        scope: &str,
        removed: &HashMap<String, Vec<String>>,
        viewport: Option<Value>,
    ) -> BackendResult<()> {
        let mut conn = self.lock_connection()?;
        let tx = conn
            .transaction()
            .map_err(sqlite_io("begin canvas deletion"))?;
        let now = super::now_ms();
        for (kind, ids) in removed {
            let (_, table) = tables(scope)
                .iter()
                .find(|(key, _)| *key == kind)
                .ok_or_else(|| BackendError::InvalidInput("unknown canvas entity kind".into()))?;
            for id in ids {
                tombstone(&tx, table, scope, id, now)?;
            }
        }
        if viewport.is_some() {
            save_viewport(&tx, scope, &viewport)?;
        }
        reindex_canvas(&tx, scope)?;
        tx.commit().map_err(sqlite_io("commit canvas deletion"))
    }

    pub fn import_cross_canvas(&self, legacy: &CanvasState) -> BackendResult<CanvasState> {
        let mut conn = self.lock_connection()?;
        let tx = conn
            .transaction()
            .map_err(sqlite_io("begin comparison canvas import"))?;
        import_legacy_rows(&tx, "", legacy)?;
        tx.execute(
            "INSERT OR IGNORE INTO kv(key,value_json) VALUES('canvas.viewport.',?1)",
            [serde_json::to_string(&legacy.viewport).unwrap()],
        )
        .map_err(sqlite_io("import comparison viewport"))?;
        reindex_paper_connection(&tx, "")?;
        let state = read_canvas(&tx, "")?;
        tx.commit()
            .map_err(sqlite_io("finish comparison canvas import"))?;
        Ok(state)
    }

    pub fn load_canvas(&self, paper_hash: &str) -> BackendResult<CanvasState> {
        let conn = self.lock_connection()?;
        let tx = conn
            .unchecked_transaction()
            .map_err(sqlite_io("begin canvas read"))?;
        read_canvas(&tx, paper_hash)
    }
    pub fn save_canvas(
        &self,
        scope: &str,
        state: &CanvasState,
        previous: Option<&CanvasState>,
    ) -> BackendResult<()> {
        let mut conn = self.lock_connection()?;
        let tx = conn.transaction().map_err(sqlite_io("begin canvas save"))?;
        save(&tx, scope, state, previous)?;
        if previous.is_none_or(|before| {
            tables(scope)
                .iter()
                .any(|(key, _)| before.rows(key) != state.rows(key))
        }) {
            reindex_canvas(&tx, scope)?;
        }
        tx.commit().map_err(sqlite_io("commit canvas"))
    }
    pub fn save_note_changes(
        &self,
        table: &str,
        scope: &str,
        items: &[(String, String)],
        previous: Option<&[(String, String)]>,
    ) -> Result<(), String> {
        if !matches!(table, "pins" | "highlights") {
            return Err("invalid note table".into());
        }
        let mut conn = self.lock_connection().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        write_rows(&tx, table, scope, items, previous).map_err(|e| e.to_string())?;
        reindex_paper_connection(&tx, scope).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }
}
