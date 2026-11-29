use crate::schema::{FullTextSearchHitDto, PaperTermRecordDto};
use crate::BackendResult;

pub trait PaperTermsStore: Send + Sync {
    fn list_paper_terms(&self, paper_hash: &str) -> BackendResult<Vec<PaperTermRecordDto>>;
    fn upsert_paper_term(&self, record: &PaperTermRecordDto) -> BackendResult<()>;
    fn delete_paper_term(&self, paper_hash: &str, term: &str) -> BackendResult<()>;
}

pub trait FullTextSearchStore: Send + Sync {
    fn reindex_paper(&self, paper_hash: &str) -> BackendResult<()>;
    fn search_library(
        &self,
        query: &str,
        limit: usize,
    ) -> BackendResult<Vec<FullTextSearchHitDto>>;
}
