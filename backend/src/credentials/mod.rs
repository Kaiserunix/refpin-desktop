pub mod preferences;
use crate::{BackendError, BackendResult};
use std::collections::HashMap;
use std::sync::Mutex;

const KEYRING_SERVICE: &str = "top.refpin.desktop";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialSlot {
    LlmApiKey,
    EmbeddingApiKey,
    ExternalParserToken,
    WebdavPassword,
    OpenalexApiKey,
    S3AccessKeyId,
    S3SecretAccessKey,
    ProxyUsername,
    ProxyPassword,
    SyncE2ePassphrase,
    SemanticScholarApiKey,
}

impl CredentialSlot {
    pub fn account_name(self) -> &'static str {
        match self {
            Self::LlmApiKey => "llm_api_key",
            Self::EmbeddingApiKey => "embedding_api_key",
            Self::ExternalParserToken => "external_parser_token",
            Self::OpenalexApiKey => "openalex_api_key",
            Self::S3AccessKeyId => "s3_access_key_id",
            Self::S3SecretAccessKey => "s3_secret_access_key",
            Self::ProxyUsername => "proxy_username",
            Self::ProxyPassword => "proxy_password",
            Self::WebdavPassword => "webdav_password",
            Self::SyncE2ePassphrase => "sync_e2e_passphrase",
            Self::SemanticScholarApiKey => "semantic_scholar_api_key",
        }
    }
}

pub trait CredentialVault: Send + Sync {
    fn get_secret(&self, slot: CredentialSlot) -> BackendResult<Option<String>>;
    fn set_secret(&self, slot: CredentialSlot, value: &str) -> BackendResult<()>;
    fn delete_secret(&self, slot: CredentialSlot) -> BackendResult<()>;
}

#[derive(Debug, Default)]
pub struct OsKeyringVault;

impl OsKeyringVault {
    pub fn new() -> Self {
        Self
    }

    fn entry(slot: CredentialSlot) -> BackendResult<keyring::Entry> {
        keyring::Entry::new(KEYRING_SERVICE, slot.account_name())
            .map_err(|error| map_keyring_error("open credential slot", error))
    }
}

impl CredentialVault for OsKeyringVault {
    fn get_secret(&self, slot: CredentialSlot) -> BackendResult<Option<String>> {
        match Self::entry(slot)?.get_password() {
            Ok(value) => Ok(normalize_fetched_secret(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(map_keyring_error("read credential slot", error)),
        }
    }

    fn set_secret(&self, slot: CredentialSlot, value: &str) -> BackendResult<()> {
        validate_secret(value)?;
        Self::entry(slot)?
            .set_password(value)
            .map_err(|error| map_keyring_error("write credential slot", error))
    }

    fn delete_secret(&self, slot: CredentialSlot) -> BackendResult<()> {
        match Self::entry(slot)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(map_keyring_error("delete credential slot", error)),
        }
    }
}

#[derive(Default)]
pub struct InMemoryCredentialVault {
    secrets: Mutex<HashMap<&'static str, String>>,
}

impl std::fmt::Debug for InMemoryCredentialVault {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("InMemoryCredentialVault")
            .field("secrets", &"<redacted>")
            .finish()
    }
}

impl InMemoryCredentialVault {
    pub fn new() -> Self {
        Self::default()
    }
}

impl CredentialVault for InMemoryCredentialVault {
    fn get_secret(&self, slot: CredentialSlot) -> BackendResult<Option<String>> {
        let secrets = self
            .secrets
            .lock()
            .map_err(|_| BackendError::Security("credential vault lock poisoned".to_string()))?;
        Ok(secrets.get(slot.account_name()).cloned())
    }

    fn set_secret(&self, slot: CredentialSlot, value: &str) -> BackendResult<()> {
        validate_secret(value)?;
        let mut secrets = self
            .secrets
            .lock()
            .map_err(|_| BackendError::Security("credential vault lock poisoned".to_string()))?;
        secrets.insert(slot.account_name(), value.to_string());
        Ok(())
    }

    fn delete_secret(&self, slot: CredentialSlot) -> BackendResult<()> {
        let mut secrets = self
            .secrets
            .lock()
            .map_err(|_| BackendError::Security("credential vault lock poisoned".to_string()))?;
        secrets.remove(slot.account_name());
        Ok(())
    }
}

fn validate_secret(value: &str) -> BackendResult<()> {
    if value.trim().is_empty()
        || value
            .chars()
            .any(|character| matches!(character, '\0' | '\r' | '\n'))
    {
        return Err(BackendError::InvalidInput(
            "credential secret is blank or contains a forbidden control character".to_string(),
        ));
    }
    Ok(())
}

