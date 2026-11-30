mod s3;
pub mod snapshots;
use crate::cache::{DiskPdfCacheManager, PdfCacheManager, DEFAULT_MAX_PDF_CACHE_BYTES};
use crate::credentials::{CredentialSlot, CredentialVault};
use crate::parser::{validate_http_url, validate_response_peer, SsrfPolicy, ValidatedUrl};
use crate::schema::{CloudSyncConfigDto, CloudSyncMode, SyncReportDto};
use crate::storage::now_ms;
use crate::{BackendError, BackendResult};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use pbkdf2::pbkdf2_hmac;
use rand::{rngs::OsRng, RngCore};
use reqwest::blocking::{Client, Response};
use reqwest::header::{ETAG, IF_MATCH, IF_NONE_MATCH};
use reqwest::{Method, StatusCode};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::Value;
use sha2::Sha256;
use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const SNAPSHOT_FILE_NAME: &str = "refpin.snapshot";
const ENCRYPTION_MAGIC: &[u8; 8] = b"RFPNE2E1";
const PBKDF2_ITERATIONS: u32 = 210_000;
const MAX_REMOTE_BYTES: usize = 128 * 1024 * 1024;

pub trait SyncEngine: Send + Sync {
    fn export_atomic_snapshot(&self, db_path: &Path, out_path: &Path) -> BackendResult<()>;
    fn sync_now(&self, db_path: &Path, config: &CloudSyncConfigDto)
        -> BackendResult<SyncReportDto>;
    fn probe_remote(&self, config: &CloudSyncConfigDto) -> BackendResult<()>;
}

pub struct LocalFirstSyncEngine {
    vault: Arc<dyn CredentialVault>,
}

impl LocalFirstSyncEngine {
    pub fn new(vault: Arc<dyn CredentialVault>) -> BackendResult<Self> {
        Ok(Self { vault })
    }

    pub fn encrypt_payload(
        &self,
        config: &CloudSyncConfigDto,
        plaintext: &[u8],
    ) -> BackendResult<Vec<u8>> {
        if !config.encrypt_e2e {
            return Ok(plaintext.to_vec());
        }
        let passphrase = self.e2e_passphrase()?;
        let mut salt = [0_u8; 16];
        let mut nonce_bytes = [0_u8; 12];
        OsRng.fill_bytes(&mut salt);
        OsRng.fill_bytes(&mut nonce_bytes);
        let key = derive_key(passphrase.as_bytes(), &salt, PBKDF2_ITERATIONS);
        let cipher = Aes256Gcm::new_from_slice(&key)
            .map_err(|_| BackendError::Security("initialize snapshot encryption".to_string()))?;
        let ciphertext = cipher
            .encrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: plaintext,
                    aad: ENCRYPTION_MAGIC,
                },
            )
            .map_err(|_| BackendError::Security("encrypt sync snapshot".to_string()))?;
        let mut output = Vec::with_capacity(40 + ciphertext.len());
        output.extend_from_slice(ENCRYPTION_MAGIC);
        output.extend_from_slice(&PBKDF2_ITERATIONS.to_be_bytes());
        output.extend_from_slice(&salt);
        output.extend_from_slice(&nonce_bytes);
        output.extend_from_slice(&ciphertext);
        Ok(output)
    }

    pub fn decrypt_payload(
        &self,
        config: &CloudSyncConfigDto,
        payload: &[u8],
    ) -> BackendResult<Vec<u8>> {
        if !config.encrypt_e2e {
            if payload.starts_with(ENCRYPTION_MAGIC) {
                return Err(BackendError::Security(
                    "remote snapshot is encrypted; enable E2E encryption with passphrase"
                        .to_string(),
                ));
            }
            return Ok(payload.to_vec());
        }
        if payload.len() < 8 + 4 + 16 + 12 + 16 || &payload[..8] != ENCRYPTION_MAGIC {
            return Err(BackendError::Security(
                "invalid encrypted snapshot header".to_string(),
            ));
        }
        let iterations = u32::from_be_bytes(payload[8..12].try_into().map_err(|_| {
            BackendError::Security("invalid encrypted snapshot header".to_string())
        })?);
        if !(100_000..=2_000_000).contains(&iterations) {
            return Err(BackendError::Security(
                "encrypted snapshot uses an unsafe KDF cost".to_string(),
            ));
        }
        let salt = &payload[12..28];
        let nonce = &payload[28..40];
        let ciphertext = &payload[40..];
        let passphrase = self.e2e_passphrase()?;
        let key = derive_key(passphrase.as_bytes(), salt, iterations);
        let cipher = Aes256Gcm::new_from_slice(&key)
            .map_err(|_| BackendError::Security("initialize snapshot decryption".to_string()))?;
        cipher
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: ciphertext,
                    aad: ENCRYPTION_MAGIC,
                },
            )
            .map_err(|_| BackendError::Security("snapshot authentication failed".to_string()))
    }

    fn e2e_passphrase(&self) -> BackendResult<String> {
        self.vault
            .get_secret(CredentialSlot::SyncE2ePassphrase)?
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| BackendError::Security("sync passphrase is not configured".to_string()))
    }

    fn sync_folder(
        &self,
        db_path: &Path,
        config: &CloudSyncConfigDto,
    ) -> BackendResult<SyncReportDto> {
        validate_regular_file(db_path, "SQLite database")?;
        let directory = prepare_folder_path(config)?;
        let remote_path = directory.join(SNAPSHOT_FILE_NAME);
        let temporary = TempRunDir::new()?;
        let mut counts = MergeCounts::default();
        if let Some(metadata) = optional_regular_file(&remote_path, "folder snapshot")? {
            if metadata.len() > MAX_REMOTE_BYTES as u64 {
                return Err(BackendError::Network(
                    "remote snapshot exceeds size limit".to_string(),
                ));
            }
            let payload = read_file_limited(&remote_path, MAX_REMOTE_BYTES)?;
            let decrypted = self.decrypt_payload(config, &payload)?;
            let remote_db = temporary.path().join("remote.db");
            write_new_file(&remote_db, &decrypted)?;
            snapshots::save(db_path)?;
            counts = merge_snapshot(&remote_db, db_path, config)?;
        } else {
            snapshots::save(db_path)?;
        }
        let safe_snapshot = temporary.path().join("local.db");
        self.export_atomic_snapshot(db_path, &safe_snapshot)?;
        let plaintext = read_file_limited(&safe_snapshot, MAX_REMOTE_BYTES)?;
        let payload = self.encrypt_payload(config, &plaintext)?;
        atomic_write(&remote_path, &payload)?;
        if config.sync_pdf_cache {
            sync_folder_pdf_cache(db_path, &directory)?;
        }
        Ok(counts.report(CloudSyncMode::Folder))
    }

    fn sync_object(
        &self,
        db_path: &Path,
        config: &CloudSyncConfigDto,
    ) -> BackendResult<SyncReportDto> {
        validate_regular_file(db_path, "SQLite database")?;
        let policy = webdav_policy();
        let endpoint = if config.mode == CloudSyncMode::S3 {
            s3::object_url(&config.s3)?.to_string()
        } else {
            config.webdav_url.clone()
        };
        let url = validate_http_url(&endpoint, policy)?;
        let client = pinned_client(&url)?;
        let request = |method: Method, body: &[u8]| {
            if config.mode == CloudSyncMode::S3 {
                return s3::request(
                    &client,
                    method,
                    &url.url,
                    body,
                    &config.s3.region,
                    self.vault.as_ref(),
                );
            }
            let password = self
                .vault
                .get_secret(CredentialSlot::WebdavPassword)?
                .ok_or_else(|| {
                    BackendError::Security("WebDAV password is not configured".into())
                })?;
            Ok(client
                .request(method, url.url.clone())
                .basic_auth(&config.webdav_username, Some(password)))
        };
        let mut get_response = request(Method::GET, &[])?
            .send()
            .map_err(|error| network_error("download remote snapshot", error))?;
        validate_response_peer(&url, get_response.remote_addr(), policy)?;
        reject_redirect(&get_response)?;
        let mut etag = get_response
            .headers()
            .get(ETAG)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let mut counts = MergeCounts::default();
        let remote_exists = get_response.status() != StatusCode::NOT_FOUND;
        let temporary = TempRunDir::new()?;
        if remote_exists {
            if !get_response.status().is_success() {
                return Err(http_error(
                    "download remote snapshot",
                    get_response.status(),
                ));
            }
            let payload = read_limited(&mut get_response, MAX_REMOTE_BYTES)?;
            let decrypted = self.decrypt_payload(config, &payload)?;
            let remote_db = temporary.path().join("remote.db");
            write_new_file(&remote_db, &decrypted)?;
            snapshots::save(db_path)?;
            counts = merge_snapshot(&remote_db, db_path, config)?;
            if etag.is_none() {
                let head = request(Method::HEAD, &[])?
                    .send()
                    .map_err(|error| network_error("read remote ETag", error))?;
                validate_response_peer(&url, head.remote_addr(), policy)?;
                reject_redirect(&head)?;
                if !head.status().is_success() {
                    return Err(http_error("read remote ETag", head.status()));
                }
                etag = head
                    .headers()
                    .get(ETAG)
                    .and_then(|value| value.to_str().ok())
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty());
            }
        } else {
            snapshots::save(db_path)?;
        }

        let snapshot = temporary.path().join("upload.db");
        self.export_atomic_snapshot(db_path, &snapshot)?;
        let plaintext = read_file_limited(&snapshot, MAX_REMOTE_BYTES)?;
        let payload = self.encrypt_payload(config, &plaintext)?;
        let mut request = request(Method::PUT, &payload)?.body(payload);
        request = if remote_exists {
            let etag = etag.ok_or_else(|| {
                BackendError::Conflict("Remote server did not provide an ETag".to_string())
            })?;
            request.header(IF_MATCH, etag)
        } else {
            request.header(IF_NONE_MATCH, "*")
        };
        let response = request
            .send()
            .map_err(|error| network_error("upload remote snapshot", error))?;
        validate_response_peer(&url, response.remote_addr(), policy)?;
        reject_redirect(&response)?;
        if response.status() == StatusCode::PRECONDITION_FAILED {
            return Err(BackendError::Conflict(
                "Remote snapshot changed during synchronization".to_string(),
            ));
        }
        if !response.status().is_success() {
            return Err(http_error("upload remote snapshot", response.status()));
        }
        Ok(counts.report(config.mode))
    }
}

