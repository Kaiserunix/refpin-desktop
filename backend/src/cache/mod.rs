use crate::schema::PdfCacheStatsDto;
use crate::{BackendError, BackendResult};
use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub const DEFAULT_MAX_PDF_CACHE_BYTES: u64 = 512 * 1024 * 1024;

pub trait PdfCacheManager: Send + Sync {
    fn stats(&self, cache_dir: &Path, max_bytes: u64) -> BackendResult<PdfCacheStatsDto>;
    fn enforce_lru_limit(&self, cache_dir: &Path, max_bytes: u64) -> BackendResult<u64>;
    fn clear_all(&self, cache_dir: &Path) -> BackendResult<u64>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct DiskPdfCacheManager;

impl DiskPdfCacheManager {
    pub fn new() -> Self {
        Self
    }
}

impl PdfCacheManager for DiskPdfCacheManager {
    fn stats(&self, cache_dir: &Path, max_bytes: u64) -> BackendResult<PdfCacheStatsDto> {
        let files = scan_cache(cache_dir, true)?;
        Ok(PdfCacheStatsDto {
            file_count: files.len(),
            total_bytes: files
                .iter()
                .fold(0u64, |total, file| total.saturating_add(file.bytes)),
            max_bytes,
        })
    }

    fn enforce_lru_limit(&self, cache_dir: &Path, max_bytes: u64) -> BackendResult<u64> {
        let mut files = scan_cache(cache_dir, true)?;
        let mut total = files
            .iter()
            .fold(0u64, |total, file| total.saturating_add(file.bytes));
        if total <= max_bytes {
            return Ok(0);
        }
        sort_by_lru(&mut files);
        let mut freed = 0_u64;
        for file in files {
            if total <= max_bytes {
                break;
            }
            remove_file_if_present(&file.path, "remove cached PDF")?;
            total = total.saturating_sub(file.bytes);
            freed = freed.saturating_add(file.bytes);
        }
        Ok(freed)
    }

    fn clear_all(&self, cache_dir: &Path) -> BackendResult<u64> {
        let files = scan_cache(cache_dir, true)?;
        let mut freed = 0_u64;
        for file in files {
            remove_file_if_present(&file.path, "remove cached PDF")?;
            freed = freed.saturating_add(file.bytes);
        }
        Ok(freed)
    }
}

struct CachedPdf {
    path: PathBuf,
    bytes: u64,
    last_used: SystemTime,
}

fn scan_cache(cache_dir: &Path, remove_temporary: bool) -> BackendResult<Vec<CachedPdf>> {
    let directory_metadata = match std::fs::symlink_metadata(cache_dir) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => {
            return Err(BackendError::Io(format!(
                "inspect PDF cache directory: {error}"
            )))
        }
    };
    if directory_metadata.file_type().is_symlink() || !directory_metadata.is_dir() {
        return Err(BackendError::InvalidInput(
            "PDF cache path must be a regular directory".to_string(),
        ));
    }

    let entries = std::fs::read_dir(cache_dir)
        .map_err(|error| BackendError::Io(format!("read PDF cache directory: {error}")))?;
    let mut files = Vec::new();
    for entry in entries {
        let entry =
            entry.map_err(|error| BackendError::Io(format!("read PDF cache entry: {error}")))?;
        let path = entry.path();
        let metadata = match std::fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                return Err(BackendError::Io(format!(
                    "inspect PDF cache entry: {error}"
                )))
            }
        };
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            continue;
        }
        let file_name = entry.file_name();
        let file_name = file_name.to_string_lossy();
        if is_temporary_name(&file_name) {
            if remove_temporary {
                remove_file_if_present(&path, "remove temporary cache file")?;
            }
            continue;
        }
        if !path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("pdf"))
        {
            continue;
        }
        files.push(CachedPdf {
            path,
            bytes: metadata.len(),
            last_used: last_used_time(&metadata),
        });
    }
    Ok(files)
}

fn is_temporary_name(file_name: &str) -> bool {
    file_name.contains(".tmp.")
}

fn last_used_time(metadata: &Metadata) -> SystemTime {
    let accessed_time = metadata.accessed().unwrap_or(SystemTime::UNIX_EPOCH);
    let modified_time = metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    accessed_time.max(modified_time)
}

fn sort_by_lru(files: &mut [CachedPdf]) {
    files.sort_by(|left, right| {
        left.last_used
            .cmp(&right.last_used)
            .then_with(|| left.path.cmp(&right.path))
    });
}

