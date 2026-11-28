use crate::db::{Database, PaperRecord, PaperStatePayload, TranslationEntryInput};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::ipc::Response as IpcResponse;
use tauri::State;

pub struct LaunchFiles(pub Mutex<Vec<String>>);

pub struct HttpClient(pub reqwest::Client);

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpJsonReply {
    pub status: u16,
    pub ok: bool,
    pub body: String,
}

#[tauri::command]
pub fn get_launch_files(state: State<'_, LaunchFiles>) -> Result<Vec<String>, String> {
    let mut guard = state.0.lock().map_err(|e| format!("lock launch files: {e}"))?;
    Ok(std::mem::take(&mut *guard))
}

#[tauri::command]
pub fn read_pdf_file(path: String) -> Result<IpcResponse, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("read pdf '{path}': {e}"))?;
    Ok(IpcResponse::new(bytes))
}

#[tauri::command]
pub fn write_export_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, bytes).map_err(|e| format!("write export '{path}': {e}"))
}

#[tauri::command]
pub async fn fetch_remote_pdf(
    url: String,
    http: State<'_, HttpClient>,
) -> Result<IpcResponse, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Only http(s) PDF URLs are supported.".to_string());
    }
    let response = http
        .0
        .get(&url)
        .timeout(Duration::from_secs(45))
        .send()
        .await
        .map_err(|e| format!("fetch remote pdf: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("read remote pdf bytes: {e}"))?;
    if bytes.len() > 80 * 1024 * 1024 {
        return Err("Remote PDF exceeds 80 MiB safety limit.".to_string());
    }
    Ok(IpcResponse::new(bytes.to_vec()))
}

#[tauri::command]
pub async fn http_post_json(
    url: String,
    headers: HashMap<String, String>,
    body: String,
    timeout_ms: Option<u64>,
    http: State<'_, HttpClient>,
) -> Result<HttpJsonReply, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Only http(s) endpoints are supported.".to_string());
    }
    let mut req = http
        .0
        .post(&url)
        .timeout(Duration::from_millis(timeout_ms.unwrap_or(30_000)))
        .header("Content-Type", "application/json")
        .body(body);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    let resp = req.send().await.map_err(|e| format!("network error: {e}"))?;
    let status = resp.status().as_u16();
    let ok = resp.status().is_success();
    let text = resp.text().await.map_err(|e| format!("read body: {e}"))?;
    Ok(HttpJsonReply {
        status,
        ok,
        body: text,
    })
}

#[tauri::command]
pub fn db_list_recent_papers(
    limit: Option<i64>,
    db: State<'_, Database>,
) -> Result<Vec<PaperRecord>, String> {
    db.list_recent_papers(limit.unwrap_or(50))
}

#[tauri::command]
pub fn db_upsert_paper(record: PaperRecord, db: State<'_, Database>) -> Result<(), String> {
    db.upsert_paper(&record)
}

#[tauri::command]
pub fn db_delete_paper(paper_hash: String, db: State<'_, Database>) -> Result<(), String> {
    db.delete_paper(&paper_hash)
}

#[tauri::command]
pub fn db_load_paper_state(
    paper_hash: String,
    db: State<'_, Database>,
) -> Result<PaperStatePayload, String> {
    db.load_paper_state(&paper_hash)
}

#[tauri::command]
pub fn db_save_pins(
    paper_hash: String,
    items: Vec<(String, String)>,
    db: State<'_, Database>,
) -> Result<(), String> {
    db.save_pins(&paper_hash, &items)
}

#[tauri::command]
pub fn db_save_highlights(
    paper_hash: String,
    items: Vec<(String, String)>,
    db: State<'_, Database>,
) -> Result<(), String> {
    db.save_highlights(&paper_hash, &items)
}

#[tauri::command]
pub fn db_get_translations(
    paper_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    db: State<'_, Database>,
) -> Result<HashMap<String, String>, String> {
    db.get_translations(&paper_hash, &provider_key, &model, &target_lang)
}

#[tauri::command]
pub fn db_put_translations(
    paper_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    entries: Vec<TranslationEntryInput>,
    db: State<'_, Database>,
) -> Result<(), String> {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    db.put_translations(
        &paper_hash,
        &provider_key,
        &model,
        &target_lang,
        &entries,
        now_ms,
    )
}

#[tauri::command]
pub fn db_get_kv(key: String, db: State<'_, Database>) -> Result<Option<String>, String> {
    db.get_kv(&key)
}

#[tauri::command]
pub fn db_set_kv(key: String, value_json: String, db: State<'_, Database>) -> Result<(), String> {
    db.set_kv(&key, &value_json)
}