impl SyncEngine for LocalFirstSyncEngine {
    fn export_atomic_snapshot(&self, db_path: &Path, out_path: &Path) -> BackendResult<()> {
        validate_regular_file(db_path, "SQLite database")?;
        if paths_refer_to_same_file(db_path, out_path) {
            return Err(BackendError::InvalidInput(
                "snapshot output must differ from the live database".to_string(),
            ));
        }
        validate_destination(out_path, "snapshot output")?;
        prepare_parent_directory(out_path)?;
        let temporary_dir = TempRunDir::new()?;
        let temporary = temporary_dir.path().join("vacuum.db");
        let connection = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|error| BackendError::Io(format!("open live SQLite database: {error}")))?;
        configure_sync_connection(&connection, false)?;
        connection
            .execute(
                "VACUUM INTO ?1",
                params![temporary.to_string_lossy().as_ref()],
            )
            .map_err(|error| BackendError::Io(format!("create SQLite snapshot: {error}")))?;
        drop(connection);
        strip_snapshot_secrets(&temporary)?;
        let bytes = read_file_limited(&temporary, MAX_REMOTE_BYTES)?;
        atomic_write(out_path, &bytes)
    }

    fn sync_now(
        &self,
        db_path: &Path,
        config: &CloudSyncConfigDto,
    ) -> BackendResult<SyncReportDto> {
        match config.mode {
            CloudSyncMode::Off => Ok(MergeCounts::default().report(CloudSyncMode::Off)),
            CloudSyncMode::Folder => self.sync_folder(db_path, config),
            CloudSyncMode::Webdav | CloudSyncMode::S3 => self.sync_object(db_path, config),
        }
    }

    fn probe_remote(&self, config: &CloudSyncConfigDto) -> BackendResult<()> {
        match config.mode {
            CloudSyncMode::Off => Ok(()),
            CloudSyncMode::Folder => {
                let directory = prepare_folder_path(config)?;
                let probe = unique_sibling_path(&directory.join("probe"), "write");
                write_new_file(&probe, b"probe")?;
                std::fs::remove_file(probe)
                    .map_err(|error| BackendError::Io(format!("remove sync probe: {error}")))
            }
            CloudSyncMode::S3 => {
                let policy = webdav_policy();
                let url = validate_http_url(s3::object_url(&config.s3)?.as_str(), policy)?;
                let response = s3::request(
                    &pinned_client(&url)?,
                    Method::HEAD,
                    &url.url,
                    &[],
                    &config.s3.region,
                    self.vault.as_ref(),
                )?
                .send()
                .map_err(|e| network_error("probe S3", e))?;
                validate_response_peer(&url, response.remote_addr(), policy)?;
                if response.status().is_success() || response.status() == StatusCode::NOT_FOUND {
                    Ok(())
                } else {
                    Err(http_error("probe S3", response.status()))
                }
            }
            CloudSyncMode::Webdav => {
                let policy = webdav_policy();
                let url = validate_http_url(&config.webdav_url, policy)?;
                let client = pinned_client(&url)?;
                let password = self
                    .vault
                    .get_secret(CredentialSlot::WebdavPassword)?
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(|| {
                        BackendError::Security("WebDAV password is not configured".into())
                    })?;
                let response = client
                    .request(Method::OPTIONS, url.url.clone())
                    .basic_auth(&config.webdav_username, Some(&password))
                    .send()
                    .map_err(|error| network_error("probe WebDAV", error))?;
                validate_response_peer(&url, response.remote_addr(), policy)?;
                reject_redirect(&response)?;
                if response.status().is_success() {
                    Ok(())
                } else if matches!(
                    response.status(),
                    StatusCode::METHOD_NOT_ALLOWED | StatusCode::NOT_IMPLEMENTED
                ) {
                    let head = client
                        .head(url.url.clone())
                        .basic_auth(&config.webdav_username, Some(&password))
                        .send()
                        .map_err(|error| network_error("probe WebDAV with HEAD", error))?;
                    validate_response_peer(&url, head.remote_addr(), policy)?;
                    reject_redirect(&head)?;
                    if head.status().is_success() || head.status() == StatusCode::NOT_FOUND {
                        Ok(())
                    } else {
                        Err(http_error("probe WebDAV with HEAD", head.status()))
                    }
                } else {
                    Err(http_error("probe WebDAV", response.status()))
                }
            }
        }
    }
}

#[derive(Default)]
struct MergeCounts {
    papers: usize,
    terms: usize,
    translations: usize,
    conflicts: usize,
}

impl MergeCounts {
    fn report(self, mode: CloudSyncMode) -> SyncReportDto {
        SyncReportDto {
            mode,
            synced_at: now_ms(),
            papers_merged: self.papers,
            terms_merged: self.terms,
            translations_merged: self.translations,
            conflicts_resolved: self.conflicts,
        }
    }
}

#[derive(Clone, PartialEq)]
struct PaperRow {
    paper_hash: String,
    file_path: Option<String>,
    file_name: String,
    sample_id: Option<String>,
    num_pages: i64,
    last_page: i64,
    last_scroll_top: f64,
    scale: f64,
    last_opened_at: i64,
    deleted_at: Option<i64>,
}

#[derive(Clone, PartialEq, Eq)]
struct TranslationRow {
    paper_hash: String,
    block_hash: String,
    provider_key: String,
    model: String,
    target_lang: String,
    translated_text: String,
    updated_at: i64,
}

#[derive(Clone, PartialEq, Eq)]
struct TermRow {
    paper_hash: String,
    term: String,
    translation: String,
    locked: bool,
    updated_at: i64,
}

fn merge_snapshot(
    source_path: &Path,
    target_path: &Path,
    config: &CloudSyncConfigDto,
) -> BackendResult<MergeCounts> {
    validate_regular_file(source_path, "remote snapshot")?;
    validate_regular_file(target_path, "local database")?;
    let source = Connection::open_with_flags(source_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| BackendError::Io(format!("open remote snapshot: {error}")))?;
    configure_sync_connection(&source, true)?;
    let mut target = Connection::open_with_flags(target_path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| BackendError::Io(format!("open local database: {error}")))?;
    configure_sync_connection(&target, false)?;
    let transaction = target
        .transaction()
        .map_err(sqlite_error("begin snapshot merge"))?;
    let mut counts = MergeCounts::default();
    let mut changed_papers = HashSet::new();
    merge_papers(&source, &transaction, &mut counts, &mut changed_papers)?;
    if config.sync_notes {
        if !has_column(&source, "canvas_edges", "updated_at")? {
            changed_papers.extend(crate::storage::merge_legacy_canvases(
                &source,
                &transaction,
            )?);
        }
        for table in [
            "pins",
            "highlights",
            "canvas_edges",
            "canvas_groups",
            "cross_canvas_cards",
            "cross_canvas_edges",
        ] {
            merge_entities(
                &source,
                &transaction,
                table,
                &mut counts,
                &mut changed_papers,
            )?;
        }
    }
    if config.sync_translations {
        merge_translations(&source, &transaction, &mut counts, &mut changed_papers)?;
        merge_terms(&source, &transaction, &mut counts, &mut changed_papers)?;
    }
    for paper_hash in changed_papers {
        crate::storage::reindex_paper_connection(&transaction, &paper_hash)?;
    }
    transaction
        .commit()
        .map_err(sqlite_error("commit snapshot merge"))?;
    Ok(counts)
}

