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

static RULES: std::sync::LazyLock<Vec<(regex::Regex, &'static str)>> = std::sync::LazyLock::new(
    || {
        [
    (r"(?i)\b[a-z]:[\\/]+users[\\/]+[^\\/\r\n]+", "<USER_HOME>"),
    (r"/(?:Users|home)/[^/\r\n]+", "<USER_HOME>"),
    (r"(?i)([a-z][a-z0-9+.-]*://)[^/\s?#]+@", "$1<REDACTED>@"),
    (r"(?i)\b(?:bearer|basic)\s+\S+", "[REDACTED]"),
    (r"(?i)(?:sk[-_]|AIza|gh[pousr]_|github_pat_|AKIA)[a-z0-9_./+=-]+", "[REDACTED]"),
    // Header and assignment values can be quoted, contain spaces, or span a line.
    // Drop the remainder of the entry once a secret field begins.
    (r#"(?is)["']?[\w.-]*(?:api[-_]?key|access[-_]?key|authorization|cookie|password|passphrase|secret|token)[\w.-]*["']?\s*[:=].*"#, "[REDACTED]"),
].into_iter().map(|(pattern,replacement)|(regex::Regex::new(pattern).unwrap(),replacement)).collect()
    },
);

pub fn redact_diagnostic_text(raw: &str) -> String {
    let mut text = raw.to_owned();
    for (rule, replacement) in RULES.iter() {
        text = rule.replace_all(&text, *replacement).into_owned();
    }
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_LINE_CHARS)
        .collect()
}

