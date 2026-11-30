use super::*;
use std::fs;
fn folder(db: &Path) -> BackendResult<PathBuf> {
    Ok(db
        .parent()
        .ok_or_else(|| BackendError::InvalidInput("database has no parent".into()))?
        .join("backups")
        .join("sync-snapshots"))
}
fn io(e: std::io::Error) -> BackendError {
    BackendError::Io(format!("local snapshot: {e}"))
}
pub fn list(db: &Path) -> BackendResult<Vec<String>> {
    let dir = folder(db)?;
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir).map_err(io)? {
        let entry = entry.map_err(io)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let stamp = name
            .strip_prefix("sync-")
            .and_then(|s| s.strip_suffix(".db"));
        if entry.file_type().map_err(io)?.is_file()
            && stamp.is_some_and(|s| s.len() == 20 && s.bytes().all(|b| b.is_ascii_digit()))
        {
            entries.push(name)
        }
    }
    entries.sort_unstable_by(|a, b| b.cmp(a));
    Ok(entries)
}
pub fn save(db: &Path) -> BackendResult<()> {
    validate_regular_file(db, "SQLite database")?;
    let dir = folder(db)?;
    fs::create_dir_all(&dir).map_err(io)?;
    let tmp = tempfile::NamedTempFile::new_in(&dir)
        .map_err(io)?
        .into_temp_path();
    let source = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(sqlite_error("open snapshot source"))?;
    source
        .backup(rusqlite::DatabaseName::Main, &tmp, None)
        .map_err(sqlite_error("save local snapshot"))?;
    let ts = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    tmp.persist_noclobber(dir.join(format!("sync-{ts:020}.db")))
        .map_err(|e| io(e.error))?;
    for old in list(db)?.into_iter().skip(3) {
        fs::remove_file(dir.join(old)).map_err(io)?;
    }
    Ok(())
}
pub fn restore(db: &Path, name: &str) -> BackendResult<()> {
    let storage = crate::storage::SqliteStorage::open(db)?;
    restore_into(&storage, db, name)
}

pub fn restore_into(
    storage: &crate::storage::SqliteStorage,
    db: &Path,
    name: &str,
) -> BackendResult<()> {
    if !list(db)?.iter().any(|item| item == name) {
        return Err(BackendError::InvalidInput("unknown snapshot".into()));
    }
    let path = folder(db)?.join(name);
    let source = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(sqlite_error("open local snapshot"))?;
    // Migrate a private working copy before replacing any live pages.
    let temporary = TempRunDir::new()?;
    let staged = temporary.path().join("restore.db");
    source
        .backup(rusqlite::DatabaseName::Main, &staged, None)
        .map_err(sqlite_error("stage restore"))?;
    let prepared = crate::storage::SqliteStorage::open(staged)?;
    let source = prepared.lock_connection()?;
    let mut dest = storage.lock_connection()?;
    let backup =
        rusqlite::backup::Backup::new(&source, &mut dest).map_err(sqlite_error("begin restore"))?;
    backup
        .run_to_completion(256, Duration::from_millis(10), None)
        .map_err(sqlite_error("restore snapshot"))
}
