use super::*;
use hmac::{Hmac, Mac};
use sha2::Digest;
use time::{macros::format_description, OffsetDateTime};
use url::Url;

fn invalid() -> BackendError {
    BackendError::InvalidInput("Invalid S3 endpoint, bucket, region or prefix".into())
}
fn encode(segment: &str) -> String {
    let mut out = String::new();
    for b in segment.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(char::from(b));
        } else {
            use std::fmt::Write;
            write!(out, "%{b:02X}").unwrap();
        }
    }
    out
}
pub(super) fn object_url(cfg: &crate::schema::S3Config) -> BackendResult<Url> {
    let mut url = Url::parse(&cfg.endpoint).map_err(|_| invalid())?;
    if url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.scheme(), "http" | "https")
        || cfg.bucket.is_empty()
        || !cfg
            .bucket
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b".-".contains(&b))
        || cfg.bucket.split('.').any(str::is_empty)
        || cfg.region.is_empty()
        || !cfg
            .region
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(invalid());
    }
    let mut path = url.path().trim_end_matches('/').to_owned();
    if cfg.path_style {
        path.push('/');
        path.push_str(&cfg.bucket);
    } else {
        let host = format!("{}.{}", cfg.bucket, url.host_str().ok_or_else(invalid)?);
        url.set_host(Some(&host)).map_err(|_| invalid())?;
    }
    for segment in cfg
        .prefix
        .split('/')
        .filter(|s| !s.is_empty())
        .chain([SNAPSHOT_FILE_NAME])
    {
        if matches!(segment, "." | "..") {
            return Err(invalid());
        }
        path.push('/');
        path.push_str(&encode(segment));
    }
    url.set_path(&path);
    Ok(url)
}
fn hmac(key: &[u8], data: &str) -> Vec<u8> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC supports arbitrary keys");
    mac.update(data.as_bytes());
    mac.finalize().into_bytes().to_vec()
}
const SIGNED_HEADERS: &str = "host;x-amz-content-sha256;x-amz-date";
fn canonical_request(method: &Method, url: &Url, date: &str, hash: &str) -> String {
    let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
    format!("{method}\n{}\n\nhost:{host}\nx-amz-content-sha256:{hash}\nx-amz-date:{date}\n\n{SIGNED_HEADERS}\n{hash}",url.path())
}
fn authorization(
    method: &Method,
    url: &Url,
    region: &str,
    access: &str,
    secret: &str,
    date: &str,
    hash: &str,
) -> String {
    let canonical = canonical_request(method, url, date, hash);
    let day = &date[..8];
    let scope = format!("{day}/{region}/s3/aws4_request");
    let string = format!(
        "AWS4-HMAC-SHA256\n{date}\n{scope}\n{:x}",
        Sha256::digest(canonical)
    );
    let date_key = hmac(format!("AWS4{secret}").as_bytes(), day);
    let key = hmac(&hmac(&hmac(&date_key, region), "s3"), "aws4_request");
    let signature = hmac(&key, &string)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    format!("AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={SIGNED_HEADERS}, Signature={signature}")
}
pub(super) fn request(
    client: &Client,
    method: Method,
    url: &Url,
    body: &[u8],
    region: &str,
    vault: &dyn CredentialVault,
) -> BackendResult<reqwest::blocking::RequestBuilder> {
    let get = |slot| {
        vault
            .get_secret(slot)?
            .ok_or_else(|| BackendError::Security("S3 credentials missing".into()))
    };
    let access = get(CredentialSlot::S3AccessKeyId)?;
    let secret = get(CredentialSlot::S3SecretAccessKey)?;
    let date = OffsetDateTime::now_utc()
        .format(format_description!(
            "[year][month][day]T[hour][minute][second]Z"
        ))
        .map_err(|_| invalid())?;
    let hash = format!("{:x}", Sha256::digest(body));
    let auth = authorization(&method, url, region, &access, &secret, &date, &hash);
    Ok(client
        .request(method, url.clone())
        .header("x-amz-date", date)
        .header("x-amz-content-sha256", hash)
        .header("Authorization", auth))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signs_fixed_s3_get_vector_and_encodes_object_prefix() {
        let url = Url::parse("https://examplebucket.s3.amazonaws.com/test.txt").unwrap();
        let hash = format!("{:x}", Sha256::digest([]));
        let canonical = canonical_request(&Method::GET, &url, "20130524T000000Z", &hash);
        assert_eq!(
            format!("{:x}", Sha256::digest(canonical)),
            "e155673fa5bcd4b855a77a15b98fce3d10f286f93a203d6d98d2eb51f885f9b7"
        );
        let auth = authorization(
            &Method::GET,
            &url,
            "us-east-1",
            "AKIAIOSFODNN7EXAMPLE",
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "20130524T000000Z",
            &hash,
        );
        assert_eq!(auth,"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=df548e2ce037944d03f3e68682813b093763996d597cf890ca3d9037fd231eb4");
        let defaults: crate::schema::S3Config = serde_json::from_str(
            r#"{"endpoint":"https://acct.r2.cloudflarestorage.com","bucket":"papers"}"#,
        )
        .unwrap();
        assert_eq!(defaults.region, "auto");
        assert!(defaults.path_style);
        let mut cfg = crate::schema::S3Config {
            endpoint: "https://acct.r2.cloudflarestorage.com".into(),
            bucket: "papers".into(),
            prefix: "notes/a +%".into(),
            ..Default::default()
        };
        assert_eq!(
            object_url(&cfg).unwrap().path(),
            "/papers/notes/a%20%2B%25/refpin.snapshot"
        );
        cfg.path_style = false;
        assert_eq!(
            object_url(&cfg).unwrap().host_str(),
            Some("papers.acct.r2.cloudflarestorage.com")
        );
    }
}
