use futures_util::StreamExt;
use refpin_backend::credentials::{CredentialSlot, CredentialVault};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::oneshot;
use url::{Host, Url};

pub const SSE_CHUNK_EVENT: &str = "refpin://sse-chunk";
pub const MAX_REMOTE_PDF_BYTES: usize = 80 * 1024 * 1024;
const MAX_JSON_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const MAX_REDIRECT_HOPS: usize = 10;
const USER_AGENT: &str = "RefPin-Desktop/0.1";

#[derive(Clone)]
pub enum PdfRoute {
    System,
    Direct,
    Manual(Arc<reqwest::Proxy>),
}
impl PdfRoute {
    pub fn configured(
        config: &refpin_backend::proxy::ProxyConfig,
        vault: &dyn CredentialVault,
    ) -> Result<Self, String> {
        Ok(match config.manual(vault).map_err(|e| e.to_string())? {
            Some(proxy) => Self::Manual(Arc::new(proxy)),
            None if config.mode == refpin_backend::proxy::Mode::None => Self::Direct,
            None => Self::System,
        })
    }
    pub fn builder(&self) -> reqwest::ClientBuilder {
        let builder = reqwest::Client::builder().user_agent(USER_AGENT);
        match self {
            Self::Direct => builder.no_proxy(),
            Self::Manual(proxy) => builder.proxy(proxy.as_ref().clone()),
            Self::System => builder,
        }
    }
    fn proxied(&self, url: &Url) -> bool {
        match self {
            Self::Manual(_) => true,
            Self::Direct => false,
            Self::System => url
                .as_str()
                .parse()
                .ok()
                .and_then(|uri| {
                    hyper_util::client::proxy::matcher::Matcher::from_system().intercept(&uri)
                })
                .is_some(),
        }
    }
}
#[derive(Clone)]
pub struct HttpClient {
    clients: Arc<std::sync::RwLock<(reqwest::Client, reqwest::Client, PdfRoute)>>,
}
impl HttpClient {
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            clients: Arc::new(std::sync::RwLock::new(Self::build(PdfRoute::System)?)),
        })
    }
    fn build(route: PdfRoute) -> Result<(reqwest::Client, reqwest::Client, PdfRoute), String> {
        let client = route
            .builder()
            .build()
            .map_err(|_| "Could not build HTTP client")?;
        let strict = route
            .builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Could not build HTTP client")?;
        Ok((client, strict, route))
    }
    pub fn configure(&self, route: PdfRoute) -> Result<(), String> {
        *self
            .clients
            .write()
            .map_err(|_| "HTTP client lock failed")? = Self::build(route)?;
        Ok(())
    }
    fn client(&self, strict: bool) -> reqwest::Client {
        let clients = self.clients.read().unwrap_or_else(|e| e.into_inner());
        if strict {
            clients.1.clone()
        } else {
            clients.0.clone()
        }
    }
    pub(crate) fn route(&self) -> PdfRoute {
        self.clients
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .2
            .clone()
    }
}

#[derive(Default)]
pub struct RequestRegistry {
    active: Mutex<HashMap<String, (u64, oneshot::Sender<()>)>>,
    next_token: AtomicU64,
}

pub struct RequestGuard<'a> {
    registry: &'a RequestRegistry,
    request_id: String,
    token: u64,
}

impl Drop for RequestGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.registry.active.lock() {
            if let Some((stored_token, _)) = guard.get(&self.request_id) {
                if *stored_token == self.token {
                    guard.remove(&self.request_id);
                }
            }
        }
    }
}

impl RequestRegistry {
    pub fn register(&self, request_id: String) -> (RequestGuard<'_>, oneshot::Receiver<()>) {
        let token = self.next_token.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        if let Ok(mut guard) = self.active.lock() {
            if let Some((_, prev_tx)) = guard.insert(request_id.clone(), (token, tx)) {
                let _ = prev_tx.send(());
            }
        }
        (
            RequestGuard {
                registry: self,
                request_id,
                token,
            },
            rx,
        )
    }

    pub fn cancel(&self, request_id: &str) -> bool {
        if let Ok(mut guard) = self.active.lock() {
            if let Some((_, tx)) = guard.remove(request_id) {
                let _ = tx.send(());
                return true;
            }
        }
        false
    }

