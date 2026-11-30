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
pub type Sink<'a> = &'a (dyn Fn(&str) + Send + Sync);

pub(super) enum ReadError {
    Network(reqwest::Error),
    Invalid(&'static str),
}
impl From<reqwest::Error> for ReadError {
    fn from(error: reqwest::Error) -> Self {
        Self::Network(error)
    }
}
pub(super) async fn completion(
    mut response: reqwest::Response,
    requested_stream: bool,
    sink: Option<Sink<'_>>,
) -> Result<serde_json::Value, ReadError> {
    use serde_json::{json, Value};
    const MAX: usize = 32 * 1024 * 1024;
    let streaming = requested_stream
        && !response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| {
                v.split(';')
                    .next()
                    .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
            });
    let mut pending = Vec::new();
    let mut total = 0;
    let mut text = String::new();
    let mut usage = Value::Null;
    let mut finished = false;
    let mut line = |bytes: &[u8]| -> Result<bool, ReadError> {
        let line = std::str::from_utf8(bytes)
            .map_err(|_| ReadError::Invalid("Invalid response encoding"))?;
        let payload = line.trim().strip_prefix("data:").unwrap_or(line).trim();
        if payload.starts_with('{') {
            let v = serde_json::from_str::<Value>(payload)
                .map_err(|_| ReadError::Invalid("Invalid completion frame"))?;
            if !v["error"].is_null() {
                return Err(ReadError::Invalid(
                    "Completion provider reported a stream error",
                ));
            }
            if !v["usage"].is_null() {
                usage = v["usage"].clone();
            }
            if let Some(reason) = v
                .pointer("/choices/0/finish_reason")
                .and_then(Value::as_str)
            {
                if reason == "length" || reason == "content_filter" {
                    return Err(ReadError::Invalid("Incomplete completion"));
                }
                finished = true;
            }
            finished |= v["done"].as_bool() == Some(true)
                || (!line.trim().starts_with("data:")
                    && v.get("done").is_none()
                    && extract_json_delta(&v).is_some()
                    && v.pointer("/choices/0/delta").is_none());
        }
        match parse_sse_line_delta(line) {
            SseLineAction::Delta(delta) => {
                text.push_str(&delta);
                if let Some(send) = sink {
                    send(&delta);
                }
            }
            SseLineAction::Done => {
                finished = true;
                return Ok(true);
            }
            SseLineAction::Ignore => {}
        }
        Ok(false)
    };
    'body: while let Some(chunk) = response.chunk().await? {
        total += chunk.len();
        if total > MAX {
            return Err(ReadError::Invalid("Completion response too large"));
        }
        pending.extend_from_slice(&chunk);
        if streaming {
            let mut start = 0;
            for (i, &b) in pending.iter().enumerate() {
                if b == b'\n' {
                    if line(&pending[start..i])? {
                        pending.clear();
                        break 'body;
                    }
                    start = i + 1;
                }
            }
            pending.drain(..start);
        }
    }
    if streaming {
        if !pending.is_empty() {
            line(&pending)?;
        }
        if !finished {
            return Err(ReadError::Invalid(
                "Completion stream ended before its final frame",
            ));
        }
        return Ok(json!({"response":text,"usage":usage}));
    }
    let value: Value = serde_json::from_slice(&pending)
        .map_err(|_| ReadError::Invalid("Invalid completion JSON"))?;
    if matches!(
        value
            .pointer("/choices/0/finish_reason")
            .and_then(Value::as_str),
        Some("length" | "content_filter")
    ) {
        return Err(ReadError::Invalid("Incomplete completion"));
    }
    if let (Some(send), Some(content)) = (sink, extract_json_delta(&value)) {
        send(&content);
    }
    Ok(value)
}
