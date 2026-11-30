use crate::{
    credentials::{CredentialSlot, CredentialVault},
    BackendError, BackendResult,
};
use serde::{Deserialize, Serialize};
#[derive(Default, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    System,
    None,
    Manual,
}
#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct ProxyConfig {
    pub mode: Mode,
    pub url: String,
}
impl ProxyConfig {
    pub fn validate(&self) -> BackendResult<()> {
        if self.url.is_empty() && self.mode != Mode::Manual {
            return Ok(());
        }
        let bad = || {
            BackendError::InvalidInput(
                "Proxy URL must contain only a supported scheme, host and optional port".into(),
            )
        };
        let url = url::Url::parse(&self.url).map_err(|_| bad())?;
        if !matches!(url.scheme(), "http" | "https" | "socks5" | "socks5h")
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || !matches!(url.path(), "" | "/")
            || url.fragment().is_some()
            || url.query().is_some()
        {
            return Err(bad());
        }
        Ok(())
    }
    pub fn manual(&self, vault: &dyn CredentialVault) -> BackendResult<Option<reqwest::Proxy>> {
        self.validate()?;
        if self.mode != Mode::Manual {
            return Ok(None);
        }
        let mut proxy = reqwest::Proxy::all(&self.url)
            .map_err(|_| BackendError::InvalidInput("Invalid proxy configuration".into()))?;
        if let Some(user) = vault.get_secret(CredentialSlot::ProxyUsername)? {
            let password = vault
                .get_secret(CredentialSlot::ProxyPassword)?
                .unwrap_or_default();
            proxy = proxy.basic_auth(&user, &password);
        }
        Ok(Some(proxy))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_embedded_credentials_and_redacts_errors() {
        for url in [
            "http://alice:secret@localhost:8080",
            "file:///secret",
            "socks5://host?token=secret",
            "https://host/secret",
        ] {
            let e = ProxyConfig {
                mode: Mode::Manual,
                url: url.into(),
            }
            .validate()
            .unwrap_err()
            .to_string();
            assert!(!e.contains("secret"));
            assert!(!e.contains("alice"));
        }
        for scheme in ["http", "https", "socks5", "socks5h"] {
            assert!(ProxyConfig {
                mode: Mode::Manual,
                url: format!("{scheme}://127.0.0.1:1080")
            }
            .validate()
            .is_ok());
        }
    }
}