    #[cfg(test)]
    pub fn active_count(&self) -> usize {
        self.active.lock().map(|g| g.len()).unwrap_or(0)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpJsonReply {
    pub status: u16,
    pub ok: bool,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SseChunkPayload {
    pub request_id: String,
    pub chunk: String,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn validate_http_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("Only http(s) endpoints are supported.".to_string()),
    }
    if parsed.host().is_none() {
        return Err("URL must include a valid host.".to_string());
    }
    Ok(parsed)
}

pub fn is_valid_pdf_bytes(bytes: &[u8]) -> bool {
    let slice = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    slice.starts_with(b"%PDF-")
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            a == 0 || v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_documentation()
                || (a == 100 && (b & 0b1100_0000) == 64) // CGNAT 100.64.0.0/10
                || (a == 198 && (b == 18 || b == 19)) // Benchmarking 198.18.0.0/15
                || a >= 240 // Reserved 240.0.0.0/4
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ip(IpAddr::V4(mapped));
            }
            let segs = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (segs[0] & 0xfe00) == 0xfc00 // Unique local fc00::/7
                || (segs[0] & 0xffc0) == 0xfe80 // Link-local unicast fe80::/10
                || (segs[0] == 0x2001 && segs[1] == 0x0db8) // Documentation 2001:db8::/32
        }
    }
}

pub fn is_blocked_hostname(host: &str) -> bool {
    let normalized = host.trim_end_matches('.').to_ascii_lowercase();
    normalized == "localhost"
        || normalized.ends_with(".localhost")
        || normalized.ends_with(".local")
        || normalized.ends_with(".internal")
        || normalized == "localhost.localdomain"
}

pub async fn validate_remote_pdf_url(raw: &str) -> Result<Url, String> {
    resolve_pdf_url(raw).await.map(|(url, _)| url)
}
async fn resolve_pdf_url(raw: &str) -> Result<(Url, Vec<std::net::SocketAddr>), String> {
    let mut addresses = Vec::new();
    let parsed = validate_http_url(raw)?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Remote PDF URL contains credentials".into());
    }
    match parsed.host() {
        Some(Host::Ipv4(v4)) => {
            if is_blocked_ip(IpAddr::V4(v4)) {
                return Err(
                    "Blocked remote PDF URL targeting loopback, private, or link-local address."
                        .to_string(),
                );
            }
        }
        Some(Host::Ipv6(v6)) => {
            if is_blocked_ip(IpAddr::V6(v6)) {
                return Err(
                    "Blocked remote PDF URL targeting loopback, private, or link-local address."
                        .to_string(),
                );
            }
        }
        Some(Host::Domain(domain)) => {
            if is_blocked_hostname(domain) {
                return Err(
                    "Blocked remote PDF URL targeting localhost or internal hostname.".to_string(),
                );
            }
            let port = parsed.port_or_known_default().unwrap_or(443);
            let addrs: Vec<_> = tokio::net::lookup_host((domain, port))
                .await
                .map_err(|e| format!("DNS resolution failed for remote PDF host: {e}"))?
                .collect();
            if addrs.is_empty() {
                return Err("Remote PDF host resolved to no IP addresses.".to_string());
            }
            addresses = addrs;
            for addr in &addresses {
                if is_blocked_ip(addr.ip()) {
                    return Err(
                        "Blocked remote PDF URL resolving to loopback, private, or link-local IP."
                            .to_string(),
                    );
                }
            }
        }
        None => return Err("Remote PDF URL must include a valid host.".to_string()),
    }
    Ok((parsed, addresses))
}

pub async fn fetch_remote_pdf_bytes(http: &HttpClient, raw_url: &str) -> Result<Vec<u8>, String> {
    stream_pdf(&http.route(), raw_url, |_, _| {}).await
}

