use crate::{storage::sqlite_io as sqlite_error, BackendError, BackendResult};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::{collections::HashSet, path::Path};
#[derive(Default)]
pub(crate) struct MergeCounts {
    pub(crate) papers: usize,
    pub(crate) terms: usize,
    pub(crate) translations: usize,
    pub(crate) conflicts: usize,
}

pub(crate) fn initialize_projection(path: &Path) -> BackendResult<()> {
    let mut db = Connection::open(path).map_err(sqlite_error("create sync projection"))?;
    super::migrations::initialize(&mut db)
}

fn configure_sync_connection(connection: &Connection, read_only: bool) -> BackendResult<()> {
    crate::storage::configure_connection(connection)?;
    if read_only {
        connection
            .execute_batch("PRAGMA trusted_schema=OFF;")
            .map_err(sqlite_error("open untrusted snapshot"))?;
    }
    Ok(())
}

#[derive(Clone, PartialEq)]
struct PaperRow {
    paper_hash: String,
    file_path: Option<String>,
    file_name: String,
    sample_id: Option<String>,
    num_pages: i64,
    last_page: i64,
    last_scroll_top: f64,
    scale: f64,
    last_opened_at: i64,
    deleted_at: Option<i64>,
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct TranslationRow {
    paper_hash: String,
    block_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    updated_at: i64,
    // Derived ordering selects a draft revision before selecting a review of it.
    base_hash: String,
    stage: String,
    reviewed_at: Option<i64>,
    translated_text: String,
    glossary_fingerprint: String,
    encoded_text: Option<String>,
}

impl TranslationRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            paper_hash: row.get(0)?,
            block_hash: row.get(1)?,
            provider_key: row.get(2)?,
            model: row.get(3)?,
            target_lang: row.get(4)?,
            translated_text: row.get(5)?,
            updated_at: row.get(6)?,
            stage: row.get(7)?,
            glossary_fingerprint: row.get(8)?,
            reviewed_at: row.get(9)?,
            encoded_text: row.get(10)?,
            base_hash: row.get(11)?,
        })
    }
}

#[derive(Clone, PartialEq, Eq)]
struct TermRow {
    paper_hash: String,
    term: String,
    translation: String,
    locked: bool,
    updated_at: i64,
    origin: String,
}

pub(crate) fn merge_snapshot(
    source_path: &Path,
    target_path: &Path,
    notes: bool,
    translations: bool,
    reindex: bool,
) -> BackendResult<MergeCounts> {
    let mut source = Connection::open_with_flags(source_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| BackendError::Io(format!("open remote snapshot: {error}")))?;
    configure_sync_connection(&source, true)?;
    let source = source
        .transaction()
        .map_err(sqlite_error("begin consistent snapshot read"))?;
    super::migrations::check_version(&source)?;
    let mut target = Connection::open_with_flags(target_path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| BackendError::Io(format!("open local database: {error}")))?;
    configure_sync_connection(&target, false)?;
    let transaction = target
        .transaction()
        .map_err(sqlite_error("begin snapshot merge"))?;
    super::migrations::check_version(&transaction)?;
    let mut counts = MergeCounts::default();
    let mut changed_papers = HashSet::new();
    merge_papers(&source, &transaction, &mut counts, &mut changed_papers)?;
    if notes {
        if !has_column(&source, "canvas_edges", "updated_at")? {
            changed_papers.extend(crate::storage::merge_legacy_canvases(
                &source,
                &transaction,
            )?);
        }
        for table in [
            "pins",
            "highlights",
            "canvas_edges",
            "canvas_groups",
            "cross_canvas_cards",
            "cross_canvas_edges",
        ] {
            merge_entities(
                &source,
                &transaction,
                table,
                &mut counts,
                &mut changed_papers,
            )?;
        }
        merge_terms(&source, &transaction, &mut counts, &mut changed_papers)?;
        counts.terms += merge_domain_memory(&source, &transaction)?;
        merge_deletions(&source, &transaction, true, &mut changed_papers)?;
    }
    if translations {
        merge_translations(&source, &transaction, &mut counts, &mut changed_papers)?;
        merge_explanations(&source, &transaction)?;
        merge_deletions(&source, &transaction, false, &mut changed_papers)?;
    }
    if !reindex {
        project_preferences(&source, &transaction, notes, translations)?;
    }
    if reindex {
        for paper_hash in changed_papers {
            crate::storage::reindex_paper_connection(&transaction, &paper_hash)?;
        }
    }
    transaction
        .commit()
        .map_err(sqlite_error("commit snapshot merge"))?;
    Ok(counts)
}

