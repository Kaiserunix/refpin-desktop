use super::{LayoutParserBackend, PageParseRequest};
use crate::schema::{ExternalParserPreset, LayoutEngineKind, ParsedPageLayoutDto};
use crate::{BackendError, BackendResult};

pub struct ExternalLayoutApiParser {
    preset: ExternalParserPreset,
    endpoint: String,
}

impl ExternalLayoutApiParser {
    pub fn new(preset: ExternalParserPreset, endpoint: impl Into<String>) -> Self {
        Self {
            preset,
            endpoint: endpoint.into(),
        }
    }

    pub fn preset(&self) -> ExternalParserPreset {
        self.preset
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }
}

impl LayoutParserBackend for ExternalLayoutApiParser {
    fn kind(&self) -> LayoutEngineKind {
        LayoutEngineKind::ExternalApi
    }

    fn version(&self) -> &str {
        "external-api-stub-v1"
    }

    fn is_ready(&self) -> bool {
        !self.endpoint.trim().is_empty()
    }

    fn parse_page(&self, _request: &PageParseRequest) -> BackendResult<ParsedPageLayoutDto> {
        Err(BackendError::NotImplemented("parser::external_api"))
    }
}