pub(crate) async fn stream_pdf(
    route: &PdfRoute,
    raw_url: &str,
    mut progress: impl FnMut(usize, Option<u64>),
) -> Result<Vec<u8>, String> {
    let (mut current_url, mut addresses) = resolve_pdf_url(raw_url).await?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(45);

    for _hop in 0..=MAX_REDIRECT_HOPS {
        let remaining = deadline
            .checked_duration_since(tokio::time::Instant::now())
            .ok_or_else(|| "Remote PDF fetch timed out.".to_string())?;

        let via_proxy = route.proxied(&current_url);
        let client = route
            .builder()
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(
                current_url.host_str().ok_or("Missing PDF host")?,
                &addresses,
            )
            .build()
            .map_err(|_| "Could not build PDF client")?;
        let response = tokio::time::timeout(
            remaining,
            client
                .get(current_url.clone())
                .header("Accept", "application/pdf,*/*;q=0.8")
                .send(),
        )
        .await
        .map_err(|_| "Remote PDF fetch timed out.".to_string())?
        .map_err(|e| format!("fetch remote pdf: {}", e.without_url()))?;

        if let Some(remote_addr) = response.remote_addr() {
            if !via_proxy && is_blocked_ip(remote_addr.ip()) {
                return Err(
                    "Blocked remote PDF connection to loopback, private, or link-local IP."
                        .to_string(),
                );
            }
        }

        if response.status().is_redirection() {
            let loc = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "Redirect response missing Location header.".to_string())?;
            let next_url = current_url
                .join(loc)
                .map_err(|e| format!("Invalid redirect URL: {e}"))?;
            (current_url, addresses) = resolve_pdf_url(next_url.as_str()).await?;
            continue;
        }

        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status().as_u16()));
        }

        if let Some(content_len) = response.content_length() {
            if content_len > MAX_REMOTE_PDF_BYTES as u64 {
                return Err("Remote PDF exceeds 80 MiB safety limit.".to_string());
            }
        }

        let total = response.content_length();
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk_res) = {
            let rem = deadline
                .checked_duration_since(tokio::time::Instant::now())
                .ok_or_else(|| "Remote PDF download timed out.".to_string())?;
            tokio::time::timeout(rem, stream.next())
                .await
                .map_err(|_| "Remote PDF download timed out.".to_string())?
        } {
            let chunk =
                chunk_res.map_err(|e| format!("read remote pdf bytes: {}", e.without_url()))?;
            if bytes.len().saturating_add(chunk.len()) > MAX_REMOTE_PDF_BYTES {
                return Err("Remote PDF exceeds 80 MiB safety limit.".to_string());
            }
            bytes.extend_from_slice(&chunk);
            if bytes.len() >= 8 && !is_valid_pdf_bytes(&bytes) {
                return Err("Missing PDF header".into());
            }
            progress(bytes.len(), total);
        }

        if !is_valid_pdf_bytes(&bytes) {
            return Err(
                "Remote file is not a valid PDF document (missing %PDF- header).".to_string(),
            );
        }

        return Ok(bytes);
    }

    Err("Too many redirects while fetching remote PDF.".to_string())
}

#[derive(Debug, PartialEq, Eq)]
pub enum SseLineAction {
    Ignore,
    Done,
    Delta(String),
}