fn merge_papers(
    source: &Connection,
    target: &Connection,
    counts: &mut MergeCounts,
    changed_papers: &mut HashSet<String>,
) -> BackendResult<()> {
    let deleted = if has_column(source, "papers", "deleted_at")? {
        "deleted_at"
    } else {
        "NULL"
    };
    let mut statement = source
        .prepare(&format!(
            "SELECT paper_hash, NULL, file_name, sample_id, num_pages, last_page,
                    last_scroll_top, scale, last_opened_at, {deleted} FROM papers"
        ))
        .map_err(sqlite_error("prepare source papers"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(PaperRow {
                paper_hash: row.get(0)?,
                file_path: row.get(1)?,
                file_name: row.get(2)?,
                sample_id: row.get(3)?,
                num_pages: row.get(4)?,
                last_page: row.get(5)?,
                last_scroll_top: row.get(6)?,
                scale: row.get(7)?,
                last_opened_at: row.get(8)?,
                deleted_at: row.get(9)?,
            })
        })
        .map_err(sqlite_error("query source papers"))?;
    for row in rows {
        let mut incoming = row.map_err(sqlite_error("read source paper"))?;
        incoming.file_name = incoming
            .file_name
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .to_owned();
        let existing = target
            .query_row(
                "SELECT paper_hash, file_path, file_name, sample_id, num_pages, last_page,
                        last_scroll_top, scale, last_opened_at, deleted_at FROM papers WHERE paper_hash = ?1",
                params![incoming.paper_hash],
                |row| {
                    Ok(PaperRow {
                        paper_hash: row.get(0)?,
                        file_path: row.get(1)?,
                        file_name: row.get(2)?,
                        sample_id: row.get(3)?,
                        num_pages: row.get(4)?,
                        last_page: row.get(5)?,
                        last_scroll_top: row.get(6)?,
                        scale: row.get(7)?,
                        last_opened_at: row.get(8)?, deleted_at: row.get(9)?,
                    })
                },
            )
            .optional()
            .map_err(sqlite_error("read target paper"))?;
        if let Some(current) = &existing {
            incoming.file_path = current.file_path.clone().or(incoming.file_path);
        }
        let should_apply = existing.as_ref().is_none_or(|current| {
            let version = |p: &PaperRow| {
                (
                    p.last_opened_at.max(p.deleted_at.unwrap_or(0)),
                    p.deleted_at.is_some(),
                )
            };
            (version(&incoming), &incoming.file_name) > (version(current), &current.file_name)
        });
        if existing
            .as_ref()
            .is_some_and(|current| current != &incoming)
        {
            counts.conflicts += 1;
        }
        if should_apply && existing.as_ref() != Some(&incoming) {
            target
                .execute(
                    "INSERT INTO papers
                        (paper_hash, file_path, file_name, sample_id, num_pages, last_page,
                         last_scroll_top, scale, last_opened_at,deleted_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                     ON CONFLICT(paper_hash) DO UPDATE SET
                        file_path = COALESCE(papers.file_path, excluded.file_path),
                        file_name = excluded.file_name,
                        sample_id = excluded.sample_id, num_pages = excluded.num_pages,
                        last_page = excluded.last_page, last_scroll_top = excluded.last_scroll_top,
                        scale = excluded.scale, last_opened_at = excluded.last_opened_at, deleted_at=excluded.deleted_at",
                    params![
                        incoming.paper_hash,
                        incoming.file_path,
                        incoming.file_name,
                        incoming.sample_id,
                        incoming.num_pages,
                        incoming.last_page,
                        incoming.last_scroll_top,
                        incoming.scale,
                        incoming.last_opened_at, incoming.deleted_at
                    ],
                )
                .map_err(sqlite_error("merge paper"))?;
            changed_papers.insert(incoming.paper_hash.clone());
            counts.papers += 1;
        }
    }
    Ok(())
}

#[derive(PartialEq)]
struct EntityRow {
    payload: String,
    order: i64,
    created: i64,
    updated: i64,
    deleted: Option<i64>,
}

impl EntityRow {
    fn read(row: &rusqlite::Row<'_>, offset: usize) -> rusqlite::Result<Self> {
        Ok(Self {
            payload: row.get(offset)?,
            order: row.get(offset + 1)?,
            created: row.get(offset + 2)?,
            updated: row.get(offset + 3)?,
            deleted: row.get(offset + 4)?,
        })
    }
    fn version(&self) -> (i64, bool, Option<i64>, &str, i64, i64) {
        let updated = if self.updated == 0 {
            crate::storage::legacy_timestamps(&self.payload).1
        } else {
            self.updated
        };
        (
            updated.max(self.deleted.unwrap_or(i64::MIN)),
            self.deleted.is_some(),
            self.deleted,
            &self.payload,
            self.order,
            self.created,
        )
    }
}

fn has_column(connection: &Connection, table: &str, column: &str) -> BackendResult<bool> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
            [table, column],
            |r| r.get(0),
        )
        .map_err(sqlite_error("inspect snapshot schema"))
}

