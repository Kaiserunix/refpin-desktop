use crate::schema::{CloudSyncConfigDto, SyncReportDto};
use crate::BackendResult;
use std::path::Path;

pub trait SyncEngine: Send + Sync {
    fn export_atomic_snapshot(&self, db_path: &Path, out_path: &Path) -> BackendResult<()>;
    fn sync_now(&self, db_path: &Path, config: &CloudSyncConfigDto) -> BackendResult<SyncReportDto>;
    fn probe_remote(&self, config: &CloudSyncConfigDto) -> BackendResult<()>;
}
