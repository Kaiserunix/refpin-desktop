use super::{CredentialSlot, CredentialVault};
use crate::BackendResult;
use serde_json::{Map, Value};

pub fn migrate(value: &mut Value, vault: &dyn CredentialVault) -> BackendResult<()> {
    fn walk(value: &mut Value, section: &str, vault: &dyn CredentialVault) -> BackendResult<()> {
        if let Value::Object(map) = value {
            for key in map.keys().cloned().collect::<Vec<_>>() {
                let normalized = key.replace('_', "").to_ascii_lowercase();
                use CredentialSlot::*;
                let slot = match normalized.as_str() {
                    "apikey" if section.contains("openalex") => Some(OpenalexApiKey),
                    "apikey" if section.contains("semanticscholar") => Some(SemanticScholarApiKey),
                    "apikey" if section.contains("embed") => Some(EmbeddingApiKey),
                    "apikey" | "llmapikey" => Some(LlmApiKey),
                    "externaltoken" | "externalparsertoken" | "externalapikey" => {
                        Some(ExternalParserToken)
                    }
                    "semanticscholarapikey" => Some(SemanticScholarApiKey),
                    "openalexapikey" => Some(OpenalexApiKey),
                    "embeddingapikey" => Some(EmbeddingApiKey),
                    "webdavpassword" => Some(WebdavPassword),
                    "synce2epassphrase" | "e2epassphrase" => Some(SyncE2ePassphrase),
                    "s3accesskeyid" | "accesskeyid" => Some(S3AccessKeyId),
                    "s3secretaccesskey" | "secretaccesskey" => Some(S3SecretAccessKey),
                    "proxyusername" => Some(ProxyUsername),
                    "proxypassword" => Some(ProxyPassword),
                    "username" if section.contains("proxy") => Some(ProxyUsername),
                    "password" if section.contains("proxy") => Some(ProxyPassword),
                    _ => None,
                };
                if let Some(slot) = slot {
                    if let Some(secret) =
                        map[&key].as_str().map(str::trim).filter(|s| !s.is_empty())
                    {
                        if vault.get_secret(slot)?.is_none() {
                            vault.set_secret(slot, secret)?;
                        }
                    }
                    map.remove(&key);
                } else if let Some(child) = map.get_mut(&key) {
                    walk(child, &normalized, vault)?;
                }
            }
        } else if let Value::Array(items) = value {
            for item in items {
                walk(item, section, vault)?;
            }
        }
        Ok(())
    }
    walk(value, "", vault)
}

pub fn portable(prefs: &Value) -> Value {
    fn fields(source: &Value, names: &[&str]) -> Map<String, Value> {
        names
            .iter()
            .filter_map(|&name| {
                source
                    .get(name)
                    .filter(|v| v.is_boolean() || v.is_number() || v.is_string())
                    .map(|v| (name.to_owned(), v.clone()))
            })
            .collect()
    }
    let mut out = fields(
        prefs,
        &[
            "theme",
            "keepFigureColor",
            "autoSyncEnabled",
            "readingRulerEnabled",
            "scholarLookupEnabled",
        ],
    );
    if let Some(style @ ("windows" | "mac")) = prefs["windowChromeStyle"].as_str() {
        out.insert("windowChromeStyle".into(), Value::from(style));
    }
    for (key, allowed) in [
        (
            "translateProfile",
            &[
                "providerKind",
                "model",
                "targetLang",
                "concurrency",
                "useGlossaryPrompt",
                "glossaryAutoUpdate",
                "polishMode",
                "streamingTranslationEnabled",
                "stressFactor",
                "rubyTermMode",
            ][..],
        ),
        (
            "layoutParserConfig",
            &["engine", "externalPreset", "autoSuggestComplexPages"],
        ),
        ("academicSearchConfig", &["enabled", "preferOpenAccess"]),
        (
            "cloudSyncConfig",
            &["syncNotes", "syncTranslations", "syncPdfCache"],
        ),
    ] {
        if let Some(section) = prefs.get(key) {
            out.insert(key.into(), Value::Object(fields(section, allowed)));
        }
    }
    Value::Object(out)
}
