mod commands;
mod db;

use commands::{HttpClient, LaunchFiles};
use db::Database;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

fn extract_pdf_args<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|arg| {
            !arg.starts_with('-')
                && arg.to_ascii_lowercase().ends_with(".pdf")
                && PathBuf::from(arg).is_file()
        })
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_files = extract_pdf_args(std::env::args());

    let http_client = reqwest::Client::builder()
        .user_agent("RefPin-Desktop/0.1")
        .build()
        .expect("build reqwest client");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let pdfs = extract_pdf_args(argv);
            if !pdfs.is_empty() {
                let _ = app.emit("refpin://open-files", pdfs);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .manage(LaunchFiles(Mutex::new(initial_files)))
        .manage(HttpClient(http_client))
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("resolve app_data_dir: {e}"))?;
            let db_path = data_dir.join("refpin.db");
            let database = Database::open(&db_path)?;
            app.manage(database);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_launch_files,
            commands::read_pdf_file,
            commands::write_export_file,
            commands::fetch_remote_pdf,
            commands::http_post_json,
            commands::db_list_recent_papers,
            commands::db_upsert_paper,
            commands::db_delete_paper,
            commands::db_load_paper_state,
            commands::db_save_pins,
            commands::db_save_highlights,
            commands::db_get_translations,
            commands::db_put_translations,
            commands::db_get_kv,
            commands::db_set_kv,
        ])
        .run(tauri::generate_context!())
        .expect("error while running RefPin Desktop");
}
