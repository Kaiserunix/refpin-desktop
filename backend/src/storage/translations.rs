use super::{insert_fts, now_ms, sqlite_io, tokenize_for_fts, SqliteStorage};
use crate::{BackendError, BackendResult};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub struct TranslationCacheKey<'a> {
    pub paper_hash: &'a str,
    pub provider_key: &'a str,
    pub model: &'a str,
    pub target_lang: &'a str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationRecord {
    pub translated_text: String,
    pub encoded_text: Option<String>,
    pub stage: String,
    pub glossary_fingerprint: String,
    pub base_hash: String,
    pub reviewed_at: Option<i64>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftEntry {
    pub block_hash: String,
    pub translated_text: String,
    pub encoded_text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolishEntry {
    #[serde(flatten)]
    pub draft: DraftEntry,
    pub base_hash: String,
}

fn anchors(text: &str) -> BackendResult<Vec<&str>> {
    let mut tokens = Vec::new();
    for (start, _) in text.match_indices("[[") {
        let tail = &text[start + 2..];
        if tail.starts_with(['M', 'G', 'C']) {
            let n = tail.bytes().skip(1).take_while(u8::is_ascii_digit).count();
            if n == 0 || !tail[n + 1..].starts_with("]]") {
                return Err(BackendError::InvalidInput(
                    "Incomplete translation anchor".into(),
                ));
            }
            tokens.push(&tail[..n + 1]);
        }
    }
    tokens.sort_unstable();
    Ok(tokens)
}

// Identical snippets are interchangeable in library_fts. Remove exactly one copy
// when replacing a block so that other blocks with the same text stay searchable.
fn index_translation(
    db: &Connection,
    paper: &str,
    previous: Option<&str>,
    text: &str,
) -> BackendResult<()> {
    if previous == Some(text) {
        return Ok(());
    }
    if let Some(old) = previous.filter(|s| !s.trim().is_empty()) {
        db.execute("DELETE FROM library_fts WHERE rowid=(
            SELECT rowid FROM library_fts WHERE paper_hash=? AND source_kind='translation' AND snippet=? LIMIT 1)",
            params![paper, tokenize_for_fts(old)]).map_err(sqlite_io("remove old translation from search"))?;
    }
    let name: Option<String> = db.query_row(
        "SELECT coalesce(file_name,'') FROM (SELECT 1) LEFT JOIN papers ON paper_hash=? WHERE deleted_at IS NULL",
        [paper], |row|row.get(0)).optional().map_err(sqlite_io("read search index title"))?;
    if let Some(name) = name {
        insert_fts(db, paper, &name, "translation", None, text)?;
    }
    Ok(())
}

impl SqliteStorage {
    pub fn translation_records(
        &self,
        key: &TranslationCacheKey<'_>,
    ) -> BackendResult<HashMap<String, TranslationRecord>> {
        self.with_reader(|db| {
            let mut stmt = db.prepare(
                "SELECT block_hash,translated_text,encoded_text,stage,glossary_fingerprint,base_hash,reviewed_at
                 FROM translations WHERE paper_hash=? AND provider_key=? AND model=? AND target_lang=?"
            ).map_err(sqlite_io("prepare translation records"))?;
            let rows = stmt.query_map([key.paper_hash, key.provider_key, key.model, key.target_lang], |r| {
                let record = TranslationRecord {
                    translated_text: r.get(1)?,
                    encoded_text: r.get(2)?,
                    stage: r.get(3)?,
                    glossary_fingerprint: r.get(4)?,
                    base_hash: r.get(5)?,
                    reviewed_at: r.get(6)?,
                };
                Ok((r.get(0)?, record))
            }).map_err(sqlite_io("query translation records"))?;
            rows.collect::<Result<_,_>>().map_err(sqlite_io("read translation records"))
        })
    }

