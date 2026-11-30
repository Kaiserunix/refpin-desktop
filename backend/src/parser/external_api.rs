use super::{
    validate_http_url, validate_response_peer, LayoutParserBackend, PageParseRequest, SsrfPolicy,
};
use crate::credentials::{CredentialSlot, CredentialVault};
use crate::schema::{
    ExternalParserPreset, LayoutEngineKind, NormalizedRectDto, ParsedLayoutZoneDto,
    ParsedPageLayoutDto, VisualZoneKind,
};
use crate::{BackendError, BackendResult};
use base64::Engine;
use reqwest::blocking::{Client, Response};
use reqwest::redirect::Policy;
use serde_json::{json, Value};
use std::io::Read;
use std::sync::Arc;
use std::time::Duration;

pub const MAX_JSON_RESPONSE_BYTES: usize = 32 * 1024 * 1024;

pub struct ExternalLayoutApiParser {
    preset: ExternalParserPreset,
    endpoint: String,
    vault: Option<Arc<dyn CredentialVault>>,
}

impl ExternalLayoutApiParser {
    pub fn new(preset: ExternalParserPreset, endpoint: impl Into<String>) -> Self {
        Self {
            preset,
            endpoint: endpoint.into(),
            vault: None,
        }
    }

    pub fn with_vault(mut self, vault: Arc<dyn CredentialVault>) -> Self {
        self.vault = Some(vault);
        self
    }

    pub fn preset(&self) -> ExternalParserPreset {
        self.preset
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    fn request_payload(&self, request: &PageParseRequest) -> Value {
        let preset = match self.preset {
            ExternalParserPreset::Mineru => "mineru",
            ExternalParserPreset::Babeldoc => "babeldoc",
            ExternalParserPreset::Docling => "docling",
            ExternalParserPreset::Custom => "custom",
        };
        json!({
            "preset": preset,
            "paperHash": request.paper_hash,
            "pageNumber": request.page_number,
            "pageWidthPt": request.page_width_pt,
            "pageHeightPt": request.page_height_pt,
            "imageBase64": base64::engine::general_purpose::STANDARD.encode(&request.page_png_bytes)
        })
    }
}

impl LayoutParserBackend for ExternalLayoutApiParser {
    fn kind(&self) -> LayoutEngineKind {
        LayoutEngineKind::ExternalApi
    }

    fn version(&self) -> &str {
        match self.preset {
            ExternalParserPreset::Mineru => "external-mineru-v1",
            ExternalParserPreset::Babeldoc => "external-babeldoc-v1",
            ExternalParserPreset::Docling => "external-docling-v1",
            ExternalParserPreset::Custom => "external-custom-v1",
        }
    }

    fn is_ready(&self) -> bool {
        validate_http_url(
            &self.endpoint,
            SsrfPolicy::StrictExternal {
                allow_direct_loopback: true,
            },
        )
        .is_ok()
    }

