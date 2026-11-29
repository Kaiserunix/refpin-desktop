use crate::schema::PdfCacheStatsDto;
use crate::BackendResult;
use std::path::Path;

pub const DEFAULT_MAX_PDF_CACHE_BYTES: u64 = 512 * 1024 * 1024;

pub trait PdfCacheManager: Send + Sync {
    fn stats(&self, cache_dir: &Path, max_bytes: u64) -> BackendResult<PdfCacheStatsDto>;
    fn enforce_lru_limit(&self, cache_dir: &Path, max_bytes: u64) -> BackendResult<u64>;
    fn clear_all(&self, cache_dir: &Path) -> BackendResult<u64>;
}
