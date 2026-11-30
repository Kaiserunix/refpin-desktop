use crate::{BackendError, BackendResult};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

#[derive(Default, Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub zotero_directory: Option<PathBuf>,
    pub watched_folders: Vec<PathBuf>,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPdf {
    pub source: &'static str,
    pub path: PathBuf,
    pub filename: String,
    pub title: String,
    pub authors: Vec<String>,
    pub year: Option<String>,
    pub doi: Option<String>,
    pub size: u64,
    pub modified_at: u64,
}
fn io(e: impl std::fmt::Display) -> BackendError {
    BackendError::Io(e.to_string())
}

pub fn detect_zotero() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .map(|p| p.join("Zotero"))
        .filter(|p| p.join("zotero.sqlite").is_file())
}

fn entry(path: &Path) -> Option<LibraryPdf> {
    if !path.extension()?.eq_ignore_ascii_case("pdf") {
        return None;
    }
    let meta = path.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    let filename = path.file_name()?.to_string_lossy().into_owned();
    Some(LibraryPdf {
        source: "folder",
        path: path.to_owned(),
        title: path.file_stem()?.to_string_lossy().into_owned(),
        filename,
        authors: vec![],
        year: None,
        doi: None,
        size: meta.len(),
        modified_at: meta
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_secs(),
    })
}
fn scan_folder(root: &Path, depth: usize, files: &mut BTreeMap<PathBuf, LibraryPdf>) {
    let Ok(dir) = fs::read_dir(root) else { return };
    for item in dir.flatten() {
        if item.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(item.path()) else {
            continue;
        };
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & (2 | 4 | 0x400) != 0 {
                continue;
            }
        }
        if meta.is_dir() && depth < 8 {
            scan_folder(&item.path(), depth + 1, files)
        } else if meta.is_file() {
            if let Some(pdf) = entry(&item.path()) {
                files.entry(pdf.path.clone()).or_insert(pdf);
            }
        }
    }
}
fn snapshot(root: &Path, tmp: &Path) -> BackendResult<()> {
    let names = ["zotero.sqlite", "zotero.sqlite-wal"];
    let stamp = || -> BackendResult<_> {
        let inspect = |name: &str| match fs::metadata(root.join(name)) {
            Ok(m) => Ok(Some((m.len(), m.modified().map_err(io)?))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(io(e)),
        };
        Ok([inspect(names[0])?, inspect(names[1])?])
    };
    for _ in 0..3 {
        let before = stamp()?;
        fs::copy(root.join(names[0]), tmp.join(names[0])).map_err(io)?;
        if before[1].is_some() {
            if fs::copy(root.join(names[1]), tmp.join(names[1])).is_err() {
                continue;
            }
        } else if tmp.join(names[1]).exists() {
            fs::remove_file(tmp.join(names[1])).map_err(io)?;
        }
        if before == stamp()? {
            return Ok(());
        }
    }
    Err(io("Zotero changed during snapshot"))
}

fn zotero(root: &Path, files: &mut BTreeMap<PathBuf, LibraryPdf>) -> BackendResult<()> {
    let temporary = tempfile::tempdir().map_err(io)?;
    snapshot(root, temporary.path())?;
    // SQLite builds its own shared-memory index for the copied WAL.
    let conn = Connection::open_with_flags(
        temporary.path().join("zotero.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(io)?;
    conn.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF")
        .map_err(io)?;
    let mut attachments=conn.prepare("SELECT i.key,a.path,coalesce(a.parentItemID,a.itemID) FROM itemAttachments a JOIN items i USING(itemID) WHERE lower(a.path) LIKE '%.pdf'").map_err(io)?;
    let mut fields=conn.prepare("SELECT f.fieldName,v.value FROM itemData d JOIN fields f USING(fieldID) JOIN itemDataValues v USING(valueID) WHERE d.itemID=? AND f.fieldName IN ('title','date','DOI')").map_err(io)?;
    let mut authors=conn.prepare("SELECT trim(coalesce(c.firstName,'') || ' ' || c.lastName) FROM itemCreators ic JOIN creators c USING(creatorID) WHERE ic.itemID=? ORDER BY ic.orderIndex").map_err(io)?;
    let mut rows = attachments.query([]).map_err(io)?;
    while let Some(row) = rows.next().map_err(io)? {
        let key: String = row.get(0).map_err(io)?;
        let raw: String = row.get(1).map_err(io)?;
        let item: i64 = row.get(2).map_err(io)?;
        let path = if let Some(name) = raw.strip_prefix("storage:") {
            let safe = |s: &str| {
                !s.is_empty()
                    && Path::new(s)
                        .components()
                        .all(|c| matches!(c, Component::Normal(_)))
            };
            if !safe(name) || !safe(&key) {
                continue;
            }
            root.join("storage").join(key).join(name)
        } else {
            PathBuf::from(raw)
        };
        if !path.is_absolute() {
            continue;
        }
        let Some(mut pdf) = entry(&path) else {
            continue;
        };
        let mut values = fields.query([item]).map_err(io)?;
        while let Some(field) = values.next().map_err(io)? {
            let name: String = field.get(0).map_err(io)?;
            let val: String = field.get(1).map_err(io)?;
            match name.as_str() {
                "title" => pdf.title = val,
                "DOI" => pdf.doi = Some(val),
                "date" => {
                    pdf.year = val
                        .split(|c: char| !c.is_ascii_digit())
                        .find(|s| s.len() == 4 && *s != "0000")
                        .map(str::to_owned)
                }
                _ => {}
            }
        }
        pdf.source = "zotero";
        pdf.authors = authors
            .query_map([item], |r| r.get(0))
            .map_err(io)?
            .collect::<Result<_, _>>()
            .map_err(io)?;
        files.insert(pdf.path.clone(), pdf);
    }
    Ok(())
}

pub fn scan(config: &Config, include_zotero: bool) -> BackendResult<Vec<LibraryPdf>> {
    let mut files = BTreeMap::new();
    for root in &config.watched_folders {
        if root.is_absolute() {
            scan_folder(root, 0, &mut files);
        }
    }
    if include_zotero {
        if let Some(root) = config.zotero_directory.clone().or_else(detect_zotero) {
            zotero(&root, &mut files)?;
        }
    }
    Ok(files.into_values().collect())
}