    fn parse_page(&self, request: &PageParseRequest) -> BackendResult<ParsedPageLayoutDto> {
        if request.paper_hash.trim().is_empty() {
            return Err(BackendError::InvalidInput(
                "paper hash must not be blank".to_string(),
            ));
        }
        if request.page_png_bytes.is_empty() {
            return Err(BackendError::InvalidInput(
                "page image must not be empty".to_string(),
            ));
        }
        let policy = SsrfPolicy::StrictExternal {
            allow_direct_loopback: true,
        };
        let endpoint = validate_http_url(&self.endpoint, policy)?;
        let client = Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .resolve_to_addrs(&endpoint.host, &endpoint.addrs)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|error| {
                BackendError::Network(format!("build parser client: {}", error.without_url()))
            })?;
        let mut builder = client
            .post(endpoint.url.clone())
            .json(&self.request_payload(request));
        if let Some(token) = self
            .vault
            .as_ref()
            .map(|vault| vault.get_secret(CredentialSlot::ExternalParserToken))
            .transpose()?
            .flatten()
            .and_then(|token| {
                let token = token.trim();
                (!token.is_empty()).then(|| token.to_string())
            })
        {
            builder = builder.bearer_auth(token);
        }
        let response = builder.send().map_err(|error| {
            BackendError::Network(format!("call layout parser: {}", error.without_url()))
        })?;
        validate_response_peer(&endpoint, response.remote_addr(), policy)?;
        if response.status().is_redirection() {
            return Err(BackendError::Security(
                "layout parser redirected".to_string(),
            ));
        }
        if !response.status().is_success() {
            return Err(BackendError::Network(format!(
                "layout parser returned HTTP {}",
                response.status().as_u16()
            )));
        }
        let body = read_limited_response(response)?;
        let value: Value = serde_json::from_slice(&body).map_err(|error| {
            BackendError::InvalidInput(format!("parse layout response: {error}"))
        })?;
        let zones = parse_zones(&value)?;
        Ok(ParsedPageLayoutDto {
            paper_hash: request.paper_hash.clone(),
            page_number: request.page_number,
            engine: LayoutEngineKind::ExternalApi,
            engine_version: self.version().to_string(),
            zones,
        })
    }
}

fn read_limited_response(mut response: Response) -> BackendResult<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_JSON_RESPONSE_BYTES as u64)
    {
        return Err(BackendError::Network(
            "layout parser response exceeds 32 MiB".to_string(),
        ));
    }
    let mut body = Vec::new();
    response
        .by_ref()
        .take(MAX_JSON_RESPONSE_BYTES as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|_| BackendError::Network("read layout response".to_string()))?;
    if body.len() > MAX_JSON_RESPONSE_BYTES {
        return Err(BackendError::Network(
            "layout parser response exceeds 32 MiB".to_string(),
        ));
    }
    Ok(body)
}

fn parse_zones(value: &Value) -> BackendResult<Vec<ParsedLayoutZoneDto>> {
    let zone_values = value
        .as_array()
        .or_else(|| value.get("zones").and_then(Value::as_array))
        .or_else(|| value.pointer("/data/zones").and_then(Value::as_array))
        .or_else(|| value.pointer("/pages/0/zones").and_then(Value::as_array))
        .ok_or_else(|| BackendError::InvalidInput("layout response has no zones array".into()))?;
    zone_values
        .iter()
        .map(parse_zone)
        .filter_map(|result| match result {
            Ok(Some(zone)) => Some(Ok(zone)),
            Ok(None) => None,
            Err(error) => Some(Err(error)),
        })
        .collect()
}

fn parse_zone(value: &Value) -> BackendResult<Option<ParsedLayoutZoneDto>> {
    let object = value
        .as_object()
        .ok_or_else(|| BackendError::InvalidInput("layout zone must be an object".into()))?;
    let kind_text = object
        .get("kind")
        .or_else(|| object.get("type"))
        .or_else(|| object.get("label"))
        .and_then(Value::as_str)
        .unwrap_or("body");
    let kind = parse_kind(kind_text);
    let rect_value = object.get("rect").unwrap_or(value);
    let rect = if let Some(array) = object.get("bbox").and_then(Value::as_array) {
        if array.len() != 4 {
            return Err(BackendError::InvalidInput(
                "layout zone bbox must contain four numbers".into(),
            ));
        }
        NormalizedRectDto {
            x: number(&array[0], "bbox x1")?,
            y: number(&array[1], "bbox y1")?,
            width: number(&array[2], "bbox x2")? - number(&array[0], "bbox x1")?,
            height: number(&array[3], "bbox y2")? - number(&array[1], "bbox y1")?,
        }
    } else {
        NormalizedRectDto {
            x: field_number(rect_value, "x")?,
            y: field_number(rect_value, "y")?,
            width: field_number(rect_value, "width")?,
            height: field_number(rect_value, "height")?,
        }
    };
    let Some(rect) = clamp_rect(rect) else {
        return Ok(None);
    };
    let confidence = object
        .get("confidence")
        .or_else(|| object.get("score"))
        .and_then(Value::as_f64)
        .unwrap_or(1.0)
        .clamp(0.0, 1.0) as f32;
    Ok(Some(ParsedLayoutZoneDto {
        kind,
        rect,
        confidence,
        label: object
            .get("label")
            .and_then(Value::as_str)
            .map(str::to_string),
        text: object
            .get("text")
            .and_then(Value::as_str)
            .map(str::to_string),
    }))
}

