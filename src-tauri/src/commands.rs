use crate::db::{
    Database, ImportArchiveResult, PaperRecord, PaperStatePayload, TranslationEntryInput,
};
use crate::http::{
    fetch_remote_pdf_bytes, is_valid_pdf_bytes, validate_remote_pdf_url, HttpClient,
    MAX_REMOTE_PDF_BYTES,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request as IpcRequest, Response as IpcResponse};
use tauri::{AppHandle, Manager, State};

const MAX_LOCAL_PDF_BYTES: u64 = 256 * 1024 * 1024;
const MAX_EXPORT_BYTES: usize = 256 * 1024 * 1024;
const CACHED_PDF_FRAME_MAGIC: &[u8; 4] = b"RPFC";
const ALLOWED_EXPORT_EXTENSIONS: &[&str] = &["zip", "md", "json", "txt", "bib"];

pub struct LaunchFiles(pub Mutex<Vec<String>>);

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn sha256_hex(input: &[u8]) -> String {
    let digest = Sha256::digest(input);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

pub fn percent_decode_utf8(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Malformed percent-encoded export path.".to_string());
            }
            let hi = (bytes[i + 1] as char)
                .to_digit(16)
                .ok_or_else(|| "Malformed percent-encoded export path.".to_string())?;
            let lo = (bytes[i + 2] as char)
                .to_digit(16)
                .ok_or_else(|| "Malformed percent-encoded export path.".to_string())?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Export path is not valid UTF-8.".to_string())
}

pub fn validate_pdf_read_path(raw: &str) -> Result<&Path, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Invalid PDF file path.".to_string());
    }
    let path = Path::new(trimmed);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    if ext.as_deref() != Some("pdf") {
        return Err("Only .pdf files can be opened.".to_string());
    }
    Ok(path)
}

pub fn read_validated_pdf_bytes(path_str: &str) -> Result<Vec<u8>, String> {
    let path = validate_pdf_read_path(path_str)?;
    let meta = std::fs::metadata(path).map_err(|e| format!("read pdf '{path_str}': {e}"))?;
    if !meta.is_file() {
        return Err(format!("read pdf '{path_str}': path is not a regular file."));
    }
    if meta.len() > MAX_LOCAL_PDF_BYTES {
        return Err("PDF exceeds 256 MiB local file safety limit.".to_string());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("read pdf '{path_str}': {e}"))?;
    if !is_valid_pdf_bytes(&bytes) {
        return Err(format!(
            "File '{path_str}' is not a valid PDF document (missing %PDF- header)."
        ));
    }
    Ok(bytes)
}

pub fn validate_export_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Invalid export file path.".to_string());
    }
    let path = PathBuf::from(trimmed);
    if path
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("Export path must not contain parent directory traversal ('..').".to_string());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_EXPORT_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported export extension '.{ext}'. Allowed: .zip, .md, .json, .txt, .bib."
        ));
    }
    Ok(path)
}

pub fn pack_cached_pdf_frame(cached_path: &str, pdf_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let path_bytes = cached_path.as_bytes();
    let path_len = u32::try_from(path_bytes.len())
        .map_err(|_| "Cached PDF path exceeds maximum frame length.".to_string())?;
    let mut frame = Vec::with_capacity(4 + 4 + path_bytes.len() + pdf_bytes.len());
    frame.extend_from_slice(CACHED_PDF_FRAME_MAGIC);
    frame.extend_from_slice(&path_len.to_be_bytes());
    frame.extend_from_slice(path_bytes);
    frame.extend_from_slice(pdf_bytes);
    Ok(frame)
}

fn write_file_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create dir: {e}"))?;
    }
    let tmp_name = format!(
        "{}.tmp.{}.{}",
        target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("cache.pdf"),
        std::process::id(),
        now_epoch_ms()
    );
    let tmp_path = target.with_file_name(tmp_name);
    std::fs::write(&tmp_path, bytes).map_err(|e| format!("write cache temp file: {e}"))?;
    if std::fs::rename(&tmp_path, target).is_err() {
        let _ = std::fs::remove_file(&tmp_path);
        std::fs::write(target, bytes).map_err(|e| format!("write cache file: {e}"))?;
    }
    Ok(())
}

