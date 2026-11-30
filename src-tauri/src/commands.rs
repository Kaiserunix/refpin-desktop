use crate::db::{
    Database, ImportArchiveResult, PaperRecord, PaperStatePayload, TranslationEntryInput,
};
use crate::http::{
    fetch_remote_pdf_bytes, is_valid_pdf_bytes, validate_remote_pdf_url, HttpClient,
    MAX_REMOTE_PDF_BYTES,
};
use crate::{AppPaths, SyncGuard};
use refpin_backend::cache::{DiskPdfCacheManager, PdfCacheManager, DEFAULT_MAX_PDF_CACHE_BYTES};
use refpin_backend::credentials::{CredentialSlot, CredentialVault};
use refpin_backend::parser::{
    model_manager::{ModelManager, ModelStatus},
    queue::{LayoutQueue, Priority},
};
use refpin_backend::parser::{ExternalLayoutApiParser, LayoutParserBackend, PageParseRequest};
use refpin_backend::schema::{
    CloudSyncConfigDto, FullTextSearchHitDto, LayoutEngineKind, LayoutParserConfigDto,
    PaperTermRecordDto, ParsedPageLayoutDto, PdfCacheStatsDto, ScholarOaResolutionDto,
    ScholarSearchRequestDto, ScholarSearchResponseDto, SyncReportDto,
};
use refpin_backend::scholar::ScholarEngine;
use refpin_backend::storage::LayoutCacheKey;
use refpin_backend::storage::{
    CanvasState, DraftEntry, FullTextSearchStore, PageHit, PageInput, PaperTermsStore, PolishEntry,
    SqliteStorage, TranslationCacheKey, TranslationRecord,
};
use refpin_backend::sync::SyncEngine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request as IpcRequest, Response as IpcResponse};
use tauri::{Emitter, State};

const MAX_LOCAL_PDF_BYTES: u64 = 256 * 1024 * 1024;
const MAX_EXPORT_BYTES: usize = 256 * 1024 * 1024;
const MAX_LAYOUT_PNG_BYTES: usize = 24 * 1024 * 1024;
const CACHED_PDF_FRAME_MAGIC: &[u8; 4] = b"RPFC";
const ALLOWED_EXPORT_EXTENSIONS: &[&str] = &["zip", "md", "json", "txt", "bib"];

pub struct LaunchFiles(pub Mutex<Vec<String>>);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialStatusDto {
    pub llm_api_key: bool,
    pub external_parser_token: bool,
    pub webdav_password: bool,
    pub sync_e2e_passphrase: bool,
    pub semantic_scholar_api_key: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutParserStatusDto {
    pub onnx_compiled: bool,
    pub onnx_model_ready: bool,
    pub model_path: String,
    pub model_sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutParseHeaderDto {
    #[serde(default)]
    pub priority: Priority,
    #[serde(default)]
    pub parser_key: String,
    #[serde(default)]
    pub render_fingerprint: String,
    pub config: LayoutParserConfigDto,
    pub paper_hash: String,
    pub page_number: u32,
    pub page_width_pt: f32,
    pub page_height_pt: f32,
}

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

fn read_pdf(
    path_str: &str,
    hash_content: bool,
    mut cancelled: impl FnMut() -> bool,
) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let path = validate_pdf_read_path(path_str)?;
    let mut file = std::fs::File::open(path).map_err(|e| format!("open PDF: {e}"))?;
    let meta = file.metadata().map_err(|e| format!("inspect PDF: {e}"))?;
    if !meta.is_file() {
        return Err("PDF must be a regular file".into());
    }
    if meta.len() > MAX_LOCAL_PDF_BYTES {
        return Err("PDF exceeds 256 MiB local file safety limit.".into());
    }
    let prefix = if hash_content { 32 } else { 0 };
    let mut bytes = Vec::with_capacity(meta.len() as usize + prefix);
    bytes.resize(prefix, 0);
    let mut digest = Sha256::new();
    let mut chunk = vec![0; 128 * 1024];
    loop {
        if cancelled() {
            return Err("PDF read cancelled".into());
        }
        let n = file
            .read(&mut chunk)
            .map_err(|e| format!("read PDF: {e}"))?;
        if n == 0 {
            break;
        }
        if bytes.len() - prefix + n > MAX_LOCAL_PDF_BYTES as usize {
            return Err("PDF exceeds 256 MiB local file safety limit.".into());
        }
        if hash_content {
            digest.update(&chunk[..n]);
        }
        bytes.extend_from_slice(&chunk[..n]);
    }
    if !is_valid_pdf_bytes(&bytes[prefix..]) {
        return Err("Invalid PDF document (missing %PDF- header).".into());
    }
    if hash_content {
        bytes[..prefix].copy_from_slice(&digest.finalize());
    }
    Ok(bytes)
}

#[cfg(test)]
fn read_validated_pdf_bytes(path: &str) -> Result<Vec<u8>, String> {
    read_pdf(path, false, || false)
}

pub fn validate_export_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Invalid export file path.".to_string());
    }
    let path = PathBuf::from(trimmed);
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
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

pub(crate) fn write_file_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let dir = target.parent().ok_or("Invalid cache path")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    temp.write_all(bytes).map_err(|e| e.to_string())?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(target).map_err(|e| e.to_string())?;
    Ok(())
}

