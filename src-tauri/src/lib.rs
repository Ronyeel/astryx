mod commands;
mod database;
mod errors;
mod logging;
mod project_store;

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::Manager;

pub(crate) struct AppState {
    pub(crate) database: SqlitePool,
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
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let log_directory = app.path().app_log_dir()?;
            let log_guard = logging::initialize(&log_directory)?;
            app.manage(log_guard);

            let data_directory = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&data_directory)?;
            let database_path = data_directory.join("astryx.sqlite3");
            let database = tauri::async_runtime::block_on(database::connect(&database_path))?;
            tracing::info!("ASTRYX local database initialized");
            app.manage(AppState { database });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            commands::list_projects,
            commands::add_project,
            commands::open_project,
            commands::remove_project
        ])
        .run(tauri::generate_context!())
        .expect("failed to start ASTRYX");
}