static EVENTS: std::sync::Mutex<std::collections::VecDeque<(u128, &'static str)>> =
    std::sync::Mutex::new(std::collections::VecDeque::new());
pub(crate) fn event(code: &'static str) {
    let mut events = EVENTS.lock().unwrap();
    if events.len() >= 128 {
        events.pop_front();
    }
    events.push_back((now_epoch_ms(), code));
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
    let safe_source: String = redact_diagnostic_text(source)
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
        .take(48)
        .collect();
    event(match (safe_level, source) {
        (_, "startup") => "startup",
        (_, "canvas") => "canvas_event",
        (_, "search") => "index_event",
        ("ERROR", _) => "application_error",
        ("WARN", _) => "application_warning",
        _ => "application_event",
    });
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

fn database_stats(path: &Path) -> Result<serde_json::Value, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let mut counts = std::collections::BTreeMap::new();
    let mut stmt=conn.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type IN ('table','virtual') AND name NOT LIKE 'sqlite_%' ORDER BY name").map_err(|e|e.to_string())?;
    for name in stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
    {
        let name = name.map_err(|e| e.to_string())?;
        if !name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') {
            continue;
        }
        let count: i64 = conn
            .query_row(&format!("SELECT count(*) FROM \"{name}\""), [], |r| {
                r.get(0)
            })
            .map_err(|e| e.to_string())?;
        counts.insert(name, count);
    }
    Ok(serde_json::json!({"userVersion":version,"rowCounts":counts}))
}
#[derive(serde::Serialize)]
pub struct Export {
    path: std::path::PathBuf,
    summary: serde_json::Value,
}
fn scrub(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::String(s) => *s = redact_diagnostic_text(s),
        serde_json::Value::Array(a) => a.iter_mut().for_each(scrub),
        serde_json::Value::Object(o) => {
            for (key, v) in o.iter_mut() {
                let key = key.to_ascii_lowercase().replace(['-', '_'], "");
                if [
                    "apikey",
                    "passphrase",
                    "password",
                    "authorization",
                    "secret",
                    "credential",
                    "cookie",
                    "accesstoken",
                    "refreshtoken",
                    "sessiontoken",
                ]
                .iter()
                .any(|field| key.contains(field))
                    || key == "token"
                {
                    *v = serde_json::Value::String("[REDACTED]".into());
                } else {
                    scrub(v)
                }
            }
        }
        _ => {}
    }
}
fn write_bundle(path: &Path, mut bundle: serde_json::Value, overwrite: bool) -> Result<(), String> {
    scrub(&mut bundle);
    let dir = path.parent().ok_or("Missing diagnostics directory")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer_pretty(&mut file, &bundle).map_err(|e| e.to_string())?;
    if overwrite {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    }
    .map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn diagnostics_export_bundle(
    app: tauri::AppHandle,
    save_as: Option<bool>,
) -> Result<Option<Export>, String> {
    use refpin_backend::{
        llm::Scheduler, parser::model_manager::ModelManager, proxy::ProxyConfig,
        storage::SqliteStorage,
    };
    use serde_json::{json, Value};
    use std::sync::Arc;
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;
    crate::library::worker(move || {
        let paths = app.state::<crate::AppPaths>();
        let db = app.state::<Arc<SqliteStorage>>();
        let status = app.state::<Arc<ModelManager>>().status()?;
        let prefs: Value = crate::library::config(&db, crate::PREFS_KV_KEY)?;
        let sync = prefs
            .pointer("/cloudSyncConfig/mode")
            .and_then(Value::as_str)
            .filter(|mode| matches!(*mode, "folder" | "webdav" | "s3"))
            .unwrap_or("off");
        let snapshots = refpin_backend::sync::snapshots::list(&paths.db_path)
            .map_err(|e| e.to_string())?
            .len();
        let proxy: ProxyConfig = crate::library::config(&db, "network.proxy")?;
        let summary = json!({
            "version": app.package_info().version.to_string(),
            "os": std::env::consts::OS, "arch": std::env::consts::ARCH,
            "webview": tauri::webview_version().ok(), "sqlite": database_stats(&paths.db_path)?,
            "layout": {"status": status.status, "runtimeReady": status.runtime_ready},
            "sync": {"provider": sync, "snapshots": snapshots},
            "proxyMode": proxy.mode, "scheduler": app.state::<Scheduler>().status(),
            "usage": db.usage_summary()?.total, "rag": db.rag_status()?
        });
        let filename = format!("refpin-diagnostics-{}.json", now_epoch_ms());
        let choose = save_as.unwrap_or(false);
        let path = if choose {
            let selection = app
                .dialog()
                .file()
                .add_filter("JSON", &["json"])
                .set_file_name(&filename)
                .blocking_save_file();
            let Some(path) = selection else {
                return Ok(None);
            };
            path.into_path().map_err(|e| e.to_string())?
        } else {
            paths.data_dir.join("diagnostics").join(filename)
        };
        let mut bundle = summary.clone();
        bundle["events"] = json!(*EVENTS.lock().unwrap());
        write_bundle(&path, bundle, choose)?;
        Ok::<_, String>(Some(Export { path, summary }))
    })
    .await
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
    fn exported_json_redacts_paths_headers_and_secrets_at_every_depth() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("bundle.json");
        let bundle = serde_json::json!({"locations":[r"C:\Users\Secret Name\dir", "/home/linuxuser/notes", "/Users/macuser/project"],
          "events":["failed(sk-sensitiveKey)","Bearer abc.def.ghi","https://alicia:password@host/a","AIzaAbCdEf", "ghp_xyz","AKIAXYZ","X-Api-Key: secret header value"],
          "config":{"syncPassphrase":"secret phrase with spaces","Authorization":"private header","promptTokens":87}});
        write_bundle(&path, bundle, false).unwrap();
        let text = fs::read_to_string(path).unwrap();
        for secret in [
            "Secret Name",
            "linuxuser",
            "macuser",
            "sensitiveKey",
            "abc.def.ghi",
            "alicia",
            "password@",
            "AIza",
            "ghp_",
            "AKIA",
            "secret header value",
            "secret phrase",
            "private header",
        ] {
            assert!(!text.contains(secret), "{secret}");
        }
        assert!(text.contains("<REDACTED>@host"));
        assert!(text.contains("87"));
        assert_eq!(text.matches("<USER_HOME>").count(), 3);
    }

    #[test]
    fn database_inventory_exposes_only_counts_and_log_source_is_redacted_before_normalization() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("inventory.db");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE papers(title,notes); INSERT INTO papers VALUES ('private title','private note'); PRAGMA user_version=7;").unwrap();
        let inventory = database_stats(&path).unwrap();
        assert_eq!(
            inventory,
            serde_json::json!({"userVersion":7,"rowCounts":{"papers":1}})
        );
        append_redacted_log(
            temp.path(),
            "WARN",
            "Bearer privateSourceToken",
            "connection lost",
        )
        .unwrap();
        let log = fs::read_to_string(temp.path().join("refpin.log")).unwrap();
        assert!(!log.contains("privateSourceToken"));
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
