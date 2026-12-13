use tauri::State;

use crate::{errors::CommandError, project_store, AppState};

#[tauri::command]
pub async fn list_projects(
    state: State<'_, AppState>,
) -> Result<Vec<project_store::Project>, CommandError> {
    project_store::list(&state.database).await
}

#[tauri::command]
pub async fn add_project(
    state: State<'_, AppState>,
    selected_path: String,
) -> Result<project_store::Project, CommandError> {
    project_store::add(&state.database, selected_path).await
}

#[tauri::command]
pub async fn open_project(
    state: State<'_, AppState>,
    id: String,
) -> Result<project_store::Project, CommandError> {
    project_store::open(&state.database, id).await
}

#[tauri::command]
pub async fn remove_project(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    project_store::remove(&state.database, id).await
}
