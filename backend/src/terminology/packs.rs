use super::{language, validate_domain, validate_text};
use crate::credentials::OsKeyringVault;
use crate::parser::{
    is_blocked_hostname, is_blocked_ip, validate_http_url, validate_response_peer, SsrfPolicy,
};
use crate::proxy::{destination_proxy, Mode, ProxyConfig};
use crate::storage::{now_ms, SqliteStorage};
use crate::{BackendError, BackendResult};
use flate2::read::MultiGzDecoder;
use reqwest::{blocking::Client, header::LOCATION, redirect::Policy};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::{io::Read, time::Duration};
use url::Url;

pub const DEFAULT_MANIFEST: &str =
    "https://github.com/Kaiserunix/refpin-desktop/releases/latest/download/glossary-manifest.json";
const MANIFEST_LIMIT: usize = 128 * 1024;
const DOWNLOAD_LIMIT: usize = 8 * 1024 * 1024;
const EXPANDED_LIMIT: usize = 24 * 1024 * 1024;
const MAX_ENTRIES: usize = 100_000;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PackInfo {
    pub domain: String,
    pub version: String,
    pub sha256: String,
    pub source_url: Option<String>,
    pub term_count: usize,
    pub installed_at: i64,
}

#[derive(Deserialize)]
struct Manifest {
    packs: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    domain: String,
    version: String,
    url: String,
    sha256: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PackTerm {
    #[serde(alias = "src_lang")]
    pub src_lang: String,
    #[serde(alias = "dst_lang")]
    pub dst_lang: String,
    pub term: String,
    pub translation: String,
}

fn invalid(message: &str) -> BackendError {
    BackendError::InvalidInput(message.into())
}

fn bounded_read(reader: impl Read, limit: usize) -> BackendResult<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| BackendError::Io("cannot read glossary payload".into()))?;
    if bytes.len() > limit {
        return Err(invalid("glossary payload exceeds size limit"));
    }
    Ok(bytes)
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PackSyncStatus {
    Updated,
    UpToDate,
    SourceUnavailable,
    Offline,
    InvalidSource,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackSyncReport {
    pub status: PackSyncStatus,
    pub updated_domains: Vec<String>,
    pub total_terms: usize,
    pub checked_at: i64,
    pub packs: Vec<PackInfo>,
    pub detail: Option<String>,
}

pub(crate) struct PendingPack {
    pub info: PackInfo,
    pub entries: Vec<PackTerm>,
    pub previous: PackInfo,
}

#[derive(Debug)]
enum SourceError {
    Missing,
    Offline,
    Invalid(&'static str),
}

impl SourceError {
    fn detail(&self) -> &'static str {
        match self {
            Self::Missing => "Glossary manifest unavailable",
            Self::Offline => "Glossary server unreachable",
            Self::Invalid(reason) => reason,
        }
    }
}

type FetchResult = Result<Vec<u8>, SourceError>;

fn check_url(url: &Url) -> Result<(), SourceError> {
    let valid_host = match url.host() {
        Some(url::Host::Domain(host)) => !is_blocked_hostname(host),
        Some(url::Host::Ipv4(ip)) => !is_blocked_ip(ip.into(), false),
        Some(url::Host::Ipv6(ip)) => !is_blocked_ip(ip.into(), false),
        None => false,
    };
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || !valid_host
    {
        return Err(SourceError::Invalid(
            "Expected an external HTTPS glossary URL",
        ));
    }
    Ok(())
}

fn downloader(db: &SqliteStorage) -> BackendResult<impl Fn(&Url, usize) -> FetchResult> {
    let config: ProxyConfig = db
        .get_kv("network.proxy")
        .map_err(|_| BackendError::Io("Read proxy settings".into()))?
        .map(|s| serde_json::from_str(&s))
        .transpose()
        .map_err(|_| invalid("Invalid proxy settings"))?
        .unwrap_or_default();
    let manual = config.manual(&OsKeyringVault::new())?;
    Ok(move |url: &Url, limit: usize| download(url, limit, &config.mode, manual.as_ref()))
}

fn download(url: &Url, limit: usize, mode: &Mode, manual: Option<&reqwest::Proxy>) -> FetchResult {
    let mut url = url.clone();
    let policy = SsrfPolicy::StrictExternal {
        allow_direct_loopback: false,
    };
    for _ in 0..6 {
        check_url(&url)?;
        let target = validate_http_url(url.as_str(), policy).map_err(|err| match err {
            BackendError::Network(_) => SourceError::Offline,
            _ => SourceError::Invalid("Blocked glossary destination"),
        })?;
        let proxy = destination_proxy(mode, manual, &url).map_err(|_| SourceError::Offline)?;
        let direct = proxy.is_none();
        let mut builder = Client::builder().no_proxy();
        if let Some(proxy) = proxy {
            builder = builder.proxy(proxy);
        }
        let client = builder
            .redirect(Policy::none())
            .resolve_to_addrs(&target.host, &target.addrs)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|_| SourceError::Offline)?;
        let response = client
            .get(target.url.clone())
            .send()
            .map_err(|_| SourceError::Offline)?;
        if direct {
            validate_response_peer(&target, response.remote_addr(), policy)
                .map_err(|_| SourceError::Invalid("Unexpected glossary server address"))?;
        }
        if response.status().is_redirection() {
            url = response
                .headers()
                .get(LOCATION)
                .and_then(|h| h.to_str().ok())
                .and_then(|s| target.url.join(s).ok())
                .ok_or(SourceError::Invalid("Invalid glossary redirect"))?;
            continue;
        }
        match response.status().as_u16() {
            404 | 410 => return Err(SourceError::Missing),
            407 | 408 | 502..=504 => return Err(SourceError::Offline),
            200..=299 => (),
            _ => return Err(SourceError::Invalid("Glossary request rejected")),
        }
        if response.content_length().is_some_and(|s| s > limit as u64) {
            return Err(SourceError::Invalid("Glossary payload exceeds size limit"));
        }
        return bounded_read(response, limit).map_err(|e| match e {
            BackendError::Io(_) => SourceError::Offline,
            _ => SourceError::Invalid("Glossary payload exceeds size limit"),
        });
    }
    Err(SourceError::Invalid("Too many glossary redirects"))
}

