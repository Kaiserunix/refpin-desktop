use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Local,
    Ollama,
    Openai,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct EmbeddingConfig {
    pub provider: Provider,
    pub endpoint: String,
    pub model: String,
}
impl Default for EmbeddingConfig {
    fn default() -> Self {
        Self {
            provider: Provider::Local,
            endpoint: "http://127.0.0.1:11434".into(),
            model: "nomic-embed-text".into(),
        }
    }
}
impl EmbeddingConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.provider == Provider::Local && self.endpoint.is_empty() && self.model.is_empty() {
            return Ok(());
        }
        let url = url::Url::parse(&self.endpoint).map_err(|_| "Invalid embedding endpoint")?;
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || self.model.trim().is_empty()
        {
            return Err("Invalid embedding configuration".into());
        }
        Ok(())
    }
    pub(crate) fn identity(&self) -> String {
        json!([
            self.provider,
            self.endpoint.trim_end_matches('/'),
            self.model
        ])
        .to_string()
    }
    pub async fn embed(
        &self,
        client: &reqwest::Client,
        key: Option<&str>,
        texts: &[String],
    ) -> Result<Vec<Vec<f32>>, String> {
        if self.provider == Provider::Local || texts.is_empty() {
            return Ok(vec![]);
        }
        self.validate()?;
        let base = self.endpoint.trim_end_matches('/');
        let post = |url: String, body: Value| {
            let mut request = client
                .post(url)
                .timeout(Duration::from_secs(12))
                .json(&body);
            if self.provider == Provider::Openai {
                if let Some(key) = key {
                    request = request.bearer_auth(key);
                }
            }
            request.send()
        };
        let mut vectors: Vec<Vec<f32>> = Vec::new();
        match self.provider {
            Provider::Local => unreachable!(),
            Provider::Ollama => {
                let base = base.trim_end_matches("/v1");
                let response = post(
                    format!("{base}/api/embed"),
                    json!({"model":self.model,"input":texts}),
                )
                .await
                .map_err(|_| "Embedding service unavailable")?;
                if matches!(response.status().as_u16(), 404 | 405) {
                    for text in texts {
                        let body: Value = post(
                            format!("{base}/api/embeddings"),
                            json!({"model":self.model,"prompt":text}),
                        )
                        .await
                        .map_err(|_| "Embedding service unavailable")?
                        .error_for_status()
                        .map_err(|_| "Embedding request failed")?
                        .json()
                        .await
                        .map_err(|_| "Invalid embedding response")?;
                        vectors.push(
                            serde_json::from_value(body["embedding"].clone())
                                .map_err(|_| "Invalid vector")?,
                        );
                    }
                } else {
                    let body: Value = response
                        .error_for_status()
                        .map_err(|_| "Embedding request failed")?
                        .json()
                        .await
                        .map_err(|_| "Invalid embedding response")?;
                    vectors = serde_json::from_value(body["embeddings"].clone())
                        .map_err(|_| "Invalid vectors")?;
                }
            }
            Provider::Openai => {
                let url = if base.ends_with("/embeddings") {
                    base.to_owned()
                } else if base.ends_with("/v1") {
                    format!("{base}/embeddings")
                } else {
                    format!("{base}/v1/embeddings")
                };
                #[derive(Deserialize)]
                struct Item {
                    index: usize,
                    embedding: Vec<f32>,
                }
                #[derive(Deserialize)]
                struct Reply {
                    data: Vec<Item>,
                }
                let mut reply: Reply = post(url, json!({"model":self.model,"input":texts}))
                    .await
                    .map_err(|_| "Embedding service unavailable")?
                    .error_for_status()
                    .map_err(|_| "Embedding request failed")?
                    .json()
                    .await
                    .map_err(|_| "Invalid embedding response")?;
                reply.data.sort_by_key(|item| item.index);
                for (i, item) in reply.data.into_iter().enumerate() {
                    if item.index != i {
                        return Err("Invalid embedding index".into());
                    }
                    vectors.push(item.embedding);
                }
            }
        }
        if vectors.len() != texts.len()
            || vectors.iter().any(|v| {
                v.is_empty()
                    || v.len() > 65536
                    || v.len() != vectors[0].len()
                    || v.iter().any(|x| !x.is_finite())
            })
        {
            return Err("Invalid vector dimensions".into());
        }
        Ok(vectors)
    }
}
