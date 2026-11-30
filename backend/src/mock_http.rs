use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    thread::{self, JoinHandle},
};
pub fn serve(
    listener: TcpListener,
    replies: Vec<(u16, Value)>,
) -> JoinHandle<Vec<(String, Value)>> {
    thread::spawn(move || {
        replies.into_iter().map(|(status,reply)|{
        let (mut socket,_)=listener.accept().unwrap();let mut reader=BufReader::new(&socket);
        let mut request=String::new();reader.read_line(&mut request).unwrap();
        let mut length=0;
        loop{let mut line=String::new();reader.read_line(&mut line).unwrap();
            if line.trim().is_empty(){break}
            if let Some((key,value))=line.split_once(':'){if key.eq_ignore_ascii_case("content-length"){length=value.trim().parse().unwrap();}}
        }
        let mut bytes=vec![0;length];reader.read_exact(&mut bytes).unwrap();let body=serde_json::from_slice(&bytes).unwrap();
        let json=reply.to_string();
        write!(socket,"HTTP/1.1 {status} Mock\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",json.len()).unwrap();
        (request.split_whitespace().nth(1).unwrap().to_owned(),body)
    }).collect()
    })
}
pub fn client() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().unwrap()
}