fn decode(bytes: &[u8], compressed: bool) -> BackendResult<Vec<PackTerm>> {
    let decompressed;
    let data = if compressed {
        decompressed = bounded_read(MultiGzDecoder::new(bytes), EXPANDED_LIMIT)?;
        decompressed.as_slice()
    } else {
        bytes
    };
    let text = std::str::from_utf8(data).map_err(|_| invalid("glossary must be UTF-8 JSONL"))?;
    let mut rows = Vec::new();
    let mut keys = HashSet::new();
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        if rows.len() >= MAX_ENTRIES {
            return Err(invalid("too many glossary entries"));
        }
        let mut row: PackTerm =
            serde_json::from_str(line).map_err(|_| invalid("invalid glossary JSONL entry"))?;
        validate_text(&row.term, 256)?;
        validate_text(&row.translation, 1024)?;
        row.term = row.term.trim().into();
        row.translation = row.translation.trim().into();
        row.src_lang = language(&row.src_lang)?;
        row.dst_lang = language(&row.dst_lang)?;
        if !keys.insert((
            row.src_lang.clone(),
            row.dst_lang.clone(),
            super::normalize(&row.term),
        )) {
            return Err(invalid("Duplicate glossary entry"));
        }
        rows.push(row);
    }
    if rows.is_empty() {
        return Err(invalid("empty glossary pack"));
    }
    Ok(rows)
}

