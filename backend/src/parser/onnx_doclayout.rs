use super::{LayoutParserBackend, PageParseRequest};
use crate::schema::{LayoutEngineKind, ParsedPageLayoutDto};
use crate::{BackendError, BackendResult};
use std::path::PathBuf;

pub struct OnnxDocLayoutParser {
    model_path: PathBuf,
}

impl OnnxDocLayoutParser {
    pub fn new(model_path: PathBuf) -> Self {
        Self { model_path }
    }

    pub fn model_path(&self) -> &PathBuf {
        &self.model_path
    }
}

impl LayoutParserBackend for OnnxDocLayoutParser {
    fn kind(&self) -> LayoutEngineKind {
        LayoutEngineKind::LocalOnnx
    }

    fn version(&self) -> &str {
        "doclayout-yolo-onnx-stub-v1"
    }

    fn is_ready(&self) -> bool {
        self.model_path.is_file()
    }

    fn parse_page(&self, _request: &PageParseRequest) -> BackendResult<ParsedPageLayoutDto> {
        Err(BackendError::NotImplemented("parser::onnx_doclayout"))
    }
}
