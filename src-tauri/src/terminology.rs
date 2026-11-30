use refpin_backend::{
    storage::SqliteStorage,
    terminology::{
        classify_paper_domains,
        packs::{install_pack, sync_all_packs, PackInfo, PackSyncReport},
        Candidate, DomainTerm, ResolvedTerm,
    },
};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub fn terminology_classify_paper(
    arxiv_category: Option<String>,
    title: String,
    abstract_text: Option<String>,
    headings: Option<Vec<String>>,
) -> Vec<Candidate> {
    classify_paper_domains(
        arxiv_category.as_deref().unwrap_or_default(),
        &title,
        abstract_text.as_deref().unwrap_or_default(),
        headings.as_deref().unwrap_or_default(),
    )
}

#[tauri::command]
pub fn terminology_resolve_glossary(
    db: State<'_, Arc<SqliteStorage>>,
    paper_hash: String,
    domains: Vec<String>,
    src_lang: String,
    dst_lang: String,
) -> Result<Vec<ResolvedTerm>, String> {
    db.resolve_glossary(&paper_hash, &domains, &src_lang, &dst_lang)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminology_list_domain_terms(
    db: State<'_, Arc<SqliteStorage>>,
    domain: String,
    src_lang: String,
    dst_lang: String,
) -> Result<Vec<DomainTerm>, String> {
    db.list_domain_terms(&domain, &src_lang, &dst_lang)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminology_upsert_domain_term(
    db: State<'_, Arc<SqliteStorage>>,
    domain: String,
    src_lang: String,
    dst_lang: String,
    term: String,
    translation: String,
    locked: bool,
) -> Result<(), String> {
    db.upsert_domain_term(&domain, &src_lang, &dst_lang, &term, &translation, locked)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminology_delete_domain_term(
    db: State<'_, Arc<SqliteStorage>>,
    domain: String,
    src_lang: String,
    dst_lang: String,
    term: String,
) -> Result<(), String> {
    db.delete_domain_term(&domain, &src_lang, &dst_lang, &term)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminology_list_packs(db: State<'_, Arc<SqliteStorage>>) -> Result<Vec<PackInfo>, String> {
    db.list_packs().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn terminology_install_pack(
    db: State<'_, Arc<SqliteStorage>>,
    domain: String,
    mirror_url: Option<String>,
) -> Result<PackInfo, String> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || install_pack(&db, &domain, mirror_url.as_deref()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn terminology_sync_all_packs(
    db: State<'_, Arc<SqliteStorage>>,
    mirror_url: Option<String>,
) -> Result<PackSyncReport, String> {
    let db = Arc::clone(db.inner());
    crate::library::worker(move || sync_all_packs(&db, mirror_url.as_deref())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands;
    use serde_json::{json, Value};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};

    fn with_commands(test: impl FnOnce(&dyn Fn(&str, Value) -> Result<Value, Value>)) {
        let app = mock_builder()
            .manage(Arc::new(SqliteStorage::open_in_memory().unwrap()))
            .invoke_handler(tauri::generate_handler![
                terminology_classify_paper,
                terminology_resolve_glossary,
                terminology_list_domain_terms,
                terminology_upsert_domain_term,
                terminology_delete_domain_term,
                terminology_list_packs,
                terminology_install_pack,
                terminology_sync_all_packs,
                commands::db_get_translation_records,
                commands::db_put_translation_drafts,
                commands::db_polish_translations
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let view = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let invoke = |cmd: &str, body: Value| {
            get_ipc_response(
                &view,
                tauri::webview::InvokeRequest {
                    cmd: cmd.into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: if cfg!(any(windows, target_os = "android")) {
                        "http://tauri.localhost"
                    } else {
                        "tauri://localhost"
                    }
                    .parse()
                    .unwrap(),
                    body: tauri::ipc::InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.into(),
                },
            )
            .map(|r| r.deserialize::<Value>().unwrap())
        };
        test(&invoke);
    }

    #[test]
    fn translation_draft_and_review_commands_match_the_adapter_payload() {
        with_commands(|invoke| {
            let key =
                json!({"paperHash":"p","providerKey":"provider","model":"draft","targetLang":"zh"});
            let mut args = key.clone();
            args["glossaryFingerprint"] = json!("terms1");
            args["entries"] = json!([{"blockHash":"block","translatedText":"text 1","encodedText":"text [[M0]]"}]);
            let saved = invoke("db_put_translation_drafts", args.clone()).unwrap();
            let records = invoke("db_get_translation_records", key.clone()).unwrap();
            assert!(saved["block"].is_string());
            assert_eq!(records["block"]["baseHash"], saved["block"]);
            assert_eq!(records["block"]["encodedText"], "text [[M0]]");
            assert_eq!(records["block"]["stage"], "draft");
            args["entries"][0]["baseHash"] = json!("stale");
            assert_eq!(
                invoke("db_polish_translations", args.clone()).unwrap(),
                false
            );
            args["entries"][0]["baseHash"] = saved["block"].clone();
            assert_eq!(invoke("db_polish_translations", args).unwrap(), true);
            let records = invoke("db_get_translation_records", key).unwrap();
            assert_eq!(records["block"]["stage"], "polished");
            assert!(records["block"]["reviewedAt"].is_number());
        });
    }

    #[test]
    fn terminology_commands_accept_desktop_adapter_payloads() {
        with_commands(|invoke| {
            let candidates = invoke(
            "terminology_classify_paper",
            json!({"arxivCategory":"cs.CL","title":"Transformer","abstractText":"","headings":[]}),
        )
        .unwrap();
            assert_eq!(candidates[0]["domain"], "nlp");
            assert!(candidates[0]["confidence"].is_number());
            let pair = json!({"domain":"nlp","srcLang":"en","dstLang":"zh-CN"});
            let mut write = pair.clone();
            write["term"] = json!("Transformer");
            write["translation"] = json!("我的译名");
            write["locked"] = json!(true);
            assert_eq!(
                invoke("terminology_upsert_domain_term", write.clone()).unwrap(),
                Value::Null
            );
            let list = invoke("terminology_list_domain_terms", pair.clone()).unwrap();
            let user = list
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["layer"] == "user")
                .unwrap();
            assert_eq!(user["srcLang"], "en");
            assert_eq!(user["norm"], "transformer");
            let args =
                json!({"paperHash":"article","domains":["nlp"],"srcLang":"en","dstLang":"zh-CN"});
            let glossary = invoke("terminology_resolve_glossary", args.clone()).unwrap();
            assert!(glossary
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["translation"] == "我的译名" && t["locked"] == true));
            invoke("terminology_delete_domain_term", write).unwrap();
            let glossary = invoke("terminology_resolve_glossary", args).unwrap();
            assert!(glossary
                .as_array()
                .unwrap()
                .iter()
                .all(|t| t["layer"] != "user"));
            let packs = invoke("terminology_list_packs", json!({})).unwrap();
            assert_eq!(packs.as_array().unwrap().len(), 8);
            assert!(packs[0]["termCount"].is_number());
            assert!(invoke(
                "terminology_install_pack",
                json!({"domain":"nlp","mirrorUrl":"file:///manifest.json"})
            )
            .is_err());
            let report = invoke(
                "terminology_sync_all_packs",
                json!({"mirrorUrl":"file:///secret"}),
            )
            .unwrap();
            assert_eq!(report["status"], "invalid_source");
            assert_eq!(report["updatedDomains"], json!([]));
            assert!(report["totalTerms"].as_u64().unwrap() >= 560);
            assert!(report["checkedAt"].as_i64().unwrap() > 0);
            assert!(!report["detail"].as_str().unwrap().contains("secret"));
            assert_eq!(report["packs"], packs);
            assert_eq!(invoke("terminology_list_packs", json!({})).unwrap(), packs);
        });
    }
}
