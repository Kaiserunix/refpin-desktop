use super::{now_ms, sqlite_io, SqliteStorage};
use crate::terminology::packs::{PackInfo, PackTerm, PendingPack};
use crate::terminology::{
    language, normalize, resolve, validate_domain, validate_text, DomainTerm, ResolvedTerm,
    DOMAINS, SEED,
};
use crate::{BackendError, BackendResult};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use sha2::{Digest, Sha256};

pub(crate) const BUILTIN_VERSION: &str = "builtin-0.2.1-r2";

pub(super) fn seed(connection: &mut Connection) -> BackendResult<()> {
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sqlite_io("begin terminology seed"))?;
    for domain in DOMAINS {
        let installed = tx
            .query_row(
                "SELECT version,sha256,source_url FROM glossary_packs WHERE domain=?1",
                [domain],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(sqlite_io("inspect glossary seed"))?;
        if installed
            .as_ref()
            .is_some_and(|(v, _, source)| source.is_some() || !v.starts_with("builtin-"))
        {
            continue;
        }
        let mut rows = Vec::new();
        let mut digest = Sha256::new();
        for line in SEED.lines() {
            let mut parts = line.split('\t');
            if parts.next() != Some(*domain) {
                continue;
            }
            let term = parts.next().expect("builtin seed term");
            let translation = parts.next().expect("builtin seed translation");
            rows.push(PackTerm {
                src_lang: "en".into(),
                dst_lang: "zh-CN".into(),
                term: term.into(),
                translation: translation.into(),
            });
            digest.update(line.as_bytes());
            digest.update(b"\n");
        }
        let sha256 = format!("{:x}", digest.finalize());
        if installed.is_some_and(|(v, h, _)| v == BUILTIN_VERSION && h == sha256) {
            continue;
        }
        write_standard(
            &tx,
            &PackInfo {
                domain: domain.to_string(),
                version: BUILTIN_VERSION.into(),
                sha256,
                source_url: None,
                term_count: rows.len(),
                installed_at: now_ms(),
            },
            &rows,
        )?;
    }
    tx.commit().map_err(sqlite_io("commit terminology seed"))
}

