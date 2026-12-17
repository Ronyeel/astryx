//! Local SQLite persistence for per-project AI chat conversations.
//!
//! Keeps conversation history across app restarts and automatically cascades
//! deletes when a project is removed.

use serde_json::Value;
use sqlx::SqlitePool;
use tauri::State;

use crate::{errors::CommandError, AppState};

const MAX_PERSISTED_MESSAGES: usize = 80;
const MAX_PAYLOAD_BYTES: usize = 512 * 1024;

#[tauri::command]
pub async fn get_chat_thread(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<Value>, CommandError> {
    load_thread(&state.database, &project_id).await
}

#[tauri::command]
pub async fn save_chat_thread(
    state: State<'_, AppState>,
    project_id: String,
    messages: Vec<Value>,
) -> Result<(), CommandError> {
    upsert_thread(&state.database, &project_id, messages).await
}

#[tauri::command]
pub async fn clear_chat_thread(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<(), CommandError> {
    delete_thread(&state.database, &project_id).await
}

async fn load_thread(pool: &SqlitePool, project_id: &str) -> Result<Vec<Value>, CommandError> {
    let raw: Option<String> =
        sqlx::query_scalar("SELECT messages_json FROM ai_chat_threads WHERE project_id = ?")
            .bind(project_id)
            .fetch_optional(pool)
            .await
            .map_err(|error| CommandError::database("load_chat_thread", error))?;

    let Some(json_str) = raw else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str::<Vec<Value>>(&json_str).unwrap_or_default())
}

async fn upsert_thread(
    pool: &SqlitePool,
    project_id: &str,
    mut messages: Vec<Value>,
) -> Result<(), CommandError> {
    if messages.is_empty() {
        return delete_thread(pool, project_id).await;
    }
    if messages.len() > MAX_PERSISTED_MESSAGES {
        let start = messages.len() - MAX_PERSISTED_MESSAGES;
        messages = messages.split_off(start);
    }
    let serialized = serde_json::to_string(&messages).unwrap_or_else(|_| "[]".to_owned());
    if serialized.len() > MAX_PAYLOAD_BYTES {
        return Ok(());
    }

    sqlx::query(
        "INSERT INTO ai_chat_threads (project_id, messages_json, updated_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(project_id) DO UPDATE SET
           messages_json = excluded.messages_json,
           updated_at = excluded.updated_at",
    )
    .bind(project_id)
    .bind(&serialized)
    .execute(pool)
    .await
    .map_err(|error| CommandError::database("save_chat_thread", error))?;
    Ok(())
}

async fn delete_thread(pool: &SqlitePool, project_id: &str) -> Result<(), CommandError> {
    sqlx::query("DELETE FROM ai_chat_threads WHERE project_id = ?")
        .bind(project_id)
        .execute(pool)
        .await
        .map_err(|error| CommandError::database("clear_chat_thread", error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tempfile::tempdir;

    use super::{delete_thread, load_thread, upsert_thread};
    use crate::{database, project_store};

    #[tokio::test]
    async fn persists_and_clears_chat_threads_per_project() {
        let dir = tempdir().unwrap();
        let repo_dir = dir.path().join("repo");
        std::fs::create_dir_all(&repo_dir).unwrap();
        let pool = database::connect(&dir.path().join("test.sqlite3"))
            .await
            .unwrap();
        let project = project_store::add(&pool, repo_dir.to_str().unwrap().to_owned())
            .await
            .unwrap();

        assert!(load_thread(&pool, &project.id).await.unwrap().is_empty());

        let msgs = vec![json!({ "id": "u-1", "role": "user", "text": "Hello" })];
        upsert_thread(&pool, &project.id, msgs.clone())
            .await
            .unwrap();
        assert_eq!(load_thread(&pool, &project.id).await.unwrap(), msgs);

        delete_thread(&pool, &project.id).await.unwrap();
        assert!(load_thread(&pool, &project.id).await.unwrap().is_empty());
    }
}
