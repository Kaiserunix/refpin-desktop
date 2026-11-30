use crate::{AppPaths, SyncGuard};
use refpin_backend::{
    library_bridge::{self, Config, LibraryPdf},
    schema::ScholarPaperHitDto as Hit,
    scholar::{references::Reference, ScholarEngine},
    storage::SqliteStorage,
    sync::snapshots,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::State;

pub(crate) async fn worker<T: Send + 'static, E: std::fmt::Display + Send + 'static>(
    f: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
pub(crate) fn config<T: serde::de::DeserializeOwned + Default>(
    db: &SqliteStorage,
    key: &str,
) -> Result<T, String> {
    db.get_kv(key)?
        .map(|v| serde_json::from_str(&v).map_err(|e| e.to_string()))
        .transpose()
        .map(Option::unwrap_or_default)
}

#[tauri::command]
pub fn library_bridge_get_config(db: State<'_, Arc<SqliteStorage>>) -> Result<Config, String> {
    config(&db, "library.bridge")
}
#[tauri::command]
pub fn library_bridge_set_config(
    config: Config,
    db: State<'_, Arc<SqliteStorage>>,
) -> Result<(), String> {
    if config
        .watched_folders
        .iter()
        .chain(config.zotero_directory.iter())
        .any(|p| !p.is_absolute())
    {
        return Err("Library paths must be absolute".into());
    }
    db.set_kv(
        "library.bridge",
        &serde_json::to_string(&config).map_err(|e| e.to_string())?,
    )
}
#[tauri::command]
pub fn library_bridge_detect_zotero() -> Option<PathBuf> {
    library_bridge::detect_zotero()
}
#[tauri::command]
pub async fn library_bridge_scan(
    db: State<'_, Arc<SqliteStorage>>,
    watched_only: Option<bool>,
) -> Result<Vec<LibraryPdf>, String> {
    let cfg = config(&db, "library.bridge")?;
    worker(move || library_bridge::scan(&cfg, !watched_only.unwrap_or(false))).await
}

#[derive(Default)]
pub struct Hydrations {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
    gate: Mutex<()>,
}
#[tauri::command]
pub fn backend_scholar_cancel_hydration(request_id: String, jobs: State<'_, Arc<Hydrations>>) {
    if let Some(token) = jobs.running.lock().unwrap().remove(&request_id) {
        token.store(true, Ordering::Release)
    }
}
#[tauri::command]
pub async fn backend_scholar_hydrate_references(
    gate: State<'_, crate::IndexGate>,
    request_id: String,
    references: Vec<Reference>,
    jobs: State<'_, Arc<Hydrations>>,
    db: State<'_, Arc<SqliteStorage>>,
    scholar: State<'_, Arc<ScholarEngine>>,
) -> Result<Vec<Hit>, String> {
    let indexing = gate.0.clone().read_owned().await;
    let jobs = Arc::clone(&jobs);
    let db = Arc::clone(&db);
    let scholar = Arc::clone(&scholar);
    let storage = Arc::clone(&db);
    let (hits, misses) = worker(move || {
        let mut hits = Vec::new();
        let mut misses = Vec::new();
        for reference in references {
            match storage.cached_reference(&reference)? {
                Some(hit) => hits.push(hit),
                None => misses.push(reference),
            }
        }
        Ok::<_, refpin_backend::BackendError>((hits, misses))
    })
    .await?;
    if misses.is_empty() {
        return Ok(hits);
    }
    let token = Arc::new(AtomicBool::new(false));
    if let Some(old) = jobs
        .running
        .lock()
        .unwrap()
        .insert(request_id.clone(), token.clone())
    {
        old.store(true, Ordering::Release)
    }
    tauri::async_runtime::spawn_blocking(move || {
        {
            let _indexing = indexing;
            let _guard = jobs.gate.lock().unwrap();
            if !token.load(Ordering::Acquire) {
                let _ = scholar.hydrate(&db, &misses, || token.load(Ordering::Acquire));
            }
        }
        let mut running = jobs.running.lock().unwrap();
        if running
            .get(&request_id)
            .is_some_and(|t| Arc::ptr_eq(t, &token))
        {
            running.remove(&request_id);
        }
    });
    Ok(hits)
}
#[tauri::command]
pub fn backend_scholar_get_cached_reference(
    reference: Reference,
    db: State<'_, Arc<SqliteStorage>>,
) -> Result<Option<Hit>, String> {
    db.cached_reference(&reference).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn backend_scholar_references(
    reference: Reference,
    db: State<'_, Arc<SqliteStorage>>,
    scholar: State<'_, Arc<ScholarEngine>>,
) -> Result<Vec<Hit>, String> {
    let (db, scholar) = (Arc::clone(&db), Arc::clone(&scholar));
    worker(move || scholar.graph(&db, &reference, false)).await
}
#[tauri::command]
pub async fn backend_scholar_citations(
    reference: Reference,
    db: State<'_, Arc<SqliteStorage>>,
    scholar: State<'_, Arc<ScholarEngine>>,
) -> Result<Vec<Hit>, String> {
    let (db, scholar) = (Arc::clone(&db), Arc::clone(&scholar));
    worker(move || scholar.graph(&db, &reference, true)).await
}
#[tauri::command]
pub async fn sync_list_local_snapshots(paths: State<'_, AppPaths>) -> Result<Vec<String>, String> {
    let db = paths.db_path.clone();
    worker(move || snapshots::list(&db)).await
}
#[tauri::command]
pub async fn sync_restore_local_snapshot(
    app: tauri::AppHandle,
    storage: State<'_, Arc<SqliteStorage>>,
    gate: State<'_, crate::IndexGate>,
    name: String,
    paths: State<'_, AppPaths>,
    guard: State<'_, SyncGuard>,
) -> Result<(), String> {
    let _guard = guard.0.try_lock().map_err(|_| "Sync in progress")?;
    let db = paths.db_path.clone();
    let _quiescent = gate.0.write().await;
    let storage = storage.inner().clone();
    worker(move || {
        use refpin_backend::credentials::CredentialVault;
        use tauri::Manager;
        snapshots::restore_into(&storage, &db, &name).map_err(|e| e.to_string())?;
        let vault = app.state::<Arc<dyn CredentialVault>>();
        crate::migrate_legacy_kv_credentials(&storage, vault.as_ref())?;
        let scheduler: refpin_backend::llm::Config =
            config(&storage, crate::intelligence::CONFIG_KEY)?;
        scheduler.validate()?;
        app.state::<refpin_backend::llm::Scheduler>()
            .configure(scheduler);
        let proxy = config(&storage, "network.proxy")?;
        app.state::<crate::http::HttpClient>()
            .configure(crate::http::PdfRoute::configured(&proxy, vault.as_ref())?)?;
        let scholar = app.state::<Arc<ScholarEngine>>();
        scholar.clear_cache();
        scholar.configure_proxy(&proxy).map_err(|e| e.to_string())
    })
    .await
}