fn merge_entities(
    source: &Connection,
    target: &Connection,
    table: &str,
    counts: &mut MergeCounts,
    changed: &mut HashSet<String>,
) -> BackendResult<()> {
    let modern = has_column(source, table, "updated_at")?;
    let fields = if modern {
        "sort_order,created_at,updated_at,deleted_at"
    } else {
        match table {
            "pins" => "sort_order,0,0,NULL",
            "highlights" => "0,0,0,NULL",
            _ => return Ok(()),
        }
    };
    let mut stmt = source
        .prepare(&format!(
            "SELECT paper_hash,id,payload_json,{fields} FROM {table}"
        ))
        .map_err(sqlite_error("prepare entity merge"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                EntityRow::read(r, 2)?,
            ))
        })
        .map_err(sqlite_error("query snapshot entities"))?;
    let mut current=target.prepare(&format!("SELECT payload_json,sort_order,created_at,updated_at,deleted_at FROM {table} WHERE paper_hash=? AND id=?")).map_err(sqlite_error("prepare local entities"))?;
    let mut put=target.prepare(&format!("INSERT INTO {table}(paper_hash,id,payload_json,sort_order,created_at,updated_at,deleted_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(paper_hash,id) DO UPDATE SET payload_json=excluded.payload_json,
        sort_order=excluded.sort_order,created_at=excluded.created_at,updated_at=excluded.updated_at,deleted_at=excluded.deleted_at")).map_err(sqlite_error("prepare entity upsert"))?;
    for row in rows {
        let (scope, id, incoming) = row.map_err(sqlite_error("read snapshot entity"))?;
        let old = current
            .query_row(params![scope, id], |r| EntityRow::read(r, 0))
            .optional()
            .map_err(sqlite_error("read local entity"))?;
        if let Some(old) = old {
            if old.version() == incoming.version() {
                continue;
            }
            counts.conflicts += 1;
            if old.version() > incoming.version() {
                continue;
            }
        }
        put.execute(params![
            scope,
            id,
            incoming.payload,
            incoming.order,
            incoming.created,
            incoming.updated,
            incoming.deleted
        ])
        .map_err(sqlite_error("merge entity"))?;
        changed.insert(scope);
    }
    Ok(())
}

fn merge_translations(
    source: &Connection,
    target: &Connection,
    counts: &mut MergeCounts,
    changed_papers: &mut HashSet<String>,
) -> BackendResult<()> {
    let fields = if has_column(source, "translations", "base_hash")? {
        "stage,glossary_fingerprint,reviewed_at,encoded_text,base_hash"
    } else {
        "'draft','',NULL,NULL,''"
    };
    let mut statement = source
        .prepare(&format!(
            "SELECT paper_hash, block_hash, provider_key, model, target_lang,
                    translated_text, updated_at, {fields} FROM translations",
        ))
        .map_err(sqlite_error("prepare translation merge"))?;
    let rows = statement
        .query_map([], TranslationRow::read)
        .map_err(sqlite_error("query translations for merge"))?;
    for row in rows {
        let incoming = row.map_err(sqlite_error("read translation"))?;
        let existing = target
            .query_row(
                "SELECT paper_hash, block_hash, provider_key, model, target_lang,
                        translated_text, updated_at,stage,glossary_fingerprint,reviewed_at,encoded_text,base_hash FROM translations
                 WHERE paper_hash = ?1 AND block_hash = ?2 AND provider_key = ?3
                   AND model = ?4 AND target_lang = ?5",
                params![
                    incoming.paper_hash,
                    incoming.block_hash,
                    incoming.provider_key,
                    incoming.model,
                    incoming.target_lang
                ],
                TranslationRow::read,
            )
            .optional()
            .map_err(sqlite_error("read existing translation"))?;
        let should_apply = existing.as_ref().is_none_or(|current| &incoming > current);
        if existing
            .as_ref()
            .is_some_and(|current| current != &incoming)
        {
            counts.conflicts += 1;
        }
        if should_apply && existing.as_ref() != Some(&incoming) {
            target
                .execute(
                    "INSERT INTO translations
                        (paper_hash, block_hash, provider_key, model, target_lang,
                         translated_text, updated_at,stage,glossary_fingerprint,reviewed_at,encoded_text,base_hash)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7,?8,?9,?10,?11,?12)
                     ON CONFLICT(paper_hash, block_hash, provider_key, model, target_lang)
                     DO UPDATE SET translated_text = excluded.translated_text,
                                   updated_at = excluded.updated_at,stage=excluded.stage,
                                   glossary_fingerprint=excluded.glossary_fingerprint,reviewed_at=excluded.reviewed_at,
                                   encoded_text=excluded.encoded_text,base_hash=excluded.base_hash",
                    params![
                        incoming.paper_hash,
                        incoming.block_hash,
                        incoming.provider_key,
                        incoming.model,
                        incoming.target_lang,
                        incoming.translated_text,
                        incoming.updated_at, incoming.stage, incoming.glossary_fingerprint,
                        incoming.reviewed_at, incoming.encoded_text, incoming.base_hash
                    ],
                )
                .map_err(sqlite_error("merge translation"))?;
            changed_papers.insert(incoming.paper_hash.clone());
            counts.translations += 1;
        }
    }
    Ok(())
}

