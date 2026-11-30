mod commands;
mod db;
mod destinations;
mod diagnostics;
mod downloads;
mod http;
mod intelligence;
mod library;
mod terminology;
mod updater;
mod window_chrome;

#[cfg(all(test, target_env = "msvc"))]
#[link(name = "resource", kind = "dylib")]
extern "C" {}

use commands::LaunchFiles;
use db::Database;
use http::{HttpClient, RequestRegistry};
use refpin_backend::cache::DiskPdfCacheManager;
#[cfg(test)]
use refpin_backend::credentials::CredentialSlot;
use refpin_backend::credentials::{CredentialVault, OsKeyringVault};
use refpin_backend::parser::{model_manager::ModelManager, queue::LayoutQueue};
use refpin_backend::scholar::ScholarEngine;
use refpin_backend::storage::SqliteStorage;
use refpin_backend::sync::{LocalFirstSyncEngine, SyncEngine};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

const PREFS_KV_KEY: &str = "preferences.v1";

#[derive(Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub pdf_cache_dir: PathBuf,
}

impl AppPaths {
    pub fn from_data_dir(data_dir: PathBuf) -> Self {
        let db_path = data_dir.join("refpin.db");
        let pdf_cache_dir = data_dir.join("pdf_cache");
        Self {
            data_dir,
            db_path,
            pdf_cache_dir,
        }
    }
}

#[derive(Default)]
pub struct IndexGate(pub Arc<tokio::sync::RwLock<()>>);

pub struct SyncGuard(pub tokio::sync::Mutex<()>);

pub fn migrate_legacy_kv_credentials(
    db: &Database,
    vault: &dyn CredentialVault,
) -> Result<(), String> {
    for key in [PREFS_KV_KEY, "network.proxy", "llm.scheduler.v1"] {
        if let Some(raw) = db.get_kv(key)? {
            let mut val: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            let mut envelope = serde_json::json!({key:val.take()});
            refpin_backend::credentials::preferences::migrate(&mut envelope, vault)
                .map_err(|e| e.to_string())?;
            if envelope[key] != serde_json::from_str::<Value>(&raw).map_err(|e| e.to_string())? {
                db.set_kv(key, &envelope[key].to_string())?;
            }
        }
    }
    Ok(())
}