fn extract_json_delta(val: &serde_json::Value) -> Option<String> {
    if let Some(s) = val
        .pointer("/choices/0/delta/content")
        .and_then(|v| v.as_str())
    {
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(s) = val
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
    {
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(s) = val.pointer("/message/content").and_then(|v| v.as_str()) {
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(s) = val.get("response").and_then(|v| v.as_str()) {
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(s) = val.pointer("/delta/text").and_then(|v| v.as_str()) {
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    None
}

pub fn parse_sse_line_delta(raw_line: &str) -> SseLineAction {
    let trimmed = raw_line.trim();
    if trimmed.is_empty()
        || trimmed.starts_with(':')
        || trimmed.starts_with("event:")
        || trimmed.starts_with("id:")
        || trimmed.starts_with("retry:")
    {
        return SseLineAction::Ignore;
    }

    if let Some(rest) = trimmed.strip_prefix("data:") {
        let payload = rest.trim();
        if payload.is_empty() {
            return SseLineAction::Ignore;
        }
        if payload == "[DONE]" {
            return SseLineAction::Done;
        }
        return match serde_json::from_str::<serde_json::Value>(payload) {
            Ok(val) => {
                if let Some(delta) = extract_json_delta(&val) {
                    SseLineAction::Delta(delta)
                } else {
                    SseLineAction::Ignore
                }
            }
            Err(_) => SseLineAction::Delta(payload.to_string()),
        };
    }

    if trimmed.starts_with('{') {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
            if let Some(delta) = extract_json_delta(&val) {
                return SseLineAction::Delta(delta);
            }
            if val.get("done").and_then(|v| v.as_bool()) == Some(true) {
                return SseLineAction::Done;
            }
        }
    }

    SseLineAction::Ignore
}

pub(crate) async fn read_bounded_text(
    response: reqwest::Response,
    max_bytes: usize,
) -> Result<String, String> {
    if let Some(len) = response.content_length() {
        if len > max_bytes as u64 {
            return Err("Response body exceeds safety size limit.".to_string());
        }
    }
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("read body: {e}"))?;
        if bytes.len().saturating_add(chunk.len()) > max_bytes {
            return Err("Response body exceeds safety size limit.".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn has_explicit_authorization(headers: &HashMap<String, String>) -> bool {
    headers
        .iter()
        .any(|(k, v)| k.eq_ignore_ascii_case("authorization") && !v.trim().is_empty())
}

async fn resolve_bearer_from_slot(
    vault: &Arc<dyn CredentialVault>,
    auth_slot: Option<CredentialSlot>,
    has_explicit_auth: bool,
) -> Result<Option<String>, String> {
    let Some(slot) = auth_slot else {
        return Ok(None);
    };
    if !matches!(
        slot,
        CredentialSlot::LlmApiKey
            | CredentialSlot::ExternalParserToken
            | CredentialSlot::SemanticScholarApiKey
    ) {
        return Err("Credential slot cannot be used for bearer authentication".into());
    }
    if has_explicit_auth {
        return Ok(None);
    }
    let vault = Arc::clone(vault);
    let secret = tauri::async_runtime::spawn_blocking(move || vault.get_secret(slot))
        .await
        .map_err(|e| format!("resolve credential task failed: {e}"))?
        .map_err(|e| e.to_string())?;
    Ok(secret
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty()))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn http_post_json(
    url: String,
    headers: HashMap<String, String>,
    body: String,
    timeout_ms: Option<u64>,
    request_id: Option<String>,
    auth_slot: Option<CredentialSlot>,
    http: State<'_, HttpClient>,
    registry: State<'_, RequestRegistry>,
    vault: State<'_, Arc<dyn CredentialVault>>,
) -> Result<HttpJsonReply, String> {
    let parsed_url = validate_http_url(&url)?;
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(30_000).clamp(100, 300_000));

    let explicit_auth = has_explicit_authorization(&headers);
    let bearer_token = resolve_bearer_from_slot(&vault, auth_slot, explicit_auth).await?;

    let has_content_type = headers
        .keys()
        .any(|k| k.eq_ignore_ascii_case("content-type"));
    let client = http.client(auth_slot.is_some());
    let mut req = client.post(parsed_url).timeout(timeout).body(body);
    if !has_content_type {
        req = req.header("Content-Type", "application/json");
    }
    for (k, v) in headers {
        if bearer_token.is_some() && k.eq_ignore_ascii_case("authorization") {
            continue;
        }
        req = req.header(k, v);
    }
    if let Some(token) = bearer_token {
        req = req.bearer_auth(token);
    }

    let clean_request_id = request_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let work = async move {
        let resp = req
            .send()
            .await
            .map_err(|e| format!("network error: {}", e.without_url()))?;
        let status = resp.status().as_u16();
        let ok = resp.status().is_success();
        let text = read_bounded_text(resp, MAX_JSON_RESPONSE_BYTES).await?;
        Ok::<HttpJsonReply, String>(HttpJsonReply {
            status,
            ok,
            body: text,
        })
    };

    if let Some(req_id) = clean_request_id {
        let (_guard, cancel_rx) = registry.register(req_id);
        tokio::select! {
            biased;
            _ = cancel_rx => Err("Request cancelled".to_string()),
            res = tokio::time::timeout(timeout, work) => {
                res.map_err(|_| "Request timed out".to_string())?
            }
        }
    } else {
        tokio::time::timeout(timeout, work)
            .await
            .map_err(|_| "Request timed out".to_string())?
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn http_get_json(
    url: String,
    headers: Option<HashMap<String, String>>,
    timeout_ms: Option<u64>,
    request_id: Option<String>,
    auth_slot: Option<CredentialSlot>,
    http: State<'_, HttpClient>,
    registry: State<'_, RequestRegistry>,
    vault: State<'_, Arc<dyn CredentialVault>>,
) -> Result<HttpJsonReply, String> {
    let parsed_url = validate_http_url(&url)?;
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(5_000).clamp(100, 120_000));

    let headers = headers.unwrap_or_default();
    let explicit_auth = has_explicit_authorization(&headers);
    let bearer_token = resolve_bearer_from_slot(&vault, auth_slot, explicit_auth).await?;

    let has_accept = headers.keys().any(|k| k.eq_ignore_ascii_case("accept"));
    let client = http.client(auth_slot.is_some());
    let mut req = client.get(parsed_url).timeout(timeout);
    if !has_accept {
        req = req.header("Accept", "application/json");
    }
    for (k, v) in headers {
        if bearer_token.is_some() && k.eq_ignore_ascii_case("authorization") {
            continue;
        }
        req = req.header(k, v);
    }
    if let Some(token) = bearer_token {
        req = req.bearer_auth(token);
    }

    let clean_request_id = request_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let work = async move {
        let resp = req
            .send()
            .await
            .map_err(|e| format!("network error: {}", e.without_url()))?;
        let status = resp.status().as_u16();
        let ok = resp.status().is_success();
        let text = read_bounded_text(resp, MAX_JSON_RESPONSE_BYTES).await?;
        Ok::<HttpJsonReply, String>(HttpJsonReply {
            status,
            ok,
            body: text,
        })
    };

    if let Some(req_id) = clean_request_id {
        let (_guard, cancel_rx) = registry.register(req_id);
        tokio::select! {
            biased;
            _ = cancel_rx => Err("Request cancelled".to_string()),
            res = tokio::time::timeout(timeout, work) => {
                res.map_err(|_| "Request timed out".to_string())?
            }
        }
    } else {
        tokio::time::timeout(timeout, work)
            .await
            .map_err(|_| "Request timed out".to_string())?
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn http_post_sse(
    app: AppHandle,
    url: String,
    headers: HashMap<String, String>,
    body: String,
    timeout_ms: Option<u64>,
    request_id: String,
    auth_slot: Option<CredentialSlot>,
    http: State<'_, HttpClient>,
    registry: State<'_, RequestRegistry>,
    vault: State<'_, Arc<dyn CredentialVault>>,
) -> Result<(), String> {
    let parsed_url = validate_http_url(&url)?;
    let req_id = request_id.trim().to_string();
    if req_id.is_empty() {
        return Err("requestId is required for SSE streaming.".to_string());
    }

    let idle_timeout = Duration::from_millis(timeout_ms.unwrap_or(60_000).clamp(500, 300_000));
    let (_guard, mut cancel_rx) = registry.register(req_id.clone());

    let emit_done_error = |err_msg: String| {
        let _ = app.emit(
            SSE_CHUNK_EVENT,
            SseChunkPayload {
                request_id: req_id.clone(),
                chunk: String::new(),
                done: true,
                error: Some(err_msg.clone()),
            },
        );
        Err(err_msg)
    };

    let explicit_auth = has_explicit_authorization(&headers);
    let bearer_token = match resolve_bearer_from_slot(&vault, auth_slot, explicit_auth).await {
        Ok(token) => token,
        Err(err) => return emit_done_error(err),
    };

    let has_content_type = headers
        .keys()
        .any(|k| k.eq_ignore_ascii_case("content-type"));
    let has_accept = headers.keys().any(|k| k.eq_ignore_ascii_case("accept"));
    let client = http.client(auth_slot.is_some());
    let mut req = client.post(parsed_url).body(body);
    if !has_content_type {
        req = req.header("Content-Type", "application/json");
    }
    if !has_accept {
        req = req.header("Accept", "text/event-stream");
    }
    for (k, v) in headers {
        if bearer_token.is_some() && k.eq_ignore_ascii_case("authorization") {
            continue;
        }
        req = req.header(k, v);
    }
    if let Some(token) = bearer_token {
        req = req.bearer_auth(token);
    }

    let response = tokio::select! {
        biased;
        _ = &mut cancel_rx => {
            return emit_done_error("Request cancelled".to_string());
        }
        res = tokio::time::timeout(idle_timeout, req.send()) => {
            match res {
                Ok(Ok(resp)) => resp,
                Ok(Err(e)) => return emit_done_error(format!("network error: {}", e.without_url())),
                Err(_) => return emit_done_error("SSE request timed out".to_string()),
            }
        }
    };

    if !response.status().is_success() {
        let status = response.status().as_u16();
        return emit_done_error(format!("HTTP {status}"));
    }

    let mut stream = response.bytes_stream();
    let mut byte_buf: Vec<u8> = Vec::new();

    loop {
        let next_item = tokio::select! {
            biased;
            _ = &mut cancel_rx => {
                return emit_done_error("Request cancelled".to_string());
            }
            item = tokio::time::timeout(idle_timeout, stream.next()) => {
                match item {
                    Ok(opt) => opt,
                    Err(_) => return emit_done_error("SSE stream timed out".to_string()),
                }
            }
        };

        let Some(chunk_res) = next_item else {
            break;
        };
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => return emit_done_error(format!("stream read error: {e}")),
        };

        byte_buf.extend_from_slice(&chunk);

        let mut start = 0;
        let mut finished = false;
        while let Some(rel_nl) = byte_buf[start..].iter().position(|&b| b == b'\n') {
            let nl_pos = start + rel_nl;
            let line_slice = if nl_pos > start && byte_buf[nl_pos - 1] == b'\r' {
                &byte_buf[start..nl_pos - 1]
            } else {
                &byte_buf[start..nl_pos]
            };
            let line = String::from_utf8_lossy(line_slice);
            match parse_sse_line_delta(&line) {
                SseLineAction::Delta(delta) => {
                    let _ = app.emit(
                        SSE_CHUNK_EVENT,
                        SseChunkPayload {
                            request_id: req_id.clone(),
                            chunk: delta,
                            done: false,
                            error: None,
                        },
                    );
                }
                SseLineAction::Done => {
                    finished = true;
                    break;
                }
                SseLineAction::Ignore => {}
            }
            start = nl_pos + 1;
        }

        if finished {
            byte_buf.clear();
            break;
        }
        if start > 0 {
            byte_buf.drain(..start);
        }
    }

    if !byte_buf.is_empty() {
        let tail = String::from_utf8_lossy(&byte_buf);
        if let SseLineAction::Delta(delta) = parse_sse_line_delta(&tail) {
            let _ = app.emit(
                SSE_CHUNK_EVENT,
                SseChunkPayload {
                    request_id: req_id.clone(),
                    chunk: delta,
                    done: false,
                    error: None,
                },
            );
        }
    }

    let _ = app.emit(
        SSE_CHUNK_EVENT,
        SseChunkPayload {
            request_id: req_id,
            chunk: String::new(),
            done: true,
            error: None,
        },
    );

    Ok(())
}

#[tauri::command]
pub fn cancel_http_request(
    request_id: String,
    registry: State<'_, RequestRegistry>,
) -> Result<bool, String> {
    Ok(registry.cancel(request_id.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn validates_http_and_https_urls() {
        assert!(validate_http_url("https://api.deepseek.com/v1/chat/completions").is_ok());
        assert!(validate_http_url("http://127.0.0.1:11434/api/tags").is_ok());
        assert!(validate_http_url("file:///C:/secret.txt").is_err());
        assert!(validate_http_url("ftp://example.com/a.pdf").is_err());
        assert!(validate_http_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn blocks_ssrf_ips_and_allows_public_ips() {
        let blocked: Vec<IpAddr> = vec![
            IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)),
            IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1)),
            IpAddr::V4(Ipv4Addr::new(172, 16, 0, 1)),
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)),
            IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254)),
            IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1)),
            IpAddr::V4(Ipv4Addr::new(0, 0, 0, 0)),
            IpAddr::V6(Ipv6Addr::LOCALHOST),
            IpAddr::V6("fc00::1".parse().unwrap()),
            IpAddr::V6("fe80::1".parse().unwrap()),
            IpAddr::V6("::ffff:127.0.0.1".parse().unwrap()),
            IpAddr::V6("::ffff:169.254.169.254".parse().unwrap()),
        ];
        for ip in blocked {
            assert!(is_blocked_ip(ip), "expected {ip} to be blocked");
        }

        let allowed: Vec<IpAddr> = vec![
            IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)),
            IpAddr::V4(Ipv4Addr::new(128, 84, 21, 199)),
            IpAddr::V6("2606:4700:4700::1111".parse().unwrap()),
        ];
        for ip in allowed {
            assert!(!is_blocked_ip(ip), "expected {ip} to be allowed");
        }
    }

    #[tokio::test]
    async fn blocks_ssrf_remote_pdf_urls() {
        for url in [
            "http://127.0.0.1/paper.pdf",
            "http://localhost:8080/paper.pdf",
            "http://169.254.169.254/latest/meta-data",
            "http://192.168.0.5/paper.pdf",
            "http://[::1]/paper.pdf",
            "http://internal.local/paper.pdf",
            "file:///etc/passwd",
        ] {
            assert!(
                validate_remote_pdf_url(url).await.is_err(),
                "expected SSRF guard to block {url}"
            );
        }
    }

    #[test]
    fn validates_pdf_magic_bytes() {
        assert!(is_valid_pdf_bytes(b"%PDF-1.7\n..."));
        assert!(is_valid_pdf_bytes(b"\xEF\xBB\xBF%PDF-1.4\n..."));
        assert!(!is_valid_pdf_bytes(b"<html>not a pdf</html>"));
        assert!(!is_valid_pdf_bytes(b""));
    }

    #[test]
    fn parses_openai_sse_and_ollama_ndjson_lines() {
        assert_eq!(
            parse_sse_line_delta(r#"data: {"choices":[{"delta":{"content":"你好"}}]}"#),
            SseLineAction::Delta("你好".to_string())
        );
        assert_eq!(
            parse_sse_line_delta(r#"data: {"choices":[{"delta":{"role":"assistant"}}]}"#),
            SseLineAction::Ignore
        );
        assert_eq!(parse_sse_line_delta("data: [DONE]"), SseLineAction::Done);
        assert_eq!(
            parse_sse_line_delta(r#"{"message":{"content":"世界"},"done":false}"#),
            SseLineAction::Delta("世界".to_string())
        );
        assert_eq!(
            parse_sse_line_delta(r#"{"message":{"content":""},"done":true}"#),
            SseLineAction::Done
        );
        assert_eq!(
            parse_sse_line_delta("data: plain text delta"),
            SseLineAction::Delta("plain text delta".to_string())
        );
        assert_eq!(parse_sse_line_delta(": keep-alive"), SseLineAction::Ignore);
    }

    #[tokio::test]
    async fn request_registry_cancels_and_cleans_up_safely() {
        let registry = RequestRegistry::default();
        let (guard1, rx1) = registry.register("req-1".to_string());
        assert_eq!(registry.active_count(), 1);
        assert!(registry.cancel("req-1"));
        assert!(rx1.await.is_ok());
        assert_eq!(registry.active_count(), 0);
        drop(guard1);

        // Replacing same id cancels prior and stale guard drop does not remove newer entry
        let (guard_old, rx_old) = registry.register("dup".to_string());
        let (guard_new, _rx_new) = registry.register("dup".to_string());
        assert!(rx_old.await.is_ok());
        drop(guard_old);
        assert_eq!(registry.active_count(), 1);
        drop(guard_new);
        assert_eq!(registry.active_count(), 0);
    }

    #[tokio::test]
    async fn resolves_bearer_from_keyring_slot_only_without_explicit_auth() {
        use refpin_backend::credentials::InMemoryCredentialVault;

        let vault: Arc<dyn CredentialVault> = Arc::new(InMemoryCredentialVault::new());
        vault
            .set_secret(CredentialSlot::LlmApiKey, "  sk-keyring-secret  ")
            .unwrap();

        assert_eq!(
            resolve_bearer_from_slot(&vault, None, false).await.unwrap(),
            None
        );
        assert_eq!(
            resolve_bearer_from_slot(&vault, Some(CredentialSlot::LlmApiKey), true)
                .await
                .unwrap(),
            None
        );
        assert_eq!(
            resolve_bearer_from_slot(&vault, Some(CredentialSlot::LlmApiKey), false)
                .await
                .unwrap(),
            Some("sk-keyring-secret".to_string())
        );
        assert_eq!(
            resolve_bearer_from_slot(&vault, Some(CredentialSlot::ExternalParserToken), false)
                .await
                .unwrap(),
            None
        );

        let mut headers = HashMap::new();
        assert!(!has_explicit_authorization(&headers));
        headers.insert("Authorization".to_string(), "   ".to_string());
        assert!(!has_explicit_authorization(&headers));
        headers.insert("authorization".to_string(), "Bearer custom".to_string());
        assert!(has_explicit_authorization(&headers));
    }
}