fn merge_papers(
    source: &Connection,
    target: &Connection,
    counts: &mut MergeCounts,
    changed_papers: &mut HashSet<String>,
) -> BackendResult<()> {
    let deleted = if has_column(source, "papers", "deleted_at")? {
        "deleted_at"
    } else {
        "NULL"
    };
    let mut statement = source
        .prepare(&format!(
            "SELECT paper_hash, file_path, file_name, sample_id, num_pages, last_page,
                    last_scroll_top, scale, last_opened_at, {deleted} FROM papers"
        ))
        .map_err(sqlite_error("prepare source papers"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(PaperRow {
                paper_hash: row.get(0)?,
                file_path: row.get(1)?,
                file_name: row.get(2)?,
                sample_id: row.get(3)?,
                num_pages: row.get(4)?,
                last_page: row.get(5)?,
                last_scroll_top: row.get(6)?,
                scale: row.get(7)?,
                last_opened_at: row.get(8)?,
                deleted_at: row.get(9)?,
            })
        })
        .map_err(sqlite_error("query source papers"))?;
    for row in rows {
        let mut incoming = row.map_err(sqlite_error("read source paper"))?;
        let existing = target
            .query_row(
                "SELECT paper_hash, file_path, file_name, sample_id, num_pages, last_page,
                        last_scroll_top, scale, last_opened_at, deleted_at FROM papers WHERE paper_hash = ?1",
                params![incoming.paper_hash],
                |row| {
                    Ok(PaperRow {
                        paper_hash: row.get(0)?,
                        file_path: row.get(1)?,
                        file_name: row.get(2)?,
                        sample_id: row.get(3)?,
                        num_pages: row.get(4)?,
                        last_page: row.get(5)?,
                        last_scroll_top: row.get(6)?,
                        scale: row.get(7)?,
                        last_opened_at: row.get(8)?, deleted_at: row.get(9)?,
                    })
                },
            )
            .optional()
            .map_err(sqlite_error("read target paper"))?;
        if let Some(current) = &existing {
            incoming.file_path = current.file_path.clone().or(incoming.file_path);
        }
        let should_apply = existing.as_ref().is_none_or(|current| {
            let version = |p: &PaperRow| {
                (
                    p.last_opened_at.max(p.deleted_at.unwrap_or(0)),
                    p.deleted_at.is_some(),
                )
            };
            (version(&incoming), &incoming.file_name) > (version(current), &current.file_name)
        });
        if existing
            .as_ref()
            .is_some_and(|current| current != &incoming)
        {
            counts.conflicts += 1;
        }
        if should_apply && existing.as_ref() != Some(&incoming) {
            target
                .execute(
                    "INSERT INTO papers
                        (paper_hash, file_path, file_name, sample_id, num_pages, last_page,
                         last_scroll_top, scale, last_opened_at,deleted_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                     ON CONFLICT(paper_hash) DO UPDATE SET
                        file_path = COALESCE(papers.file_path, excluded.file_path),
                        file_name = excluded.file_name,
                        sample_id = excluded.sample_id, num_pages = excluded.num_pages,
                        last_page = excluded.last_page, last_scroll_top = excluded.last_scroll_top,
                        scale = excluded.scale, last_opened_at = excluded.last_opened_at, deleted_at=excluded.deleted_at",
                    params![
                        incoming.paper_hash,
                        incoming.file_path,
                        incoming.file_name,
                        incoming.sample_id,
                        incoming.num_pages,
                        incoming.last_page,
                        incoming.last_scroll_top,
                        incoming.scale,
                        incoming.last_opened_at, incoming.deleted_at
                    ],
                )
                .map_err(sqlite_error("merge paper"))?;
            changed_papers.insert(incoming.paper_hash.clone());
            counts.papers += 1;
        }
    }
    Ok(())
}

#[derive(PartialEq)]
struct EntityRow {
    payload: String,
    order: i64,
    created: i64,
    updated: i64,
    deleted: Option<i64>,
}

impl EntityRow {
    fn read(row: &rusqlite::Row<'_>, offset: usize) -> rusqlite::Result<Self> {
        Ok(Self {
            payload: row.get(offset)?,
            order: row.get(offset + 1)?,
            created: row.get(offset + 2)?,
            updated: row.get(offset + 3)?,
            deleted: row.get(offset + 4)?,
        })
    }
    fn version(&self) -> (i64, bool, Option<i64>, &str, i64, i64) {
        let updated = if self.updated == 0 {
            crate::storage::legacy_timestamps(&self.payload).1
        } else {
            self.updated
        };
        (
            updated.max(self.deleted.unwrap_or(i64::MIN)),
            self.deleted.is_some(),
            self.deleted,
            &self.payload,
            self.order,
            self.created,
        )
    }
}

fn has_column(connection: &Connection, table: &str, column: &str) -> BackendResult<bool> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
            [table, column],
            |r| r.get(0),
        )
        .map_err(sqlite_error("inspect snapshot schema"))
}