async fn fetch_and_cache_remote_pdf(
    paths: &AppPaths,
    url: &str,
    http: &HttpClient,
    cache: &Arc<DiskPdfCacheManager>,
) -> Result<(String, Vec<u8>), String> {
    // Always enforce SSRF & scheme checks first, even before reading cache
    let validated_url = validate_remote_pdf_url(url).await?;
    let cache_dir = &paths.pdf_cache_dir;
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

    let cache_dir_for_lru = cache_dir.clone();
    let cache_mgr = Arc::clone(cache);
    let _ = tauri::async_runtime::spawn_blocking(move || {
        cache_mgr.enforce_lru_limit(&cache_dir_for_lru, DEFAULT_MAX_PDF_CACHE_BYTES)
    })
    .await;

    Ok((cache_path.to_string_lossy().into_owned(), bytes))
}

#[derive(Deserialize)]
struct LegacyExportPayload {
    path: String,
    bytes: Vec<u8>,
}

#[tauri::command]
pub fn get_launch_files(state: State<'_, LaunchFiles>) -> Result<Vec<String>, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|e| format!("lock launch files: {e}"))?;
    Ok(std::mem::take(&mut *guard))
}

#[tauri::command]
pub async fn read_pdf_file(
    path: String,
    with_digest: Option<bool>,
    request_id: Option<String>,
    registry: State<'_, crate::http::RequestRegistry>,
) -> Result<IpcResponse, String> {
    let (_guard, mut cancel) = request_id.map(|id| registry.register(id)).unzip();
    let bytes = crate::library::worker(move || {
        read_pdf(&path, with_digest.unwrap_or(false), || {
            cancel.as_mut().is_some_and(|rx| rx.try_recv().is_ok())
        })
    })
    .await?;
    Ok(IpcResponse::new(bytes))
}

#[tauri::command]
pub async fn select_export_path(
    app: tauri::AppHandle,
    default_name: String,
    ext: String,
) -> Result<Option<String>, String> {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;
    if !ALLOWED_EXPORT_EXTENSIONS.contains(&ext.as_str()) {
        return Err("Unsupported export extension".into());
    }
    crate::library::worker(move || {
        let name = Path::new(&default_name)
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Invalid export name")?;
        let Some(selection) = app
            .dialog()
            .file()
            .add_filter(ext.to_uppercase(), &[&ext])
            .set_file_name(name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = selection.into_path().map_err(|e| e.to_string())?;
        let path = validate_export_path(path.to_str().ok_or("Invalid export path")?)?;
        let result = path.to_string_lossy().into_owned();
        app.state::<ExportPaths>()
            .0
            .lock()
            .map_err(|_| "Export path lock")?
            .insert(path);
        Ok::<_, String>(Some(result))
    })
    .await
}

#[derive(Default)]
pub struct ExportPaths(Mutex<std::collections::HashSet<PathBuf>>);
impl ExportPaths {
    fn write(&self, path: &Path, bytes: &[u8]) -> Result<(), String> {
        if !self.0.lock().map_err(|_| "Export path lock")?.remove(path) {
            return Err("Select a destination in the save dialog".into());
        }
        write_file_atomic(path, bytes)
    }
}

#[tauri::command]
pub fn write_export_file(
    approved: State<'_, ExportPaths>,
    request: IpcRequest<'_>,
) -> Result<(), String> {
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
            approved.write(&target, bytes)
        }
        InvokeBody::Json(value) => {
            let payload: LegacyExportPayload = serde_json::from_value(value.clone())
                .map_err(|e| format!("invalid export payload: {e}"))?;
            if payload.bytes.len() > MAX_EXPORT_BYTES {
                return Err("Export payload exceeds 256 MiB safety limit.".to_string());
            }
            let target = validate_export_path(&payload.path)?;
            approved.write(&target, &payload.bytes)
        }
    }
}

#[tauri::command]
pub async fn fetch_remote_pdf(
    url: String,
    paths: State<'_, AppPaths>,
    http: State<'_, HttpClient>,
    cache: State<'_, Arc<DiskPdfCacheManager>>,
) -> Result<IpcResponse, String> {
    let (_cached_path, bytes) = fetch_and_cache_remote_pdf(&paths, &url, &http, &cache).await?;
    Ok(IpcResponse::new(bytes))
}

#[tauri::command]
pub async fn fetch_remote_pdf_cached(
    url: String,
    paths: State<'_, AppPaths>,
    http: State<'_, HttpClient>,
    cache: State<'_, Arc<DiskPdfCacheManager>>,
) -> Result<IpcResponse, String> {
    let (cached_path, bytes) = fetch_and_cache_remote_pdf(&paths, &url, &http, &cache).await?;
    let framed = pack_cached_pdf_frame(&cached_path, &bytes)?;
    Ok(IpcResponse::new(framed))
}

#[tauri::command]
pub fn db_list_recent_papers(
    limit: Option<i64>,
    db: State<'_, Arc<Database>>,
) -> Result<Vec<PaperRecord>, String> {
    db.list_recent_papers(limit.unwrap_or(50))
}

#[tauri::command]
pub fn db_upsert_paper(record: PaperRecord, db: State<'_, Arc<Database>>) -> Result<(), String> {
    db.upsert_paper(&record)
}

#[tauri::command]
pub fn db_delete_paper(paper_hash: String, db: State<'_, Arc<Database>>) -> Result<(), String> {
    db.delete_paper(&paper_hash)
}

#[tauri::command]
pub async fn db_migrate_paper_identity(
    legacy_hash: String,
    paper_hash: String,
    file_path: Option<String>,
    db: State<'_, Arc<Database>>,
) -> Result<(), String> {
    let db = Arc::clone(&db);
    crate::library::worker(move || {
        migrate_opened_paper(&db, &legacy_hash, &paper_hash, file_path.as_deref())
    })
    .await
}