    pub fn put_translation_drafts(
        &self,
        key: &TranslationCacheKey<'_>,
        fingerprint: &str,
        entries: &[DraftEntry],
    ) -> BackendResult<HashMap<String, String>> {
        let mut conn = self.lock_connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sqlite_io("begin draft write"))?;
        let mut revisions = HashMap::new();
        for entry in entries {
            if entry.encoded_text.trim().is_empty()
                || entry.translated_text.trim().is_empty()
                || entry.block_hash.is_empty()
                || revisions.contains_key(&entry.block_hash)
            {
                return Err(BackendError::InvalidInput(
                    "Invalid or repeated draft block".into(),
                ));
            }
            anchors(&entry.encoded_text)?;
            // A new translation of identical text still supersedes a queued review.
            let mut hash = Sha256::new();
            hash.update(rand::random::<[u8; 16]>());
            hash.update(entry.encoded_text.as_bytes());
            let revision = format!("{:x}", hash.finalize());
            let previous: Option<String> = tx.query_row(
                "SELECT translated_text FROM translations WHERE paper_hash=? AND provider_key=? AND model=? AND target_lang=? AND block_hash=?",
                params![key.paper_hash,key.provider_key,key.model,key.target_lang,entry.block_hash], |r|r.get(0))
                .optional().map_err(sqlite_io("read superseded draft"))?;
            tx.execute("INSERT INTO translations
                (paper_hash,provider_key,model,target_lang,block_hash,translated_text,encoded_text,glossary_fingerprint,base_hash,updated_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,max(?10,coalesce((SELECT max(updated_at)+1 FROM translation_clears WHERE paper_hash IN ('',?1)),0)))
                ON CONFLICT(paper_hash,block_hash,provider_key,model,target_lang) DO UPDATE SET
                    translated_text=excluded.translated_text,encoded_text=excluded.encoded_text,
                    glossary_fingerprint=excluded.glossary_fingerprint,base_hash=excluded.base_hash,
                    updated_at=max(translations.updated_at+1,excluded.updated_at),stage='draft',reviewed_at=NULL",
                params![key.paper_hash,key.provider_key,key.model,key.target_lang,entry.block_hash,entry.translated_text,
                    entry.encoded_text,fingerprint,revision,now_ms()]).map_err(sqlite_io("write translation draft"))?;
            index_translation(
                &tx,
                key.paper_hash,
                previous.as_deref(),
                &entry.translated_text,
            )?;
            revisions.insert(entry.block_hash.clone(), revision);
        }
        tx.commit()
            .map_err(sqlite_io("commit translation drafts"))?;
        Ok(revisions)
    }

    pub fn polish_translations(
        &self,
        key: &TranslationCacheKey<'_>,
        fingerprint: &str,
        entries: &[PolishEntry],
    ) -> BackendResult<bool> {
        let mut conn = self.lock_connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sqlite_io("begin translation review"))?;
        let mut seen = HashSet::new();
        for patch in entries {
            let entry = &patch.draft;
            if patch.base_hash.is_empty()
                || entry.translated_text.trim().is_empty()
                || entry.encoded_text.trim().is_empty()
                || !seen.insert(&entry.block_hash)
            {
                return Err(BackendError::InvalidInput(
                    "Invalid or repeated polish entry".into(),
                ));
            }
            let base: Option<(String,String)> = tx.query_row(
                "SELECT encoded_text,translated_text FROM translations WHERE paper_hash=? AND provider_key=? AND model=? AND target_lang=?
                    AND block_hash=? AND stage='draft' AND glossary_fingerprint=? AND base_hash=?",
                params![key.paper_hash,key.provider_key,key.model,key.target_lang,entry.block_hash,fingerprint,patch.base_hash],
                |r| Ok((r.get(0)?,r.get(1)?))).optional().map_err(sqlite_io("check polish draft revision"))?;
            let Some((base, previous)) = base else {
                return Ok(false);
            };
            if anchors(&base)? != anchors(&entry.encoded_text)? {
                return Err(BackendError::InvalidInput(
                    "Polish changed translation anchors".into(),
                ));
            }
            // Only a new draft advances updated_at. A late offline review must never
            // outrank a later draft or cache clear from another device.
            tx.execute("UPDATE translations SET translated_text=?6,encoded_text=?7,stage='polished',reviewed_at=max(updated_at,?8)
                    WHERE paper_hash=?1 AND provider_key=?2 AND model=?3 AND target_lang=?4 AND block_hash=?5",
                params![key.paper_hash,key.provider_key,key.model,key.target_lang,entry.block_hash,entry.translated_text,entry.encoded_text,now_ms()])
                .map_err(sqlite_io("apply translation review"))?;
            index_translation(&tx, key.paper_hash, Some(&previous), &entry.translated_text)?;
        }
        tx.commit()
            .map_err(sqlite_io("commit translation review"))?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{migrations, PaperTermsStore};
    use rusqlite::Connection;
    use serde_json::json;

    fn key() -> TranslationCacheKey<'static> {
        TranslationCacheKey {
            paper_hash: "paper",
            provider_key: "provider",
            model: "model",
            target_lang: "zh",
        }
    }

    #[test]
    fn upgrade_v020_preserves_cache_and_protects_locked_terms() {
        let old = Connection::open_in_memory().unwrap();
        migrations::historical(&old, 8);
        old.execute_batch("INSERT INTO translations VALUES('paper','block','provider','model','zh','text [[M0]]',45);
            INSERT INTO paper_terms VALUES('paper','Transformer','locked name',1,12),('paper','bus','old name',0,13);").unwrap();
        let db = SqliteStorage::from_connection(old).unwrap();
        let original = db.translation_records(&key()).unwrap();
        let record = &original["block"];
        assert_eq!(
            (
                &*record.stage,
                &*record.glossary_fingerprint,
                &*record.translated_text
            ),
            ("draft", "", "text [[M0]]")
        );
        assert!(record.reviewed_at.is_none());
        let terms = db.list_paper_terms("paper").unwrap();
        assert!(terms
            .iter()
            .all(|term| term.origin.as_deref() == Some("legacy")));
        db.put_paper_terms(
            "paper",
            &[
                ("Transformer".into(), "bad".into()),
                ("transformer".into(), "bad".into()),
                ("bus".into(), "new".into()),
            ],
        )
        .unwrap();
        let terms = db.list_paper_terms("paper").unwrap();
        assert_eq!(terms.len(), 2);
        let locked = terms.iter().find(|t| t.locked).unwrap();
        assert_eq!(
            (&*locked.translation, locked.updated_at),
            ("locked name", 12)
        );
        let learned = terms.iter().find(|t| !t.locked).unwrap();
        assert_eq!(
            (&*learned.translation, learned.origin.as_deref()),
            ("new", Some("llm"))
        );
    }

    fn draft(block: &str) -> DraftEntry {
        serde_json::from_value(
            json!({"blockHash":block,"translatedText":"value 2","encodedText":"value [[M0]]"}),
        )
        .unwrap()
    }

    fn patch(block: &str, base_hash: &str, text: &str) -> PolishEntry {
        serde_json::from_value(json!({"blockHash":block,"baseHash":base_hash,"translatedText":"result 2","encodedText":text})).unwrap()
    }

    #[test]
    fn polish_checks_entire_window_revisions_and_anchors_before_publishing() {
        let db = SqliteStorage::open_in_memory().unwrap();
        let key = key();
        let original = db
            .put_translation_drafts(&key, "terms", &[draft("a"), draft("b")])
            .unwrap();
        let fresh = db
            .put_translation_drafts(&key, "terms", &[draft("b")])
            .unwrap();
        assert_ne!(fresh["b"], original["b"]);
        let a = || patch("a", &original["a"], "result [[M0]]");
        assert!(!db
            .polish_translations(
                &key,
                "terms",
                &[a(), patch("b", &original["b"], "result [[M0]]")]
            )
            .unwrap());
        assert!(db
            .polish_translations(&key, "terms", &[a(), patch("b", &fresh["b"], "missing")])
            .is_err());
        assert!(db
            .translation_records(&key)
            .unwrap()
            .values()
            .all(|r| r.stage == "draft" && r.reviewed_at.is_none()));
        assert!(db
            .polish_translations(
                &key,
                "terms",
                &[a(), patch("b", &fresh["b"], "result [[M0]]")]
            )
            .unwrap());
        assert!(db
            .translation_records(&key)
            .unwrap()
            .values()
            .all(|r| r.stage == "polished"
                && r.reviewed_at.is_some()
                && r.translated_text == "result 2"));
        assert_eq!(
            db.get_translations("paper", "provider", "model", "zh")
                .unwrap()["a"],
            "result [[M0]]"
        );
        let imported = SqliteStorage::open_in_memory().unwrap();
        imported
            .import_archive(&db.export_archive(false, 1).unwrap(), 2)
            .unwrap();
        assert!(imported
            .translation_records(&key)
            .unwrap()
            .values()
            .all(|r| r.stage == "polished"
                && r.encoded_text.as_deref() == Some("result [[M0]]")
                && r.glossary_fingerprint == "terms"));
    }

    #[test]
    fn synced_review_advances_its_draft_without_resurrecting_superseded_work() {
        let directory = tempfile::tempdir().unwrap();
        let a = directory.path().join("a.db");
        let b = directory.path().join("b.db");
        let first = SqliteStorage::open(&a).unwrap();
        let second = SqliteStorage::open(&b).unwrap();
        let key = key();
        let merge = |src: &std::path::Path, dst: &std::path::Path| {
            crate::storage::transfer::merge_snapshot(src, dst, false, true, true).unwrap();
        };
        let originals = first
            .put_translation_drafts(&key, "terms", &[draft("shared"), draft("replaced")])
            .unwrap();
        merge(&a, &b);
        second
            .put_translation_drafts(&key, "terms", &[draft("replaced")])
            .unwrap();
        first
            .polish_translations(
                &key,
                "terms",
                &[
                    patch("shared", &originals["shared"], "clean [[M0]]"),
                    patch("replaced", &originals["replaced"], "obsolete [[M0]]"),
                ],
            )
            .unwrap();
        merge(&a, &b);
        let current = second.translation_records(&key).unwrap();
        assert_eq!(
            current["shared"].encoded_text.as_deref(),
            Some("clean [[M0]]")
        );
        assert_eq!(current["replaced"].stage, "draft");
        assert_ne!(current["replaced"].base_hash, originals["replaced"]);
        merge(&b, &a);
        assert_eq!(
            first.translation_records(&key).unwrap()["replaced"].stage,
            "draft"
        );

        let revisions = first
            .put_translation_drafts(&key, "terms", &[draft("cleared")])
            .unwrap();
        merge(&a, &b);
        second.clear_translations(Some("paper")).unwrap();
        first
            .polish_translations(
                &key,
                "terms",
                &[patch("cleared", &revisions["cleared"], "old [[M0]]")],
            )
            .unwrap();
        merge(&a, &b);
        assert!(second.translation_records(&key).unwrap().is_empty());
    }

    #[test]
    fn failed_sqlite_write_rolls_back_the_whole_draft_batch() {
        let db = SqliteStorage::open_in_memory().unwrap();
        db.lock_connection()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER full_disk BEFORE INSERT ON translations
            WHEN NEW.block_hash='bad' BEGIN SELECT raise(ABORT,'disk full'); END",
            )
            .unwrap();
        let failure = db
            .put_translation_drafts(&key(), "terms", &[draft("ok"), draft("bad")])
            .unwrap_err();
        assert!(failure.to_string().contains("disk full"));
        assert!(db.translation_records(&key()).unwrap().is_empty());
    }
}