fn prepare_updates(
    installed: &[PackInfo],
    domain: Option<&str>,
    mirror_url: Option<&str>,
    fetch: impl Fn(&Url, usize) -> FetchResult,
) -> Result<Vec<PendingPack>, SourceError> {
    let invalid_manifest = || SourceError::Invalid("Invalid glossary manifest");
    let manifest_url = Url::parse(
        mirror_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_MANIFEST),
    )
    .map_err(|_| SourceError::Invalid("Invalid glossary manifest URL"))?;
    check_url(&manifest_url)?;
    let manifest: Manifest = serde_json::from_slice(&fetch(&manifest_url, MANIFEST_LIMIT)?)
        .map_err(|_| invalid_manifest())?;
    let mut seen = HashSet::new();
    let mut updates = Vec::new();
    for asset in manifest.packs {
        let previous = installed
            .iter()
            .find(|p| p.domain == asset.domain)
            .ok_or_else(invalid_manifest)?;
        if !seen.insert(asset.domain.clone()) {
            return Err(invalid_manifest());
        }
        validate_text(&asset.version, 64).map_err(|_| invalid_manifest())?;
        let url = manifest_url
            .join(&asset.url)
            .map_err(|_| invalid_manifest())?;
        check_url(&url)?;
        let compressed = url.path().ends_with(".jsonl.gz");
        if (!compressed && !url.path().ends_with(".jsonl"))
            || asset.sha256.len() != 64
            || !asset.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(invalid_manifest());
        }
        if domain.is_some_and(|d| d != asset.domain)
            || (previous.sha256.eq_ignore_ascii_case(&asset.sha256)
                && previous.version == asset.version)
        {
            continue;
        }
        let bytes = fetch(&url, DOWNLOAD_LIMIT).map_err(|e| match e {
            SourceError::Missing => SourceError::Invalid("Glossary pack missing from source"),
            e => e,
        })?;
        let digest = format!("{:x}", Sha256::digest(&bytes));
        if !asset.sha256.eq_ignore_ascii_case(&digest) {
            return Err(SourceError::Invalid("Glossary checksum mismatch"));
        }
        let rows = decode(&bytes, compressed)
            .map_err(|_| SourceError::Invalid("Invalid glossary entries"))?;
        let mut source_url = url;
        source_url.set_query(None);
        source_url.set_fragment(None);
        let info = PackInfo {
            domain: asset.domain,
            version: asset.version,
            sha256: digest,
            source_url: Some(source_url.to_string()),
            term_count: rows.len(),
            installed_at: now_ms(),
        };
        updates.push(PendingPack {
            info,
            entries: rows,
            previous: previous.clone(),
        });
    }
    if seen.is_empty() || domain.is_some_and(|d| !seen.contains(d)) {
        return Err(invalid_manifest());
    }
    Ok(updates)
}

pub fn install_pack(
    db: &SqliteStorage,
    domain: &str,
    mirror_url: Option<&str>,
) -> BackendResult<PackInfo> {
    install_with(db, domain, mirror_url, downloader(db)?)
}

fn install_with(
    db: &SqliteStorage,
    domain: &str,
    mirror_url: Option<&str>,
    fetch: impl Fn(&Url, usize) -> FetchResult,
) -> BackendResult<PackInfo> {
    validate_domain(domain)?;
    match prepare_updates(&db.list_packs()?, Some(domain), mirror_url, fetch) {
        Ok(updates) => {
            db.replace_packs(&updates)?;
        }
        Err(SourceError::Offline) => (),
        Err(e) => return Err(invalid(e.detail())),
    }
    db.list_packs()?
        .into_iter()
        .find(|p| p.domain == domain)
        .ok_or_else(|| invalid("Missing installed glossary"))
}

pub fn sync_all_packs(
    db: &SqliteStorage,
    mirror_url: Option<&str>,
) -> BackendResult<PackSyncReport> {
    sync_with(db, mirror_url, downloader(db)?)
}

