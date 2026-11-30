use super::*;
use crate::mock_http::{client, serve};
use serde_json::json;
use std::{net::TcpListener, sync::Arc};
fn request(endpoint: &str, task_kind: TaskKind) -> Request {
    Request {
        task_kind,
        paper_hash: Some("paper".into()),
        provider: "mock".into(),
        model: "primary".into(),
        endpoint: endpoint.into(),
        messages: vec![Message {
            role: "user".into(),
            content: "hello".into(),
        }],
    }
}
#[tokio::test]
async fn streamed_explanation_delivers_ordered_text_and_records_final_usage() {
    use std::io::{Read, Write};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut buf = [0; 4096];
        assert!(socket.read(&mut buf).unwrap() > 0);
        let sse = [
            r#"data: {"choices":[{"delta":{"content":"A"}}]}"#,
            r#"data: {"choices":[{"delta":{"content":"β"}}]}"#,
            r#"data: {"usage":{"prompt_tokens":31,"completion_tokens":7}}"#,
            "data: [DONE]",
        ]
        .join("\n\n");
        write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\n\r\n{}",
            sse.len(),
            sse
        )
        .unwrap();
    });
    let scheduler = Scheduler::new(Config::default(), |_| {});
    let db = SqliteStorage::open_in_memory().unwrap();
    let deltas = Mutex::new(Vec::new());
    let send = |s: &str| deltas.lock().unwrap().push(s.to_owned());
    let text = scheduler
        .execute_stream(
            &db,
            &client(),
            None,
            request(&url, TaskKind::DeepExplain),
            Some(&send),
        )
        .await
        .unwrap();
    assert_eq!(text, "Aβ");
    assert_eq!(*deltas.lock().unwrap(), ["A", "β"]);
    assert_eq!(db.usage_summary().unwrap().total.prompt_tokens, 31);
    server.join().unwrap();
}

fn success() -> Value {
    json!({"choices":[{"message":{"content":"Answer"}}],"usage":{"prompt_tokens":8,"completion_tokens":3}})
}
#[tokio::test]
async fn completed_response_survives_ledger_failure_and_unrelated_offline_origin() {
    let db = SqliteStorage::open_in_memory().unwrap();
    db.lock_connection()
        .unwrap()
        .execute_batch("DROP TABLE llm_usage_ledger")
        .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = serve(listener, vec![(200, success())]);
    let scheduler = Scheduler::new(Config::default(), |_| {});
    scheduler.change(|state| {
        state.offline.insert("https://unavailable.example".into());
    });
    assert!(scheduler.status().offline);
    let result = tokio::time::timeout(
        Duration::from_secs(3),
        scheduler.execute(
            &db,
            &client(),
            None,
            request(&url, TaskKind::BatchTranslate),
        ),
    )
    .await
    .unwrap();
    assert_eq!(result.unwrap(), "Answer");
    assert_eq!(server.join().unwrap().len(), 1);
    assert_eq!(scheduler.status().usage_write_failures, 1);
}
#[tokio::test]
async fn retries_routes_and_records_actual_and_estimated_usage() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = serve(
        listener,
        vec![
            (429, json!({})),
            (503, json!({})),
            (200, success()),
            (200, success()),
            (200, json!({"response":"estimate"})),
        ],
    );
    let scheduler = Scheduler::new(
        Config {
            fast_model: "fast".into(),
            strong_model: "strong".into(),
            input_usd_per_million: 2.,
            output_usd_per_million: 4.,
            strong_output_usd_per_million: Some(6.),
            ..Default::default()
        },
        |_| {},
    );
    let db = SqliteStorage::open_in_memory().unwrap();
    let client = client();
    for task in [TaskKind::BatchTranslate, TaskKind::DeepExplain] {
        assert_eq!(
            scheduler
                .execute(&db, &client, None, request(&url, task))
                .await
                .unwrap(),
            "Answer"
        );
    }
    scheduler.configure(Config::default());
    scheduler
        .execute(&db, &client, None, request(&url, TaskKind::DeepExplain))
        .await
        .unwrap();
    let models = server
        .join()
        .unwrap()
        .into_iter()
        .map(|(_, v)| v["model"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    assert_eq!(models, ["fast", "fast", "fast", "strong", "primary"]);
    let usage = db.usage_summary().unwrap();
    assert_eq!(usage.per_model["strong"].prompt_tokens, 8);
    assert_eq!(usage.per_model["fast"].completion_tokens, 3);
    assert!((usage.total.estimated_cost_usd - 62e-6).abs() < 1e-12);
    assert_eq!(usage.today.prompt_tokens, usage.total.prompt_tokens);
    assert!(usage.per_model["primary"].completion_tokens > 0);
    db.clear_usage().unwrap();
    assert!(db.usage_summary().unwrap().per_model.is_empty());
}
#[tokio::test(start_paused = true)]
async fn sliding_window_caps_requests_and_tokens_across_jobs() {
    for config in [
        Config {
            rpm: 1,
            ..Default::default()
        },
        Config {
            tpm: 10,
            ..Default::default()
        },
    ] {
        let scheduler = Scheduler::new(config, |_| {});
        for id in [1, 2] {
            scheduler.change(|s| {
                s.jobs.insert(
                    id,
                    Entry {
                        origin: "test".into(),
                        paper: None,
                        running: false,
                        cancel: watch::channel(false).0,
                    },
                );
            });
        }
        scheduler.reserve(1, 7).await.unwrap();
        let start = Instant::now();
        scheduler.reserve(2, 7).await.unwrap();
        assert_eq!(Instant::now() - start, Duration::from_secs(60));
    }
}
#[tokio::test]
async fn offline_keeps_job_until_resume_and_cancel_is_paper_scoped() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    let url = format!("http://{addr}");
    let (events, mut changes) = watch::channel(false);
    let scheduler = Arc::new(Scheduler::new(Config::default(), move |s| {
        events.send_replace(s.offline);
    }));
    let db = Arc::new(SqliteStorage::open_in_memory().unwrap());
    let client = client();
    let spawn = |paper: &str| {
        let s = scheduler.clone();
        let d = db.clone();
        let c = client.clone();
        let mut req = request(&url, TaskKind::DeepExplain);
        req.paper_hash = Some(paper.into());
        tokio::spawn(async move { s.execute(&d, &c, None, req).await })
    };
    let a = spawn("a");
    tokio::time::timeout(Duration::from_secs(8), changes.wait_for(|offline| *offline))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(scheduler.status().queued, 1);
    assert!(scheduler.state.lock().unwrap().window.is_empty());
    let b = spawn("b");
    tokio::task::yield_now().await;
    scheduler.cancel_paper("b");
    assert!(b.await.unwrap().unwrap_err().contains("cancelled"));
    let server = serve(TcpListener::bind(addr).unwrap(), vec![(200, success())]);
    scheduler.resume();
    assert_eq!(a.await.unwrap().unwrap(), "Answer");
    server.join().unwrap();
    assert_eq!(scheduler.status().queued, 0);
    assert_eq!(db.usage_summary().unwrap().total.prompt_tokens, 8);
}
