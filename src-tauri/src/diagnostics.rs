use rusqlite::{Connection, OpenFlags};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 512 * 1024;
const MAX_LINE_CHARS: usize = 1024;

fn now_epoch_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Strips control characters, caps length, and redacts Bearer/Basic/API-key style tokens
/// so diagnostic logs never persist user credentials.
pub fn redact_diagnostic_text(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .take(MAX_LINE_CHARS)
        .collect();

    let mut out = Vec::new();
    let mut redact_next = false;
    for token in cleaned.split_whitespace() {
        let lower = token.to_ascii_lowercase();
        if redact_next {
            out.push("[REDACTED]".to_string());
            redact_next = false;
            continue;
        }
        if lower == "bearer" || lower == "basic" {
            out.push(token.to_string());
            redact_next = true;
            continue;
        }
        if lower.starts_with("sk-") || lower.starts_with("sk_") {
            out.push("[REDACTED]".to_string());
            continue;
        }
        if let Some((key, _val)) = token.split_once('=') {
            let k = key.to_ascii_lowercase();
            if k.contains("key")
                || k.contains("secret")
                || k.contains("pass")
                || k.contains("token")
            {
                out.push(format!("{key}=[REDACTED]"));
                continue;
            }
        }
        if let Some((key, _val)) = token.split_once(':') {
            let k = key.trim_matches(|c| c == '"' || c == '\'').to_ascii_lowercase();
            if k.contains("apikey")
                || k.contains("api_key")
                || k.contains("password")
                || k.contains("passphrase")
                || k.contains("authorization")
            {
                out.push(format!("{key}:[REDACTED]"));
                continue;
            }
        }
        out.push(token.to_string());
    }
    out.join(" ")
}

pub fn append_redacted_log(
    logs_dir: &Path,
    level: &str,
    source: &str,
    message: &str,
) -> Result<(), String> {
    fs::create_dir_all(logs_dir).map_err(|e| format!("create logs dir: {e}"))?;
    let log_path = logs_dir.join("refpin.log");

    if let Ok(meta) = fs::symlink_metadata(&log_path) {
        if meta.file_type().is_symlink() {
            return Err("refusing to write diagnostic log through symlink".to_string());
        }
        if meta.len() >= MAX_LOG_BYTES {
            let rotated = logs_dir.join("refpin.log.prev");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&log_path, &rotated);
        }
    }

    let safe_level = match level.trim().to_ascii_uppercase().as_str() {
        "ERROR" => "ERROR",
        "WARN" | "WARNING" => "WARN",
        _ => "INFO",
    };
    let safe_source: String = source
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
        .take(48)
        .collect();
    let safe_msg = redact_diagnostic_text(message);
    let line = format!(
        "[{}] [{}] [{}] {}\n",
        now_epoch_ms(),
        safe_level,
        if safe_source.is_empty() {
            "app"
        } else {
            &safe_source
        },
        safe_msg
    );

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("open diagnostic log: {e}"))?;
    file.write_all(line.as_bytes())
        .map_err(|e| format!("write diagnostic log: {e}"))?;
    Ok(())
}

/// Best-effort pre-migration atomic SQLite snapshot when an existing database has
/// `PRAGMA user_version < target_version`. Uses `VACUUM INTO` (never copies live WAL/SHM).
pub fn backup_db_before_migration(db_path: &Path, backups_dir: &Path, target_version: i64) {
    let Ok(meta) = fs::symlink_metadata(db_path) else {
        return;
    };
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() == 0 {
        return;
    }

    let Ok(conn) = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return;
    };
    let _ = conn.busy_timeout(std::time::Duration::from_secs(3));
    let current_version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap_or(0);
    if current_version >= target_version {
        return;
    }

    if fs::create_dir_all(backups_dir).is_err() {
        return;
    }
    let backup_path = backups_dir.join(format!(
        "refpin-pre-v{target_version}-from-v{current_version}-{}.db",
        now_epoch_ms()
    ));
    let _ = conn.execute(
        "VACUUM INTO ?1",
        rusqlite::params![backup_path.to_string_lossy().as_ref()],
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_and_secrets_in_diagnostic_logs() {
        let raw = "Authorization: Bearer sk-abc123456789 failed for apiKey=my_secret_val password=topsecret\nnext";
        let safe = redact_diagnostic_text(raw);
        assert!(!safe.contains("sk-abc123456789"));
        assert!(!safe.contains("my_secret_val"));
        assert!(!safe.contains("topsecret"));
        assert!(!safe.contains('\n'));
        assert!(safe.contains("[REDACTED]"));
    }

    #[test]
    fn creates_pre_migration_backup_only_when_db_version_is_older() {
        let root = std::env::temp_dir().join(format!(
            "refpin_diag_test_{}_{}",
            std::process::id(),
            now_epoch_ms()
        ));
        let db_path = root.join("refpin.db");
        let backups_dir = root.join("backups");
        fs::create_dir_all(&root).unwrap();

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE papers (paper_hash TEXT PRIMARY KEY);
                 INSERT INTO papers VALUES ('p1');
                 PRAGMA user_version = 2;",
            )
            .unwrap();
        }

        backup_db_before_migration(&db_path, &backups_dir, 3);
        let backups: Vec<_> = fs::read_dir(&backups_dir)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert_eq!(backups.len(), 1);

        // Already at v3: should not create another backup
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch("PRAGMA user_version = 3;").unwrap();
        }
        backup_db_before_migration(&db_path, &backups_dir, 3);
        let backups_after: Vec<_> = fs::read_dir(&backups_dir)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert_eq!(backups_after.len(), 1);

        let _ = fs::remove_dir_all(&root);
    }
}