fn remove_file_if_present(path: &Path, context: &str) -> BackendResult<()> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(BackendError::Io(format!("{context}: {error}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    fn write_bytes(path: &Path, count: usize) {
        let mut file = std::fs::File::create(path).unwrap();
        file.write_all(&vec![b'x'; count]).unwrap();
    }

    #[test]
    fn missing_directory_is_empty() {
        let directory = tempdir().unwrap();
        let missing = directory.path().join("missing");
        let manager = DiskPdfCacheManager::new();
        assert_eq!(
            manager.stats(&missing, 100).unwrap(),
            PdfCacheStatsDto {
                file_count: 0,
                total_bytes: 0,
                max_bytes: 100
            }
        );
        assert_eq!(manager.enforce_lru_limit(&missing, 100).unwrap(), 0);
        assert_eq!(manager.clear_all(&missing).unwrap(), 0);
    }

    #[test]
    fn only_regular_pdf_files_are_counted_and_cleared() {
        let directory = tempdir().unwrap();
        write_bytes(&directory.path().join("one.pdf"), 5);
        write_bytes(&directory.path().join("two.PDF"), 7);
        write_bytes(&directory.path().join("keep.txt"), 9);
        write_bytes(&directory.path().join("orphan.tmp.part"), 4);
        let manager = DiskPdfCacheManager::new();
        let stats = manager.stats(directory.path(), 100).unwrap();
        assert_eq!(stats.file_count, 2);
        assert_eq!(stats.total_bytes, 12);
        assert_eq!(manager.clear_all(directory.path()).unwrap(), 12);
        assert!(directory.path().join("keep.txt").exists());
        assert!(!directory.path().join("orphan.tmp.part").exists());
    }

    #[test]
    fn evicts_oldest_files_until_under_limit() {
        let directory = tempdir().unwrap();
        let first = directory.path().join("first.pdf");
        let second = directory.path().join("second.pdf");
        write_bytes(&first, 8);
        std::thread::sleep(std::time::Duration::from_millis(20));
        write_bytes(&second, 8);
        let manager = DiskPdfCacheManager::new();
        assert_eq!(manager.enforce_lru_limit(directory.path(), 8).unwrap(), 8);
        assert!(!first.exists());
        assert!(second.exists());
    }

    #[test]
    fn symlinked_pdf_is_never_counted_or_removed() {
        let directory = tempdir().unwrap();
        let target = directory.path().join("target.bin");
        let link = directory.path().join("linked.pdf");
        write_bytes(&target, 11);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &link).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(&target, &link).is_err() {
            return;
        }
        let manager = DiskPdfCacheManager::new();
        assert_eq!(manager.stats(directory.path(), 100).unwrap().file_count, 0);
        assert_eq!(manager.clear_all(directory.path()).unwrap(), 0);
        assert!(link.exists());
        assert!(target.exists());
    }

    #[test]
    fn non_directory_cache_path_is_rejected() {
        let directory = tempdir().unwrap();
        let file = directory.path().join("cache-file");
        write_bytes(&file, 1);
        let manager = DiskPdfCacheManager::new();
        assert!(matches!(
            manager.stats(&file, 100),
            Err(BackendError::InvalidInput(_))
        ));
    }

    #[test]
    fn lru_ties_are_broken_by_path() {
        let timestamp = SystemTime::UNIX_EPOCH;
        let mut files = vec![
            CachedPdf {
                path: PathBuf::from("b.pdf"),
                bytes: 1,
                last_used: timestamp,
            },
            CachedPdf {
                path: PathBuf::from("a.pdf"),
                bytes: 1,
                last_used: timestamp,
            },
        ];
        sort_by_lru(&mut files);
        assert_eq!(files[0].path, PathBuf::from("a.pdf"));
        assert_eq!(files[1].path, PathBuf::from("b.pdf"));
    }

    #[test]
    fn dangling_symlink_cache_directory_is_rejected() {
        let directory = tempdir().unwrap();
        let target = directory.path().join("missing-target");
        let link = directory.path().join("cache-link");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &link).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(&target, &link).is_err() {
            return;
        }
        let manager = DiskPdfCacheManager::new();
        assert!(matches!(
            manager.stats(&link, 100),
            Err(BackendError::InvalidInput(_))
        ));
    }
}