fn sync_with(
    db: &SqliteStorage,
    mirror_url: Option<&str>,
    fetch: impl Fn(&Url, usize) -> FetchResult,
) -> BackendResult<PackSyncReport> {
    let prepared = prepare_updates(&db.list_packs()?, None, mirror_url, fetch);
    let (status, updated_domains, detail) = match prepared {
        Ok(updates) => {
            let changed = db.replace_packs(&updates)?;
            let status = if changed.is_empty() {
                PackSyncStatus::UpToDate
            } else {
                PackSyncStatus::Updated
            };
            (status, changed, None)
        }
        Err(e) => {
            let status = match e {
                SourceError::Missing => PackSyncStatus::SourceUnavailable,
                SourceError::Offline => PackSyncStatus::Offline,
                SourceError::Invalid(_) => PackSyncStatus::InvalidSource,
            };
            (status, Vec::new(), Some(e.detail().to_owned()))
        }
    };
    let packs = db.list_packs()?;
    Ok(PackSyncReport {
        status,
        updated_domains,
        total_terms: packs.iter().map(|p| p.term_count).sum(),
        checked_at: now_ms(),
        packs,
        detail,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    fn install(
        db: &SqliteStorage,
        body: &[u8],
        expected: &str,
        ext: &str,
    ) -> BackendResult<PackInfo> {
        let manifest = serde_json::json!({"packs":[{"domain":"ee_power","version":"1.2.0","url":format!("packs/ee_power-1.2.0.{ext}"),"sha256":expected}]}).to_string();
        install_with(
            db,
            "ee_power",
            Some("https://mirror.example/glossary-manifest.json"),
            |url, limit| {
                if url.path().ends_with("manifest.json") {
                    Ok(bounded_read(manifest.as_bytes(), limit).unwrap())
                } else {
                    assert_eq!(url.host_str(), Some("mirror.example"));
                    Ok(bounded_read(body, limit).unwrap())
                }
            },
        )
    }

    #[test]
    fn checksum_atomic_swap_isolation_idempotence_and_offline_fallback() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("glossary.db");
        let db = SqliteStorage::open(&path).unwrap();
        let original = db.list_packs().unwrap();
        let offline =
            || install_with(&db, "ee_power", None, |_, _| Err(SourceError::Offline)).unwrap();
        assert_eq!(
            offline().version,
            crate::storage::terminology::BUILTIN_VERSION
        );
        db.upsert_domain_term("ee_power", "en", "zh", "Bus", "用户母线", true)
            .unwrap();
        let body = r#"{"srcLang":"en","dstLang":"zh-CN","term":"bus","translation":"母线"}"#;
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(body.as_bytes()).unwrap();
        let gzip = encoder.finish().unwrap();
        assert!(install(&db, &gzip, &"0".repeat(64), "jsonl.gz").is_err());
        assert_eq!(db.list_packs().unwrap(), original);
        let duplicate = format!("{body}\n{body}");
        assert!(install(
            &db,
            duplicate.as_bytes(),
            &format!("{:x}", Sha256::digest(&duplicate)),
            "jsonl"
        )
        .is_err());
        assert_eq!(db.list_packs().unwrap(), original);
        let info = install(
            &db,
            &gzip,
            &format!("{:x}", Sha256::digest(&gzip)),
            "jsonl.gz",
        )
        .unwrap();
        assert_eq!(info.term_count, 1);
        assert_eq!(offline(), info);
        let reopened = SqliteStorage::open(&path).unwrap();
        let rows = reopened
            .list_domain_terms("ee_power", "en", "zh-CN")
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows
            .iter()
            .any(|r| r.layer == "user" && r.translation == "用户母线" && r.locked));
        assert!(
            reopened
                .list_domain_terms("nlp", "en", "zh-CN")
                .unwrap()
                .len()
                > 1
        );
    }

    #[test]
    fn rejects_private_urls_local_schemes_bad_encoding_and_excess_bytes() {
        for url in [
            "https://127.0.0.1/a.jsonl",
            "https://169.254.169.254/a.jsonl",
            "file:///a.jsonl",
        ] {
            assert!(download(&Url::parse(url).unwrap(), 100, &Mode::None, None).is_err());
        }
        assert!(decode(b"not gzip", true).is_err());
        assert!(decode(b"{}", false).is_err());
        assert!(bounded_read(&b"abc"[..], 2).is_err());
    }

    #[test]
    fn sync_report_covers_manifest_failures_and_atomic_multi_domain_updates() {
        let db = SqliteStorage::open_in_memory().unwrap();
        let before = db.list_packs().unwrap();
        for (failure, status) in [
            (SourceError::Offline, PackSyncStatus::Offline),
            (SourceError::Missing, PackSyncStatus::SourceUnavailable),
        ] {
            let report = sync_with(&db, None, |_, _| {
                if matches!(failure, SourceError::Offline) {
                    Err(SourceError::Offline)
                } else {
                    Err(SourceError::Missing)
                }
            })
            .unwrap();
            assert_eq!(report.status, status);
            assert_eq!(report.packs, before);
        }
        let body = br#"{"srcLang":"en","dstLang":"zh","term":"sample","translation":"example"}"#;
        let digest = format!("{:x}", Sha256::digest(body));
        let manifest = serde_json::json!({"packs":(["nlp","math"].map(|domain| serde_json::json!({
            "domain":domain,"version":"1","url":format!("{domain}.jsonl?token=secret"),"sha256":digest
        })))}).to_string();
        let run = |corrupt: bool, current: bool| {
            sync_with(&db, None, |url, _| {
                if url.path().ends_with(".json") {
                    return Ok(manifest.as_bytes().to_vec());
                }
                assert!(
                    !current,
                    "already-installed packs must skip asset downloads"
                );
                Ok(if corrupt && url.path().ends_with("math.jsonl") {
                    vec![]
                } else {
                    body.to_vec()
                })
            })
            .unwrap()
        };
        let bad = run(true, false);
        assert_eq!(bad.status, PackSyncStatus::InvalidSource);
        assert!(bad.updated_domains.is_empty());
        assert_eq!(bad.packs, before);
        let ok = run(false, false);
        assert_eq!(ok.status, PackSyncStatus::Updated);
        assert_eq!(ok.updated_domains, ["nlp", "math"]);
        assert!(!serde_json::to_string(&ok).unwrap().contains("secret"));
        let current = run(false, true);
        assert_eq!(current.status, PackSyncStatus::UpToDate);
        assert_eq!(current.packs, ok.packs);
    }

    #[test]
    fn manual_proxy_authenticates_the_tunnel_and_reports_unreachable_without_secrets() {
        use crate::credentials::{CredentialSlot, CredentialVault, InMemoryCredentialVault};
        use std::io::{BufRead, BufReader};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let config = ProxyConfig {
            mode: Mode::Manual,
            url: format!("http://{}", listener.local_addr().unwrap()),
        };
        let vault = InMemoryCredentialVault::default();
        vault
            .set_secret(CredentialSlot::ProxyUsername, "test")
            .unwrap();
        vault
            .set_secret(CredentialSlot::ProxyPassword, "pass")
            .unwrap();
        let proxy = config.manual(&vault).unwrap();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let headers: Vec<_> = BufReader::new(&socket)
                .lines()
                .map_while(Result::ok)
                .take_while(|line| !line.is_empty())
                .collect();
            assert_eq!(headers[0], "CONNECT 8.8.8.8:443 HTTP/1.1");
            assert!(headers
                .iter()
                .any(|line| line.eq_ignore_ascii_case("proxy-authorization: Basic dGVzdDpwYXNz")));
            assert!(!headers
                .iter()
                .any(|line| line.to_lowercase().starts_with("authorization:")));
            socket
                .write_all(
                    b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n",
                )
                .unwrap();
        });
        let db = SqliteStorage::open_in_memory().unwrap();
        let report = sync_with(
            &db,
            Some("https://8.8.8.8/manifest.json?key=private"),
            |url, limit| download(url, limit, &config.mode, proxy.as_ref()),
        )
        .unwrap();
        server.join().unwrap();
        assert_eq!(report.status, PackSyncStatus::Offline);
        assert_eq!(
            report.detail.as_deref(),
            Some("Glossary server unreachable")
        );
    }
}
