use crate::{db::Database, http::validate_http_url, PREFS_KV_KEY};
use refpin_backend::credentials::CredentialSlot;
use serde_json::Value;
use url::Url;

pub fn preferences(db: &Database) -> Result<Value, String> {
    db.get_kv(PREFS_KV_KEY)?
        .map(|s| serde_json::from_str(&s).map_err(|_| "Invalid saved service preferences".into()))
        .unwrap_or(Ok(Value::Null))
}

pub fn origin(saved: &str, requested: &Url) -> Result<Url, String> {
    let saved = validate_http_url(saved)?;
    if !saved.username().is_empty()
        || saved.password().is_some()
        || !requested.username().is_empty()
        || requested.password().is_some()
        || saved.origin() != requested.origin()
    {
        return Err("Destination differs from the saved service origin".into());
    }
    Ok(saved)
}

pub fn completion(prefs: &Value, provider: &str, requested: &str) -> Result<String, String> {
    let configured = prefs
        .pointer("/translateProfile/providerKind")
        .and_then(Value::as_str)
        .unwrap_or("openai_compat");
    if !matches!(provider, "ollama" | "openai_compat") || configured != provider {
        return Err("Provider differs from saved translation profile".into());
    }
    let base = prefs
        .pointer("/translateProfile/apiBaseUrl")
        .and_then(Value::as_str)
        .unwrap_or("https://api.deepseek.com/v1");
    let requested = validate_http_url(requested)?;
    let mut endpoint = origin(base, &requested)?;
    let path = endpoint.path().trim_end_matches('/');
    if !path.ends_with("/chat/completions") {
        endpoint.set_path(&format!("{path}/chat/completions"));
    }
    if endpoint != requested {
        return Err("Completion endpoint differs from saved profile".into());
    }
    Ok(endpoint.to_string())
}

pub fn bearer(db: &Database, slot: Option<CredentialSlot>, requested: &Url) -> Result<(), String> {
    let Some(slot) = slot else { return Ok(()) };
    let prefs = preferences(db)?;
    let saved = match slot {
        CredentialSlot::LlmApiKey => {
            if prefs
                .pointer("/translateProfile/providerKind")
                .and_then(Value::as_str)
                .unwrap_or("openai_compat")
                != "openai_compat"
            {
                return Err("Saved provider does not use this credential".into());
            }
            prefs
                .pointer("/translateProfile/apiBaseUrl")
                .and_then(Value::as_str)
                .unwrap_or("https://api.deepseek.com/v1")
        }
        CredentialSlot::ExternalParserToken => prefs
            .pointer("/layoutParserConfig/externalEndpoint")
            .and_then(Value::as_str)
            .ok_or("Save the parser endpoint first")?,
        CredentialSlot::SemanticScholarApiKey => "https://api.semanticscholar.org",
        _ => return Err("Credential is not a bearer slot".into()),
    };
    origin(saved, requested)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_completion_includes_provider_scheme_and_port() {
        for host in ["localhost", "127.0.0.1"] {
            let base = format!("http://{host}:11434/v1");
            let prefs =
                serde_json::json!({"translateProfile":{"providerKind":"ollama","apiBaseUrl":base}});
            let target = format!("{base}/chat/completions");
            assert_eq!(completion(&prefs, "ollama", &target).unwrap(), target);
            assert!(completion(&prefs, "openai_compat", &target).is_err());
            assert!(completion(&prefs, "ollama", &target.replace("11434", "8080")).is_err());
            assert!(completion(&prefs, "ollama", &target.replace("http:", "https:")).is_err());
        }
    }
}