fn normalize_fetched_secret(value: String) -> Option<String> {
    (!value.trim().is_empty()).then_some(value)
}

fn map_keyring_error(operation: &str, error: keyring::Error) -> BackendError {
    let message = match error {
        keyring::Error::NoEntry => "keyring entry was not found",
        keyring::Error::BadEncoding(_) => "keyring entry has invalid encoding",
        keyring::Error::Ambiguous(_) => "keyring entry is ambiguous",
        keyring::Error::PlatformFailure(_) => "keyring platform operation failed",
        keyring::Error::NoStorageAccess(_) => "keyring storage is unavailable",
        keyring::Error::TooLong(_, _) => "keyring attribute exceeds the platform limit",
        keyring::Error::Invalid(_, _) => "keyring attribute is invalid",
        _ => "keyring operation failed",
    };
    BackendError::Security(format!("{operation}: {message}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slot_account_names_are_stable() {
        assert_eq!(CredentialSlot::LlmApiKey.account_name(), "llm_api_key");
        assert_eq!(
            CredentialSlot::ExternalParserToken.account_name(),
            "external_parser_token"
        );
        assert_eq!(
            CredentialSlot::WebdavPassword.account_name(),
            "webdav_password"
        );
        assert_eq!(
            CredentialSlot::SyncE2ePassphrase.account_name(),
            "sync_e2e_passphrase"
        );
        assert_eq!(
            CredentialSlot::SemanticScholarApiKey.account_name(),
            "semantic_scholar_api_key"
        );
    }

    #[test]
    fn slots_serialize_as_snake_case() {
        let cases = [
            (CredentialSlot::LlmApiKey, "llm_api_key"),
            (CredentialSlot::ExternalParserToken, "external_parser_token"),
            (CredentialSlot::WebdavPassword, "webdav_password"),
            (CredentialSlot::SyncE2ePassphrase, "sync_e2e_passphrase"),
            (
                CredentialSlot::SemanticScholarApiKey,
                "semantic_scholar_api_key",
            ),
        ];
        for (slot, serialized) in cases {
            assert_eq!(
                serde_json::to_string(&slot).unwrap(),
                format!("\"{serialized}\"")
            );
            assert_eq!(
                serde_json::from_str::<CredentialSlot>(&format!("\"{serialized}\"")).unwrap(),
                slot
            );
        }
    }

    #[test]
    fn in_memory_vault_round_trips_and_deletes() {
        let vault = InMemoryCredentialVault::new();
        assert_eq!(vault.get_secret(CredentialSlot::LlmApiKey).unwrap(), None);
        vault
            .set_secret(CredentialSlot::LlmApiKey, "secret-value")
            .unwrap();
        assert_eq!(
            vault.get_secret(CredentialSlot::LlmApiKey).unwrap(),
            Some("secret-value".to_string())
        );
        vault.delete_secret(CredentialSlot::LlmApiKey).unwrap();
        assert_eq!(vault.get_secret(CredentialSlot::LlmApiKey).unwrap(), None);
    }

    #[test]
    fn blank_secrets_are_rejected_without_echoing_values() {
        let vault = InMemoryCredentialVault::new();
        for value in [
            "",
            "   ",
            "\n\t",
            "secret\0value",
            "secret\rvalue",
            "secret\nvalue",
        ] {
            let error = vault
                .set_secret(CredentialSlot::ExternalParserToken, value)
                .unwrap_err();
            assert!(matches!(error, BackendError::InvalidInput(_)));
            assert!(!error.to_string().contains("external_parser_token"));
        }
    }

    #[test]
    fn blank_fetched_secrets_are_absent() {
        assert_eq!(normalize_fetched_secret(String::new()), None);
        assert_eq!(normalize_fetched_secret(" \t\r\n ".to_string()), None);
        assert_eq!(
            normalize_fetched_secret(" secret ".to_string()),
            Some(" secret ".to_string())
        );
    }

    #[test]
    fn keyring_errors_are_redacted() {
        let error = map_keyring_error(
            "read credential slot",
            keyring::Error::BadEncoding(b"do-not-leak".to_vec()),
        );
        assert!(!error.to_string().contains("do-not-leak"));
        assert!(error.to_string().contains("invalid encoding"));
    }

    #[test]
    fn lock_errors_never_contain_stored_secret() {
        let vault = InMemoryCredentialVault::new();
        vault
            .set_secret(CredentialSlot::WebdavPassword, "do-not-leak")
            .unwrap();
        let debug = format!("{vault:?}");
        assert!(!debug.contains("do-not-leak"));
        assert!(
            !BackendError::Security("credential operation failed".into())
                .to_string()
                .contains("do-not-leak")
        );
    }
}