fn merge_entities(
    source: &Connection,
    target: &Connection,
    table: &str,
    counts: &mut MergeCounts,
    changed: &mut HashSet<String>,
) -> BackendResult<()> {
    let modern = has_column(source, table, "updated_at")?;
    let fields = if modern {
        "sort_order,created_at,updated_at,deleted_at"
    } else {
        match table {
            "pins" => "sort_order,0,0,NULL",
            "highlights" => "0,0,0,NULL",
            _ => return Ok(()),
        }
    };
    let mut stmt = source
        .prepare(&format!(
            "SELECT paper_hash,id,payload_json,{fields} FROM {table}"
        ))
        .map_err(sqlite_error("prepare entity merge"))?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                EntityRow::read(r, 2)?,
            ))
        })
        .map_err(sqlite_error("query snapshot entities"))?;
    let mut current=target.prepare(&format!("SELECT payload_json,sort_order,created_at,updated_at,deleted_at FROM {table} WHERE paper_hash=? AND id=?")).map_err(sqlite_error("prepare local entities"))?;
    let mut put=target.prepare(&format!("INSERT INTO {table}(paper_hash,id,payload_json,sort_order,created_at,updated_at,deleted_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(paper_hash,id) DO UPDATE SET payload_json=excluded.payload_json,
        sort_order=excluded.sort_order,created_at=excluded.created_at,updated_at=excluded.updated_at,deleted_at=excluded.deleted_at")).map_err(sqlite_error("prepare entity upsert"))?;
    for row in rows {
        let (scope, id, incoming) = row.map_err(sqlite_error("read snapshot entity"))?;
        let old = current
            .query_row(params![scope, id], |r| EntityRow::read(r, 0))
            .optional()
            .map_err(sqlite_error("read local entity"))?;
        if let Some(old) = old {
            if old.version() == incoming.version() {
                continue;
            }
            counts.conflicts += 1;
            if old.version() > incoming.version() {
                continue;
            }
        }
        put.execute(params![
            scope,
            id,
            incoming.payload,
            incoming.order,
            incoming.created,
            incoming.updated,
            incoming.deleted
        ])
        .map_err(sqlite_error("merge entity"))?;
        changed.insert(scope);
    }
    Ok(())
}

fn merge_translations(
    source: &Connection,
    target: &Connection,
    counts: &mut MergeCounts,
    changed_papers: &mut HashSet<String>,
) -> BackendResult<()> {
    let mut statement = source
        .prepare(
            "SELECT paper_hash, block_hash, provider_key, model, target_lang,
                    translated_text, updated_at FROM translations",
        )
        .map_err(sqlite_error("prepare translation merge"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(TranslationRow {
                paper_hash: row.get(0)?,
                block_hash: row.get(1)?,
                provider_key: row.get(2)?,
                model: row.get(3)?,
                target_lang: row.get(4)?,
                translated_text: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })
        .map_err(sqlite_error("query translations for merge"))?;
    for row in rows {
        let incoming = row.map_err(sqlite_error("read translation"))?;
        let existing = target
            .query_row(
                "SELECT paper_hash, block_hash, provider_key, model, target_lang,
                        translated_text, updated_at FROM translations
                 WHERE paper_hash = ?1 AND block_hash = ?2 AND provider_key = ?3
                   AND model = ?4 AND target_lang = ?5",
                params![
                    incoming.paper_hash,
                    incoming.block_hash,
                    incoming.provider_key,
                    incoming.model,
                    incoming.target_lang
                ],
                |row| {
                    Ok(TranslationRow {
                        paper_hash: row.get(0)?,
                        block_hash: row.get(1)?,
                        provider_key: row.get(2)?,
                        model: row.get(3)?,
                        target_lang: row.get(4)?,
                        translated_text: row.get(5)?,
                        updated_at: row.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(sqlite_error("read existing translation"))?;
        let should_apply = existing.as_ref().is_none_or(|current| {
            incoming.updated_at > current.updated_at
                || (incoming.updated_at == current.updated_at
                    && incoming.translated_text > current.translated_text)
        });
        if existing
            .as_ref()
            .is_some_and(|current| current != &incoming)
        {
            counts.conflicts += 1;
        }
        if should_apply && existing.as_ref() != Some(&incoming) {
            target
                .execute(
                    "INSERT INTO translations
                        (paper_hash, block_hash, provider_key, model, target_lang,
                         translated_text, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(paper_hash, block_hash, provider_key, model, target_lang)
                     DO UPDATE SET translated_text = excluded.translated_text,
                                   updated_at = excluded.updated_at",
                    params![
                        incoming.paper_hash,
                        incoming.block_hash,
                        incoming.provider_key,
                        incoming.model,
                        incoming.target_lang,
                        incoming.translated_text,
                        incoming.updated_at
                    ],
                )
                .map_err(sqlite_error("merge translation"))?;
            changed_papers.insert(incoming.paper_hash.clone());
            counts.translations += 1;
        }
    }
    Ok(())
}

fn merge_terms(
    source: &Connection,
    target: &Connection,
    counts: &mut MergeCounts,
    changed_papers: &mut HashSet<String>,
) -> BackendResult<()> {
    let fields = if has_column(source, "paper_terms", "updated_at")? {
        "locked,updated_at"
    } else {
        "0,0"
    };
    let mut statement = source
        .prepare(&format!(
            "SELECT paper_hash, term, translation, {fields} FROM paper_terms"
        ))
        .map_err(sqlite_error("prepare term merge"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(TermRow {
                paper_hash: row.get(0)?,
                term: row.get(1)?,
                translation: row.get(2)?,
                locked: row.get::<_, i64>(3)? != 0,
                updated_at: row.get(4)?,
            })
        })
        .map_err(sqlite_error("query terms for merge"))?;
    for row in rows {
        let incoming = row.map_err(sqlite_error("read term"))?;
        let existing = target
            .query_row(
                "SELECT paper_hash, term, translation, locked, updated_at
                 FROM paper_terms WHERE paper_hash = ?1 AND term = ?2",
                params![incoming.paper_hash, incoming.term],
                |row| {
                    Ok(TermRow {
                        paper_hash: row.get(0)?,
                        term: row.get(1)?,
                        translation: row.get(2)?,
                        locked: row.get::<_, i64>(3)? != 0,
                        updated_at: row.get(4)?,
                    })
                },
            )
            .optional()
            .map_err(sqlite_error("read existing term"))?;
        let should_apply = existing.as_ref().is_none_or(|current| {
            (incoming.locked && !current.locked)
                || (incoming.locked == current.locked
                    && (incoming.updated_at > current.updated_at
                        || (incoming.updated_at == current.updated_at
                            && incoming.translation > current.translation)))
        });
        if existing
            .as_ref()
            .is_some_and(|current| current != &incoming)
        {
            counts.conflicts += 1;
        }
        if should_apply && existing.as_ref() != Some(&incoming) {
            target
                .execute(
                    "INSERT INTO paper_terms (paper_hash, term, translation, locked, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(paper_hash, term) DO UPDATE SET
                        translation = excluded.translation,
                        locked = excluded.locked,
                        updated_at = excluded.updated_at",
                    params![
                        incoming.paper_hash,
                        incoming.term,
                        incoming.translation,
                        i64::from(incoming.locked),
                        incoming.updated_at
                    ],
                )
                .map_err(sqlite_error("merge term"))?;
            changed_papers.insert(incoming.paper_hash.clone());
            counts.terms += 1;
        }
    }
    Ok(())
}

fn strip_snapshot_secrets(path: &Path) -> BackendResult<()> {
    validate_regular_file(path, "snapshot")?;
    let mut connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| BackendError::Io(format!("open snapshot for redaction: {error}")))?;
    configure_sync_connection(&connection, false)?;
    let transaction = connection
        .transaction()
        .map_err(sqlite_error("begin snapshot redaction"))?;
    // Page text is a local, rebuildable index. Compact the redacted copy before encryption.
    if transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='paper_pages')",
            [],
            |r| r.get::<_, bool>(0),
        )
        .map_err(sqlite_error("inspect page cache"))?
    {
        transaction
            .execute_batch("DELETE FROM paper_pages;")
            .map_err(sqlite_error("remove local page cache"))?;
    }
    transaction
        .execute(
            "DELETE FROM kv WHERE key IN ('library.bridge','network.proxy')",
            [],
        )
        .map_err(sqlite_error("remove local configuration"))?;
    for table in ["scholar_reference_cache", "scholar_graph_cache"] {
        let exists = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)",
                [table],
                |r| r.get::<_, bool>(0),
            )
            .map_err(sqlite_error("inspect scholar cache"))?;
        if exists {
            transaction
                .execute(&format!("DELETE FROM {table}"), [])
                .map_err(sqlite_error("remove local scholar cache"))?;
        }
    }
    let rows = {
        let mut statement = transaction
            .prepare("SELECT key, value_json FROM kv")
            .map_err(sqlite_error("prepare snapshot values"))?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(sqlite_error("query snapshot values"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sqlite_error("read snapshot values"))?;
        rows
    };
    for (key, raw) in rows {
        let mut value: Value = serde_json::from_str(&raw)
            .map_err(|error| BackendError::Io(format!("parse snapshot value: {error}")))?;
        strip_secret_keys(&mut value);
        let sanitized = serde_json::to_string(&value)
            .map_err(|error| BackendError::Io(format!("serialize snapshot value: {error}")))?;
        transaction
            .execute(
                "UPDATE kv SET value_json = ?1 WHERE key = ?2",
                params![sanitized, key],
            )
            .map_err(sqlite_error("redact snapshot value"))?;
    }
    transaction
        .commit()
        .map_err(sqlite_error("commit snapshot redaction"))?;
    connection
        .execute_batch("VACUUM;")
        .map_err(sqlite_error("compact redacted snapshot"))
}

fn strip_secret_keys(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for key in [
                "apiKey",
                "api_key",
                "externalApiKey",
                "external_api_key",
                "externalParserToken",
                "external_parser_token",
                "webdavPassword",
                "webdav_password",
                "syncE2ePassphrase",
                "sync_e2e_passphrase",
            ] {
                map.remove(key);
            }
            for child in map.values_mut() {
                strip_secret_keys(child);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_secret_keys(item);
            }
        }
        _ => {}
    }
}

fn derive_key(passphrase: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut key = [0_u8; 32];
    pbkdf2_hmac::<Sha256>(passphrase, salt, iterations, &mut key);
    key
}

fn folder_path(config: &CloudSyncConfigDto) -> BackendResult<PathBuf> {
    let raw = config.folder_path.trim();
    if raw.is_empty() {
        return Err(BackendError::InvalidInput(
            "sync folder path must not be blank".to_string(),
        ));
    }
    Ok(PathBuf::from(raw))
}

fn prepare_folder_path(config: &CloudSyncConfigDto) -> BackendResult<PathBuf> {
    let path = folder_path(config)?;
    match std::fs::symlink_metadata(&path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(BackendError::Security(
                    "sync folder must be a regular directory".to_string(),
                ));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(&path)
                .map_err(|error| BackendError::Io(format!("create sync folder: {error}")))?;
            let metadata = std::fs::symlink_metadata(&path)
                .map_err(|error| BackendError::Io(format!("inspect sync folder: {error}")))?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(BackendError::Security(
                    "sync folder must be a regular directory".to_string(),
                ));
            }
        }
        Err(error) => return Err(BackendError::Io(format!("inspect sync folder: {error}"))),
    }
    Ok(path)
}

fn validate_regular_file(path: &Path, label: &str) -> BackendResult<std::fs::Metadata> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|error| BackendError::Io(format!("inspect {label}: {error}")))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(BackendError::Security(format!(
            "{label} must be a regular file"
        )));
    }
    Ok(metadata)
}

fn optional_regular_file(path: &Path, label: &str) -> BackendResult<Option<std::fs::Metadata>> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(BackendError::Security(format!(
                    "{label} must be a regular file"
                )));
            }
            Ok(Some(metadata))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(BackendError::Io(format!("inspect {label}: {error}"))),
    }
}

