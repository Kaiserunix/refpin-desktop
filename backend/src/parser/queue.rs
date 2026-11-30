use crate::{
    schema::ParsedPageLayoutDto,
    storage::{LayoutCacheKey, SqliteStorage},
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::watch;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    Background,
    Adjacent,
    #[default]
    Visible,
}

#[derive(Clone)]
pub struct Completion {
    pub page: ParsedPageLayoutDto,
    pub from_cache: bool,
}

type Reply = Result<Completion, String>;
type Work = Box<dyn FnOnce() -> Reply + Send>;
type Publish = Box<dyn FnOnce(&Completion) -> Result<(), String> + Send>;

struct Job {
    priority: Priority,
    sequence: u64,
    bytes: usize,
    work: Option<Work>,
    publish: Option<Publish>,
    result: watch::Sender<Option<Reply>>,
    cancelled: Arc<Mutex<bool>>,
}
#[derive(Default)]
struct Pending {
    jobs: HashMap<LayoutCacheKey, Job>,
    sequence: u64,
    running: bool,
}

#[derive(Clone, Default)]
pub struct LayoutQueue {
    state: Arc<Mutex<Pending>>,
}

impl LayoutQueue {
    pub async fn parse(
        &self,
        db: Arc<SqliteStorage>,
        key: LayoutCacheKey,
        priority: Priority,
        bytes: usize,
        parse: impl FnOnce() -> Result<ParsedPageLayoutDto, String> + Send + 'static,
        completed: impl FnOnce(&Completion) + Send + 'static,
    ) -> Result<ParsedPageLayoutDto, String> {
        let reader = db.clone();
        let read_key = key.clone();
        let result = self
            .enqueue(
                key.clone(),
                priority,
                bytes,
                move || {
                    if let Some(page) = reader
                        .layout_cache_get(&read_key)
                        .map_err(|e| e.to_string())?
                    {
                        return Ok(Completion {
                            page,
                            from_cache: true,
                        });
                    }
                    Ok(Completion {
                        page: parse()?,
                        from_cache: false,
                    })
                },
                move |result| {
                    if !result.from_cache {
                        db.layout_cache_put(&key, &result.page)
                            .map_err(|e| e.to_string())?;
                    }
                    completed(result);
                    Ok(())
                },
            )
            .await?;
        Ok(result.page)
    }