fn write_standard(tx: &Connection, info: &PackInfo, terms: &[PackTerm]) -> BackendResult<()> {
    tx.execute(
        "DELETE FROM domain_terms WHERE domain=?1 AND layer='standard' AND locked=0",
        [&info.domain],
    )
    .map_err(sqlite_io("clear superseded pack"))?;
    let mut insert = tx.prepare("INSERT INTO domain_terms(domain,src_lang,dst_lang,norm,term,translation,layer,locked,pack_version,updated_at)
        SELECT ?1,?2,?3,?4,?5,?6,'standard',0,?7,?8 WHERE NOT EXISTS (SELECT 1 FROM domain_terms WHERE domain=?1 AND src_lang=?2 AND dst_lang=?3 AND norm=?4 AND layer='standard' AND locked=1)").map_err(sqlite_io("prepare glossary installation"))?;
    for term in terms {
        insert
            .execute(params![
                info.domain,
                term.src_lang,
                term.dst_lang,
                normalize(&term.term),
                term.term,
                term.translation,
                info.version,
                info.installed_at
            ])
            .map_err(sqlite_io("install glossary entry"))?;
    }
    tx.execute("INSERT INTO glossary_packs(domain,version,sha256,source_url,term_count,installed_at) VALUES(?1,?2,?3,?4,(SELECT count(*) FROM domain_terms WHERE domain=?1 AND layer='standard' AND deleted_at IS NULL),?5)
        ON CONFLICT(domain) DO UPDATE SET version=excluded.version,sha256=excluded.sha256,source_url=excluded.source_url,term_count=excluded.term_count,installed_at=excluded.installed_at",
        params![info.domain,info.version,info.sha256,info.source_url,info.installed_at]).map_err(sqlite_io("record glossary pack"))?;
    Ok(())
}

fn pack_row(row: &Row) -> rusqlite::Result<PackInfo> {
    Ok(PackInfo {
        domain: row.get(0)?,
        version: row.get(1)?,
        sha256: row.get(2)?,
        source_url: row.get(3)?,
        term_count: row.get(4)?,
        installed_at: row.get(5)?,
    })
}

fn domain_terms(
    conn: &Connection,
    domain: &str,
    src: &str,
    dst: &str,
) -> BackendResult<Vec<DomainTerm>> {
    let mut stmt = conn.prepare("SELECT domain,src_lang,dst_lang,norm,term,translation,layer,locked,updated_at
        FROM domain_terms WHERE domain=?1 AND src_lang=?2 AND dst_lang=?3 AND deleted_at IS NULL ORDER BY norm,layer")
        .map_err(sqlite_io("prepare domain terms"))?;
    let rows = stmt
        .query_map(params![domain, src, dst], |r| {
            Ok(DomainTerm {
                domain: r.get(0)?,
                src_lang: r.get(1)?,
                dst_lang: r.get(2)?,
                norm: r.get(3)?,
                term: r.get(4)?,
                translation: r.get(5)?,
                layer: r.get(6)?,
                locked: r.get(7)?,
                updated_at: r.get(8)?,
            })
        })
        .map_err(sqlite_io("query domain terms"))?;
    rows.collect::<Result<_, _>>()
        .map_err(sqlite_io("read domain terms"))
}

impl SqliteStorage {
    pub fn list_packs(&self) -> BackendResult<Vec<PackInfo>> {
        self.with_reader(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT domain,version,sha256,source_url,term_count,installed_at
                 FROM glossary_packs ORDER BY domain",
                )
                .map_err(sqlite_io("prepare glossary packs"))?;
            let rows = stmt
                .query_map([], pack_row)
                .map_err(sqlite_io("query glossary packs"))?;
            rows.collect::<Result<_, _>>()
                .map_err(sqlite_io("read glossary packs"))
        })
    }

    pub(crate) fn replace_packs(&self, packs: &[PendingPack]) -> BackendResult<Vec<String>> {
        if packs.is_empty() {
            return Ok(Vec::new());
        }
        let mut conn = self.lock_connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sqlite_io("begin glossary installation"))?;
        let mut updated = Vec::new();
        for PendingPack {
            info,
            entries,
            previous,
        } in packs
        {
            let current = tx
                .query_row(
                    "SELECT version,sha256 FROM glossary_packs WHERE domain=?1",
                    [&info.domain],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()
                .map_err(sqlite_io("check installed pack"))?;
            if current
                .as_ref()
                .is_some_and(|(v, h)| v == &info.version && h == &info.sha256)
            {
                continue;
            }
            if !current.is_some_and(|(v, h)| v == previous.version && h == previous.sha256) {
                return Err(BackendError::Conflict(
                    "glossary pack changed during download".into(),
                ));
            }
            write_standard(&tx, info, entries)?;
            updated.push(info.domain.clone());
        }
        tx.commit()
            .map_err(sqlite_io("commit glossary installation"))?;
        Ok(updated)
    }

    pub fn list_domain_terms(
        &self,
        domain: &str,
        src: &str,
        dst: &str,
    ) -> BackendResult<Vec<DomainTerm>> {
        validate_domain(domain)?;
        self.with_reader(|conn| domain_terms(conn, domain, &language(src)?, &language(dst)?))
    }

    pub fn upsert_domain_term(
        &self,
        domain: &str,
        src: &str,
        dst: &str,
        term: &str,
        translation: &str,
        locked: bool,
    ) -> BackendResult<()> {
        validate_domain(domain)?;
        validate_text(term, 256)?;
        validate_text(translation, 1024)?;
        self.lock_connection()?.execute("INSERT INTO domain_terms(domain,src_lang,dst_lang,norm,term,translation,layer,locked,updated_at)
            VALUES(?1,?2,?3,?4,?5,?6,'user',?7,?8)
            ON CONFLICT(domain,src_lang,dst_lang,norm,layer) DO UPDATE SET term=excluded.term,translation=excluded.translation,locked=excluded.locked,
            updated_at=max(domain_terms.updated_at+1,excluded.updated_at),deleted_at=NULL", params![domain,language(src)?,language(dst)?,normalize(term),term.trim(),translation.trim(),locked,now_ms()])
            .map_err(sqlite_io("save user domain term"))?;
        Ok(())
    }

    pub fn delete_domain_term(
        &self,
        domain: &str,
        src: &str,
        dst: &str,
        term: &str,
    ) -> BackendResult<()> {
        validate_domain(domain)?;
        validate_text(term, 256)?;
        self.lock_connection()?.execute("INSERT INTO domain_terms(domain,src_lang,dst_lang,norm,term,translation,layer,locked,updated_at,deleted_at)
            VALUES(?1,?2,?3,?4,?5,'','user',0,?6,?6)
            ON CONFLICT(domain,src_lang,dst_lang,norm,layer) DO UPDATE SET translation='',locked=0,updated_at=max(domain_terms.updated_at+1,excluded.updated_at),deleted_at=max(domain_terms.updated_at+1,excluded.deleted_at)",
            params![domain,language(src)?,language(dst)?,normalize(term),term.trim(),now_ms()]).map_err(sqlite_io("delete user domain term"))?;
        Ok(())
    }

    pub fn resolve_glossary(
        &self,
        paper_hash: &str,
        domains: &[String],
        src: &str,
        dst: &str,
    ) -> BackendResult<Vec<ResolvedTerm>> {
        validate_text(paper_hash, 1024)?;
        if domains.len() > DOMAINS.len() {
            return Err(BackendError::InvalidInput(
                "too many candidate domains".into(),
            ));
        }
        let (src, dst) = (language(src)?, language(dst)?);
        let mut selected = Vec::new();
        for domain in domains.iter().map(String::as_str).chain(["general"]) {
            validate_domain(domain)?;
            if !selected.contains(&domain) {
                selected.push(domain);
            }
        }
        self.with_reader(|connection| {
            let tx = connection
                .unchecked_transaction()
                .map_err(sqlite_io("begin glossary snapshot"))?;
            let mut stmt = tx
                .prepare(
                    "SELECT term,translation,locked FROM paper_terms
                 WHERE paper_hash=?1 ORDER BY locked DESC,updated_at DESC,term",
                )
                .map_err(sqlite_io("prepare paper glossary"))?;
            let iter = stmt
                .query_map([paper_hash], |r| {
                    let locked = r.get(2)?;
                    Ok(ResolvedTerm {
                        term: r.get(0)?,
                        translation: r.get(1)?,
                        domain: None,
                        layer: if locked { "paper" } else { "llm" }.into(),
                        locked,
                        alternatives: Vec::new(),
                    })
                })
                .map_err(sqlite_io("query paper glossary"))?;
            let mut rows = iter
                .collect::<Result<Vec<_>, _>>()
                .map_err(sqlite_io("read paper glossary"))?;
            for domain in selected {
                for row in domain_terms(&tx, domain, &src, &dst)? {
                    rows.push(ResolvedTerm {
                        term: row.term,
                        translation: row.translation,
                        locked: row.locked,
                        domain: Some(row.domain),
                        layer: row.layer,
                        alternatives: Vec::new(),
                    });
                }
            }
            rows.sort_by_key(|r| {
                let rank = match r.layer.as_str() {
                    "paper" => 0,
                    "user" => 1,
                    "standard" => 2,
                    _ => 3,
                };
                (rank, !r.locked)
            });
            Ok(resolve(rows))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_an_old_builtin_upgrades_only_unlocked_standard_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.sqlite");
        {
            let db = SqliteStorage::open(&path).unwrap();
            db.upsert_domain_term("nlp", "en", "zh", "attention", "my term", true)
                .unwrap();
            db.upsert_domain_term("nlp", "en", "zh", "embedding", "my edit", false)
                .unwrap();
            db.lock_connection().unwrap().execute_batch("
                DELETE FROM domain_terms WHERE domain='nlp' AND layer='standard' AND norm <> 'transformer';
                UPDATE domain_terms SET locked=1, translation='old locked term' WHERE domain='nlp' AND layer='standard';
                UPDATE glossary_packs SET version='builtin-0.2.1',sha256='old',term_count=1 WHERE domain='nlp';
                DELETE FROM domain_terms WHERE domain='math' AND norm <> 'field';
                UPDATE glossary_packs SET version='remote-1',term_count=1,source_url='https://example.org/math.jsonl' WHERE domain='math';
            ").unwrap();
        }
        let db = SqliteStorage::open(&path).unwrap();
        let rows = db.list_domain_terms("nlp", "en", "zh").unwrap();
        assert!(rows
            .iter()
            .any(|r| r.translation == "old locked term" && r.locked));
        assert!(rows
            .iter()
            .any(|r| r.layer == "user" && r.translation == "my term" && r.locked));
        assert!(rows
            .iter()
            .any(|r| r.layer == "user" && r.translation == "my edit" && !r.locked));
        let packs = db.list_packs().unwrap();
        let nlp = packs.iter().find(|p| p.domain == "nlp").unwrap();
        assert_eq!(nlp.version, BUILTIN_VERSION);
        assert_eq!(
            nlp.term_count,
            SEED.lines().filter(|l| l.starts_with("nlp\t")).count()
        );
        assert_eq!(rows.len(), nlp.term_count + 2);
        assert_eq!(db.list_domain_terms("math", "en", "zh").unwrap().len(), 1);
        assert_eq!(
            packs.iter().find(|p| p.domain == "math").unwrap().version,
            "remote-1"
        );
        assert_eq!(
            SqliteStorage::open(&path).unwrap().list_packs().unwrap(),
            packs
        );
    }
}