async fn fetch_and_cache_remote_pdf(
    app: &AppHandle,
    url: &str,
    http: &HttpClient,
) -> Result<(String, Vec<u8>), String> {
    // Always enforce SSRF & scheme checks first, even before reading cache
    let validated_url = validate_remote_pdf_url(url).await?;
    let cache_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("resolve app_data_dir: {e}"))?
        .join("pdf_cache");
    let cache_key = sha256_hex(validated_url.as_str().as_bytes());
    let cache_path = cache_dir.join(format!("{cache_key}.pdf"));

    if cache_path.is_file() {
        if let Ok(existing) = std::fs::read(&cache_path) {
            if existing.len() <= MAX_REMOTE_PDF_BYTES && is_valid_pdf_bytes(&existing) {
                return Ok((cache_path.to_string_lossy().into_owned(), existing));
            }
        }
        let _ = std::fs::remove_file(&cache_path);
    }

    let bytes = fetch_remote_pdf_bytes(http, validated_url.as_str()).await?;
    write_file_atomic(&cache_path, &bytes)?;
    Ok((cache_path.to_string_lossy().into_owned(), bytes))
}

#[derive(Deserialize)]
struct LegacyExportPayload {
    path: String,
    bytes: Vec<u8>,
}

#[tauri::command]
pub fn get_launch_files(state: State<'_, LaunchFiles>) -> Result<Vec<String>, String> {
    let mut guard = state.0.lock().map_err(|e| format!("lock launch files: {e}"))?;
    Ok(std::mem::take(&mut *guard))
}

#[tauri::command]
pub fn read_pdf_file(path: String) -> Result<IpcResponse, String> {
    let bytes = read_validated_pdf_bytes(&path)?;
    Ok(IpcResponse::new(bytes))
}

#[tauri::command]
pub fn write_export_file(request: IpcRequest<'_>) -> Result<(), String> {
    match request.body() {
        InvokeBody::Raw(bytes) => {
            if bytes.len() > MAX_EXPORT_BYTES {
                return Err("Export payload exceeds 256 MiB safety limit.".to_string());
            }
            let raw_header = request
                .headers()
                .get("x-export-path")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "Missing 'x-export-path' header for binary export.".to_string())?;
            let is_uri_encoded = request
                .headers()
                .get("x-export-path-encoding")
                .and_then(|v| v.to_str().ok())
                .map(|v| v.eq_ignore_ascii_case("uri"))
                .unwrap_or(false);
            let decoded_path = if is_uri_encoded {
                percent_decode_utf8(raw_header)?
            } else {
                raw_header.to_string()
            };
            let target = validate_export_path(&decoded_path)?;
            std::fs::write(&target, bytes)
                .map_err(|e| format!("write export '{}': {e}", target.display()))
        }
        InvokeBody::Json(value) => {
            let payload: LegacyExportPayload = serde_json::from_value(value.clone())
                .map_err(|e| format!("invalid export payload: {e}"))?;
            if payload.bytes.len() > MAX_EXPORT_BYTES {
                return Err("Export payload exceeds 256 MiB safety limit.".to_string());
            }
            let target = validate_export_path(&payload.path)?;
            std::fs::write(&target, &payload.bytes)
                .map_err(|e| format!("write export '{}': {e}", target.display()))
        }
    }
}

#[tauri::command]
pub async fn fetch_remote_pdf(
    app: AppHandle,
    url: String,
    http: State<'_, HttpClient>,
) -> Result<IpcResponse, String> {
    let (_cached_path, bytes) = fetch_and_cache_remote_pdf(&app, &url, &http).await?;
    Ok(IpcResponse::new(bytes))
}

#[tauri::command]
pub async fn fetch_remote_pdf_cached(
    app: AppHandle,
    url: String,
    http: State<'_, HttpClient>,
) -> Result<IpcResponse, String> {
    let (cached_path, bytes) = fetch_and_cache_remote_pdf(&app, &url, &http).await?;
    let framed = pack_cached_pdf_frame(&cached_path, &bytes)?;
    Ok(IpcResponse::new(framed))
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
    db.put_translations(
        &paper_hash,
        &provider_key,
        &model,
        &target_lang,
        &entries,
        now_epoch_ms(),
    )
}

