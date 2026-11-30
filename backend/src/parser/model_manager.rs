use super::{
    validate_http_url, validate_response_peer, LayoutParserBackend, OnnxDocLayoutParser,
    PageParseRequest, SsrfPolicy,
};
use crate::{
    schema::{LayoutEngineKind, ParsedPageLayoutDto},
    BackendError, BackendResult,
};
use reqwest::{header::LOCATION, redirect::Policy};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime},
};
use tokio::sync::watch;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProfile {
    pub id: &'static str,
    pub name: &'static str,
    pub filename: &'static str,
    pub download_url: &'static str,
    pub mirror_urls: &'static [&'static str],
    pub expected_sha256: &'static str,
    pub size_bytes: u64,
    pub input_size: u32,
}

pub const DOCLAYOUT: ModelProfile = ModelProfile {
    id: "doclayout-docstructbench",
    name: "DocLayout-YOLO · DocStructBench",
    filename: "doclayout-yolo.onnx",
    download_url: concat!(
        "https://huggingface.co/wybxc/DocLayout-YOLO-DocStructBench-onnx/resolve/main/",
        "doclayout_yolo_docstructbench_imgsz1024.onnx"
    ),
    mirror_urls: &[],
    expected_sha256: "fece9af02f618b603ff7921ccec6861d13e7e1f9830e091dfb7e8ad9311e5b21",
    size_bytes: 75_324_598,
    input_size: 1024,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub model_id: &'static str,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub phase: &'static str,
    pub message: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub model: ModelProfile,
    pub legacy_file: bool,
    pub status: &'static str,
    pub local_path: PathBuf,
    pub local_bytes: u64,
    pub sha256: Option<String>,
    pub onnx_runtime_compiled: bool,
    pub runtime_ready: bool,
    pub progress: Option<Progress>,
}

#[derive(Default)]
struct State {
    progress: Option<Progress>,
    cancel: Option<watch::Sender<bool>>,
    digest: Option<(SystemTime, u64, String)>,
}

pub struct ModelManager {
    model: ModelProfile,
    parser: Arc<OnnxDocLayoutParser>,
    legacy: OnnxDocLayoutParser,
    state: Mutex<State>,
}

impl ModelManager {
    pub fn new(app_data: &Path) -> Self {
        Self::with_profile(app_data, DOCLAYOUT)
    }
    fn with_profile(app_data: &Path, model: ModelProfile) -> Self {
        Self {
            model,
            parser: Arc::new(OnnxDocLayoutParser::new(
                app_data.join("models/layout").join(model.filename),
            )),
            legacy: OnnxDocLayoutParser::new(app_data.join("models").join(model.filename)),
            state: Mutex::default(),
        }
    }
    fn active_parser(&self) -> &OnnxDocLayoutParser {
        if !self.parser.model_path().exists() && self.legacy.model_path().is_file() {
            &self.legacy
        } else {
            &self.parser
        }
    }