fn field_number(value: &Value, key: &str) -> BackendResult<f64> {
    value
        .get(key)
        .ok_or_else(|| BackendError::InvalidInput(format!("layout zone rect has no {key}")))
        .and_then(|value| number(value, key))
}

fn number(value: &Value, label: &str) -> BackendResult<f64> {
    value
        .as_f64()
        .filter(|value| value.is_finite())
        .ok_or_else(|| BackendError::InvalidInput(format!("layout zone {label} is not a number")))
}

fn clamp_rect(rect: NormalizedRectDto) -> Option<NormalizedRectDto> {
    let x1 = rect.x.clamp(0.0, 1.0);
    let y1 = rect.y.clamp(0.0, 1.0);
    let x2 = (rect.x + rect.width).clamp(x1, 1.0);
    let y2 = (rect.y + rect.height).clamp(y1, 1.0);
    let rect = NormalizedRectDto {
        x: x1,
        y: y1,
        width: x2 - x1,
        height: y2 - y1,
    };
    (rect.width > 0.0 && rect.height > 0.0).then_some(rect)
}

fn parse_kind(value: &str) -> VisualZoneKind {
    match value
        .trim()
        .to_ascii_lowercase()
        .replace(['-', ' '], "_")
        .as_str()
    {
        "figure" | "image" | "picture" => VisualZoneKind::Figure,
        "chart" | "plot" => VisualZoneKind::Chart,
        "table" => VisualZoneKind::Table,
        "equation" | "formula" | "isolate_formula" => VisualZoneKind::Equation,
        "algorithm" | "code" => VisualZoneKind::Algorithm,
        "heading" | "header" | "title" | "section_title" => VisualZoneKind::Heading,
        "caption" | "figure_caption" | "table_caption" | "formula_caption" => {
            VisualZoneKind::Caption
        }
        "footnote" | "table_footnote" | "abandon" => VisualZoneKind::Footnote,
        _ => VisualZoneKind::Body,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::InMemoryCredentialVault;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn ssrf_policy_blocks_private_and_special_hosts_but_allows_loopback() {
        let policy = SsrfPolicy::StrictExternal {
            allow_direct_loopback: true,
        };
        for endpoint in [
            "http://10.0.0.1/",
            "http://172.16.0.1/",
            "http://192.168.1.1/",
            "http://100.64.0.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://service.internal/",
        ] {
            assert!(validate_http_url(endpoint, policy).is_err(), "{endpoint}");
        }
        assert!(validate_http_url("http://127.0.0.1:8000/", policy).is_ok());
        assert!(validate_http_url("http://localhost:8000/", policy).is_ok());
        assert!(validate_http_url("http://[::1]:8000/", policy).is_ok());
    }

    #[test]
    fn sends_preset_and_auth_and_parses_clamped_zones() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = vec![0_u8; 16 * 1024];
            let count = stream.read(&mut buffer).unwrap();
            let request = String::from_utf8_lossy(&buffer[..count]);
            assert!(request
                .to_ascii_lowercase()
                .contains("authorization: bearer token-123"));
            assert!(request.contains("\"preset\":\"mineru\""));
            let body = r#"{"zones":[{"kind":"figure","rect":{"x":-0.2,"y":0.1,"width":1.5,"height":1.2},"confidence":0.9,"text":"diagram"}]}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            )
            .unwrap();
        });
        let vault = Arc::new(InMemoryCredentialVault::new());
        vault
            .set_secret(CredentialSlot::ExternalParserToken, "token-123")
            .unwrap();
        let parser = ExternalLayoutApiParser::new(
            ExternalParserPreset::Mineru,
            format!("http://{address}/parse"),
        )
        .with_vault(vault);
        let layout = parser
            .parse_page(&PageParseRequest {
                paper_hash: "paper".into(),
                page_number: 2,
                page_png_bytes: vec![1, 2, 3],
                page_width_pt: 100.0,
                page_height_pt: 200.0,
            })
            .unwrap();
        server.join().unwrap();
        assert_eq!(layout.zones.len(), 1);
        assert_eq!(layout.zones[0].rect.x, 0.0);
        assert_eq!(layout.zones[0].rect.width, 1.0);
        assert_eq!(layout.zones[0].rect.height, 0.9);
    }

    #[test]
    fn malformed_response_is_rejected() {
        assert!(parse_zones(&json!({"unexpected": []})).is_err());
        assert!(parse_zone(&json!({"kind": "table", "bbox": [1, 2]})).is_err());
    }

    #[test]
    fn oversized_response_is_rejected_from_content_length() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0_u8; 4096];
            let _ = stream.read(&mut buffer).unwrap();
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                MAX_JSON_RESPONSE_BYTES + 1
            )
            .unwrap();
        });
        let parser = ExternalLayoutApiParser::new(
            ExternalParserPreset::Custom,
            format!("http://{address}/parse"),
        );
        let error = parser
            .parse_page(&PageParseRequest {
                paper_hash: "paper".into(),
                page_number: 1,
                page_png_bytes: vec![1],
                page_width_pt: 1.0,
                page_height_pt: 1.0,
            })
            .unwrap_err();
        server.join().unwrap();
        assert!(matches!(error, BackendError::Network(_)));
    }

    #[test]
    fn oversized_streamed_response_body_is_rejected() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0_u8; 4096];
            let _ = stream.read(&mut buffer).unwrap();
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n")
                .unwrap();
            stream
                .write_all(&vec![b'x'; MAX_JSON_RESPONSE_BYTES + 1])
                .unwrap();
        });
        let parser = ExternalLayoutApiParser::new(
            ExternalParserPreset::Custom,
            format!("http://{address}/parse"),
        );
        let error = parser
            .parse_page(&PageParseRequest {
                paper_hash: "paper".into(),
                page_number: 1,
                page_png_bytes: vec![1],
                page_width_pt: 1.0,
                page_height_pt: 1.0,
            })
            .unwrap_err();
        server.join().unwrap();
        assert!(matches!(
            error,
            BackendError::Network(_) | BackendError::Io(_)
        ));
    }

    #[test]
    fn redirect_is_rejected_and_is_ready_checks_endpoint() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0_u8; 1024];
            let _ = stream.read(&mut buffer).unwrap();
            write!(
                stream,
                "HTTP/1.1 302 Found\r\nLocation: http://example.com/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
        });
        let parser = ExternalLayoutApiParser::new(
            ExternalParserPreset::Custom,
            format!("http://{address}/parse"),
        );
        assert!(parser.is_ready());
        let error = parser
            .parse_page(&PageParseRequest {
                paper_hash: "paper".into(),
                page_number: 1,
                page_png_bytes: vec![1],
                page_width_pt: 1.0,
                page_height_pt: 1.0,
            })
            .unwrap_err();
        server.join().unwrap();
        assert!(matches!(error, BackendError::Security(_)));
        assert!(
            !ExternalLayoutApiParser::new(ExternalParserPreset::Custom, "file:///x").is_ready()
        );
    }

    #[test]
    fn degenerate_off_page_rects_are_filtered() {
        let zones = parse_zones(&json!({
            "zones": [
                {"rect":{"x":2.0,"y":2.0,"width":1.0,"height":1.0}},
                {"rect":{"x":0.1,"y":0.2,"width":0.3,"height":0.4}}
            ]
        }))
        .unwrap();
        assert_eq!(zones.len(), 1);
        assert!((zones[0].rect.width - 0.3).abs() < f64::EPSILON);
    }
}