#[tauri::command]
pub fn db_clear_translations(
    paper_hash: Option<String>,
    db: State<'_, Database>,
) -> Result<(), String> {
    db.clear_translations(paper_hash.as_deref())
}

#[tauri::command]
pub fn db_get_explanation(
    cache_key: String,
    db: State<'_, Database>,
) -> Result<Option<String>, String> {
    db.get_explanation(&cache_key)
}

#[tauri::command]
pub fn db_put_explanation(
    cache_key: String,
    paper_hash: String,
    markdown: String,
    db: State<'_, Database>,
) -> Result<(), String> {
    db.put_explanation(&cache_key, &paper_hash, &markdown, now_epoch_ms())
}

#[tauri::command]
pub fn db_export_archive(
    include_api_key: bool,
    db: State<'_, Database>,
) -> Result<String, String> {
    db.export_archive(include_api_key, now_epoch_ms())
}

#[tauri::command]
pub fn db_import_archive(
    json: String,
    db: State<'_, Database>,
) -> Result<ImportArchiveResult, String> {
    db.import_archive(&json, now_epoch_ms())
}

#[tauri::command]
pub fn db_get_kv(key: String, db: State<'_, Database>) -> Result<Option<String>, String> {
    db.get_kv(&key)
}

#[tauri::command]
pub fn db_set_kv(key: String, value_json: String, db: State<'_, Database>) -> Result<(), String> {
    db.set_kv(&key, &value_json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_pdf_path_and_magic_header() {
        assert!(validate_pdf_read_path("paper.txt").is_err());
        assert!(validate_pdf_read_path("").is_err());
        assert!(validate_pdf_read_path("C:/docs/paper.PDF").is_ok());

        let tmp_dir = std::env::temp_dir().join(format!("refpin_cmd_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&tmp_dir);
        let good_pdf = tmp_dir.join("valid.pdf");
        let fake_pdf = tmp_dir.join("fake.pdf");
        let txt_file = tmp_dir.join("notes.txt");

        std::fs::write(&good_pdf, b"%PDF-1.7\nhello").unwrap();
        std::fs::write(&fake_pdf, b"<html>not pdf</html>").unwrap();
        std::fs::write(&txt_file, b"%PDF-1.7\nwrong ext").unwrap();

        assert_eq!(
            read_validated_pdf_bytes(good_pdf.to_str().unwrap()).unwrap(),
            b"%PDF-1.7\nhello"
        );
        assert!(read_validated_pdf_bytes(fake_pdf.to_str().unwrap()).is_err());
        assert!(read_validated_pdf_bytes(txt_file.to_str().unwrap()).is_err());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn validates_export_paths_and_percent_decoding() {
        assert!(validate_export_path("C:/Users/Zero/notes.zip").is_ok());
        assert!(validate_export_path("C:/Users/Zero/notes.md").is_ok());
        assert!(validate_export_path("C:/Users/Zero/backup.json").is_ok());
        assert!(validate_export_path("C:/Users/Zero/evil.exe").is_err());
        assert!(validate_export_path("C:/Users/Zero/run.ps1").is_err());
        assert!(validate_export_path("../escape.zip").is_err());
        assert!(validate_export_path("").is_err());

        let encoded = "C%3A%5CUsers%5CZero%5C%E8%AE%BA%E6%96%87%E7%AC%94%E8%AE%B0.zip";
        assert_eq!(
            percent_decode_utf8(encoded).unwrap(),
            "C:\\Users\\Zero\\论文笔记.zip"
        );
    }

    #[test]
    fn packs_cached_pdf_frame_and_hashes_sha256() {
        let frame = pack_cached_pdf_frame("C:/cache/abc.pdf", b"%PDF-1.7\ndata").unwrap();
        assert_eq!(&frame[0..4], b"RPFC");
        let path_len = u32::from_be_bytes(frame[4..8].try_into().unwrap()) as usize;
        assert_eq!(&frame[8..8 + path_len], b"C:/cache/abc.pdf");
        assert_eq!(&frame[8 + path_len..], b"%PDF-1.7\ndata");

        assert_eq!(
            sha256_hex(b"hello"),
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
    }
}