fn merge_terms(
    source: &Connection,
    target: &Connection,
    counts: &mut MergeCounts,
    changed_papers: &mut HashSet<String>,
) -> BackendResult<()> {
    let fields = if has_column(source, "paper_terms", "origin")? {
        "locked,updated_at,origin"
    } else if has_column(source, "paper_terms", "updated_at")? {
        "locked,updated_at,'legacy'"
    } else {
        "0,0,'legacy'"
    };
    let mut statement = source
        .prepare(&format!(
            "SELECT paper_hash, term, translation, {fields} FROM paper_terms"
        ))
        .map_err(sqlite_error("prepare term merge"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(TermRow {
                paper_hash: row.get(0)?,
                term: row.get(1)?,
                translation: row.get(2)?,
                locked: row.get::<_, i64>(3)? != 0,
                updated_at: row.get(4)?,
                origin: row.get(5)?,
            })
        })
        .map_err(sqlite_error("query terms for merge"))?;
    for row in rows {
        let incoming = row.map_err(sqlite_error("read term"))?;
        if !incoming.locked {
            continue;
        }
        let removed: bool = target.query_row(
            "SELECT EXISTS(SELECT 1 FROM term_deletions WHERE paper_hash=?1 AND term=?2 AND updated_at>=?3)",
            params![incoming.paper_hash, incoming.term, incoming.updated_at], |row| row.get(0),
        ).map_err(sqlite_error("check locked term deletion"))?;
        if removed {
            continue;
        }
        let existing = target
            .query_row(
                "SELECT paper_hash, term, translation, locked, updated_at, origin
                 FROM paper_terms WHERE paper_hash = ?1 AND term = ?2",
                params![incoming.paper_hash, incoming.term],
                |row| {
                    Ok(TermRow {
                        paper_hash: row.get(0)?,
                        term: row.get(1)?,
                        translation: row.get(2)?,
                        locked: row.get::<_, i64>(3)? != 0,
                        updated_at: row.get(4)?,
                        origin: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(sqlite_error("read existing term"))?;
        let should_apply = existing.as_ref().is_none_or(|current| {
            (incoming.locked && !current.locked)
                || (incoming.locked == current.locked
                    && (incoming.updated_at > current.updated_at
                        || (incoming.updated_at == current.updated_at
                            && (&incoming.translation, &incoming.origin)
                                > (&current.translation, &current.origin))))
        });
        if existing
            .as_ref()
            .is_some_and(|current| current != &incoming)
        {
            counts.conflicts += 1;
        }
        if should_apply && existing.as_ref() != Some(&incoming) {
            target
                .execute(
                    "INSERT INTO paper_terms (paper_hash, term, translation, locked, updated_at, origin)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(paper_hash, term) DO UPDATE SET
                        translation = excluded.translation,
                        locked = excluded.locked,
                        origin = excluded.origin,
                        updated_at = excluded.updated_at",
                    params![
                        incoming.paper_hash,
                        incoming.term,
                        incoming.translation,
                        i64::from(incoming.locked),
                        incoming.updated_at,incoming.origin
                    ],
                )
                .map_err(sqlite_error("merge term"))?;
            changed_papers.insert(incoming.paper_hash.clone());
            counts.terms += 1;
        }
    }
    Ok(())
}

fn merge_domain_memory(source: &Connection, target: &Connection) -> BackendResult<usize> {
    if !has_column(source, "domain_terms", "layer")? {
        return Ok(0);
    }
    // Pack provenance and mirror URLs belong to the device that installed the pack.
    let mut read = source
        .prepare(
            "SELECT domain,src_lang,dst_lang,norm,term,translation,locked,updated_at,deleted_at
            FROM domain_terms WHERE layer='user'",
        )
        .map_err(sqlite_error("prepare domain memory"))?;
    let mut write = target.prepare("INSERT INTO domain_terms
            (domain,src_lang,dst_lang,norm,term,translation,layer,locked,updated_at,deleted_at)
        VALUES (?1,?2,?3,?4,?5,?6,'user',?7,?8,?9)
        ON CONFLICT(domain,src_lang,dst_lang,norm,layer) DO UPDATE SET
            term=excluded.term, translation=excluded.translation, locked=excluded.locked,
            updated_at=excluded.updated_at, deleted_at=excluded.deleted_at
        WHERE (max(excluded.updated_at,coalesce(excluded.deleted_at,0)),excluded.deleted_at IS NOT NULL,
               excluded.updated_at,coalesce(excluded.deleted_at,0),excluded.locked,excluded.term,excluded.translation)
            > (max(updated_at,coalesce(deleted_at,0)),deleted_at IS NOT NULL,
               updated_at,coalesce(deleted_at,0),locked,term,translation)")
        .map_err(sqlite_error("prepare domain memory merge"))?;
    let mut rows = read
        .query([])
        .map_err(sqlite_error("query domain memory"))?;
    let mut count = 0;
    while let Some(row) = rows.next().map_err(sqlite_error("read domain memory"))? {
        let values = (0..9)
            .map(|i| row.get::<_, rusqlite::types::Value>(i))
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(sqlite_error("read domain memory fields"))?;
        count += write
            .execute(rusqlite::params_from_iter(values))
            .map_err(sqlite_error("merge domain memory"))?;
    }
    Ok(count)
}

fn merge_explanations(src: &Connection, dst: &Connection) -> BackendResult<()> {
    if !has_column(src, "explanations", "markdown")? {
        return Ok(());
    }
    let mut stmt = src
        .prepare("SELECT cache_key,paper_hash,markdown,updated_at FROM explanations")
        .map_err(sqlite_error("read explanations"))?;
    let mut rows = stmt.query([]).map_err(sqlite_error("list explanations"))?;
    while let Some(r) = rows.next().map_err(sqlite_error("read explanation"))? {
        dst.execute("INSERT INTO explanations VALUES(?1,?2,?3,?4) ON CONFLICT(cache_key) DO UPDATE SET paper_hash=excluded.paper_hash, markdown=excluded.markdown, updated_at=excluded.updated_at WHERE (excluded.updated_at,excluded.markdown,excluded.paper_hash)>(updated_at,markdown,paper_hash)",rusqlite::params_from_iter((0..4).map(|i|r.get::<_,rusqlite::types::Value>(i)).collect::<Result<Vec<_>,_>>().map_err(sqlite_error("read explanation fields"))?)).map_err(sqlite_error("merge explanation"))?;
    }
    Ok(())
}
fn merge_deletions(
    src: &Connection,
    dst: &Connection,
    terms: bool,
    changed: &mut HashSet<String>,
) -> BackendResult<()> {
    let (table, keys, apply) = if terms {
        ("term_deletions","paper_hash,term","DELETE FROM paper_terms WHERE locked=1 AND EXISTS(SELECT 1 FROM term_deletions t WHERE t.paper_hash=paper_terms.paper_hash AND t.term=paper_terms.term AND t.updated_at>=paper_terms.updated_at)")
    } else {
        ("translation_clears","paper_hash","DELETE FROM translations WHERE EXISTS(SELECT 1 FROM translation_clears t WHERE (t.paper_hash=translations.paper_hash OR t.paper_hash='') AND t.updated_at>=translations.updated_at)")
    };
    if has_column(src, table, "updated_at")? {
        let mut stmt = src
            .prepare(&format!("SELECT {keys},updated_at FROM {table}"))
            .map_err(sqlite_error("read deletion history"))?;
        let n = stmt.column_count();
        let mut rows = stmt.query([]).map_err(sqlite_error("list deletions"))?;
        let placeholders = vec!["?"; n].join(",");
        let mut write=dst.prepare(&format!("INSERT INTO {table} VALUES({placeholders}) ON CONFLICT({keys}) DO UPDATE SET updated_at=max(updated_at,excluded.updated_at)")).map_err(sqlite_error("prepare deletion history"))?;
        while let Some(r) = rows.next().map_err(sqlite_error("read deletion"))? {
            write
                .execute(rusqlite::params_from_iter(
                    (0..n)
                        .map(|i| r.get::<_, rusqlite::types::Value>(i))
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(sqlite_error("read deletion fields"))?,
                ))
                .map_err(sqlite_error("merge deletion history"))?;
        }
    }
    let mut stmt = dst
        .prepare(&format!("{apply} RETURNING paper_hash"))
        .map_err(sqlite_error("prepare removal"))?;
    for hash in stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(sqlite_error("apply deletion history"))?
    {
        changed.insert(hash.map_err(sqlite_error("read affected paper"))?);
    }
    Ok(())
}

fn project_preferences(
    source: &Connection,
    target: &Connection,
    notes: bool,
    translations: bool,
) -> BackendResult<()> {
    if !has_column(source, "kv", "value_json")? {
        return Ok(());
    }
    let get = |db: &Connection| -> BackendResult<serde_json::Value> {
        let raw = db
            .query_row(
                "SELECT value_json FROM kv WHERE key='preferences.v1'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(sqlite_error("read transfer preferences"))?;
        Ok(raw
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| serde_json::json!({})))
    };
    let safe = crate::credentials::preferences::portable(&get(source)?);
    let mut selected = get(target)?;
    if notes {
        for key in ["theme", "keepFigureColor", "readingRulerEnabled"] {
            if let Some(v) = safe.get(key) {
                selected[key] = v.clone();
            }
        }
    }
    if translations {
        if let Some(profile) = safe.get("translateProfile") {
            for key in [
                "targetLang",
                "rubyTermMode",
                "useGlossaryPrompt",
                "polishMode",
                "streamingTranslationEnabled",
            ] {
                if let Some(v) = profile.get(key) {
                    selected["translateProfile"][key] = v.clone();
                }
            }
        }
    }
    if selected.as_object().is_some_and(|o| !o.is_empty()) {
        target
            .execute(
                "INSERT OR REPLACE INTO kv VALUES('preferences.v1',?)",
                [selected.to_string()],
            )
            .map_err(sqlite_error("write transfer preferences"))?;
    }
    Ok(())
}

fn portable_entity(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Array(items) => items.iter_mut().for_each(portable_entity),
        serde_json::Value::Object(map) => {
            map.retain(|key, value| {
                let field = key.replace('_', "").to_ascii_lowercase();
                if matches!(
                    field.as_str(),
                    "filepath"
                        | "localpath"
                        | "folderpath"
                        | "directory"
                        | "localdir"
                        | "sourcefilepath"
                        | "sourcetabid"
                ) {
                    return false;
                }
                if matches!(field.as_str(), "imageurl" | "originalimageurl") {
                    return value.as_str().is_some_and(|s| {
                        s.starts_with("data:image/")
                            || s.starts_with("https://")
                            || s.starts_with("http://")
                    });
                }
                if field == "sourcefilename" {
                    if let Some(s) = value.as_str() {
                        *value = serde_json::Value::String(
                            s.rsplit(['/', '\\']).next().unwrap_or_default().into(),
                        );
                    }
                }
                portable_entity(value);
                true
            });
        }
        _ => {}
    }
}

pub(crate) fn finish_transfer(path: &Path) -> BackendResult<()> {
    let db = Connection::open(path).map_err(sqlite_error("open transfer database"))?;
    for table in [
        "pins",
        "highlights",
        "canvas_edges",
        "canvas_groups",
        "cross_canvas_cards",
        "cross_canvas_edges",
    ] {
        let mut select = db
            .prepare(&format!("SELECT paper_hash,id,payload_json FROM {table}"))
            .map_err(sqlite_error("read portable entities"))?;
        let mut write = db
            .prepare(&format!(
                "UPDATE {table} SET payload_json=? WHERE paper_hash=? AND id=?"
            ))
            .map_err(sqlite_error("prepare portable entity"))?;
        let rows = select
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(sqlite_error("list entity payloads"))?;
        for row in rows {
            let (scope, id, raw) = row.map_err(sqlite_error("read entity payload"))?;
            let mut payload: serde_json::Value = serde_json::from_str(&raw)
                .map_err(|_| BackendError::InvalidInput("Invalid note payload".into()))?;
            let before = payload.clone();
            portable_entity(&mut payload);
            if before != payload {
                write
                    .execute(params![payload.to_string(), scope, id])
                    .map_err(sqlite_error("remove machine-local entity fields"))?;
            }
        }
    }
    db.execute_batch("PRAGMA journal_mode=DELETE; VACUUM;")
        .map_err(sqlite_error("compact transfer database"))
}
