use super::{language, validate_domain, validate_text};
use crate::parser::{validate_http_url, validate_response_peer, SsrfPolicy};
use crate::storage::{now_ms, SqliteStorage};
use crate::{BackendError, BackendResult};
use flate2::read::MultiGzDecoder;
use reqwest::{blocking::Client, header::LOCATION, redirect::Policy};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Read, time::Duration};
use url::Url;

pub const DEFAULT_MANIFEST: &str =
    "https://github.com/xxxpixel-x/RefPin/releases/latest/download/glossary-manifest.json";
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

fn download(url: &Url, limit: usize) -> BackendResult<Vec<u8>> {
    let mut url = url.clone();
    let policy = SsrfPolicy::StrictExternal {
        allow_direct_loopback: false,
    };
    for _ in 0..6 {
        if url.scheme() != "https" {
            return Err(BackendError::Security(
                "glossary downloads require HTTPS".into(),
            ));
        }
        let target = validate_http_url(url.as_str(), policy)?;
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .resolve_to_addrs(&target.host, &target.addrs)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|_| BackendError::Io("initialize glossary download".into()))?;
        let response = client.get(target.url.clone()).send().map_err(|e| {
            if e.is_connect() || e.is_timeout() {
                BackendError::Network("glossary server unavailable".into())
            } else {
                invalid("glossary request failed")
            }
        })?;
        validate_response_peer(&target, response.remote_addr(), policy)?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|s| s.to_str().ok())
                .ok_or_else(|| invalid("invalid glossary redirect"))?;
            url = target
                .url
                .join(location)
                .map_err(|_| invalid("invalid redirect URL"))?;
            continue;
        }
        if !response.status().is_success() {
            return Err(invalid(&format!(
                "glossary server returned {}",
                response.status().as_u16()
            )));
        }
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            return Err(invalid("glossary download exceeds size limit"));
        }
        return bounded_read(response, limit);
    }
    Err(invalid("too many glossary redirects"))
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
        rows.push(row);
    }
    if rows.is_empty() {
        return Err(invalid("empty glossary pack"));
    }
    Ok(rows)
}

// This function performs blocking I/O. The desktop IPC calls it on the blocking pool.
pub fn install_pack(
    db: &SqliteStorage,
    domain: &str,
    mirror_url: Option<&str>,
) -> BackendResult<PackInfo> {
    install_with(db, domain, mirror_url, download)
}

fn install_with(
    db: &SqliteStorage,
    domain: &str,
    mirror_url: Option<&str>,
    fetch: impl Fn(&Url, usize) -> BackendResult<Vec<u8>>,
) -> BackendResult<PackInfo> {
    validate_domain(domain)?;
    let installed = || {
        db.list_packs()?
            .into_iter()
            .find(|p| p.domain == domain)
            .ok_or_else(|| invalid("domain has no installed seed"))
    };
    let previous = installed()?;
    let manifest_url = Url::parse(
        mirror_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_MANIFEST),
    )
    .map_err(|_| invalid("invalid glossary manifest URL"))?;
    let manifest = match fetch(&manifest_url, MANIFEST_LIMIT) {
        Err(BackendError::Network(_)) => return installed(),
        result => result?,
    };
    let manifest: Manifest =
        serde_json::from_slice(&manifest).map_err(|_| invalid("invalid glossary manifest"))?;
    let mut assets = manifest.packs.into_iter().filter(|p| p.domain == domain);
    let pack = assets
        .next()
        .ok_or_else(|| invalid("domain missing from glossary manifest"))?;
    if assets.next().is_some() {
        return Err(invalid("duplicate domain in glossary manifest"));
    }
    validate_text(&pack.version, 64)?;
    if pack.sha256.len() != 64 || !pack.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid("invalid glossary SHA-256"));
    }
    let url = manifest_url
        .join(&pack.url)
        .map_err(|_| invalid("invalid glossary pack URL"))?;
    let compressed = url.path().ends_with(".jsonl.gz");
    if !compressed && !url.path().ends_with(".jsonl") {
        return Err(invalid("glossary pack must be JSONL or JSONL.GZ"));
    }
    let bytes = match fetch(&url, DOWNLOAD_LIMIT) {
        Err(BackendError::Network(_)) => return installed(),
        result => result?,
    };
    let digest = format!("{:x}", Sha256::digest(&bytes));
    if !pack.sha256.eq_ignore_ascii_case(&digest) {
        return Err(BackendError::Security("glossary SHA-256 mismatch".into()));
    }
    let rows = decode(&bytes, compressed)?;
    let mut source_url = url;
    source_url.set_query(None);
    source_url.set_fragment(None);
    let info = PackInfo {
        domain: domain.into(),
        version: pack.version,
        sha256: digest,
        source_url: Some(source_url.to_string()),
        term_count: rows.len(),
        installed_at: now_ms(),
    };
    db.replace_pack(&info, &rows, &previous)?;
    installed()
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
                    bounded_read(manifest.as_bytes(), limit)
                } else {
                    assert_eq!(url.host_str(), Some("mirror.example"));
                    bounded_read(body, limit)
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
        let offline = || {
            install_with(&db, "ee_power", None, |_, _| {
                Err(BackendError::Network("offline".into()))
            })
            .unwrap()
        };
        assert_eq!(offline().version, "builtin-0.2.1");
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
            assert!(download(&Url::parse(url).unwrap(), 100).is_err());
        }
        assert!(decode(b"not gzip", true).is_err());
        assert!(decode(b"{}", false).is_err());
        assert!(bounded_read(&b"abc"[..], 2).is_err());
    }
}
