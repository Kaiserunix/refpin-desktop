use super::{sqlite_io, SqliteStorage};
use crate::schema::ParsedPageLayoutDto;
use crate::{BackendError, BackendResult};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Eq, Hash, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutCacheKey {
    pub paper_hash: String,
    pub page_number: u32,
    pub parser_key: String,
    pub render_fingerprint: String,
}

impl SqliteStorage {
    pub fn layout_cache_get(
        &self,
        key: &LayoutCacheKey,
    ) -> BackendResult<Option<ParsedPageLayoutDto>> {
        let conn = self.lock_connection()?;
        let row: Option<(String, String, String)> = conn
            .query_row(
                "SELECT zones_json, parser_version, source FROM layout_zone_cache
             WHERE paper_hash=?1 AND page_number=?2 AND parser_key=?3 AND render_fingerprint=?4",
                params![
                    key.paper_hash,
                    key.page_number,
                    key.parser_key,
                    key.render_fingerprint
                ],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(sqlite_io("read layout cache"))?;
        row.map(|(zones, engine_version, source)| {
            Ok(ParsedPageLayoutDto {
                paper_hash: key.paper_hash.clone(),
                page_number: key.page_number,
                engine_version,
                zones: serde_json::from_str(&zones).map_err(|e| BackendError::Io(e.to_string()))?,
                engine: serde_json::from_str(&source)
                    .map_err(|e| BackendError::Io(e.to_string()))?,
            })
        })
        .transpose()
    }
    pub fn layout_cache_put(
        &self,
        key: &LayoutCacheKey,
        page: &ParsedPageLayoutDto,
    ) -> BackendResult<()> {
        if key.paper_hash != page.paper_hash
            || key.page_number != page.page_number
            || key.page_number == 0
            || key.parser_key.is_empty()
            || key.render_fingerprint.is_empty()
        {
            return Err(BackendError::InvalidInput(
                "invalid layout cache identity".into(),
            ));
        }
        let zones =
            serde_json::to_string(&page.zones).map_err(|e| BackendError::Io(e.to_string()))?;
        let source =
            serde_json::to_string(&page.engine).map_err(|e| BackendError::Io(e.to_string()))?;
        let written = self.lock_connection()?.execute(
            "INSERT INTO layout_zone_cache
             (paper_hash,page_number,parser_key,render_fingerprint,zones_json,parser_version,source)
             SELECT ?1,?2,?3,?4,?5,?6,?7 FROM papers WHERE paper_hash=?1 AND deleted_at IS NULL
             ON CONFLICT DO UPDATE SET zones_json=excluded.zones_json,parser_version=excluded.parser_version,
             source=excluded.source,updated_at=unixepoch()",
            params![key.paper_hash, key.page_number, key.parser_key, key.render_fingerprint, zones, page.engine_version, source],
        ).map_err(sqlite_io("write layout cache"))?;
        if written == 0 {
            return Err(BackendError::InvalidInput(
                "Paper is absent or deleted".into(),
            ));
        }
        Ok(())
    }
    pub fn layout_cache_clear(&self, paper: Option<&str>) -> BackendResult<()> {
        self.lock_connection()?
            .execute(
                "DELETE FROM layout_zone_cache WHERE ?1 IS NULL OR paper_hash=?1",
                [paper],
            )
            .map_err(sqlite_io("clear layout cache"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::LayoutEngineKind;
    #[test]
    fn upgrade_v4_roundtrip_and_delete() {
        let db = SqliteStorage::open_in_memory().unwrap();
        let conn = db.connection.into_inner().unwrap();
        conn.execute_batch("DROP TABLE scholar_graph_cache; DROP TABLE scholar_reference_cache; DROP TRIGGER layout_cache_on_soft_delete; DROP TABLE layout_zone_cache; PRAGMA user_version=4;
          INSERT INTO papers(paper_hash,file_name) VALUES ('p','test.pdf');").unwrap();
        let db = SqliteStorage::from_connection(conn).unwrap();
        assert_eq!(db.pragma_i64("user_version").unwrap(), super::super::SCHEMA_VERSION);
        let key = LayoutCacheKey {
            paper_hash: "p".into(),
            page_number: 1,
            parser_key: "onnx".into(),
            render_fingerprint: "v1".into(),
        };
        let page = ParsedPageLayoutDto {
            paper_hash: "p".into(),
            page_number: 1,
            engine_version: "1".into(),
            engine: LayoutEngineKind::LocalOnnx,
            zones: vec![],
        };
        db.layout_cache_put(&key, &page).unwrap();
        assert_eq!(db.layout_cache_get(&key).unwrap(), Some(page.clone()));
        assert!(db
            .layout_cache_get(&LayoutCacheKey {
                render_fingerprint: "v2".into(),
                ..key.clone()
            })
            .unwrap()
            .is_none());
        db.layout_cache_clear(Some("p")).unwrap();
        assert!(db.layout_cache_get(&key).unwrap().is_none());
        db.layout_cache_put(&key, &page).unwrap();
        db.lock_connection()
            .unwrap()
            .execute("DELETE FROM papers", [])
            .unwrap();
        assert!(db.layout_cache_get(&key).unwrap().is_none());
    }
}
