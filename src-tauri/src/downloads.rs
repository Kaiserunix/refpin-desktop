use crate::{
    commands::{pack_cached_pdf_frame, sha256_hex, write_file_atomic},
    http::{self, HttpClient, RequestRegistry, MAX_REMOTE_PDF_BYTES},
    library::{config, worker},
    AppPaths,
};
use refpin_backend::{
    cache::{DiskPdfCacheManager, PdfCacheManager, DEFAULT_MAX_PDF_CACHE_BYTES},
    credentials::CredentialVault,
    proxy::ProxyConfig,
    scholar::{
        ranker::{normalize_arxiv_id, normalize_doi},
        ScholarEngine,
    },
    storage::SqliteStorage,
};
use serde::Serialize;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{ipc::Response, Emitter, State};
use url::Url;
#[cfg(test)]
#[path = "download_tests.rs"]
mod tests;

#[tauri::command]
pub fn http_get_proxy(db: State<'_, Arc<SqliteStorage>>) -> Result<ProxyConfig, String> {
    config(&db, "network.proxy")
}
#[tauri::command]
pub async fn http_set_proxy(
    config: ProxyConfig,
    db: State<'_, Arc<SqliteStorage>>,
    scholar: State<'_, Arc<ScholarEngine>>,
    http: State<'_, HttpClient>,
    vault: State<'_, Arc<dyn CredentialVault>>,
) -> Result<(), String> {
    let db = Arc::clone(&db);
    let scholar = Arc::clone(&scholar);
    let http = http.inner().clone();
    let vault = Arc::clone(&vault);
    worker(move || {
        config.validate().map_err(|e| e.to_string())?;
        db.set_kv(
            "network.proxy",
            &serde_json::to_string(&config).map_err(|e| e.to_string())?,
        )?;
        http.configure(http::PdfRoute::configured(&config, vault.as_ref())?)?;
        scholar.configure_proxy(&config).map_err(|e| e.to_string())
    })
    .await
}
async fn client(
    cfg: ProxyConfig,
    vault: Arc<dyn CredentialVault>,
) -> Result<reqwest::Client, String> {
    worker(move || {
        http::PdfRoute::configured(&cfg, vault.as_ref())?
            .builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Invalid proxy configuration".to_owned())
    })
    .await
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    reachable: bool,
    latency_ms: u64,
    error: Option<String>,
}
#[tauri::command]
pub async fn http_test_proxy(
    db: State<'_, Arc<SqliteStorage>>,
    config: ProxyConfig,
    vault: State<'_, Arc<dyn CredentialVault>>,
) -> Result<Probe, String> {
    let saved: ProxyConfig = crate::library::config(&db, "network.proxy")?;
    if config.mode == refpin_backend::proxy::Mode::Manual
        && (saved.mode != config.mode || saved.url != config.url)
    {
        return Err("Save the proxy destination before testing credentials".into());
    }
    let client = client(config, Arc::clone(&vault)).await?;
    let start = Instant::now();
    let reachable = client
        .head("https://api.openalex.org/")
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .is_ok_and(|r| r.status().as_u16() != 407 && !r.status().is_server_error());
    Ok(Probe {
        reachable,
        latency_ms: start.elapsed().as_millis() as u64,
        error: (!reachable).then(|| "Connection failed".into()),
    })
}
#[tauri::command]
pub fn http_cancel_download(request_id: String, registry: State<'_, RequestRegistry>) -> bool {
    registry.cancel(&request_id)
}
#[tauri::command]
pub async fn http_fetch_binary(
    url: String,
    http: State<'_, HttpClient>,
) -> Result<Response, String> {
    Ok(Response::new(
        http::fetch_remote_pdf_bytes(&http, &url).await?,
    ))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    request_id: &'a str,
    url: String,
    downloaded_bytes: usize,
    total_bytes: Option<u64>,
    phase: &'a str,
    source_label: &'a str,
}
fn public_url(raw: &str) -> String {
    let Ok(mut url) = Url::parse(raw) else {
        return String::new();
    };
    url.set_query(None);
    url.set_fragment(None);
    let _ = url.set_password(None);
    let _ = url.set_username("");
    url.to_string()
}
fn mirrors(primary: &str, arxiv: Option<&str>, doi: Option<&str>) -> Vec<(String, &'static str)> {
    let mut urls = vec![(primary.to_owned(), "PDF")];
    if let Some(id) = arxiv
        .and_then(normalize_arxiv_id)
        .or_else(|| normalize_arxiv_id(primary))
        .or_else(|| doi.and_then(normalize_arxiv_id))
    {
        for host in ["arxiv.org", "export.arxiv.org"] {
            let url = format!("https://{host}/pdf/{id}.pdf");
            if url != primary {
                urls.push((url, "arXiv"))
            }
        }
    }
    urls
}
async fn europe_pmc(client: &reqwest::Client, endpoint: &str, doi: &str) -> Option<String> {
    let doi = normalize_doi(doi)?;
    let query = format!("DOI:\"{doi}\" AND OPEN_ACCESS:Y");
    let response = client
        .get(endpoint)
        .query(&[
            ("query", query.as_str()),
            ("format", "json"),
            ("pageSize", "1"),
        ])
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let json: serde_json::Value =
        serde_json::from_str(&http::read_bounded_text(response, 256 * 1024).await.ok()?).ok()?;
    let id = json.pointer("/resultList/result/0/pmcid")?.as_str()?;
    id.strip_prefix("PMC")
        .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))?;
    Some(format!(
        "https://europepmc.org/backend/ptpmcrender.fcgi?accid={id}&blobtype=pdf"
    ))
}
async fn download_candidates(
    route: &http::PdfRoute,
    candidates: Vec<(String, &'static str)>,
    lookup: impl std::future::Future<Output = Option<String>>,
    emit: impl Fn(&str, &str, &str, usize, Option<u64>),
) -> Result<(Vec<u8>, String, &'static str), String> {
    let mut attempts = candidates.into_iter();
    let mut lookup = Some(lookup);
    let mut error = "PDF unavailable".to_owned();
    let mut first = true;
    loop {
        let (candidate, label) = if let Some(next) = attempts.next() {
            next
        } else if let Some(query) = lookup.take() {
            let Some(url) = query.await else { break };
            (url, "Europe PMC")
        } else {
            break;
        };
        emit(
            &candidate,
            label,
            if first { "downloading" } else { "fallback" },
            0,
            None,
        );
        first = false;
        let mut reported = 0;
        match http::stream_pdf(route, &candidate, |done, total| {
            if reported == 0 || done - reported >= 64 * 1024 || Some(done as u64) == total {
                emit(&candidate, label, "downloading", done, total);
                reported = done;
            }
        })
        .await
        {
            Ok(bytes) => return Ok((bytes, candidate, label)),
            Err(e) => error = e,
        }
    }
    Err(error)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn http_download_pdf_stream(
    request_id: String,
    url: String,
    arxiv_id: Option<String>,
    doi: Option<String>,
    app: tauri::AppHandle,
    registry: State<'_, RequestRegistry>,
    http: State<'_, HttpClient>,
    paths: State<'_, AppPaths>,
    cache: State<'_, Arc<DiskPdfCacheManager>>,
) -> Result<Response, String> {
    let (_guard, cancel) = registry.register(request_id.clone());
    let emit = |url: &str, label: &str, phase: &str, downloaded_bytes, total_bytes| {
        let _ = app.emit(
            "remote-pdf-download-progress",
            Progress {
                request_id: &request_id,
                url: public_url(url),
                source_label: label,
                phase,
                downloaded_bytes,
                total_bytes,
            },
        );
    };
    let work = async {
        let route = http.route();
        let client = route
            .builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Could not build mirror client")?;
        let path = paths
            .pdf_cache_dir
            .join(format!("{}.pdf", sha256_hex(url.as_bytes())));
        if path
            .metadata()
            .is_ok_and(|m| m.len() <= MAX_REMOTE_PDF_BYTES as u64)
            && http::validate_remote_pdf_url(&url).await.is_ok()
        {
            if let Ok(bytes) = std::fs::read(&path) {
                if http::is_valid_pdf_bytes(&bytes) {
                    return Ok((path, bytes, url.clone(), "PDF"));
                }
            }
        }
        let doi = doi.as_deref().and_then(normalize_doi).or_else(|| {
            let parsed = Url::parse(&url).ok()?;
            normalize_doi(parsed.path())
        });
        let hints = mirrors(&url, arxiv_id.as_deref(), doi.as_deref());
        let lookup = async {
            match doi.as_deref() {
                Some(id) => {
                    europe_pmc(
                        &client,
                        "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
                        id,
                    )
                    .await
                }
                None => None,
            }
        };
        let (bytes, candidate, label) = download_candidates(&route, hints, lookup, &emit).await?;
        write_file_atomic(&path, &bytes)?;
        Ok((path, bytes, candidate, label))
    };
    let result = tokio::select! {biased; _=cancel=>{emit(&url,"PDF","cancelled",0,None);return Err("Download cancelled".into())},res=work=>res};
    match result {
        Ok((path, bytes, source, label)) => {
            let data = pack_cached_pdf_frame(&path.to_string_lossy(), &bytes)?;
            emit(
                &source,
                label,
                "completed",
                bytes.len(),
                Some(bytes.len() as u64),
            );
            let mgr = Arc::clone(&cache);
            let dir = paths.pdf_cache_dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                mgr.enforce_lru_limit(&dir, DEFAULT_MAX_PDF_CACHE_BYTES)
            });
            Ok(Response::new(data))
        }
        Err(e) => {
            emit(&url, "PDF", "error", 0, None);
            Err(e)
        }
    }
}
