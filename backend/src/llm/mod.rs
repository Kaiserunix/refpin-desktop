mod ledger;
pub mod stream;
#[cfg(test)]
mod tests;
use crate::{rag::EmbeddingConfig, storage::SqliteStorage};
pub use ledger::{Usage, UsageSummary};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    cmp::Reverse,
    collections::{BTreeMap, VecDeque},
    sync::Mutex,
    time::Duration,
};
use tokio::{sync::watch, time::Instant};

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub fast_model: String,
    pub strong_model: String,
    pub rpm: u32,
    pub tpm: u32,
    pub input_usd_per_million: f64,
    pub output_usd_per_million: f64,
    pub strong_input_usd_per_million: Option<f64>,
    pub strong_output_usd_per_million: Option<f64>,
    pub embeddings: EmbeddingConfig,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            fast_model: String::new(),
            strong_model: String::new(),
            rpm: 60,
            tpm: 120_000,
            input_usd_per_million: 0.,
            output_usd_per_million: 0.,
            strong_input_usd_per_million: None,
            strong_output_usd_per_million: None,
            embeddings: Default::default(),
        }
    }
}
impl Config {
    pub fn validate(&self) -> Result<(), String> {
        if self.rpm == 0
            || self.tpm == 0
            || [
                Some(self.input_usd_per_million),
                Some(self.output_usd_per_million),
                self.strong_input_usd_per_million,
                self.strong_output_usd_per_million,
            ]
            .iter()
            .flatten()
            .any(|p| !p.is_finite() || *p < 0.)
        {
            return Err("Invalid rate or price".into());
        }
        self.embeddings.validate()
    }
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskKind {
    BatchTranslate,
    TermExtract,
    SectionPolish,
    DeepExplain,
}
impl TaskKind {
    fn name(self) -> &'static str {
        match self {
            Self::BatchTranslate => "batch_translate",
            Self::TermExtract => "term_extract",
            Self::SectionPolish => "section_polish",
            Self::DeepExplain => "deep_explain",
        }
    }
}
#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PolishMode {
    Off,
    #[default]
    Fast,
    Strong,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub task_kind: TaskKind,
    #[serde(default = "default_priority")]
    pub priority: u8,
    #[serde(default)]
    pub polish_mode: PolishMode,
    #[serde(default)]
    pub stream: bool,
    #[serde(default)]
    pub generation: u64,
    #[serde(skip)]
    pub request_id: Option<String>,
    pub paper_hash: Option<String>,
    pub endpoint: String,
    pub provider: String,
    pub model: String,
    pub messages: Vec<Message>,
}
fn default_priority() -> u8 {
    128
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Message {
    pub role: String,
    pub content: String,
}
#[derive(Clone, Copy, Serialize)]
pub struct Status {
    pub paused: bool,
    pub offline: bool,
    pub usage_write_failures: u64,
    pub queued: usize,
    pub running: usize,
}
struct Entry {
    origin: String,
    paper: Option<String>,
    request_id: Option<String>,
    priority: u8,
    running: bool,
    cancel: watch::Sender<bool>,
}
struct Reservation {
    id: u64,
    when: Instant,
    tokens: u64,
}
struct State {
    config: Config,
    paused: bool,
    offline: std::collections::HashSet<String>,
    usage_write_failures: u64,
    next: u64,
    jobs: BTreeMap<u64, Entry>,
    window: VecDeque<Reservation>,
}
pub struct Scheduler {
    state: Mutex<State>,
    changed: watch::Sender<()>,
    report: Box<dyn Fn(Status) + Send + Sync>,
}
struct Job<'a> {
    scheduler: &'a Scheduler,
    id: u64,
}
impl Drop for Job<'_> {
    fn drop(&mut self) {
        self.scheduler.change(|s| {
            s.jobs.remove(&self.id);
        });
    }
}
impl State {
    fn status(&self) -> Status {
        let running = self.jobs.values().filter(|j| j.running).count();
        Status {
            paused: self.paused,
            offline: !self.offline.is_empty(),
            usage_write_failures: self.usage_write_failures,
            queued: self.jobs.len() - running,
            running,
        }
    }
}
fn estimate(text: &str) -> u64 {
    (text.len() as u64).div_ceil(4).max(1)
}
fn output_limit(prompt: u64, tpm: u32) -> u64 {
    (prompt * 2)
        .clamp(1024, 16384)
        .min(u64::from(tpm).saturating_sub(prompt))
}
impl Scheduler {
    pub fn new(config: Config, report: impl Fn(Status) + Send + Sync + 'static) -> Self {
        Self {
            state: Mutex::new(State {
                config,
                paused: false,
                offline: Default::default(),
                usage_write_failures: 0,
                next: 0,
                jobs: BTreeMap::new(),
                window: VecDeque::new(),
            }),
            changed: watch::channel(()).0,
            report: Box::new(report),
        }
    }
    fn change<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        let mut s = self.state.lock().unwrap();
        let result = f(&mut s);
        (self.report)(s.status());
        self.changed.send_replace(());
        result
    }
    pub fn config(&self) -> Config {
        self.state.lock().unwrap().config.clone()
    }
    pub fn configure(&self, config: Config) {
        self.change(|s| s.config = config);
    }
    pub fn status(&self) -> Status {
        self.state.lock().unwrap().status()
    }
    pub fn pause(&self) {
        self.change(|s| s.paused = true);
    }
    pub fn resume(&self) {
        self.change(|s| {
            s.paused = false;
            s.offline.clear();
        });
    }
    pub fn cancel_paper(&self, hash: &str) {
        self.change(|s| {
            for job in s.jobs.values().filter(|j| j.paper.as_deref() == Some(hash)) {
                job.cancel.send_replace(true);
            }
        });
    }
    pub fn set_priority(&self, request_id: &str, priority: u8) {
        self.change(|s| {
            if let Some(job) = s
                .jobs
                .values_mut()
                .rev()
                .find(|job| job.request_id.as_deref() == Some(request_id))
            {
                job.priority = priority;
            }
        });
    }
    async fn reserve(&self, id: u64, estimate: u64) -> Result<(Config, u64), String> {
        let mut changes = self.changed.subscribe();
        loop {
            let wait = {
                let mut s = self.state.lock().unwrap();
                let now = Instant::now();
                let minute = Duration::from_secs(60);
                while s.window.front().is_some_and(|r| now - r.when >= minute) {
                    s.window.pop_front();
                }
                if estimate >= u64::from(s.config.tpm) {
                    return Err("Request exceeds scheduler TPM limit".into());
                }
                let estimate = estimate + output_limit(estimate, s.config.tpm);
                let first = s
                    .jobs
                    .iter()
                    .filter(|(_, j)| !j.running && !s.offline.contains(&j.origin))
                    .min_by_key(|(id, j)| (Reverse(j.priority), **id))
                    .map(|(id, _)| *id);
                if s.paused || first != Some(id) {
                    None
                } else if s.window.len() >= s.config.rpm as usize
                    || s.window.iter().map(|r| r.tokens).sum::<u64>() + estimate
                        > u64::from(s.config.tpm)
                {
                    s.window.front().map(|r| r.when + minute)
                } else {
                    s.next += 1;
                    let reservation = s.next;
                    s.window.push_back(Reservation {
                        id: reservation,
                        when: now,
                        tokens: estimate,
                    });
                    s.jobs.get_mut(&id).unwrap().running = true;
                    (self.report)(s.status());
                    self.changed.send_replace(());
                    return Ok((s.config.clone(), reservation));
                }
            };
            if let Some(deadline) = wait {
                tokio::select! {_=changes.changed()=>{},_=tokio::time::sleep_until(deadline)=>{}}
            } else {
                let _ = changes.changed().await;
            }
        }
    }
    pub async fn execute(
        &self,
        db: &SqliteStorage,
        client: &reqwest::Client,
        key: Option<&str>,
        req: Request,
    ) -> Result<String, String> {
        self.execute_stream(db, client, key, req, None).await
    }
    pub async fn execute_stream(
        &self,
        db: &SqliteStorage,
        client: &reqwest::Client,
        key: Option<&str>,
        req: Request,
        sink: Option<stream::Sink<'_>>,
    ) -> Result<String, String> {
        if req.messages.is_empty() || req.model.trim().is_empty() {
            return Err("Missing messages or primary model".into());
        }
        if matches!(req.task_kind, TaskKind::SectionPolish) && req.polish_mode == PolishMode::Off {
            return Err("Section polish is disabled".into());
        }
        let endpoint = url::Url::parse(&req.endpoint).map_err(|_| "Invalid completion endpoint")?;
        if !matches!(endpoint.scheme(), "http" | "https")
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
        {
            return Err("Invalid completion endpoint".into());
        }
        let (cancel, mut cancelled) = watch::channel(false);
        let id = self.change(|s| {
            s.next += 1;
            let id = s.next;
            s.jobs.insert(
                id,
                Entry {
                    origin: endpoint.origin().ascii_serialization(),
                    paper: req.paper_hash.clone(),
                    priority: req.priority,
                    request_id: req.request_id.clone(),
                    running: false,
                    cancel,
                },
            );
            id
        });
        let _job = Job {
            scheduler: self,
            id,
        };
        tokio::select! {biased;_=cancelled.changed()=>Err("Request cancelled".into()),result=self.run(db,client,key,&req,id,sink)=>result}
    }
    async fn run(
        &self,
        db: &SqliteStorage,
        client: &reqwest::Client,
        key: Option<&str>,
        req: &Request,
        id: u64,
        sink: Option<stream::Sink<'_>>,
    ) -> Result<String, String> {
        let prompt: u64 = req.messages.iter().map(|m| estimate(&m.content) + 4).sum();
        let mut retry = 0;
        let mut streaming = req.stream || sink.is_some();
        loop {
            let (config, reservation) = self.reserve(id, prompt).await?;
            let profile = match (req.task_kind, req.polish_mode) {
                (TaskKind::DeepExplain, _) | (TaskKind::SectionPolish, PolishMode::Strong) => {
                    &config.strong_model
                }
                _ => &config.fast_model,
            };
            let model = if profile.trim().is_empty() {
                req.model.trim()
            } else {
                profile.trim()
            };
            let mut body = serde_json::json!({"model":model,"messages":req.messages,"temperature":0.1,"stream":streaming,"max_tokens":output_limit(prompt,config.tpm)});
            if streaming {
                body["stream_options"] = serde_json::json!({"include_usage":true});
            }
            let mut post = client
                .post(&req.endpoint)
                .timeout(Duration::from_secs(60))
                .json(&body);
            if let Some(key) = key {
                post = post.bearer_auth(key);
            }
            let result = async {
                let res = post.send().await?;
                let status = res.status();
                if !status.is_success() {
                    return Ok((status, None));
                }
                Ok::<_, stream::ReadError>((
                    status,
                    Some(stream::completion(res, streaming, sink).await?),
                ))
            }
            .await;
            match result {
                Err(stream::ReadError::Network(e)) if e.is_connect() || e.is_timeout() => {
                    if let Some(send) = sink {
                        send("");
                    }
                    self.change(|s| {
                        s.offline.insert(s.jobs[&id].origin.clone());
                        s.window.retain(|r| r.id != reservation);
                        s.jobs.get_mut(&id).unwrap().running = false;
                    });
                }
                Ok((status, None)) if streaming && matches!(status.as_u16(), 400 | 415 | 422) => {
                    streaming = false;
                    self.change(|s| s.jobs.get_mut(&id).unwrap().running = false);
                }
                Err(stream::ReadError::Invalid(message)) => return Err(message.into()),
                Err(_) => return Err("Invalid completion response".into()),
                Ok((status, _))
                    if (status.as_u16() == 429 || status.is_server_error()) && retry < 4 =>
                {
                    let delay = (500_u64 << retry) + rand::random::<u8>() as u64;
                    retry += 1;
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    self.change(|s| s.jobs.get_mut(&id).unwrap().running = false);
                }
                Ok((status, None)) => return Err(format!("Completion HTTP {}", status.as_u16())),
                Ok((_, Some(body))) => {
                    let content = body
                        .pointer("/choices/0/message/content")
                        .or_else(|| body.pointer("/message/content"))
                        .or_else(|| body.get("response"))
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .ok_or("Empty completion")?;
                    let input = body
                        .pointer("/usage/prompt_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(prompt);
                    let output = body
                        .pointer("/usage/completion_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or_else(|| estimate(content));
                    self.change(|s| {
                        if let Some(r) = s.window.iter_mut().find(|r| r.id == reservation) {
                            r.tokens = input.saturating_add(output);
                        }
                    });
                    let rates = if model == config.strong_model.trim() {
                        (
                            config
                                .strong_input_usd_per_million
                                .unwrap_or(config.input_usd_per_million),
                            config
                                .strong_output_usd_per_million
                                .unwrap_or(config.output_usd_per_million),
                        )
                    } else {
                        (config.input_usd_per_million, config.output_usd_per_million)
                    };
                    let cost = (input as f64 * rates.0 + output as f64 * rates.1) / 1e6;
                    if db
                        .record_usage(
                            req,
                            model,
                            Usage {
                                prompt_tokens: input,
                                completion_tokens: output,
                                estimated_cost_usd: cost,
                            },
                        )
                        .is_err()
                    {
                        self.change(|s| s.usage_write_failures += 1);
                    }
                    return Ok(content.to_string());
                }
            }
        }
    }
}