fn validate_destination(path: &Path, label: &str) -> BackendResult<()> {
    let _ = optional_regular_file(path, label)?;
    Ok(())
}

fn prepare_parent_directory(path: &Path) -> BackendResult<()> {
    let Some(parent) = path.parent().filter(|path| !path.as_os_str().is_empty()) else {
        return Ok(());
    };
    match std::fs::symlink_metadata(parent) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(BackendError::Security(
                    "destination parent must be a regular directory".to_string(),
                ));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(parent).map_err(|error| {
                BackendError::Io(format!("create destination directory: {error}"))
            })?;
            let metadata = std::fs::symlink_metadata(parent).map_err(|error| {
                BackendError::Io(format!("inspect destination directory: {error}"))
            })?;
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(BackendError::Security(
                    "destination parent must be a regular directory".to_string(),
                ));
            }
        }
        Err(error) => {
            return Err(BackendError::Io(format!(
                "inspect destination directory: {error}"
            )))
        }
    }
    Ok(())
}

fn configure_sync_connection(connection: &Connection, read_only: bool) -> BackendResult<()> {
    crate::storage::configure_connection(connection)?;
    if read_only {
        connection
            .execute_batch("PRAGMA trusted_schema=OFF;")
            .map_err(sqlite_error("open untrusted snapshot"))?;
    }
    Ok(())
}

fn webdav_policy() -> SsrfPolicy {
    SsrfPolicy::WebdavRemote {
        allow_direct_loopback: true,
    }
}

fn pinned_client(validated: &ValidatedUrl) -> BackendResult<Client> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(&validated.host, &validated.addrs)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|error| network_error("build sync client", error))
}

fn network_error(context: &str, error: reqwest::Error) -> BackendError {
    BackendError::Network(format!("{context}: {}", error.without_url()))
}

fn read_file_limited(path: &Path, max_bytes: usize) -> BackendResult<Vec<u8>> {
    let metadata = validate_regular_file(path, "snapshot file")?;
    if metadata.len() > max_bytes as u64 {
        return Err(BackendError::Network(
            "remote snapshot exceeds size limit".to_string(),
        ));
    }
    let mut file = File::open(path)
        .map_err(|error| BackendError::Io(format!("open snapshot file: {error}")))?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    std::io::Read::by_ref(&mut file)
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| BackendError::Io(format!("read snapshot file: {error}")))?;
    if bytes.len() > max_bytes {
        return Err(BackendError::Network(
            "remote snapshot exceeds size limit".to_string(),
        ));
    }
    Ok(bytes)
}

struct TempRunDir {
    path: PathBuf,
}

impl TempRunDir {
    fn new() -> BackendResult<Self> {
        for _ in 0..32 {
            let mut random = [0_u8; 16];
            OsRng.fill_bytes(&mut random);
            let suffix = random
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>();
            let path = std::env::temp_dir().join(format!("refpin-sync-{suffix}"));
            match std::fs::create_dir(&path) {
                Ok(()) => return Ok(Self { path }),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(BackendError::Io(format!(
                        "create isolated sync directory: {error}"
                    )))
                }
            }
        }
        Err(BackendError::Io(
            "create unique isolated sync directory".to_string(),
        ))
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempRunDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn sync_folder_pdf_cache(db_path: &Path, sync_folder: &Path) -> BackendResult<()> {
    const MAX_PDF_BYTES: u64 = 128 * 1024 * 1024;
    let local_parent = db_path.parent().ok_or_else(|| {
        BackendError::InvalidInput("database path has no parent directory".to_string())
    })?;
    let local = local_parent.join("pdf_cache");
    let remote = sync_folder.join("pdf_cache");
    prepare_cache_directory(&local)?;
    prepare_cache_directory(&remote)?;
    let local_files = scan_pdf_cache_for_sync(&local, MAX_PDF_BYTES)?;
    let remote_files = scan_pdf_cache_for_sync(&remote, MAX_PDF_BYTES)?;
    let names = local_files
        .keys()
        .chain(remote_files.keys())
        .cloned()
        .collect::<HashSet<_>>();
    for name in names {
        match (local_files.get(&name), remote_files.get(&name)) {
            (Some(local_entry), None) => {
                copy_valid_pdf(&local_entry.path, &remote.join(&name), MAX_PDF_BYTES)?;
            }
            (None, Some(remote_entry)) => {
                copy_valid_pdf(&remote_entry.path, &local.join(&name), MAX_PDF_BYTES)?;
            }
            (Some(local_entry), Some(remote_entry)) => {
                if local_entry.modified > remote_entry.modified {
                    copy_valid_pdf(&local_entry.path, &remote.join(&name), MAX_PDF_BYTES)?;
                } else if remote_entry.modified > local_entry.modified {
                    copy_valid_pdf(&remote_entry.path, &local.join(&name), MAX_PDF_BYTES)?;
                }
            }
            (None, None) => {}
        }
    }
    DiskPdfCacheManager::new().enforce_lru_limit(&local, DEFAULT_MAX_PDF_CACHE_BYTES)?;
    Ok(())
}

struct SyncPdfEntry {
    path: PathBuf,
    modified: SystemTime,
}

fn prepare_cache_directory(path: &Path) -> BackendResult<()> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(BackendError::Security(
                    "PDF cache path must be a regular directory".to_string(),
                ));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir(path)
                .map_err(|error| BackendError::Io(format!("create PDF cache: {error}")))?;
        }
        Err(error) => return Err(BackendError::Io(format!("inspect PDF cache: {error}"))),
    }
    Ok(())
}

fn scan_pdf_cache_for_sync(
    directory: &Path,
    max_bytes: u64,
) -> BackendResult<std::collections::HashMap<String, SyncPdfEntry>> {
    let mut files = std::collections::HashMap::new();
    for entry in std::fs::read_dir(directory)
        .map_err(|error| BackendError::Io(format!("read PDF cache: {error}")))?
    {
        let entry = entry.map_err(|error| BackendError::Io(format!("read PDF cache: {error}")))?;
        let path = entry.path();
        let metadata = std::fs::symlink_metadata(&path)
            .map_err(|error| BackendError::Io(format!("inspect PDF cache entry: {error}")))?;
        if metadata.file_type().is_symlink() {
            return Err(BackendError::Security(
                "PDF cache must not contain symlinks".to_string(),
            ));
        }
        if !metadata.is_file() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if !valid_pdf_cache_name(&name) {
            continue;
        }
        validate_pdf_file(&path, &metadata, max_bytes)?;
        files.insert(
            name,
            SyncPdfEntry {
                path,
                modified: metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            },
        );
    }
    Ok(files)
}

fn valid_pdf_cache_name(name: &str) -> bool {
    name.len() > 4
        && name.ends_with(".pdf")
        && !name.starts_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn validate_pdf_file(
    path: &Path,
    metadata: &std::fs::Metadata,
    max_bytes: u64,
) -> BackendResult<()> {
    if metadata.len() > max_bytes {
        return Err(BackendError::Security(
            "PDF cache file exceeds 128 MiB".to_string(),
        ));
    }
    let mut header = [0_u8; 5];
    File::open(path)
        .and_then(|mut file| file.read_exact(&mut header))
        .map_err(|error| BackendError::Io(format!("read cached PDF header: {error}")))?;
    if &header != b"%PDF-" {
        return Err(BackendError::Security(
            "PDF cache file has an invalid header".to_string(),
        ));
    }
    Ok(())
}

fn copy_valid_pdf(source: &Path, destination: &Path, max_bytes: u64) -> BackendResult<()> {
    let metadata = validate_regular_file(source, "cached PDF")?;
    validate_pdf_file(source, &metadata, max_bytes)?;
    let bytes = read_file_limited(source, max_bytes as usize)?;
    atomic_write(destination, &bytes)
}

fn unique_sibling_path(path: &Path, label: &str) -> PathBuf {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("snapshot");
    let mut random = [0_u8; 8];
    OsRng.fill_bytes(&mut random);
    parent.join(format!(
        ".{name}.tmp.{label}.{:016x}",
        u64::from_le_bytes(random)
    ))
}

fn write_new_file(path: &Path, bytes: &[u8]) -> BackendResult<()> {
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(|error| BackendError::Io(format!("create temporary snapshot: {error}")))?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|error| BackendError::Io(format!("write temporary snapshot: {error}")))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> BackendResult<()> {
    prepare_parent_directory(path)?;
    validate_destination(path, "destination")?;
    let temporary = unique_sibling_path(path, "write");
    write_new_file(&temporary, bytes)?;
    if let Err(error) = replace_file(&temporary, path) {
        let _ = std::fs::remove_file(&temporary);
        return Err(error);
    }
    Ok(())
}

fn replace_file(temporary: &Path, destination: &Path) -> BackendResult<()> {
    validate_regular_file(temporary, "temporary file")?;
    if optional_regular_file(destination, "destination")?.is_none() {
        return std::fs::rename(temporary, destination)
            .map_err(|error| BackendError::Io(format!("install snapshot: {error}")));
    }
    let backup = unique_sibling_path(destination, "backup");
    std::fs::rename(destination, &backup)
        .map_err(|error| BackendError::Io(format!("stage previous snapshot: {error}")))?;
    match std::fs::rename(temporary, destination) {
        Ok(()) => {
            let _ = std::fs::remove_file(backup);
            Ok(())
        }
        Err(error) => {
            let _ = std::fs::rename(&backup, destination);
            Err(BackendError::Io(format!("install snapshot: {error}")))
        }
    }
}

fn paths_refer_to_same_file(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

fn reject_redirect(response: &Response) -> BackendResult<()> {
    if response.status().is_redirection() {
        return Err(BackendError::Security(
            "Sync redirects are forbidden".to_string(),
        ));
    }
    Ok(())
}

fn read_limited(response: &mut Response, max_bytes: usize) -> BackendResult<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > max_bytes as u64)
    {
        return Err(BackendError::Network(
            "remote snapshot exceeds size limit".to_string(),
        ));
    }
    let mut body = Vec::new();
    response
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|_| BackendError::Network("read remote snapshot".to_string()))?;
    if body.len() > max_bytes {
        return Err(BackendError::Network(
            "remote snapshot exceeds size limit".to_string(),
        ));
    }
    Ok(body)
}