    pub fn status(&self) -> Result<ModelStatus, String> {
        let parser = self.active_parser();
        let path = parser.model_path();
        let legacy_file = path == self.legacy.model_path();
        let mut state = self.state.lock().unwrap();
        let meta = match fs::symlink_metadata(path) {
            Ok(m) if m.is_file() => Some(m),
            Ok(_) => return Err("Invalid layout model path".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        let bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        if let Some(meta) = meta {
            let stamp = meta.modified().map_err(|e| e.to_string())?;
            if !state
                .digest
                .as_ref()
                .is_some_and(|(t, n, _)| *t == stamp && *n == bytes)
            {
                let mut hash = Sha256::new();
                std::io::copy(&mut File::open(path).map_err(|e| e.to_string())?, &mut hash)
                    .map_err(|e| e.to_string())?;
                state.digest = Some((stamp, bytes, format!("{:x}", hash.finalize())));
            }
        } else {
            state.digest = None;
        }
        let sha256 = state.digest.as_ref().map(|(_, _, d)| d.clone());
        let installed = (legacy_file && bytes > 0)
            || (sha256.as_deref() == Some(self.model.expected_sha256)
                && bytes == self.model.size_bytes);
        let status = match state.progress.as_ref().map(|p| p.phase) {
            Some("downloading") => "downloading",
            Some("verifying") => "verifying",
            _ if installed => "installed",
            Some("error") => "error",
            _ if sha256.is_some() => "error",
            _ => "not_installed",
        };
        Ok(ModelStatus {
            model: self.model,
            legacy_file,
            status,
            local_path: path.clone(),
            local_bytes: bytes,
            sha256,
            onnx_runtime_compiled: cfg!(feature = "onnx-runtime"),
            runtime_ready: parser.runtime_available(),
            progress: state.progress.clone(),
        })
    }
    pub fn cancel(&self) {
        if let Some(sender) = &self.state.lock().unwrap().cancel {
            sender.send_replace(true);
        }
    }
    pub fn delete(&self) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        if state.cancel.is_some() {
            return Err("Model download in progress".into());
        }
        let parser = self.active_parser();
        parser.release_session();
        match fs::remove_file(parser.model_path()) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
        *state = State::default();
        Ok(())
    }
    pub async fn download(
        &self,
        custom_url: Option<String>,
        emit: impl Fn(Progress),
    ) -> Result<(), String> {
        let (sender, mut cancellation) = watch::channel(false);
        let mut progress = Progress {
            model_id: self.model.id,
            downloaded_bytes: 0,
            total_bytes: self.model.size_bytes,
            phase: "downloading",
            message: String::new(),
        };
        {
            let mut state = self.state.lock().unwrap();
            if state.cancel.is_some() {
                return Err("Model download already running".into());
            }
            if self.active_parser().model_path().exists() {
                return Err("Delete the installed model before downloading".into());
            }
            state.cancel = Some(sender);
            state.progress = Some(progress.clone());
        }
        emit(progress.clone());
        let url = custom_url
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(self.model.download_url);
        let update = |p: &Progress| {
            self.state.lock().unwrap().progress = Some(p.clone());
            emit(p.clone());
        };
        let result = tokio::select! {biased;
            _=cancellation.changed()=>{Err("Download cancelled".to_string())}
            result=self.transfer(url,&mut progress,update)=>result
        };
        progress.phase = match &result {
            Ok(()) => "ready",
            Err(_) if *cancellation.borrow() => "cancelled",
            Err(_) => "error",
        };
        if let Err(msg) = &result {
            progress.message = msg.clone();
        }
        {
            let mut state = self.state.lock().unwrap();
            state.cancel = None;
            state.progress = Some(progress.clone());
        }
        emit(progress);
        result
    }
    async fn transfer(
        &self,
        url: &str,
        progress: &mut Progress,
        update: impl Fn(&Progress),
    ) -> Result<(), String> {
        let mut response = model_response(url).await?;
        if response
            .content_length()
            .is_some_and(|len| len != self.model.size_bytes)
        {
            return Err("Unexpected model size".into());
        }
        let path = self.parser.model_path();
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        let part = path.with_extension("onnx.part");
        // Remove a partial file left by a previous, interrupted application process.
        if part.exists() {
            fs::remove_file(&part).map_err(|e| e.to_string())?;
        }
        let guard = PartialFile(part.clone());
        let mut file = File::create_new(part).map_err(|e| e.to_string())?;
        let mut digest = Sha256::new();
        let mut last = Instant::now();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| e.without_url().to_string())?
        {
            progress.downloaded_bytes += chunk.len() as u64;
            if progress.downloaded_bytes > self.model.size_bytes {
                return Err("Model exceeds catalog size".into());
            }
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            digest.update(&chunk);
            if last.elapsed() >= Duration::from_millis(100) {
                update(progress);
                last = Instant::now();
            }
        }
        progress.phase = "verifying";
        update(progress);
        if progress.downloaded_bytes != self.model.size_bytes
            || format!("{:x}", digest.finalize()) != self.model.expected_sha256
        {
            return Err("Model SHA-256 or size mismatch".into());
        }
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        fs::rename(&guard.0, path).map_err(|e| e.to_string())
    }
}