fn migrate_opened_paper(
    db: &Database,
    legacy_hash: &str,
    paper_hash: &str,
    file_path: Option<&str>,
) -> Result<(), String> {
    let valid = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    let full = paper_hash
        .strip_prefix("v2-")
        .filter(|s| valid(s))
        .ok_or("Invalid full digest")?;
    if !valid(legacy_hash) {
        return Err("Invalid legacy digest".to_string());
    }
    let Some(record) = db.load_paper_state(legacy_hash)?.record else {
        return Ok(());
    };
    if legacy_hash != full {
        if let Some(original) = record
            .file_path
            .as_deref()
            .filter(|p| file_path != Some(*p))
        {
            match std::fs::File::open(validate_pdf_read_path(original)?) {
                Ok(mut file) => {
                    let mut hasher = Sha256::new();
                    std::io::copy(&mut file, &mut hasher).map_err(|e| e.to_string())?;
                    if format!("{:x}", hasher.finalize()) != full {
                        return Ok(());
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.to_string()),
            }
        }
    }
    db.remap_paper_identity(legacy_hash, paper_hash)
}

#[tauri::command]
pub fn db_load_paper_state(
    paper_hash: String,
    db: State<'_, Arc<Database>>,
) -> Result<PaperStatePayload, String> {
    db.load_paper_state(&paper_hash)
}

#[tauri::command]
pub fn db_save_pins(
    paper_hash: String,
    items: Vec<(String, String)>,
    db: State<'_, Arc<Database>>,
    previous: Option<Vec<(String, String)>>,
) -> Result<(), String> {
    db.save_note_changes("pins", &paper_hash, &items, previous.as_deref())
}

#[tauri::command]
pub fn db_save_highlights(
    paper_hash: String,
    items: Vec<(String, String)>,
    db: State<'_, Arc<Database>>,
    previous: Option<Vec<(String, String)>>,
) -> Result<(), String> {
    db.save_note_changes("highlights", &paper_hash, &items, previous.as_deref())
}

#[tauri::command]
pub fn db_get_translations(
    paper_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    db: State<'_, Arc<Database>>,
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
    db: State<'_, Arc<Database>>,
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
pub async fn db_get_translation_records(
    paper_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    db: State<'_, Arc<Database>>,
) -> Result<HashMap<String, TranslationRecord>, String> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || {
        db.translation_records(&TranslationCacheKey {
            paper_hash: &paper_hash,
            provider_key: &provider_key,
            model: &model,
            target_lang: &target_lang,
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn db_put_translation_drafts(
    paper_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    glossary_fingerprint: String,
    entries: Vec<DraftEntry>,
    db: State<'_, Arc<Database>>,
) -> Result<HashMap<String, String>, String> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || {
        db.put_translation_drafts(
            &TranslationCacheKey {
                paper_hash: &paper_hash,
                provider_key: &provider_key,
                model: &model,
                target_lang: &target_lang,
            },
            &glossary_fingerprint,
            &entries,
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn db_polish_translations(
    paper_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    glossary_fingerprint: String,
    entries: Vec<PolishEntry>,
    db: State<'_, Arc<Database>>,
) -> Result<bool, String> {
    let db = Arc::clone(&db);
    tauri::async_runtime::spawn_blocking(move || {
        db.polish_translations(
            &TranslationCacheKey {
                paper_hash: &paper_hash,
                provider_key: &provider_key,
                model: &model,
                target_lang: &target_lang,
            },
            &glossary_fingerprint,
            &entries,
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn db_clear_translations(
    paper_hash: Option<String>,
    db: State<'_, Arc<Database>>,
) -> Result<(), String> {
    db.clear_translations(paper_hash.as_deref())
}

#[tauri::command]
pub fn db_get_explanation(
    cache_key: String,
    db: State<'_, Arc<Database>>,
) -> Result<Option<String>, String> {
    db.get_explanation(&cache_key)
}

#[tauri::command]
pub fn db_put_explanation(
    cache_key: String,
    paper_hash: String,
    markdown: String,
    db: State<'_, Arc<Database>>,
) -> Result<(), String> {
    db.put_explanation(&cache_key, &paper_hash, &markdown, now_epoch_ms())
}

#[tauri::command]
pub fn db_export_archive(
    include_api_key: bool,
    db: State<'_, Arc<Database>>,
) -> Result<String, String> {
    db.export_archive(include_api_key, now_epoch_ms())
}

#[tauri::command]
pub fn db_import_archive(
    vault: State<'_, Arc<dyn CredentialVault>>,
    json: String,
    db: State<'_, Arc<Database>>,
) -> Result<ImportArchiveResult, String> {
    db.import_archive_with_credentials(&json, now_epoch_ms(), Some(vault.as_ref()))
}

#[tauri::command]
pub fn db_get_kv(key: String, db: State<'_, Arc<Database>>) -> Result<Option<String>, String> {
    db.get_kv(&key)
}

#[tauri::command]
pub fn db_set_kv(
    vault: State<'_, Arc<dyn CredentialVault>>,
    key: String,
    value_json: String,
    db: State<'_, Arc<Database>>,
) -> Result<(), String> {
    if matches!(
        key.as_str(),
        crate::PREFS_KV_KEY | "network.proxy" | "llm.scheduler.v1"
    ) {
        let value: serde_json::Value =
            serde_json::from_str(&value_json).map_err(|_| "Invalid preferences")?;
        let mut settings = serde_json::json!({&key: value});
        refpin_backend::credentials::preferences::migrate(&mut settings, vault.as_ref())
            .map_err(|e| e.to_string())?;
        return db.set_kv(&key, &settings[&key].to_string());
    }
    db.set_kv(&key, &value_json)
}

pub fn read_credential_status(vault: &dyn CredentialVault) -> Result<CredentialStatusDto, String> {
    let has_slot = |slot: CredentialSlot| -> Result<bool, String> {
        Ok(vault
            .get_secret(slot)
            .map_err(|e| e.to_string())?
            .is_some_and(|s| !s.trim().is_empty()))
    };
    Ok(CredentialStatusDto {
        llm_api_key: has_slot(CredentialSlot::LlmApiKey)?,
        external_parser_token: has_slot(CredentialSlot::ExternalParserToken)?,
        webdav_password: has_slot(CredentialSlot::WebdavPassword)?,
        sync_e2e_passphrase: has_slot(CredentialSlot::SyncE2ePassphrase)?,
        semantic_scholar_api_key: has_slot(CredentialSlot::SemanticScholarApiKey)?,
    })
}

pub fn parse_layout_request_header(raw_header: &str) -> Result<LayoutParseHeaderDto, String> {
    let decoded = percent_decode_utf8(raw_header)?;
    serde_json::from_str::<LayoutParseHeaderDto>(&decoded)
        .map_err(|e| format!("Invalid 'x-layout-request' header JSON: {e}"))
}

pub fn validate_layout_parse_input(
    meta: &LayoutParseHeaderDto,
    png_bytes: &[u8],
) -> Result<(), String> {
    if meta.paper_hash.trim().is_empty() {
        return Err("paperHash must not be blank.".to_string());
    }
    if !meta.page_width_pt.is_finite()
        || meta.page_width_pt <= 0.0
        || !meta.page_height_pt.is_finite()
        || meta.page_height_pt <= 0.0
    {
        return Err("pageWidthPt and pageHeightPt must be positive finite numbers.".to_string());
    }
    if png_bytes.is_empty() {
        return Err("Page PNG payload must not be empty.".to_string());
    }
    if png_bytes.len() > MAX_LAYOUT_PNG_BYTES {
        return Err("Page PNG payload exceeds 24 MiB safety limit.".to_string());
    }
    if meta.config.engine == LayoutEngineKind::Builtin {
        return Err(
            "Builtin layout engine runs in frontend; invoke backend_parse_page_layout only for local_onnx or external_api."
                .to_string(),
        );
    }
    Ok(())
}

#[tauri::command]
pub async fn list_paper_terms(
    paper_hash: String,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<Vec<PaperTermRecordDto>, String> {
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || storage.list_paper_terms(&paper_hash))
        .await
        .map_err(|e| format!("list paper terms task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn upsert_paper_term(
    mut record: PaperTermRecordDto,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<(), String> {
    if record.updated_at <= 0 {
        record.updated_at = now_epoch_ms();
    }
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || storage.upsert_paper_term(&record))
        .await
        .map_err(|e| format!("upsert paper term task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_paper_term(
    paper_hash: String,
    term: String,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<(), String> {
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || storage.delete_paper_term(&paper_hash, &term))
        .await
        .map_err(|e| format!("delete paper term task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn load_canvas(
    paper_hash: String,
    legacy: Option<CanvasState>,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<CanvasState, String> {
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || match legacy {
        Some(state) if paper_hash.is_empty() => storage.import_cross_canvas(&state),
        _ => storage.load_canvas(&paper_hash),
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_canvas(
    paper_hash: String,
    state: CanvasState,
    previous: Option<CanvasState>,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<(), String> {
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || {
        storage.save_canvas(&paper_hash, &state, previous.as_ref())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_canvas_entities(
    paper_hash: String,
    removed: HashMap<String, Vec<String>>,
    viewport: Option<serde_json::Value>,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<(), String> {
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || {
        storage.delete_canvas_entities(&paper_hash, &removed, viewport)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn index_paper_pages(
    gate: State<'_, crate::IndexGate>,
    paper_id: String,
    pages: Vec<PageInput>,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<usize, String> {
    let _indexing = gate.0.read().await;
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || storage.index_paper_pages(&paper_id, &pages))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_paper_pages(
    query: String,
    limit: Option<usize>,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<Vec<PageHit>, String> {
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || {
        storage.search_paper_pages(&query, limit.unwrap_or(50))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn backend_reindex_paper(
    paper_hash: String,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<(), String> {
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || storage.reindex_paper(&paper_hash))
        .await
        .map_err(|e| format!("reindex paper task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_search_library(
    query: String,
    limit: Option<usize>,
    storage: State<'_, Arc<SqliteStorage>>,
) -> Result<Vec<FullTextSearchHitDto>, String> {
    let clamped_limit = limit.unwrap_or(50).min(200);
    let storage = Arc::clone(&storage);
    tauri::async_runtime::spawn_blocking(move || storage.search_library(&query, clamped_limit))
        .await
        .map_err(|e| format!("search library task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_get_credential_status(
    vault: State<'_, Arc<dyn CredentialVault>>,
) -> Result<CredentialStatusDto, String> {
    let vault = Arc::clone(&vault);
    tauri::async_runtime::spawn_blocking(move || read_credential_status(vault.as_ref()))
        .await
        .map_err(|e| format!("credential status task failed: {e}"))?
}

#[tauri::command]
pub async fn backend_set_credential(
    slot: CredentialSlot,
    secret: String,
    vault: State<'_, Arc<dyn CredentialVault>>,
    scholar: State<'_, Arc<ScholarEngine>>,
) -> Result<(), String> {
    let vault = Arc::clone(&vault);
    let scholar = Arc::clone(&scholar);
    tauri::async_runtime::spawn_blocking(move || {
        vault.set_secret(slot, &secret)?;
        if slot == CredentialSlot::SemanticScholarApiKey {
            scholar.clear_cache();
        }
        Ok::<(), refpin_backend::BackendError>(())
    })
    .await
    .map_err(|e| format!("set credential task failed: {e}"))?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_delete_credential(
    slot: CredentialSlot,
    vault: State<'_, Arc<dyn CredentialVault>>,
    scholar: State<'_, Arc<ScholarEngine>>,
) -> Result<(), String> {
    let vault = Arc::clone(&vault);
    let scholar = Arc::clone(&scholar);
    tauri::async_runtime::spawn_blocking(move || {
        vault.delete_secret(slot)?;
        if slot == CredentialSlot::SemanticScholarApiKey {
            scholar.clear_cache();
        }
        Ok::<(), refpin_backend::BackendError>(())
    })
    .await
    .map_err(|e| format!("delete credential task failed: {e}"))?
    .map_err(|e| e.to_string())
}

fn saved_sync_config(
    db: &Database,
    config: &CloudSyncConfigDto,
) -> Result<CloudSyncConfigDto, String> {
    use refpin_backend::schema::CloudSyncMode;
    if config.mode == CloudSyncMode::Off {
        return Ok(config.clone());
    }
    let prefs = crate::destinations::preferences(db)?;
    let saved: CloudSyncConfigDto = serde_json::from_value(prefs["cloudSyncConfig"].clone())
        .map_err(|_| "Save sync settings first")?;
    if config.mode != saved.mode
        || config.encrypt_e2e != saved.encrypt_e2e
        || config.sync_notes != saved.sync_notes
        || config.sync_translations != saved.sync_translations
        || config.sync_pdf_cache != saved.sync_pdf_cache
        || match config.mode {
            CloudSyncMode::S3 => config.s3 != saved.s3,
            CloudSyncMode::Webdav => {
                config.webdav_url != saved.webdav_url
                    || config.webdav_username != saved.webdav_username
            }
            CloudSyncMode::Folder => config.folder_path != saved.folder_path,
            CloudSyncMode::Off => false,
        }
    {
        return Err("Save changed sync settings before connecting".into());
    }
    Ok(saved)
}

#[tauri::command]
pub async fn backend_probe_sync(
    db: State<'_, Arc<Database>>,
    config: CloudSyncConfigDto,
    sync_engine: State<'_, Arc<dyn SyncEngine>>,
) -> Result<(), String> {
    let config = saved_sync_config(&db, &config)?;
    let sync_engine = Arc::clone(&sync_engine);
    tauri::async_runtime::spawn_blocking(move || sync_engine.probe_remote(&config))
        .await
        .map_err(|e| format!("probe sync task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_sync_now(
    db: State<'_, Arc<Database>>,
    config: CloudSyncConfigDto,
    paths: State<'_, AppPaths>,
    sync_engine: State<'_, Arc<dyn SyncEngine>>,
    sync_guard: State<'_, SyncGuard>,
) -> Result<SyncReportDto, String> {
    let _guard = sync_guard
        .0
        .try_lock()
        .map_err(|_| "Cloud sync already in progress.".to_string())?;
    let config = saved_sync_config(&db, &config)?;
    let db_path = paths.db_path.clone();
    let sync_engine = Arc::clone(&sync_engine);
    tauri::async_runtime::spawn_blocking(move || sync_engine.sync_now(&db_path, &config))
        .await
        .map_err(|e| format!("sync now task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_pdf_cache_stats(
    max_bytes: Option<u64>,
    paths: State<'_, AppPaths>,
    cache: State<'_, Arc<DiskPdfCacheManager>>,
) -> Result<PdfCacheStatsDto, String> {
    let cache_dir = paths.pdf_cache_dir.clone();
    let limit = max_bytes.unwrap_or(DEFAULT_MAX_PDF_CACHE_BYTES);
    let cache = Arc::clone(&cache);
    tauri::async_runtime::spawn_blocking(move || cache.stats(&cache_dir, limit))
        .await
        .map_err(|e| format!("pdf cache stats task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_clear_pdf_cache(
    paths: State<'_, AppPaths>,
    cache: State<'_, Arc<DiskPdfCacheManager>>,
) -> Result<u64, String> {
    let cache_dir = paths.pdf_cache_dir.clone();
    let cache = Arc::clone(&cache);
    tauri::async_runtime::spawn_blocking(move || cache.clear_all(&cache_dir))
        .await
        .map_err(|e| format!("clear pdf cache task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_enforce_pdf_cache_limit(
    max_bytes: Option<u64>,
    paths: State<'_, AppPaths>,
    cache: State<'_, Arc<DiskPdfCacheManager>>,
) -> Result<u64, String> {
    let cache_dir = paths.pdf_cache_dir.clone();
    let limit = max_bytes.unwrap_or(DEFAULT_MAX_PDF_CACHE_BYTES);
    let cache = Arc::clone(&cache);
    tauri::async_runtime::spawn_blocking(move || cache.enforce_lru_limit(&cache_dir, limit))
        .await
        .map_err(|e| format!("enforce pdf cache limit task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_layout_parser_status(
    models: State<'_, Arc<ModelManager>>,
) -> Result<LayoutParserStatusDto, String> {
    let status = layout_model_status(models).await?;
    Ok(LayoutParserStatusDto {
        onnx_compiled: status.onnx_runtime_compiled,
        onnx_model_ready: status.status == "installed" && status.runtime_ready,
        model_path: status.local_path.to_string_lossy().into_owned(),
        model_sha256: status.sha256,
    })
}

#[tauri::command]
pub async fn backend_parse_page_layout(
    storage: State<'_, Arc<Database>>,
    request: IpcRequest<'_>,
    vault: State<'_, Arc<dyn CredentialVault>>,
    onnx_parser: State<'_, Arc<ModelManager>>,
) -> Result<ParsedPageLayoutDto, String> {
    let (meta, page_request) = layout_request(&request)?;
    let parser = select_parser(
        &storage,
        meta.config,
        Arc::clone(&vault),
        Arc::clone(&onnx_parser),
    )?;
    tauri::async_runtime::spawn_blocking(move || parser.parse_page(&page_request))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

fn layout_request(
    request: &IpcRequest<'_>,
) -> Result<(LayoutParseHeaderDto, PageParseRequest), String> {
    let png_bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => {
            return Err(
                "backend_parse_page_layout expects raw binary PNG body with 'x-layout-request' header."
                    .to_string(),
            );
        }
    };
    let raw_header = request
        .headers()
        .get("x-layout-request")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "Missing 'x-layout-request' header for layout parsing.".to_string())?;
    let meta = parse_layout_request_header(raw_header)?;
    validate_layout_parse_input(&meta, &png_bytes)?;

    let page_request = PageParseRequest {
        paper_hash: meta.paper_hash.clone(),
        page_number: meta.page_number,
        page_png_bytes: png_bytes,
        page_width_pt: meta.page_width_pt,
        page_height_pt: meta.page_height_pt,
    };
    Ok((meta, page_request))
}

fn select_parser(
    db: &Database,
    config: LayoutParserConfigDto,
    vault: Arc<dyn CredentialVault>,
    onnx: Arc<ModelManager>,
) -> Result<Arc<dyn LayoutParserBackend>, String> {
    if config.engine == LayoutEngineKind::ExternalApi {
        crate::destinations::bearer(
            db,
            Some(CredentialSlot::ExternalParserToken),
            &crate::http::validate_http_url(&config.external_endpoint)?,
        )?;
    }
    match config.engine {
        LayoutEngineKind::ExternalApi => Ok(Arc::new(
            ExternalLayoutApiParser::new(config.external_preset, config.external_endpoint)
                .with_vault(vault),
        )),
        LayoutEngineKind::LocalOnnx => Ok(onnx),
        LayoutEngineKind::Builtin => Err("Builtin layout runs in the reader".into()),
    }
}

#[tauri::command]
pub async fn layout_model_status(
    models: State<'_, Arc<ModelManager>>,
) -> Result<ModelStatus, String> {
    let models = models.inner().clone();
    tauri::async_runtime::spawn_blocking(move || models.status())
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn layout_model_download(
    app: tauri::AppHandle,
    models: State<'_, Arc<ModelManager>>,
    custom_url: Option<String>,
) -> Result<(), String> {
    models
        .download(custom_url, |p| {
            let _ = app.emit("layout-model-download-progress", p);
        })
        .await
}
#[tauri::command]
pub fn layout_model_cancel(models: State<'_, Arc<ModelManager>>) {
    models.cancel();
}
#[tauri::command]
pub async fn layout_model_delete(models: State<'_, Arc<ModelManager>>) -> Result<(), String> {
    let models = models.inner().clone();
    tauri::async_runtime::spawn_blocking(move || models.delete())
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn layout_cache_get(
    storage: State<'_, Arc<SqliteStorage>>,
    key: LayoutCacheKey,
) -> Result<Option<ParsedPageLayoutDto>, String> {
    let db = storage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || db.layout_cache_get(&key))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn layout_cache_put(
    storage: State<'_, Arc<SqliteStorage>>,
    key: LayoutCacheKey,
    page: ParsedPageLayoutDto,
) -> Result<(), String> {
    let db = storage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || db.layout_cache_put(&key, &page))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn layout_cache_clear(
    storage: State<'_, Arc<SqliteStorage>>,
    queue: State<'_, LayoutQueue>,
    paper_hash: Option<String>,
) -> Result<(), String> {
    let queue = queue.inner().clone();
    let db = storage.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        queue.cancel(paper_hash.as_deref());
        db.layout_cache_clear(paper_hash.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn layout_parse_cancel(
    queue: State<'_, LayoutQueue>,
    paper_hash: String,
) -> Result<(), String> {
    let queue = queue.inner().clone();
    tauri::async_runtime::spawn_blocking(move || queue.cancel(Some(&paper_hash)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn layout_parse_enqueue(
    app: tauri::AppHandle,
    request: IpcRequest<'_>,
    queue: State<'_, LayoutQueue>,
    storage: State<'_, Arc<SqliteStorage>>,
    vault: State<'_, Arc<dyn CredentialVault>>,
    onnx_parser: State<'_, Arc<ModelManager>>,
) -> Result<ParsedPageLayoutDto, String> {
    use tauri::Manager;
    let _indexing = app.state::<crate::IndexGate>().0.clone().read_owned().await;
    let (meta, req) = layout_request(&request)?;
    let parser = select_parser(
        &storage,
        meta.config,
        Arc::clone(&vault),
        Arc::clone(&onnx_parser),
    )?;
    let key = LayoutCacheKey {
        paper_hash: meta.paper_hash,
        page_number: meta.page_number,
        parser_key: meta.parser_key,
        render_fingerprint: meta.render_fingerprint,
    };
    if key.page_number == 0 || key.parser_key.is_empty() || key.render_fingerprint.is_empty() {
        return Err("Missing layout cache identity".into());
    }
    let parser_key = key.parser_key.clone();
    let fingerprint = key.render_fingerprint.clone();
    queue
        .parse(
            storage.inner().clone(),
            key,
            meta.priority,
            req.page_png_bytes.len(),
            move || parser.parse_page(&req).map_err(|e| e.to_string()),
            move |reply| {
                let page = &reply.page;
                let _ = app.emit(
                    "layout-page-parsed",
                    serde_json::json!({
                        "paperHash": page.paper_hash, "pageNumber": page.page_number,
                        "zones": page.zones, "source": page.engine, "fromCache": reply.from_cache,
                        "parserKey": parser_key, "renderFingerprint": fingerprint
                    }),
                );
            },
        )
        .await
}

#[tauri::command]
pub async fn open_app_data_dir(paths: State<'_, AppPaths>) -> Result<String, String> {
    let data_dir = paths.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&data_dir).map_err(|e| format!("create data dir: {e}"))?;
        let logs_dir = data_dir.join("logs");
        let _ = std::fs::create_dir_all(&logs_dir);

        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer.exe")
                .arg(&data_dir)
                .spawn()
                .map_err(|e| format!("open Explorer: {e}"))?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&data_dir)
                .spawn()
                .map_err(|e| format!("open Finder: {e}"))?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(&data_dir)
                .spawn()
                .map_err(|e| format!("open file manager: {e}"))?;
        }

        Ok::<String, String>(data_dir.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("open data dir task failed: {e}"))?
}

pub fn validate_external_browser_url(raw: &str) -> Result<url::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("External URL is empty or exceeds 2048 characters.".to_string());
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '\0' | '\r' | '\n' | '\t'))
    {
        return Err("External URL contains forbidden control characters.".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("Invalid external URL: {e}"))?;
    match parsed.scheme() {
        "https" | "http" => {}
        scheme => {
            return Err(format!(
                "Blocked unsupported external URL scheme '{scheme}'. Only http(s) is allowed."
            ));
        }
    }
    if parsed.host().is_none() {
        return Err("External URL must include a valid host.".to_string());
    }
    Ok(parsed)
}

#[tauri::command]
pub async fn backend_scholar_search(
    request: ScholarSearchRequestDto,
    scholar: State<'_, Arc<ScholarEngine>>,
) -> Result<ScholarSearchResponseDto, String> {
    let scholar = Arc::clone(&scholar);
    tauri::async_runtime::spawn_blocking(move || scholar.search(&request))
        .await
        .map_err(|e| format!("scholar search task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backend_scholar_resolve_oa(
    doi: String,
    contact_email: Option<String>,
    scholar: State<'_, Arc<ScholarEngine>>,
) -> Result<ScholarOaResolutionDto, String> {
    let scholar = Arc::clone(&scholar);
    tauri::async_runtime::spawn_blocking(move || scholar.resolve_oa(&doi, contact_email.as_deref()))
        .await
        .map_err(|e| format!("scholar OA resolution task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let validated = validate_external_browser_url(&url)?;
    let href = validated.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer.exe")
                .arg(&href)
                .spawn()
                .map_err(|e| format!("open browser: {e}"))?;
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .arg(&href)
                .spawn()
                .map_err(|e| format!("open browser: {e}"))?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open")
                .arg(&href)
                .spawn()
                .map_err(|e| format!("open browser: {e}"))?;
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("open external url task failed: {e}"))?
}

#[tauri::command]
pub async fn append_diagnostic_log(
    level: String,
    source: String,
    message: String,
    paths: State<'_, AppPaths>,
) -> Result<(), String> {
    let logs_dir = paths.data_dir.join("logs");
    tauri::async_runtime::spawn_blocking(move || {
        crate::diagnostics::append_redacted_log(&logs_dir, &level, &source, &message)
    })
    .await
    .map_err(|e| format!("diagnostic log task failed: {e}"))?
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
    fn full_file_identity_isolates_sample_collisions_and_recovers_moved_annotations() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original.pdf");
        let different = dir.path().join("different.pdf");
        let moved = dir.path().join("moved.pdf");
        let mut bytes = vec![0; 3 * 1024 * 1024];
        bytes[..5].copy_from_slice(b"%PDF-");
        let chunk = 512 * 1024;
        let middle = (bytes.len() - chunk) / 2;
        let mut sampled = Sha256::new();
        sampled.update((bytes.len() as u64).to_be_bytes());
        for start in [0, middle, bytes.len() - chunk] {
            sampled.update(&bytes[start..start + chunk]);
        }
        let legacy = format!("{:x}", sampled.finalize());
        std::fs::write(&original, &bytes).unwrap();
        bytes[chunk] = 1;
        std::fs::write(&different, &bytes).unwrap();
        let identity = |p: &Path| {
            let frame = read_pdf(p.to_str().unwrap(), true, || false).unwrap();
            format!(
                "v2-{}",
                frame[..32]
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect::<String>()
            )
        };
        let full = identity(&original);
        let other = identity(&different);
        assert_ne!(full, other);
        let db = Database::open(dir.path().join("library.db")).unwrap();
        let mut record = PaperRecord {
            paper_hash: legacy.clone(),
            file_path: original.to_str().map(str::to_owned),
            file_name: "original.pdf".into(),
            sample_id: None,
            num_pages: 1,
            last_page: 1,
            last_scroll_top: 0.,
            scale: 1.,
            last_opened_at: 1,
            pin_count: 0,
        };
        db.upsert_paper(&record).unwrap();
        let note = (
            "pin".into(),
            r#"{"id":"pin","noteText":"legacy note"}"#.into(),
        );
        db.save_pins(&legacy, std::slice::from_ref(&note)).unwrap();
        migrate_opened_paper(&db, &legacy, &other, different.to_str()).unwrap();
        record.paper_hash = other.clone();
        record.file_path = different.to_str().map(str::to_owned);
        db.upsert_paper(&record).unwrap();
        assert!(db.load_paper_state(&other).unwrap().pins_json.is_empty());
        std::fs::rename(&original, &moved).unwrap();
        assert_eq!(identity(&moved), full);
        migrate_opened_paper(&db, &legacy, &full, moved.to_str()).unwrap();
        assert_eq!(db.load_paper_state(&full).unwrap().pins_json, vec![note.1]);
        assert!(db.load_paper_state(&legacy).unwrap().record.is_none());
    }

    #[test]
    fn export_requires_a_one_use_native_selection() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("notes.json");
        std::fs::write(&file, b"existing").unwrap();
        let paths = ExportPaths::default();
        assert!(paths.write(&file, b"unapproved").is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"existing");
        paths.0.lock().unwrap().insert(file.clone());
        paths.write(&file, b"updated").unwrap();
        assert!(paths.write(&file, b"again").is_err());
        assert_eq!(std::fs::read(file).unwrap(), b"updated");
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

    #[test]
    fn credential_status_reports_presence_without_exposing_secrets() {
        use refpin_backend::credentials::InMemoryCredentialVault;

        let vault = InMemoryCredentialVault::new();
        assert_eq!(
            read_credential_status(&vault).unwrap(),
            CredentialStatusDto {
                llm_api_key: false,
                external_parser_token: false,
                webdav_password: false,
                sync_e2e_passphrase: false,
                semantic_scholar_api_key: false,
            }
        );

        vault
            .set_secret(CredentialSlot::LlmApiKey, "sk-super-secret")
            .unwrap();
        vault
            .set_secret(CredentialSlot::SyncE2ePassphrase, "passphrase-secret")
            .unwrap();
        vault
            .set_secret(CredentialSlot::SemanticScholarApiKey, "s2-super-secret")
            .unwrap();

        let status = read_credential_status(&vault).unwrap();
        assert_eq!(
            status,
            CredentialStatusDto {
                llm_api_key: true,
                external_parser_token: false,
                webdav_password: false,
                sync_e2e_passphrase: true,
                semantic_scholar_api_key: true,
            }
        );
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(!serialized.contains("sk-super-secret"));
        assert!(!serialized.contains("passphrase-secret"));
        assert!(!serialized.contains("s2-super-secret"));
        assert!(serialized.contains("\"llmApiKey\":true"));
        assert!(serialized.contains("\"syncE2ePassphrase\":true"));
        assert!(serialized.contains("\"semanticScholarApiKey\":true"));
    }

    #[test]
    fn validates_external_browser_url_allowlist() {
        assert!(validate_external_browser_url(
            "https://scholar.google.com/scholar?q=attention&hl=en"
        )
        .is_ok());
        assert!(validate_external_browser_url("http://arxiv.org/abs/1706.03762").is_ok());
        assert!(validate_external_browser_url("file:///C:/Windows/System32/cmd.exe").is_err());
        assert!(validate_external_browser_url("javascript:alert(1)").is_err());
        assert!(validate_external_browser_url("https://example.com/a\nb").is_err());
        assert!(validate_external_browser_url("").is_err());
    }

    #[test]
    fn parses_and_validates_layout_request_header_and_png_bounds() {
        let raw_json = r#"{"config":{"engine":"external_api","onnxModelReady":false,"externalPreset":"mineru","externalEndpoint":"http://127.0.0.1:8000","autoSuggestComplexPages":true},"paperHash":"abc123","pageNumber":2,"pageWidthPt":595.0,"pageHeightPt":842.0}"#;
        let encoded = raw_json
            .replace('{', "%7B")
            .replace('}', "%7D")
            .replace('"', "%22")
            .replace(':', "%3A");
        let parsed = parse_layout_request_header(&encoded).unwrap();
        assert_eq!(parsed.paper_hash, "abc123");
        assert_eq!(parsed.page_number, 2);
        assert_eq!(parsed.config.engine, LayoutEngineKind::ExternalApi);

        assert!(validate_layout_parse_input(&parsed, &[0x89, b'P', b'N', b'G']).is_ok());
        assert!(validate_layout_parse_input(&parsed, &[]).is_err());
        assert!(
            validate_layout_parse_input(&parsed, &vec![0u8; MAX_LAYOUT_PNG_BYTES + 1]).is_err()
        );

        let mut builtin = parsed.clone();
        builtin.config.engine = LayoutEngineKind::Builtin;
        assert!(validate_layout_parse_input(&builtin, &[1, 2, 3]).is_err());

        let mut bad_dims = parsed;
        bad_dims.page_width_pt = 0.0;
        assert!(validate_layout_parse_input(&bad_dims, &[1, 2, 3]).is_err());
    }
}