fn http_error(context: &str, status: StatusCode) -> BackendError {
    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        BackendError::Security(format!("{context}: HTTP {}", status.as_u16()))
    } else {
        BackendError::Network(format!("{context}: HTTP {}", status.as_u16()))
    }
}

fn sqlite_error(context: &'static str) -> impl FnOnce(rusqlite::Error) -> BackendError {
    move |error| BackendError::Io(format!("{context}: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::InMemoryCredentialVault;
    use crate::storage::{FullTextSearchStore, PaperTermsStore, SqliteStorage};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;
    use tempfile::tempdir;

    #[test]
    fn s3_put_get_roundtrip_and_rolling_restore() {
        let tmp = tempdir().unwrap();
        let db = tmp.path().join("one.db");
        create_db(&db, "first", 1);
        let other = tmp.path().join("two.db");
        create_db(&other, "second", 2);
        let (engine, vault) = engine();
        vault
            .set_secret(CredentialSlot::S3AccessKeyId, "mock-id")
            .unwrap();
        vault
            .set_secret(CredentialSlot::S3SecretAccessKey, "mock-secret")
            .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut cfg = config(CloudSyncMode::S3);
        cfg.s3.endpoint = format!("http://{}", listener.local_addr().unwrap());
        cfg.s3.bucket = "papers".into();
        let server = thread::spawn(move || {
            let mut object = Vec::new();
            for i in 0..4 {
                let (mut socket, _) = listener.accept().unwrap();
                let mut reader = std::io::BufReader::new(&mut socket);
                use std::io::BufRead;
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    assert!(reader.read_line(&mut line).unwrap() > 0);
                    if line == "\r\n" {
                        break;
                    }
                    headers.push_str(&line);
                }
                let method = if i % 2 == 0 { "GET" } else { "PUT" };
                assert!(headers.starts_with(&format!("{method} /papers/refpin.snapshot ")));
                assert!(headers.contains("authorization: AWS4-HMAC-SHA256 Credential=mock-id/"));
                assert!(!headers.contains("mock-secret"));
                if method == "PUT" {
                    assert!(headers.contains(if i == 1 {
                        "if-none-match: *"
                    } else {
                        "if-match: \"v1\""
                    }));
                    let len: usize = headers
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length: "))
                        .unwrap()
                        .parse()
                        .unwrap();
                    object.resize(len, 0);
                    reader.read_exact(&mut object).unwrap();
                }
                let body = if i == 2 { object.as_slice() } else { &[] };
                write!(socket,"HTTP/1.1 {}\r\nContent-Length: {}\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n",if i==0{"404 Not Found"}else{"200 OK"},body.len()).unwrap();
                socket.write_all(body).unwrap();
            }
        });
        engine.sync_now(&db, &cfg).unwrap();
        engine.sync_now(&other, &cfg).unwrap();
        server.join().unwrap();
        let conn = Connection::open(&other).unwrap();
        assert_eq!(
            conn.query_row("SELECT count(*) FROM papers", [], |r| r.get::<_, usize>(0))
                .unwrap(),
            2
        );
        let premerge = snapshots::list(&other).unwrap().remove(0);
        snapshots::restore(&other, &premerge).unwrap();
        assert_eq!(
            conn.query_row("SELECT count(*) FROM papers", [], |r| r.get::<_, usize>(0))
                .unwrap(),
            1
        );
        for _ in 0..4 {
            snapshots::save(&other).unwrap()
        }
        assert_eq!(snapshots::list(&other).unwrap().len(), 3);
        assert!(!snapshots::list(&other).unwrap().contains(&premerge));
        assert!(snapshots::restore(&other, "../other.db").is_err());
    }

    fn read_http_request(stream: &mut std::net::TcpStream) -> String {
        let mut bytes = Vec::new();
        let mut buffer = [0_u8; 4096];
        loop {
            let count = stream.read(&mut buffer).unwrap();
            if count == 0 {
                break;
            }
            bytes.extend_from_slice(&buffer[..count]);
            let Some(header_end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") else {
                continue;
            };
            let headers = String::from_utf8_lossy(&bytes[..header_end + 4]);
            let content_length = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            if bytes.len() >= header_end + 4 + content_length {
                break;
            }
        }
        String::from_utf8_lossy(&bytes).into_owned()
    }

    fn config(mode: CloudSyncMode) -> CloudSyncConfigDto {
        CloudSyncConfigDto {
            mode,
            s3: Default::default(),
            folder_path: String::new(),
            webdav_url: String::new(),
            webdav_username: "user".into(),
            encrypt_e2e: false,
            sync_notes: true,
            sync_translations: true,
            sync_pdf_cache: false,
            last_synced_at: None,
        }
    }

    fn engine() -> (LocalFirstSyncEngine, Arc<InMemoryCredentialVault>) {
        let vault = Arc::new(InMemoryCredentialVault::new());
        let engine = LocalFirstSyncEngine::new(vault.clone()).unwrap();
        (engine, vault)
    }

    fn create_db(path: &Path, paper_hash: &str, opened_at: i64) {
        let storage = SqliteStorage::open(path).unwrap();
        let connection = storage.lock_connection().unwrap();
        connection
            .execute(
                "INSERT INTO papers (paper_hash, file_name, last_opened_at)
                 VALUES (?1, ?2, ?3)",
                params![paper_hash, format!("{paper_hash}.pdf"), opened_at],
            )
            .unwrap();
    }

    #[test]
    fn vacuum_snapshot_is_self_contained_and_strips_plaintext_secrets() {
        let directory = tempdir().unwrap();
        let db = directory.path().join("live.db");
        create_db(&db, "p1", 1);
        let connection = Connection::open(&db).unwrap();
        connection
            .execute(
                "INSERT INTO kv (key, value_json) VALUES ('preferences.v1', ?1)",
                params![r#"{"apiKey":"a","nested":{"externalApiKey":"b","webdavPassword":"c","theme":"dark"}}"#],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO kv (key, value_json) VALUES ('other', ?1)",
                params![r#"{"api_key":"a","external_parser_token":"b","syncE2ePassphrase":"c","keep":true}"#],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO papers (paper_hash, file_name) VALUES ('wal-row', 'wal.pdf')",
                [],
            )
            .unwrap();
        drop(connection);
        let (engine, _) = engine();
        let snapshot = directory.path().join("snapshot.db");
        engine.export_atomic_snapshot(&db, &snapshot).unwrap();
        let snapshot_connection = Connection::open(snapshot).unwrap();
        let count: i64 = snapshot_connection
            .query_row("SELECT COUNT(*) FROM papers", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 2);
        let prefs: String = snapshot_connection
            .query_row(
                "SELECT value_json FROM kv WHERE key = 'preferences.v1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!prefs.contains("apiKey"));
        assert!(!prefs.contains("webdavPassword"));
        assert!(prefs.contains("dark"));
        let other: String = snapshot_connection
            .query_row("SELECT value_json FROM kv WHERE key = 'other'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(!other.contains("api_key"));
        assert!(!other.contains("external_parser_token"));
        assert!(!other.contains("syncE2ePassphrase"));
        assert!(other.contains("keep"));
    }

    #[test]
    fn encrypted_canvas_sync_preserves_concurrent_inserts_and_tombstones() {
        use crate::storage::{CanvasState, FullTextSearchStore, PageInput};
        use serde_json::json;
        let dir = tempdir().unwrap();
        let first = dir.path().join("a.db");
        let second = dir.path().join("b.db");
        for path in [&first, &second] {
            create_db(path, "p", 1);
        }
        let a = SqliteStorage::open(&first).unwrap();
        let b = SqliteStorage::open(&second).unwrap();
        let (engine, vault) = engine();
        let mut cfg = config(CloudSyncMode::Folder);
        cfg.encrypt_e2e = true;
        cfg.folder_path = dir.path().join("remote").to_string_lossy().into_owned();
        vault
            .set_secret(CredentialSlot::SyncE2ePassphrase, "test fixture")
            .unwrap();
        let state = CanvasState {
            edges: vec![json!({"id":"e","fromId":"n","toId":"m","label":"Relation"})],
            groups: vec![json!({"id":"g","title":"Comparisons"})],
            cards: vec![json!({"id":"n","title":"CrossNote","pageNumber":2})],
            viewport: None,
        };
        for scope in ["", "p"] {
            a.save_canvas(scope, &state, None).unwrap();
        }
        let note = vec![(
            "n".into(),
            json!({"id":"n","noteText":"annotation"}).to_string(),
        )];
        a.save_pins("p", &note).unwrap();
        a.save_highlights("p", &note).unwrap();
        a.index_paper_pages(
            "p",
            &[PageInput {
                page_number: 1,
                text: "onlylocalpdftext".into(),
            }],
        )
        .unwrap();
        engine.sync_now(&first, &cfg).unwrap();
        let bytes = std::fs::read(Path::new(&cfg.folder_path).join(SNAPSHOT_FILE_NAME)).unwrap();
        assert!(bytes.starts_with(ENCRYPTION_MAGIC));
        let plain = engine.decrypt_payload(&cfg, &bytes).unwrap();
        let snap = dir.path().join("plain.db");
        std::fs::write(&snap, plain).unwrap();
        let snapshot = Connection::open(snap).unwrap();
        assert_eq!(
            snapshot
                .query_row("SELECT count(*) FROM paper_pages", [], |r| r
                    .get::<_, u32>(0))
                .unwrap(),
            0
        );
        engine.sync_now(&second, &cfg).unwrap();
        for scope in ["", "p"] {
            let restored = b.load_canvas(scope).unwrap();
            assert_eq!(restored.groups, state.groups);
            assert_eq!(restored.edges, state.edges);
            if scope.is_empty() {
                assert_eq!(restored.cards, state.cards);
            }
            a.save_canvas(scope, &CanvasState::default(), None).unwrap();
        }
        a.save_pins("p", &[]).unwrap();
        a.save_highlights("p", &[]).unwrap();
        let mut edited = state.clone();
        edited
            .edges
            .push(json!({"id":"extra","label":"Independent"}));
        b.save_canvas("p", &edited, Some(&state)).unwrap();
        engine.sync_now(&second, &cfg).unwrap();
        engine.sync_now(&first, &cfg).unwrap();
        engine.sync_now(&second, &cfg).unwrap();
        for db in [&a, &b] {
            let p = db.load_canvas("p").unwrap();
            assert_eq!(p.edges, vec![json!({"id":"extra","label":"Independent"})]);
            assert!(p.groups.is_empty());
            let cross = db.load_canvas("").unwrap();
            assert!(cross.edges.is_empty() && cross.cards.is_empty() && cross.groups.is_empty());
            let paper = db.load_paper_state("p").unwrap();
            assert!(paper.pins_json.is_empty() && paper.highlights_json.is_empty());
            assert!(db.search_library("CrossNote", 5).unwrap().is_empty());
            assert_eq!(db.search_library("Independent", 5).unwrap().len(), 1);
        }
    }

    #[test]
    fn encryption_round_trip_and_wrong_passphrase_fail_securely() {
        let (sync_engine, vault) = engine();
        vault
            .set_secret(CredentialSlot::SyncE2ePassphrase, "correct horse")
            .unwrap();
        let mut cfg = config(CloudSyncMode::Folder);
        cfg.encrypt_e2e = true;
        let encrypted = sync_engine
            .encrypt_payload(&cfg, b"snapshot bytes")
            .unwrap();
        assert_ne!(encrypted, b"snapshot bytes");
        assert_eq!(
            sync_engine.decrypt_payload(&cfg, &encrypted).unwrap(),
            b"snapshot bytes"
        );
        let (wrong_engine, wrong_vault) = engine();
        wrong_vault
            .set_secret(CredentialSlot::SyncE2ePassphrase, "wrong passphrase")
            .unwrap();
        assert!(matches!(
            wrong_engine.decrypt_payload(&cfg, &encrypted),
            Err(BackendError::Security(_))
        ));

        let mut tampered = encrypted.clone();
        *tampered.last_mut().unwrap() ^= 1;
        assert!(matches!(
            sync_engine.decrypt_payload(&cfg, &tampered),
            Err(BackendError::Security(_))
        ));
        assert!(matches!(
            sync_engine.decrypt_payload(&cfg, ENCRYPTION_MAGIC),
            Err(BackendError::Security(_))
        ));
        let mut excessive = encrypted.clone();
        excessive[8..12].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(matches!(
            sync_engine.decrypt_payload(&cfg, &excessive),
            Err(BackendError::Security(_))
        ));
        cfg.encrypt_e2e = false;
        assert!(matches!(
            sync_engine.decrypt_payload(&cfg, &encrypted),
            Err(BackendError::Security(_))
        ));
    }

    #[test]
    fn folder_sync_merges_union_locked_terms_and_lww_translations() {
        let directory = tempdir().unwrap();
        let sync_folder = directory.path().join("remote");
        let first = directory.path().join("first.db");
        let second = directory.path().join("second.db");
        create_db(&first, "p1", 1);
        create_db(&second, "p1", 2);
        for (path, id, translation, updated, locked) in [
            (&first, "pin-a", "old", 10_i64, true),
            (&second, "pin-b", "new", 20_i64, false),
        ] {
            let storage = SqliteStorage::open(path).unwrap();
            let connection = storage.lock_connection().unwrap();
            connection
                .execute(
                    "INSERT INTO pins (paper_hash, id, payload_json, sort_order)
                     VALUES ('p1', ?1, ?2, 0)",
                    params![id, format!(r#"{{"id":"{id}"}}"#)],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO translations
                        (paper_hash, block_hash, provider_key, model, target_lang,
                         translated_text, updated_at)
                     VALUES ('p1', 'b1', 'p', 'm', 'zh', ?1, ?2)",
                    params![translation, updated],
                )
                .unwrap();
            drop(connection);
            storage
                .upsert_paper_term(&crate::schema::PaperTermRecordDto {
                    paper_hash: "p1".into(),
                    term: "term".into(),
                    translation: translation.into(),
                    locked,
                    updated_at: updated,
                })
                .unwrap();
        }
        let (engine, _) = engine();
        let mut cfg = config(CloudSyncMode::Folder);
        cfg.folder_path = sync_folder.to_string_lossy().into_owned();
        engine.sync_now(&first, &cfg).unwrap();
        engine.sync_now(&second, &cfg).unwrap();
        engine.sync_now(&first, &cfg).unwrap();

        let connection = Connection::open(&first).unwrap();
        let pins: i64 = connection
            .query_row("SELECT COUNT(*) FROM pins", [], |row| row.get(0))
            .unwrap();
        let translation: String = connection
            .query_row("SELECT translated_text FROM translations", [], |row| {
                row.get(0)
            })
            .unwrap();
        let term: (String, i64) = connection
            .query_row("SELECT translation, locked FROM paper_terms", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(pins, 2);
        assert_eq!(translation, "new");
        assert_eq!(term, ("old".to_string(), 1));
        drop(connection);
        let hits = SqliteStorage::open(&first)
            .unwrap()
            .search_library("new", 10)
            .unwrap();
        assert!(!hits.is_empty());
    }

    #[test]
    fn e2e_folder_sync_leaves_only_encrypted_snapshot_without_wal_leaks() {
        let directory = tempdir().unwrap();
        let sync_folder = directory.path().join("remote");
        let first = directory.path().join("first.db");
        let second = directory.path().join("second.db");
        create_db(&first, "p1", 1);
        create_db(&second, "p2", 2);
        let (engine, vault) = engine();
        vault
            .set_secret(CredentialSlot::SyncE2ePassphrase, "secret passphrase")
            .unwrap();
        let mut cfg = config(CloudSyncMode::Folder);
        cfg.folder_path = sync_folder.to_string_lossy().into_owned();
        cfg.encrypt_e2e = true;
        engine.sync_now(&first, &cfg).unwrap();
        engine.sync_now(&second, &cfg).unwrap();

        let entries = std::fs::read_dir(&sync_folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert_eq!(entries, vec![SNAPSHOT_FILE_NAME.to_string()]);
        let raw = std::fs::read(sync_folder.join(SNAPSHOT_FILE_NAME)).unwrap();
        assert!(raw.starts_with(ENCRYPTION_MAGIC));
    }

    #[test]
    fn webdav_uses_conditional_put_and_maps_412_to_conflict() {
        let directory = tempdir().unwrap();
        let db = directory.path().join("local.db");
        create_db(&db, "p1", 1);
        let (engine, vault) = engine();
        vault
            .set_secret(CredentialSlot::WebdavPassword, "password")
            .unwrap();
        let remote_db = directory.path().join("remote.db");
        engine.export_atomic_snapshot(&db, &remote_db).unwrap();
        let remote_payload = std::fs::read(remote_db).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut get_stream, _) = listener.accept().unwrap();
            let request = read_http_request(&mut get_stream);
            assert!(request.starts_with("GET "));
            write!(
                get_stream,
                "HTTP/1.1 200 OK\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                remote_payload.len()
            )
            .unwrap();
            get_stream.write_all(&remote_payload).unwrap();

            let (mut put_stream, _) = listener.accept().unwrap();
            let request_text = read_http_request(&mut put_stream);
            assert!(request_text.starts_with("PUT "));
            assert!(request_text.contains("if-match: \"v1\""));
            assert!(request_text.contains("authorization: Basic "));
            write!(
                put_stream,
                "HTTP/1.1 412 Precondition Failed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
        });
        let mut cfg = config(CloudSyncMode::Webdav);
        cfg.webdav_url = format!("http://{address}/refpin.snapshot");
        let result = engine.sync_now(&db, &cfg);
        server.join().unwrap();
        assert!(matches!(result, Err(BackendError::Conflict(_))));
    }

    #[test]
    fn webdav_blocks_ssrf_and_redirects() {
        let directory = tempdir().unwrap();
        let db = directory.path().join("local.db");
        create_db(&db, "p1", 1);
        let (engine, vault) = engine();
        vault
            .set_secret(CredentialSlot::WebdavPassword, "password")
            .unwrap();
        let mut blocked = config(CloudSyncMode::Webdav);
        blocked.webdav_url = "http://169.254.169.254/latest/meta-data".into();
        assert!(matches!(
            engine.sync_now(&db, &blocked),
            Err(BackendError::Security(_))
        ));

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = read_http_request(&mut stream);
            write!(
                stream,
                "HTTP/1.1 302 Found\r\nLocation: http://example.com/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
        });
        let mut redirected = config(CloudSyncMode::Webdav);
        redirected.webdav_url = format!("http://{address}/snapshot");
        let result = engine.sync_now(&db, &redirected);
        server.join().unwrap();
        assert!(matches!(result, Err(BackendError::Security(_))));

        let remote_db = directory.path().join("head_remote.db");
        engine.export_atomic_snapshot(&db, &remote_db).unwrap();
        let remote_payload = std::fs::read(remote_db).unwrap();
        let head_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let head_addr = head_listener.local_addr().unwrap();
        let head_server = thread::spawn(move || {
            let (mut get_stream, _) = head_listener.accept().unwrap();
            let _ = read_http_request(&mut get_stream);
            write!(
                get_stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                remote_payload.len()
            )
            .unwrap();
            get_stream.write_all(&remote_payload).unwrap();

            let (mut head_stream, _) = head_listener.accept().unwrap();
            let req = read_http_request(&mut head_stream);
            assert!(req.starts_with("HEAD "));
            write!(
                head_stream,
                "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
        });
        let mut head_cfg = config(CloudSyncMode::Webdav);
        head_cfg.webdav_url = format!("http://{head_addr}/snapshot");
        let head_result = engine.sync_now(&db, &head_cfg);
        head_server.join().unwrap();
        assert!(matches!(head_result, Err(BackendError::Security(_))));
    }

    #[test]
    fn note_merge_uses_timestamp_lww_and_honors_flags() {
        assert!(
            crate::storage::legacy_timestamps(r#"{"updatedAt":"2026-01-02T03:04:05Z"}"#).1
                > crate::storage::legacy_timestamps(r#"{"createdAt":"2026-01-02T03:04:04Z"}"#).1
        );
        let directory = tempdir().unwrap();
        let local = directory.path().join("local.db");
        let remote = directory.path().join("remote.db");
        create_db(&local, "p1", 1);
        create_db(&remote, "p1", 2);
        for (path, updated, text, sort_order) in [
            (&local, 100, "local", 1_i64),
            (&remote, 200, "remote", 9_i64),
        ] {
            let connection = Connection::open(path).unwrap();
            connection
                .execute(
                    "INSERT INTO pins (paper_hash, id, payload_json, sort_order)
                     VALUES ('p1', 'same', ?1, ?2)",
                    params![
                        format!(r#"{{"updatedAt":{updated},"text":"{text}"}}"#),
                        sort_order
                    ],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO translations
                     (paper_hash, block_hash, provider_key, model, target_lang, translated_text, updated_at)
                     VALUES ('p1', 'b', 'p', 'm', 'zh', ?1, ?2)",
                    params![text, updated],
                )
                .unwrap();
        }
        let mut cfg = config(CloudSyncMode::Folder);
        cfg.sync_translations = false;
        let counts = merge_snapshot(&remote, &local, &cfg).unwrap();
        assert!(counts.conflicts >= 1);
        let connection = Connection::open(&local).unwrap();
        let pin: (String, i64) = connection
            .query_row(
                "SELECT payload_json, sort_order FROM pins WHERE paper_hash = 'p1' AND id = 'same'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert!(pin.0.contains("remote"));
        assert_eq!(pin.1, 9);
        let translation: String = connection
            .query_row("SELECT translated_text FROM translations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(translation, "local");

        cfg.sync_notes = false;
        cfg.sync_translations = true;
        connection
            .execute(
                "UPDATE pins SET payload_json = '{\"updatedAt\":50,\"text\":\"reset\"}'",
                [],
            )
            .unwrap();
        drop(connection);
        merge_snapshot(&remote, &local, &cfg).unwrap();
        let connection = Connection::open(&local).unwrap();
        let pin: String = connection
            .query_row("SELECT payload_json FROM pins", [], |row| row.get(0))
            .unwrap();
        let translation: String = connection
            .query_row("SELECT translated_text FROM translations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(pin.contains("reset"));
        assert_eq!(translation, "remote");
    }

    #[test]
    fn paper_merge_preserves_local_file_path() {
        let directory = tempdir().unwrap();
        let local = directory.path().join("local.db");
        let remote = directory.path().join("remote.db");
        create_db(&local, "p1", 1);
        create_db(&remote, "p1", 2);
        Connection::open(&local)
            .unwrap()
            .execute(
                "UPDATE papers SET file_path = 'C:/local/paper.pdf' WHERE paper_hash = 'p1'",
                [],
            )
            .unwrap();
        Connection::open(&remote)
            .unwrap()
            .execute(
                "UPDATE papers SET file_path = '/other/paper.pdf' WHERE paper_hash = 'p1'",
                [],
            )
            .unwrap();
        merge_snapshot(&remote, &local, &config(CloudSyncMode::Folder)).unwrap();
        let path: String = Connection::open(&local)
            .unwrap()
            .query_row(
                "SELECT file_path FROM papers WHERE paper_hash = 'p1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(path, "C:/local/paper.pdf");
    }

    #[test]
    fn folder_sync_bidirectionally_syncs_pdf_cache() {
        let directory = tempdir().unwrap();
        let db = directory.path().join("local.db");
        create_db(&db, "p1", 1);
        let local_cache = directory.path().join("pdf_cache");
        let sync_folder = directory.path().join("remote");
        let remote_cache = sync_folder.join("pdf_cache");
        std::fs::create_dir(&local_cache).unwrap();
        std::fs::create_dir_all(&remote_cache).unwrap();
        std::fs::write(local_cache.join("local.pdf"), b"%PDF-local").unwrap();
        std::fs::write(remote_cache.join("remote.pdf"), b"%PDF-remote").unwrap();
        let (engine, _) = engine();
        let mut cfg = config(CloudSyncMode::Folder);
        cfg.folder_path = sync_folder.to_string_lossy().into_owned();
        cfg.sync_pdf_cache = true;
        engine.sync_now(&db, &cfg).unwrap();
        assert_eq!(
            std::fs::read(local_cache.join("remote.pdf")).unwrap(),
            b"%PDF-remote"
        );
        assert_eq!(
            std::fs::read(remote_cache.join("local.pdf")).unwrap(),
            b"%PDF-local"
        );
    }
}