impl LayoutParserBackend for ModelManager {
    fn kind(&self) -> LayoutEngineKind {
        LayoutEngineKind::LocalOnnx
    }
    fn version(&self) -> &str {
        self.parser.version()
    }
    fn is_ready(&self) -> bool {
        self.status()
            .is_ok_and(|status| status.status == "installed" && status.runtime_ready)
    }
    fn parse_page(&self, request: &PageParseRequest) -> BackendResult<ParsedPageLayoutDto> {
        if !self.is_ready() {
            return Err(BackendError::Io(
                "Local layout model or ONNX Runtime unavailable".into(),
            ));
        }
        self.active_parser().parse_page(request)
    }
}

struct PartialFile(PathBuf);
impl Drop for PartialFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

async fn model_response(raw: &str) -> Result<reqwest::Response, String> {
    let policy = SsrfPolicy::StrictExternal {
        allow_direct_loopback: cfg!(test),
    };
    let mut url = raw.to_owned();
    for _ in 0..6 {
        let target = tokio::task::spawn_blocking(move || validate_http_url(&url, policy))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        if target.url.scheme() != "https" && !(cfg!(test) && target.is_loopback) {
            return Err("Model downloads require HTTPS".into());
        }
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .no_proxy()
            .resolve_to_addrs(&target.host, &target.addrs)
            .connect_timeout(Duration::from_secs(12))
            .read_timeout(Duration::from_secs(45))
            .build()
            .map_err(|e| e.without_url().to_string())?;
        let response = client
            .get(target.url.clone())
            .send()
            .await
            .map_err(|e| e.without_url().to_string())?;
        validate_response_peer(&target, response.remote_addr(), policy)
            .map_err(|e| e.to_string())?;
        if !response.status().is_redirection() {
            return response
                .error_for_status()
                .map_err(|e| e.without_url().to_string());
        }
        let location = response
            .headers()
            .get(LOCATION)
            .and_then(|v| v.to_str().ok())
            .ok_or("Missing model redirect")?;
        url = target
            .url
            .join(location)
            .map_err(|e| e.to_string())?
            .to_string();
    }
    Err("Too many model redirects".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Read, net::TcpListener};
    const TEST_MODEL: ModelProfile = ModelProfile {
        size_bytes: 3,
        expected_sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        ..DOCLAYOUT
    };
    fn serve(bytes: &'static [u8], pause: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 2048];
            let _ = stream.read(&mut request);
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            stream.write_all(&bytes[..1]).unwrap();
            if pause {
                std::thread::sleep(Duration::from_secs(1));
            }
            let _ = stream.write_all(&bytes[1..]);
        });
        format!("http://{address}/model")
    }
    #[tokio::test]
    async fn verifies_before_publish_and_deletes() {
        let dir = tempfile::tempdir().unwrap();
        let m = ModelManager::with_profile(dir.path(), TEST_MODEL);
        assert!(m
            .download(Some(serve(b"bad", false)), |_| {})
            .await
            .is_err());
        assert!(
            !m.parser.model_path().exists()
                && !m.parser.model_path().with_extension("onnx.part").exists()
        );
        let events = Mutex::new(Vec::new());
        m.download(Some(serve(b"abc", false)), |p| {
            events.lock().unwrap().push(p.phase)
        })
        .await
        .unwrap();
        assert!(events
            .into_inner()
            .unwrap()
            .ends_with(&["verifying", "ready"]));
        let status = m.status().unwrap();
        assert_eq!(status.status, "installed");
        assert_eq!(status.sha256.as_deref(), Some(TEST_MODEL.expected_sha256));
        m.delete().unwrap();
        assert_eq!(m.status().unwrap().status, "not_installed");
    }
    #[tokio::test]
    async fn cancelling_a_stalled_body_removes_partial_file() {
        let dir = tempfile::tempdir().unwrap();
        let m = ModelManager::with_profile(dir.path(), TEST_MODEL);
        let part = m.parser.model_path().with_extension("onnx.part");
        let cancel = async {
            tokio::time::timeout(Duration::from_secs(3), async {
                while !part.exists() {
                    tokio::time::sleep(Duration::from_millis(3)).await;
                }
            })
            .await
            .unwrap();
            m.cancel();
        };
        let (result, ()) = tokio::join!(m.download(Some(serve(b"abc", true)), |_| {}), cancel);
        assert!(result.is_err());
        assert!(!part.exists());
        assert_eq!(m.status().unwrap().progress.unwrap().phase, "cancelled");
    }
}
