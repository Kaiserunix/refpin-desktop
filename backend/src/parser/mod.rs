pub mod external_api;
pub mod model_manager;
pub mod queue;
pub mod onnx_doclayout;

pub use external_api::ExternalLayoutApiParser;
pub use onnx_doclayout::OnnxDocLayoutParser;

use crate::schema::{LayoutEngineKind, ParsedPageLayoutDto};
use crate::{BackendError, BackendResult};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use url::{Host, Url};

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SsrfPolicy {
    StrictExternal { allow_direct_loopback: bool },
    WebdavRemote { allow_direct_loopback: bool },
}

impl SsrfPolicy {
    fn allow_direct_loopback(self) -> bool {
        match self {
            Self::StrictExternal {
                allow_direct_loopback,
            }
            | Self::WebdavRemote {
                allow_direct_loopback,
            } => allow_direct_loopback,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ValidatedUrl {
    pub url: Url,
    pub host: String,
    pub addrs: Vec<SocketAddr>,
    pub is_loopback: bool,
}

pub(crate) fn validate_http_url(raw: &str, policy: SsrfPolicy) -> BackendResult<ValidatedUrl> {
    let mut url = Url::parse(raw.trim())
        .map_err(|error| BackendError::InvalidInput(format!("invalid endpoint URL: {error}")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(BackendError::InvalidInput(
            "endpoint URL must use http or https".to_string(),
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(BackendError::Security(
            "credentials must not be embedded in endpoint URLs".to_string(),
        ));
    }
    let host = url
        .host()
        .ok_or_else(|| BackendError::InvalidInput("endpoint URL has no host".to_string()))?;
    let host_string = match host {
        Host::Ipv4(ip) => ip.to_string(),
        Host::Ipv6(ip) => ip.to_string(),
        Host::Domain(domain) => {
            let normalized = domain.trim_end_matches('.').to_ascii_lowercase();
            if normalized.is_empty() {
                return Err(BackendError::InvalidInput(
                    "endpoint URL has no host".to_string(),
                ));
            }
            if domain != normalized {
                url.set_host(Some(&normalized)).map_err(|_| {
                    BackendError::InvalidInput("invalid endpoint hostname".to_string())
                })?;
            }
            normalized
        }
    };
    validate_hostname(&host_string, policy)?;
    let allow_loopback = policy.allow_direct_loopback() && is_loopback_host(&host_string);
    let port = url
        .port_or_known_default()
        .ok_or_else(|| BackendError::InvalidInput("endpoint URL has no port".to_string()))?;
    let mut addrs = (host_string.as_str(), port)
        .to_socket_addrs()
        .map_err(|error| BackendError::Network(format!("resolve endpoint host: {error}")))?
        .collect::<Vec<_>>();
    addrs.sort_unstable();
    addrs.dedup();
    if addrs.is_empty() {
        return Err(BackendError::Network(
            "endpoint hostname resolved to no addresses".to_string(),
        ));
    }
    for address in &addrs {
        validate_resolved_ip(address.ip(), policy, allow_loopback)?;
    }
    let is_loopback = addrs.iter().all(|address| is_loopback_ip(address.ip()));
    if is_loopback_host(&host_string) && !is_loopback {
        return Err(BackendError::Security(
            "loopback hostname resolved to a non-loopback address".to_string(),
        ));
    }
    Ok(ValidatedUrl {
        url,
        host: host_string,
        addrs,
        is_loopback,
    })
}

pub(crate) fn validate_response_peer(
    validated: &ValidatedUrl,
    remote: Option<SocketAddr>,
    policy: SsrfPolicy,
) -> BackendResult<()> {
    let remote = remote.ok_or_else(|| {
        BackendError::Security("remote peer address was not available".to_string())
    })?;
    let allow_loopback = policy.allow_direct_loopback() && validated.is_loopback;
    validate_resolved_ip(remote.ip(), policy, allow_loopback)?;
    if validated.is_loopback && !is_loopback_ip(remote.ip()) {
        return Err(BackendError::Security(
            "loopback endpoint connected to a non-loopback peer".to_string(),
        ));
    }
    if !validated
        .addrs
        .iter()
        .any(|address| address.ip() == remote.ip())
    {
        return Err(BackendError::Security(
            "remote peer address did not match pinned DNS".to_string(),
        ));
    }
    Ok(())
}

pub(crate) fn is_blocked_hostname(hostname: &str) -> bool {
    let hostname = hostname.trim_end_matches('.').to_ascii_lowercase();
    hostname == "localhost"
        || hostname.ends_with(".localhost")
        || hostname == "localhost.localdomain"
        || hostname.ends_with(".local")
        || hostname.ends_with(".internal")
}

pub(crate) fn is_blocked_ip(ip: IpAddr, allow_loopback: bool) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            (!allow_loopback && ip.is_loopback())
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_multicast()
                || ip.is_documentation()
                || (a == 100 && (b & 0b1100_0000) == 64)
                || (a == 198 && matches!(b, 18 | 19))
                || a >= 240
        }
        IpAddr::V6(ip) => {
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return is_blocked_ip(IpAddr::V4(mapped), allow_loopback);
            }
            let segments = ip.segments();
            (!allow_loopback && ip.is_loopback())
                || ip.is_unspecified()
                || ip.is_multicast()
                || (segments[0] & 0xfe00) == 0xfc00
                || (segments[0] & 0xffc0) == 0xfe80
                || (segments[0] == 0x2001 && segments[1] == 0x0db8)
        }
    }
}

fn validate_hostname(host: &str, policy: SsrfPolicy) -> BackendResult<()> {
    let loopback_host = is_loopback_host(host);
    match policy {
        SsrfPolicy::StrictExternal {
            allow_direct_loopback,
        } => {
            if is_blocked_hostname(host) && !(allow_direct_loopback && loopback_host) {
                return Err(BackendError::Security(
                    "endpoint hostname is blocked by SSRF policy".to_string(),
                ));
            }
        }
        SsrfPolicy::WebdavRemote {
            allow_direct_loopback,
        } => {
            if host.eq_ignore_ascii_case("metadata.google.internal")
                || host.ends_with(".metadata.google.internal")
                || (loopback_host && !allow_direct_loopback)
            {
                return Err(BackendError::Security(
                    "endpoint hostname is blocked by SSRF policy".to_string(),
                ));
            }
        }
    }
    Ok(())
}

fn validate_resolved_ip(
    ip: IpAddr,
    policy: SsrfPolicy,
    allow_loopback: bool,
) -> BackendResult<()> {
    let blocked = match policy {
        SsrfPolicy::StrictExternal { .. } => is_blocked_ip(ip, allow_loopback),
        SsrfPolicy::WebdavRemote { .. } => is_blocked_webdav_ip(ip, allow_loopback),
    };
    if blocked {
        return Err(BackendError::Security(
            "endpoint address is blocked by SSRF policy".to_string(),
        ));
    }
    Ok(())
}

fn is_blocked_webdav_ip(ip: IpAddr, allow_loopback: bool) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, ..] = ip.octets();
            (!allow_loopback && ip.is_loopback())
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_multicast()
                || ip.is_documentation()
                || a >= 240
        }
        IpAddr::V6(ip) => {
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return is_blocked_webdav_ip(IpAddr::V4(mapped), allow_loopback);
            }
            let segments = ip.segments();
            (!allow_loopback && ip.is_loopback())
                || ip.is_unspecified()
                || ip.is_multicast()
                || (segments[0] & 0xffc0) == 0xfe80
                || (segments[0] == 0x2001 && segments[1] == 0x0db8)
        }
    }
}

fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_loopback(),
        IpAddr::V6(ip) => {
            ip.is_loopback() || ip.to_ipv4_mapped().is_some_and(|mapped| mapped.is_loopback())
        }
    }
}

fn is_loopback_host(host: &str) -> bool {
    host.parse::<IpAddr>().is_ok_and(is_loopback_ip)
        || host.eq_ignore_ascii_case("localhost")
        || host.to_ascii_lowercase().ends_with(".localhost")
        || host.eq_ignore_ascii_case("localhost.localdomain")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_ip_ranges_match_runtime_policy() {
        for raw in [
            "0.0.0.0",
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.0.1",
            "169.254.1.1",
            "169.254.169.254",
            "255.255.255.255",
            "192.0.2.1",
            "198.51.100.1",
            "203.0.113.1",
            "100.64.0.1",
            "198.18.0.1",
            "198.19.255.254",
            "240.0.0.1",
            "224.0.0.1",
            "::",
            "::1",
            "ff02::1",
            "fc00::1",
            "fe80::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:192.168.1.1",
        ] {
            let ip = raw.parse().unwrap();
            assert!(is_blocked_ip(ip, false), "expected {raw} to be blocked");
        }
        assert!(!is_blocked_ip("8.8.8.8".parse().unwrap(), false));
        assert!(!is_blocked_ip(
            "2606:4700:4700::1111".parse().unwrap(),
            false
        ));
    }

    #[test]
    fn strict_hostname_and_loopback_policy() {
        let strict = SsrfPolicy::StrictExternal {
            allow_direct_loopback: false,
        };
        for endpoint in [
            "http://localhost:8000",
            "http://sub.localhost:8000",
            "http://x.local:8000",
            "http://x.internal:8000",
            "http://metadata.google.internal",
            "http://localhost.localdomain:8000",
        ] {
            assert!(validate_http_url(endpoint, strict).is_err(), "{endpoint}");
        }
        let direct = SsrfPolicy::StrictExternal {
            allow_direct_loopback: true,
        };
        assert!(validate_http_url("http://127.0.0.1:8000", direct).is_ok());
        assert!(validate_http_url("http://localhost:8000", direct).is_ok());
        assert!(validate_http_url("http://localhost.:8000", direct).is_ok());
        assert!(validate_http_url("http://[::1]:8000", direct).is_ok());
        assert!(validate_http_url("http://192.168.1.1:8000", direct).is_err());
        assert!(validate_http_url("http://169.254.169.254", direct).is_err());
        // Non-loopback hosts must still reject loopback DNS answers even when direct loopback is allowed.
        assert!(validate_resolved_ip("127.0.0.1".parse().unwrap(), direct, false).is_err());
        assert!(validate_resolved_ip("::1".parse().unwrap(), direct, false).is_err());
        assert!(validate_resolved_ip("::ffff:127.0.0.1".parse().unwrap(), direct, false).is_err());

        let validated = validate_http_url("http://127.0.0.1:8000", direct).unwrap();
        assert!(validate_response_peer(&validated, None, direct).is_err());
        assert!(validate_response_peer(
            &validated,
            Some("8.8.8.8:8000".parse().unwrap()),
            direct
        )
        .is_err());
        assert!(validate_response_peer(
            &validated,
            Some("127.0.0.1:8000".parse().unwrap()),
            direct
        )
        .is_ok());
    }

    #[test]
    fn webdav_allows_lan_but_blocks_metadata_and_special_ranges() {
        let policy = SsrfPolicy::WebdavRemote {
            allow_direct_loopback: true,
        };
        assert!(validate_http_url("http://127.0.0.1:8000", policy).is_ok());
        assert!(validate_http_url("http://192.168.1.2:8000", policy).is_ok());
        assert!(validate_http_url("http://169.254.169.254", policy).is_err());
        assert!(validate_http_url("http://192.0.2.1", policy).is_err());
        assert!(validate_http_url("http://[2001:db8::1]", policy).is_err());
        assert!(validate_http_url("http://metadata.google.internal", policy).is_err());
    }
}
