use super::*;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::Mutex,
    thread,
};

#[tokio::test]
async fn resolves_a_doi_to_an_open_europe_pmc_pdf() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/search", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0; 2048];
        let n = stream.read(&mut buf).unwrap();
        let req = String::from_utf8_lossy(&buf[..n]);
        assert!(req.contains("DOI%3A%2210.1234%2Fexample%22"));
        assert!(req.contains("OPEN_ACCESS%3AY"));
        let body = r#"{"resultList":{"result":[{"pmcid":"PMC12345"}]}}"#;
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    assert_eq!(
        europe_pmc(&client, &endpoint, "10.1234/example")
            .await
            .unwrap(),
        "https://europepmc.org/backend/ptpmcrender.fcgi?accid=PMC12345&blobtype=pdf"
    );
    server.join().unwrap();
}

fn mock_proxy(responses: Vec<&'static [u8]>) -> (http::PdfRoute, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let proxy = reqwest::Proxy::all(format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let server = thread::spawn(move || {
        for response in responses {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0; 1024];
            assert!(stream.read(&mut buf).unwrap() > 0);
            stream.write_all(response).unwrap();
            if response.ends_with(b"%PDF-1.7\r\n") {
                thread::sleep(Duration::from_millis(100));
            }
        }
    });
    (http::PdfRoute::Manual(Arc::new(proxy)), server)
}
#[tokio::test]
async fn chunked_mirror_emits_progress_and_checks_pdf() {
    let (route,server)=mock_proxy(vec![b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n5\r\n%PDF-\r\n3\r\n1.7\r\n0\r\n\r\n"]);
    let events = Mutex::new(Vec::new());
    let primary = "http://8.8.8.8/paper".to_owned();
    let backup = "http://8.8.8.8/open".to_owned();
    let (pdf, source, label) = download_candidates(
        &route,
        vec![(primary, "PDF")],
        async { Some(backup.clone()) },
        |_, _, phase, n, total| events.lock().unwrap().push((phase.to_owned(), n, total)),
    )
    .await
    .unwrap();
    assert_eq!(pdf, b"%PDF-1.7");
    assert_eq!(source, backup);
    assert_eq!(label, "Europe PMC");
    let events = events.into_inner().unwrap();
    assert!(events
        .iter()
        .any(|(phase, n, _)| phase == "fallback" && *n == 0));
    assert!(events
        .iter()
        .any(|(phase, n, _)| phase == "downloading" && *n > 0));
    server.join().unwrap();
    let list = mirrors("https://arxiv.org/pdf/2301.12345.pdf", None, None);
    assert_eq!(list.len(), 2);
    assert!(list[1].0.starts_with("https://export.arxiv.org/pdf/"));
}
#[tokio::test]
async fn cancels_after_first_chunk_and_never_attempts_mirror() {
    let (route,server)=mock_proxy(vec![b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n8\r\n%PDF-1.7\r\n"]);
    let registry = RequestRegistry::default();
    let (_guard, rx) = registry.register("abc".into());
    let download = download_candidates(
        &route,
        vec![("http://8.8.8.8/file".into(), "PDF")],
        async { panic!("unexpected mirror lookup") },
        |_, _, _, done, _| {
            if done > 0 {
                assert!(registry.cancel("abc"));
            }
        },
    );
    tokio::select! {biased; _=rx=>{},_=download=>panic!("body completed before cancellation")}
    server.join().unwrap();
    assert_eq!(registry.active_count(), 0);
}
#[tokio::test]
async fn rejects_large_and_non_pdf_responses() {
    for response in [
        &b"HTTP/1.1 200 OK\r\nContent-Length: 200000000\r\n\r\n"[..],
        &b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\nnotapdf!"[..],
    ] {
        let (route, server) = mock_proxy(vec![response]);
        assert!(
            http::stream_pdf(&route, "http://8.8.8.8/fixture", |_, _| {})
                .await
                .is_err()
        );
        server.join().unwrap();
    }
}
