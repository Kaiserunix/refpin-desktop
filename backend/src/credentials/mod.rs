use crate::BackendResult;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialSlot {
    LlmApiKey,
    ExternalParserToken,
    WebdavPassword,
    SyncE2ePassphrase,
}

impl CredentialSlot {
    pub fn account_name(self) -> &'static str {
        match self {
            Self::LlmApiKey => "llm_api_key",
            Self::ExternalParserToken => "external_parser_token",
            Self::WebdavPassword => "webdav_password",
            Self::SyncE2ePassphrase => "sync_e2e_passphrase",
        }
    }
}

pub trait CredentialVault: Send + Sync {
    fn get_secret(&self, slot: CredentialSlot) -> BackendResult<Option<String>>;
    fn set_secret(&self, slot: CredentialSlot, value: &str) -> BackendResult<()>;
    fn delete_secret(&self, slot: CredentialSlot) -> BackendResult<()>;
}
