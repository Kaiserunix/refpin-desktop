use serde::Serialize;
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    status: &'static str,
    current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    available_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    release_notes: Option<String>,
}
pub(crate) fn configured(key: Option<&str>) -> bool {
    key.is_some_and(|k| !k.trim().is_empty())
}
fn failure(error: &tauri_plugin_updater::Error) -> &'static str {
    match error {
        tauri_plugin_updater::Error::Reqwest(e) if e.is_timeout() || e.is_connect() => "offline",
        _ => "error",
    }
}
async fn check(app: &AppHandle) -> (Report, Option<Update>) {
    let mut report = Report {
        status: "not_configured",
        current_version: app.package_info().version.to_string(),
        available_version: None,
        release_notes: None,
    };
    let key = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v["pubkey"].as_str());
    if !configured(key) {
        return (report, None);
    }
    let result = async {
        app.updater_builder()
            .timeout(Duration::from_secs(12))
            .build()?
            .check()
            .await
    }
    .await;
    match result {
        Ok(Some(update)) => {
            report.status = "update_available";
            report.available_version = Some(update.version.clone());
            report.release_notes = update.body.clone();
            return (report, Some(update));
        }
        Ok(None) => report.status = "up_to_date",
        Err(e) => report.status = failure(&e),
    }
    (report, None)
}
#[tauri::command]
pub async fn updater_check(app: AppHandle) -> Report {
    check(&app).await.0
}
#[tauri::command]
pub async fn updater_install(app: AppHandle) -> Result<(), String> {
    let (report, update) = check(&app).await;
    let update = update.ok_or(report.status)?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| failure(&e).to_owned())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_key_disables_check() {
        assert!(!configured(None));
        assert!(!configured(Some("  ")));
        assert!(configured(Some("key")));
    }
    #[tokio::test]
    async fn refused_connection_reports_offline() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let error = updater_http::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://{addr}"))
            .send()
            .await
            .unwrap_err();
        assert_eq!(failure(&error.into()), "offline");
        assert_eq!(
            failure(&tauri_plugin_updater::Error::ReleaseNotFound),
            "error"
        );
    }
}