fn extract_pdf_args<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|arg| {
            !arg.starts_with('-')
                && arg.to_ascii_lowercase().ends_with(".pdf")
                && PathBuf::from(arg).is_file()
        })
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_files = extract_pdf_args(std::env::args());
    let http_client = HttpClient::new().expect("build reqwest client");

    let context = tauri::generate_context!();
    let mut builder = tauri::Builder::default();
    let public_key = context
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v["pubkey"].as_str());
    if updater::configured(public_key) {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let pdfs = extract_pdf_args(argv);
            if !pdfs.is_empty() {
                let _ = app.emit("refpin://open-files", pdfs);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .manage(LaunchFiles(Mutex::new(initial_files)))
        .manage(commands::ExportPaths::default())
        .manage(http_client)
        .manage(RequestRegistry::default())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("resolve app_data_dir: {e}"))?;
            let paths = AppPaths::from_data_dir(data_dir);

            diagnostics::backup_db_before_migration(
                &paths.db_path,
                &paths.data_dir.join("backups"),
                refpin_backend::storage::SCHEMA_VERSION,
            )?;
            let _ = diagnostics::append_redacted_log(
                &paths.data_dir.join("logs"),
                "INFO",
                "startup",
                &format!("RefPin Desktop v{} starting", env!("CARGO_PKG_VERSION")),
            );

            let storage = Arc::new(
                SqliteStorage::open(&paths.db_path)
                    .map_err(|e| format!("open backend storage: {e}"))?,
            );
            let vault: Arc<dyn CredentialVault> = Arc::new(OsKeyringVault::new());
            migrate_legacy_kv_credentials(&storage, vault.as_ref())?;
            let prefs = library::config::<Value>(&storage, PREFS_KV_KEY)?;
            if let Some(window) = app.get_webview_window("main") {
                window_chrome::apply_window_chrome(
                    &window,
                    prefs["theme"].as_str().unwrap_or("light"),
                );
            }

            let pdf_cache = Arc::new(DiskPdfCacheManager::new());
            let sync_engine: Arc<dyn SyncEngine> = Arc::new(
                LocalFirstSyncEngine::new(Arc::clone(&vault))
                    .map_err(|e| format!("init sync engine: {e}"))?,
            );
            let models = Arc::new(ModelManager::new(&paths.data_dir));
            app.manage(models);
            app.manage(LayoutQueue::default());
            let scholar_engine = Arc::new(
                ScholarEngine::new(Arc::clone(&vault))
                    .map_err(|e| format!("init scholar engine: {e}"))?,
            );

            let scheduler_config =
                library::config::<refpin_backend::llm::Config>(&storage, intelligence::CONFIG_KEY)
                    .and_then(|config| {
                        config.validate()?;
                        Ok(config)
                    })
                    .unwrap_or_else(|_| {
                        diagnostics::event("invalid_scheduler_config");
                        Default::default()
                    });
            let handle = app.handle().clone();
            app.manage(refpin_backend::llm::Scheduler::new(
                scheduler_config,
                move |status| {
                    let _ = handle.emit("llm-scheduler-status", status);
                },
            ));
            app.manage(IndexGate::default());
            if prefs["translateProfile"]["glossaryAutoUpdate"].as_bool() != Some(false) {
                let db = Arc::clone(&storage);
                let mirror = prefs["translateProfile"]["glossaryPackMirrorUrl"].as_str().map(str::to_owned);
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = refpin_backend::terminology::packs::sync_all_packs(&db, mirror.as_deref());
                });
            }
            app.manage(storage);
            app.manage(vault);
            app.manage(pdf_cache);
            app.manage(sync_engine);
            app.manage(SyncGuard(tokio::sync::Mutex::new(())));
            let proxy = library::config(&app.state::<Arc<SqliteStorage>>(), "network.proxy")?;
            app.state::<HttpClient>()
                .configure(http::PdfRoute::configured(
                    &proxy,
                    app.state::<Arc<dyn CredentialVault>>().as_ref(),
                )?)?;
            scholar_engine.configure_proxy(&proxy)?;
            app.manage(Arc::new(library::Hydrations::default()));
            app.manage(scholar_engine);
            app.manage(paths);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window_chrome::window_set_chrome_theme,
            updater::updater_check,
            updater::updater_install,
            diagnostics::diagnostics_export_bundle,
            intelligence::llm_scheduler_execute,
            intelligence::llm_scheduler_set_priority,
            terminology::terminology_classify_paper,
            terminology::terminology_resolve_glossary,
            terminology::terminology_list_domain_terms,
            terminology::terminology_upsert_domain_term,
            terminology::terminology_delete_domain_term,
            terminology::terminology_list_packs,
            terminology::terminology_install_pack,
            terminology::terminology_sync_all_packs,
            intelligence::llm_scheduler_status,
            intelligence::llm_scheduler_pause,
            intelligence::llm_scheduler_resume,
            intelligence::llm_scheduler_cancel_paper,
            intelligence::llm_scheduler_get_config,
            intelligence::llm_scheduler_validate_config,
            intelligence::llm_scheduler_set_config,
            intelligence::llm_usage_summary,
            intelligence::llm_usage_clear,
            intelligence::rag_index_paper,
            intelligence::rag_search,
            intelligence::rag_ask,
            intelligence::rag_status,
            intelligence::rag_clear,
            library::library_bridge_get_config,
            library::library_bridge_set_config,
            library::library_bridge_detect_zotero,
            library::library_bridge_scan,
            library::backend_scholar_cancel_hydration,
            library::backend_scholar_hydrate_references,
            library::backend_scholar_get_cached_reference,
            library::backend_scholar_references,
            library::backend_scholar_citations,
            library::sync_list_local_snapshots,
            library::sync_restore_local_snapshot,
            downloads::http_download_pdf_stream,
            downloads::http_cancel_download,
            downloads::http_fetch_binary,
            downloads::http_test_proxy,
            downloads::http_get_proxy,
            downloads::http_set_proxy,
            commands::get_launch_files,
            commands::read_pdf_file,
            commands::select_export_path,
            commands::write_export_file,
            commands::fetch_remote_pdf,
            commands::fetch_remote_pdf_cached,
            http::http_post_json,
            http::http_post_sse,
            http::http_get_json,
            http::cancel_http_request,
            commands::db_list_recent_papers,
            commands::db_upsert_paper,
            commands::db_delete_paper,
            commands::db_migrate_paper_identity,
            commands::db_load_paper_state,
            commands::db_save_pins,
            commands::db_save_highlights,
            commands::db_get_translations,
            commands::db_get_translation_records,
            commands::db_put_translation_drafts,
            commands::db_polish_translations,
            commands::db_put_translations,
            commands::db_clear_translations,
            commands::db_get_explanation,
            commands::db_put_explanation,
            commands::db_export_archive,
            commands::db_import_archive,
            commands::db_get_kv,
            commands::db_set_kv,
            commands::list_paper_terms,
            commands::upsert_paper_term,
            commands::delete_paper_term,
            commands::load_canvas,
            commands::save_canvas,
            commands::delete_canvas_entities,
            commands::index_paper_pages,
            commands::search_paper_pages,
            commands::backend_reindex_paper,
            commands::backend_search_library,
            commands::backend_get_credential_status,
            commands::backend_set_credential,
            commands::backend_delete_credential,
            commands::backend_probe_sync,
            commands::backend_sync_now,
            commands::backend_pdf_cache_stats,
            commands::backend_clear_pdf_cache,
            commands::backend_enforce_pdf_cache_limit,
            commands::layout_model_status,
            commands::layout_model_download,
            commands::layout_model_cancel,
            commands::layout_model_delete,
            commands::layout_cache_get,
            commands::layout_cache_put,
            commands::layout_cache_clear,
            commands::layout_parse_enqueue,
            commands::layout_parse_cancel,
            commands::backend_layout_parser_status,
            commands::backend_parse_page_layout,
            commands::backend_scholar_search,
            commands::backend_scholar_resolve_oa,
            commands::open_app_data_dir,
            commands::open_external_url,
            commands::append_diagnostic_log,
        ])
        .run(context)
        .expect("error while running RefPin Desktop");
}

