pub mod external_api;
pub mod onnx_doclayout;

use crate::schema::{LayoutEngineKind, ParsedPageLayoutDto};
use crate::BackendResult;

#[derive(Debug, Clone)]
pub struct PageParseRequest {
    pub paper_hash: String,
    pub page_number: u32,
    pub page_png_bytes: Vec<u8>,
    pub page_width_pt: f32,
    pub page_height_pt: f32,
}

pub trait LayoutParserBackend: Send + Sync {
    fn kind(&self) -> LayoutEngineKind;
    fn version(&self) -> &str;
    fn is_ready(&self) -> bool;
    fn parse_page(&self, request: &PageParseRequest) -> BackendResult<ParsedPageLayoutDto>;
}
