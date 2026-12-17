//! ASTRYX desktop backend entrypoint.
//!
//! Wires together Tauri plugins (single-instance, deep-link, opener, dialog),
//! local SQLite persistence, repository analysis commands, syntax highlighting,
//! loopback OAuth sign-in, and the read-only Gemini explanation pipeline.

mod ai_providers;
mod analysis_commands;
mod analysis_control;
mod analysis_store;
mod call_graph;
mod chat_store;
mod commands;
mod database;
mod dead_code;
mod errors;
mod gemini;
mod github;
mod highlighter;
mod live_watch;
mod logging;
pub mod mcp;
mod oauth_callback;
mod path_guard;
mod project_store;

use serde::Serialize;
use sqlx::SqlitePool;
use std::{sync::Arc, time::Duration};
use tauri::{Emitter, Manager};
#[cfg(any(target_os = "linux", target_os = "windows"))]
use tauri_plugin_deep_link::DeepLinkExt;

pub(crate) struct AppState {
    pub(crate) database: SqlitePool,
    pub(crate) analysis_control: Arc<analysis_control::AnalysisControl>,
    pub(crate) ai_cancel_tx: tokio::sync::watch::Sender<u64>,
    pub(crate) http_client: reqwest::Client,
    pub(crate) live_watcher: live_watch::LiveWatcher,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    app_name: &'static str,
    analysis_core_version: &'static str,
    storage_state: &'static str,
}

#[tauri::command]
async fn app_info(state: tauri::State<'_, AppState>) -> Result<AppInfo, errors::CommandError> {
    sqlx::query_scalar::<_, i64>("SELECT 1")
        .fetch_one(&state.database)
        .await
        .map_err(|error| errors::CommandError::database("app_info", error))?;

    Ok(AppInfo {
        app_name: "ASTRYX",
        analysis_core_version: analysis_core::engine_version(),
        storage_state: "ready",
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // tauri-plugin-deep-link ignores invocations with more than one CLI argument;
            // forward any astryx:// callback URL explicitly in case the OS launcher adds flags.
            if argv.len() > 2 {
                let urls: Vec<String> = argv
                    .iter()
                    .skip(1)
                    .filter(|arg| arg.starts_with("astryx://"))
                    .cloned()
                    .collect();
                if !urls.is_empty() {
                    let _ = app.emit("deep-link://new-url", urls);
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_always_on_top(true);
                if let Err(error) = window.set_focus() {
                    tracing::warn!(%error, "Could not focus ASTRYX after a second-instance launch");
                }
                let _ = window.set_always_on_top(false);
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            #[cfg(any(target_os = "linux", target_os = "windows"))]
            if let Err(error) = app.deep_link().register_all() {
                tracing::warn!(%error, "Could not register astryx:// deep-link handler");
            }

            let log_directory = app.path().app_log_dir()?;
            let log_guard = logging::initialize(&log_directory)?;
            app.manage(log_guard);

            let data_directory = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&data_directory)?;
            let database_path = data_directory.join("astryx.sqlite3");
            let database = tauri::async_runtime::block_on(database::connect(&database_path))?;
            let http_client = reqwest::Client::builder()
                .timeout(Duration::from_secs(50))
                .build()?;
            tracing::info!("ASTRYX local database initialized");
            let (ai_cancel_tx, _) = tokio::sync::watch::channel(0u64);
            app.manage(AppState {
                database,
                analysis_control: Arc::new(analysis_control::AnalysisControl::default()),
                ai_cancel_tx,
                http_client,
                live_watcher: live_watch::LiveWatcher::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            commands::list_projects,
            commands::add_project,
            commands::open_project,
            commands::remove_project,
            analysis_commands::analyze_project,
            analysis_commands::cancel_analysis,
            analysis_commands::list_analysis_history,
            analysis_commands::get_analysis,
            analysis_commands::get_analysis_graph,
            analysis_commands::search_analysis_files,
            analysis_commands::list_analysis_files,
            analysis_commands::get_analysis_source,
            dead_code::get_dead_code_report,
            call_graph::get_file_call_graph,
            call_graph::search_analysis_symbols,
            call_graph::trace_execution_paths,
            chat_store::get_chat_thread,
            chat_store::save_chat_thread,
            chat_store::clear_chat_thread,
            ai_providers::list_ai_providers,
            ai_providers::save_ai_provider,
            ai_providers::delete_ai_provider,
            ai_providers::set_active_ai_provider,
            ai_providers::test_ai_provider,
            gemini::explain_codebase,
            gemini::cancel_ai_request,
            github::github_list_repos,
            github::import_github_repo,
            live_watch::watch_project,
            oauth_callback::start_oauth_callback_server
        ])
        .run(tauri::generate_context!())
        .expect("failed to start ASTRYX");
}
