use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayoutEngineKind {
    Builtin,
    LocalOnnx,
    ExternalApi,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExternalParserPreset {
    Mineru,
    Babeldoc,
    Docling,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutParserConfigDto {
    pub engine: LayoutEngineKind,
    pub onnx_model_ready: bool,
    pub external_preset: ExternalParserPreset,
    pub external_endpoint: String,
    pub auto_suggest_complex_pages: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloudSyncMode {
    Off,
    Folder,
    Webdav,
    S3,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct S3Config {
    pub endpoint: String,
    pub bucket: String,
    pub region: String,
    pub prefix: String,
    pub path_style: bool,
}
impl Default for S3Config {
    fn default() -> Self {
        Self {
            endpoint: String::new(),
            bucket: String::new(),
            region: "auto".into(),
            prefix: String::new(),
            path_style: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncConfigDto {
    #[serde(default)]
    pub s3: S3Config,
    pub mode: CloudSyncMode,
    pub folder_path: String,
    pub webdav_url: String,
    pub webdav_username: String,
    pub encrypt_e2e: bool,
    pub sync_notes: bool,
    pub sync_translations: bool,
    pub sync_pdf_cache: bool,
    pub last_synced_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedRectDto {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VisualZoneKind {
    Figure,
    Chart,
    Table,
    Equation,
    Algorithm,
    Heading,
    Body,
    Caption,
    Footnote,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedLayoutZoneDto {
    pub kind: VisualZoneKind,
    pub rect: NormalizedRectDto,
    pub confidence: f32,
    pub label: Option<String>,
    pub text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedPageLayoutDto {
    pub paper_hash: String,
    pub page_number: u32,
    pub engine: LayoutEngineKind,
    pub engine_version: String,
    pub zones: Vec<ParsedLayoutZoneDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperTermRecordDto {
    pub paper_hash: String,
    pub term: String,
    pub translation: String,
    pub locked: bool,
    pub updated_at: i64,
    #[serde(default)]
    pub origin: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FullTextSearchHitDto {
    pub paper_hash: String,
    pub file_name: String,
    pub source_kind: String,
    pub page_number: Option<u32>,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReportDto {
    pub mode: CloudSyncMode,
    pub synced_at: i64,
    pub papers_merged: usize,
    pub terms_merged: usize,
    pub translations_merged: usize,
    pub conflicts_resolved: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfCacheStatsDto {
    pub file_count: usize,
    pub total_bytes: u64,
    pub max_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScholarSource {
    Openalex,
    SemanticScholar,
    Arxiv,
    Crossref,
    Unpaywall,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScholarSortMode {
    #[default]
    Relevance,
    Citations,
    Newest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScholarSearchMode {
    #[default]
    Auto,
    Keywords,
    Doi,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScholarSearchRequestDto {
    pub query: String,
    #[serde(default)]
    pub mode: ScholarSearchMode,
    #[serde(default)]
    pub sort: ScholarSortMode,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub contact_email: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScholarPaperHitDto {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub year: Option<u16>,
    pub venue: Option<String>,
    pub cited_by_count: Option<u64>,
    pub doi: Option<String>,
    pub arxiv_id: Option<String>,
    pub open_access_pdf_url: Option<String>,
    pub landing_url: Option<String>,
    pub abstract_snippet: Option<String>,
    pub bibtex: String,
    pub sources: Vec<ScholarSource>,
    pub relevance_score: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScholarSourceStatusDto {
    pub source: ScholarSource,
    pub ok: bool,
    pub hit_count: usize,
    pub rate_limited: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScholarSearchResponseDto {
    pub query: String,
    pub mode: ScholarSearchMode,
    pub hits: Vec<ScholarPaperHitDto>,
    pub source_statuses: Vec<ScholarSourceStatusDto>,
    pub from_cache: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScholarOaResolutionDto {
    pub doi: String,
    pub open_access_pdf_url: Option<String>,
    pub landing_url: Option<String>,
    pub source: Option<ScholarSource>,
    pub is_oa: bool,
    pub from_cache: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcademicSearchConfigDto {
    pub enabled: bool,
    pub contact_email: String,
    pub ezproxy_prefix: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dto_camel_case_roundtrip_matches_frontend_contract() {
        let cfg = LayoutParserConfigDto {
            engine: LayoutEngineKind::ExternalApi,
            onnx_model_ready: false,
            external_preset: ExternalParserPreset::Babeldoc,
            external_endpoint: "http://127.0.0.1:8080".to_string(),
            auto_suggest_complex_pages: true,
        };
        let json = serde_json::to_string(&cfg).expect("serialize layout cfg");
        assert!(json.contains("\"engine\":\"external_api\""));
        assert!(json.contains("\"externalPreset\":\"babeldoc\""));
        assert!(json.contains("\"autoSuggestComplexPages\":true"));
        let decoded: LayoutParserConfigDto = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(decoded, cfg);
    }

    #[test]
    fn sync_config_never_serializes_secret_password_field() {
        let cfg = CloudSyncConfigDto {
            mode: CloudSyncMode::Webdav,
            s3: Default::default(),
            folder_path: String::new(),
            webdav_url: "https://dav.example.com/refpin/".to_string(),
            webdav_username: "reader".to_string(),
            encrypt_e2e: true,
            sync_notes: true,
            sync_translations: true,
            sync_pdf_cache: false,
            last_synced_at: Some(1_735_000_000_000),
        };
        let json = serde_json::to_string(&cfg).expect("serialize sync cfg");
        assert!(!json.contains("password"));
        assert!(json.contains("\"encryptE2e\":true"));
    }
}