    async fn enqueue(
        &self,
        key: LayoutCacheKey,
        priority: Priority,
        bytes: usize,
        work: impl FnOnce() -> Reply + Send + 'static,
        publish: impl FnOnce(&Completion) -> Result<(), String> + Send + 'static,
    ) -> Reply {
        let mut receiver = {
            let mut pending = self.state.lock().unwrap();
            if let Some(job) = pending.jobs.get_mut(&key) {
                job.priority = job.priority.max(priority);
                job.result.subscribe()
            } else {
                if pending.jobs.len() >= 256
                    || pending.jobs.values().map(|j| j.bytes).sum::<usize>() + bytes
                        > 128 * 1024 * 1024
                {
                    return Err("Layout queue is full".into());
                }
                let (result, receiver) = watch::channel(None);
                pending.sequence += 1;
                let sequence = pending.sequence;
                pending.jobs.insert(
                    key,
                    Job {
                        priority,
                        sequence,
                        bytes,
                        work: Some(Box::new(work)),
                        publish: Some(Box::new(publish)),
                        result,
                        cancelled: Arc::default(),
                    },
                );
                if !pending.running {
                    pending.running = true;
                    let queue = self.clone();
                    std::thread::spawn(move || queue.run());
                }
                receiver
            }
        };
        let result = receiver
            .wait_for(|r| r.is_some())
            .await
            .map_err(|_| "Layout parse cancelled".to_owned())?
            .clone()
            .unwrap();
        result
    }
    fn run(&self) {
        loop {
            let (key, sequence, cancelled, work, publish) = {
                let mut pending = self.state.lock().unwrap();
                let Some((key, job)) = pending
                    .jobs
                    .iter_mut()
                    .filter(|(_, j)| j.work.is_some())
                    .max_by_key(|(_, j)| (j.priority, std::cmp::Reverse(j.sequence)))
                else {
                    pending.running = false;
                    return;
                };
                (
                    key.clone(),
                    job.sequence,
                    job.cancelled.clone(),
                    job.work.take().unwrap(),
                    job.publish.take().unwrap(),
                )
            };
            let reply = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let page = work()?;
                // Serialize cancellation with this job's commit. Other papers
                // can enqueue and promote work while SQLite is writing.
                let permit = cancelled.lock().unwrap();
                if *permit {
                    return Err("Layout parse cancelled".into());
                }
                publish(&page)?;
                Ok(page)
            }))
            .unwrap_or_else(|_| Err("Layout parser failed".into()));
            let mut pending = self.state.lock().unwrap();
            if pending
                .jobs
                .get(&key)
                .is_some_and(|j| j.sequence == sequence)
            {
                let job = pending.jobs.remove(&key).unwrap();
                job.result.send_replace(Some(reply));
            }
        }
    }
    pub fn cancel(&self, paper: Option<&str>) {
        let mut cancelled = Vec::new();
        self.state.lock().unwrap().jobs.retain(|key, job| {
            let remove = paper.is_none_or(|p| p == key.paper_hash);
            if remove {
                cancelled.push(job.cancelled.clone());
            }
            !remove
        });
        for job in cancelled {
            *job.lock().unwrap_or_else(|poison| poison.into_inner()) = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::LayoutEngineKind;
    #[tokio::test]
    async fn persisted_empty_detection_is_a_hit_after_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cache.sqlite");
        let conn = rusqlite::Connection::open(&path).unwrap();
        let db = Arc::new(SqliteStorage::from_connection(conn).unwrap());
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute(
                "INSERT INTO papers(paper_hash,file_name) VALUES ('paper','example.pdf')",
                [],
            )
            .unwrap();
        let key = LayoutCacheKey {
            paper_hash: "paper".into(),
            page_number: 1,
            parser_key: "model-v1".into(),
            render_fingerprint: "png-v1".into(),
        };
        let page = ParsedPageLayoutDto {
            paper_hash: key.paper_hash.clone(),
            page_number: 1,
            engine: LayoutEngineKind::LocalOnnx,
            engine_version: "v1".into(),
            zones: vec![],
        };
        let first = page.clone();
        LayoutQueue::default()
            .parse(
                db,
                key.clone(),
                Priority::Background,
                0,
                move || Ok(first),
                |event| assert!(!event.from_cache),
            )
            .await
            .unwrap();
        let reopened = Arc::new(SqliteStorage::open(path).unwrap());
        let hit = LayoutQueue::default()
            .parse(
                reopened,
                key,
                Priority::Visible,
                0,
                || Err("unexpected inference".into()),
                |event| assert!(event.from_cache),
            )
            .await
            .unwrap();
        assert_eq!(hit, page);
    }

    #[tokio::test]
    async fn priority_promotion_dedup_and_cancel() {
        let queue = LayoutQueue::default();
        let order = Arc::new(Mutex::new(Vec::new()));
        let (gate, block) = std::sync::mpsc::channel();
        let submit = |paper: &str, page, priority, block: Option<std::sync::mpsc::Receiver<()>>| {
            let key = LayoutCacheKey {
                paper_hash: paper.into(),
                page_number: page,
                parser_key: "p".into(),
                render_fingerprint: "v1".into(),
            };
            let queue = queue.clone();
            let order = order.clone();
            tokio::spawn(async move {
                queue
                    .enqueue(
                        key.clone(),
                        priority,
                        0,
                        move || {
                            if let Some(block) = block {
                                block.recv().unwrap();
                            }
                            order.lock().unwrap().push(page);
                            Ok(Completion {
                                page: ParsedPageLayoutDto {
                                    paper_hash: key.paper_hash,
                                    page_number: page,
                                    engine: LayoutEngineKind::LocalOnnx,
                                    engine_version: "1".into(),
                                    zones: vec![],
                                },
                                from_cache: false,
                            })
                        },
                        |_| Ok(()),
                    )
                    .await
            })
        };
        let first = submit("closed", 1, Priority::Visible, Some(block));
        loop {
            tokio::task::yield_now().await;
            if queue
                .state
                .lock()
                .unwrap()
                .jobs
                .values()
                .any(|j| j.work.is_none())
            {
                break;
            }
        }
        let last = submit("open", 5, Priority::Background, None);
        let bg = submit("open", 2, Priority::Background, None);
        let adj = submit("open", 3, Priority::Adjacent, None);
        let visible = submit("open", 2, Priority::Visible, None);
        let cancelled = submit("closed", 4, Priority::Visible, None);
        tokio::task::yield_now().await;
        queue.cancel(Some("closed"));
        gate.send(()).unwrap();
        assert!(first.await.unwrap().is_err() && cancelled.await.unwrap().is_err());
        for job in [bg, adj, visible, last] {
            assert!(job.await.unwrap().is_ok());
        }
        assert_eq!(*order.lock().unwrap(), [1, 2, 3, 5]);
    }
}