#[cfg(test)]
mod tests {
    use super::*;
    use refpin_backend::credentials::InMemoryCredentialVault;
    use refpin_backend::storage::{FullTextSearchStore, PaperTermsStore};
    use refpin_backend::{BackendError, BackendResult};

    struct UnavailableVault;

    impl CredentialVault for UnavailableVault {
        fn get_secret(&self, _slot: CredentialSlot) -> BackendResult<Option<String>> {
            Err(BackendError::Security("keyring unavailable".to_string()))
        }
        fn set_secret(&self, _slot: CredentialSlot, _value: &str) -> BackendResult<()> {
            Err(BackendError::Security("keyring unavailable".to_string()))
        }
        fn delete_secret(&self, _slot: CredentialSlot) -> BackendResult<()> {
            Err(BackendError::Security("keyring unavailable".to_string()))
        }
    }

    #[test]
    fn migrates_legacy_kv_credentials_into_keyring_and_scrubs_sqlite() {
        let db = Database::open_in_memory().unwrap();
        let vault = InMemoryCredentialVault::new();
        db.set_kv(
            PREFS_KV_KEY,
            r#"{
                "theme": "dark",
                "translateProfile": { "apiKey": "sk-legacy-123", "model": "deepseek-chat" },
                "layoutParserConfig": { "externalApiKey": "ext-legacy-456", "engine": "external_api" },
                "cloudSyncConfig": { "webdavPassword": "dav-legacy-789", "webdavUrl": "https://dav.example.com" }
            }"#,
        )
        .unwrap();

        migrate_legacy_kv_credentials(&db, &vault).unwrap();

        assert_eq!(
            vault
                .get_secret(CredentialSlot::LlmApiKey)
                .unwrap()
                .as_deref(),
            Some("sk-legacy-123")
        );
        assert_eq!(
            vault
                .get_secret(CredentialSlot::ExternalParserToken)
                .unwrap()
                .as_deref(),
            Some("ext-legacy-456")
        );
        assert_eq!(
            vault
                .get_secret(CredentialSlot::WebdavPassword)
                .unwrap()
                .as_deref(),
            Some("dav-legacy-789")
        );

        let updated = db.get_kv(PREFS_KV_KEY).unwrap().unwrap();
        assert!(!updated.contains("sk-legacy-123"));
        assert!(!updated.contains("ext-legacy-456"));
        assert!(!updated.contains("dav-legacy-789"));
        assert!(updated.contains("\"theme\":\"dark\""));
        assert!(updated.contains("deepseek-chat"));
    }

    #[test]
    fn legacy_migration_preserves_existing_keyring_and_keeps_kv_on_keyring_error() {
        let db = Database::open_in_memory().unwrap();
        let vault = InMemoryCredentialVault::new();
        vault
            .set_secret(CredentialSlot::LlmApiKey, "sk-already-in-keyring")
            .unwrap();
        db.set_kv(
            PREFS_KV_KEY,
            r#"{"translateProfile":{"apiKey":"sk-old-duplicate"}}"#,
        )
        .unwrap();

        migrate_legacy_kv_credentials(&db, &vault).unwrap();
        assert_eq!(
            vault
                .get_secret(CredentialSlot::LlmApiKey)
                .unwrap()
                .as_deref(),
            Some("sk-already-in-keyring")
        );
        let scrubbed = db.get_kv(PREFS_KV_KEY).unwrap().unwrap();
        assert!(!scrubbed.contains("sk-old-duplicate"));

        // Unavailable keyring must never scrub SQLite or fail
        let db_err = Database::open_in_memory().unwrap();
        db_err
            .set_kv(
                PREFS_KV_KEY,
                r#"{"translateProfile":{"apiKey":"sk-keep-me"}}"#,
            )
            .unwrap();
        assert!(migrate_legacy_kv_credentials(&db_err, &UnavailableVault).is_err());
        assert!(db_err
            .get_kv(PREFS_KV_KEY)
            .unwrap()
            .unwrap()
            .contains("sk-keep-me"));
    }

    #[test]
    fn database_and_backend_storage_share_sqlite_file_and_purge_fts_on_delete() {
        let tmp_dir =
            std::env::temp_dir().join(format!("refpin_ipc_integration_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let paths = AppPaths::from_data_dir(tmp_dir.clone());

        let db = Database::open(&paths.db_path).unwrap();
        let storage = SqliteStorage::open(&paths.db_path).unwrap();
        let version: i64 = rusqlite::Connection::open(&paths.db_path)
            .unwrap()
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, refpin_backend::storage::SCHEMA_VERSION);

        db.upsert_paper(&db::PaperRecord {
            paper_hash: "h-shared".to_string(),
            file_path: None,
            file_name: "Attention Is All You Need.pdf".to_string(),
            sample_id: None,
            num_pages: 15,
            last_page: 1,
            last_scroll_top: 0.0,
            scale: 1.25,
            last_opened_at: 1000,
            pin_count: 0,
        })
        .unwrap();
        assert_eq!(storage.search_library("Attention", 10).unwrap().len(), 1);

        storage
            .upsert_paper_term(&refpin_backend::schema::PaperTermRecordDto {
                paper_hash: "h-shared".to_string(),
                term: "transformer".to_string(),
                translation: "变换器".to_string(),
                locked: true,
                updated_at: 2000,
                origin: None,
            })
            .unwrap();
        assert_eq!(storage.list_paper_terms("h-shared").unwrap().len(), 1);
        assert_eq!(storage.search_library("变换器", 10).unwrap().len(), 1);

        db.delete_paper("h-shared").unwrap();
        storage.reindex_paper("h-shared").unwrap();
        assert!(storage.search_library("Attention", 10).unwrap().is_empty());
        assert!(storage.search_library("变换器", 10).unwrap().is_empty());

        drop(storage);
        drop(db);
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
