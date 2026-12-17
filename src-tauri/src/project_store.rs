use std::path::{Path, PathBuf};

use serde::Serialize;
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use crate::errors::CommandError;

#[derive(Clone, Debug, FromRow, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub root_path: String,
    pub canonical_path: String,
    pub display_name: String,
    pub created_at: String,
    pub updated_at: String,
}

pub async fn list(pool: &SqlitePool) -> Result<Vec<Project>, CommandError> {
    sqlx::query_as::<_, Project>(
        "SELECT id, root_path, canonical_path, display_name, created_at, updated_at \
         FROM projects ORDER BY updated_at DESC, created_at DESC, id ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("list_projects", error))
}

pub async fn add(pool: &SqlitePool, selected_path: String) -> Result<Project, CommandError> {
    let (root_path, canonical_path, display_name) = normalize_selected_directory(&selected_path)?;
    let id = Uuid::new_v4().to_string();

    let inserted = sqlx::query_as::<_, Project>(
        "INSERT INTO projects (id, root_path, canonical_path, display_name) \
         VALUES (?, ?, ?, ?) ON CONFLICT(canonical_path) DO NOTHING \
         RETURNING id, root_path, canonical_path, display_name, created_at, updated_at",
    )
    .bind(id)
    .bind(root_path)
    .bind(canonical_path)
    .bind(display_name)
    .fetch_optional(pool)
    .await
    .map_err(|error| CommandError::database("add_project", error))?;

    inserted.ok_or_else(CommandError::project_already_registered)
}

pub async fn open(pool: &SqlitePool, id: String) -> Result<Project, CommandError> {
    let project = sqlx::query_as::<_, Project>(
        "SELECT id, root_path, canonical_path, display_name, created_at, updated_at \
         FROM projects WHERE id = ?",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await
    .map_err(|error| CommandError::database("open_project", error))?
    .ok_or_else(CommandError::project_not_found)?;

    validate_registered_directory(&project.root_path, &project.canonical_path)?;

    sqlx::query_as::<_, Project>(
        "UPDATE projects SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE id = ? RETURNING id, root_path, canonical_path, display_name, created_at, updated_at",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .map_err(|error| CommandError::database("open_project", error))
}

pub async fn add_or_reopen(
    pool: &SqlitePool,
    selected_path: String,
) -> Result<Project, CommandError> {
    let (root_path, canonical_path, display_name) = normalize_selected_directory(&selected_path)?;

    if let Some(existing) = sqlx::query_as::<_, Project>(
        "UPDATE projects SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE canonical_path = ? \
         RETURNING id, root_path, canonical_path, display_name, created_at, updated_at",
    )
    .bind(&canonical_path)
    .fetch_optional(pool)
    .await
    .map_err(|error| CommandError::database("reopen_project", error))?
    {
        return Ok(existing);
    }

    let id = Uuid::new_v4().to_string();
    sqlx::query_as::<_, Project>(
        "INSERT INTO projects (id, root_path, canonical_path, display_name) \
         VALUES (?, ?, ?, ?) \
         RETURNING id, root_path, canonical_path, display_name, created_at, updated_at",
    )
    .bind(id)
    .bind(root_path)
    .bind(canonical_path)
    .bind(display_name)
    .fetch_one(pool)
    .await
    .map_err(|error| CommandError::database("add_or_reopen_project", error))
}

pub async fn get_validated(pool: &SqlitePool, id: &str) -> Result<Project, CommandError> {
    let project = sqlx::query_as::<_, Project>(
        "SELECT id, root_path, canonical_path, display_name, created_at, updated_at \
         FROM projects WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|error| CommandError::database("get_project", error))?
    .ok_or_else(CommandError::project_not_found)?;

    validate_registered_directory(&project.root_path, &project.canonical_path)?;
    Ok(project)
}

pub async fn remove(pool: &SqlitePool, id: String) -> Result<(), CommandError> {
    let result = sqlx::query("DELETE FROM projects WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|error| CommandError::database("remove_project", error))?;

    if result.rows_affected() == 0 {
        return Err(CommandError::project_not_found());
    }

    Ok(())
}

fn normalize_selected_directory(
    selected_path: &str,
) -> Result<(String, String, String), CommandError> {
    let selected = PathBuf::from(selected_path);
    if !selected.is_absolute() {
        return Err(CommandError::project_directory());
    }

    let canonical = selected
        .canonicalize()
        .map_err(|_| CommandError::project_directory())?;
    if !canonical.is_dir() {
        return Err(CommandError::project_directory());
    }

    let root_path = selected
        .to_str()
        .ok_or_else(CommandError::unsupported_path)?
        .to_owned();
    let canonical_path = canonical
        .to_str()
        .ok_or_else(CommandError::unsupported_path)?
        .to_owned();
    let display_name = canonical
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_owned)
        .unwrap_or_else(|| canonical_path.clone());

    Ok((root_path, canonical_path, display_name))
}

fn validate_registered_directory(
    root_path: &str,
    expected_canonical_path: &str,
) -> Result<(), CommandError> {
    let canonical = Path::new(root_path)
        .canonicalize()
        .map_err(|_| CommandError::project_directory_unavailable())?;
    if !canonical.is_dir() {
        return Err(CommandError::project_directory_unavailable());
    }

    let current_canonical_path = canonical
        .to_str()
        .ok_or_else(CommandError::unsupported_path)?;
    if current_canonical_path != expected_canonical_path {
        return Err(CommandError::project_path_changed());
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;

    use super::{add, list, open, remove};
    use crate::database;

    async fn test_pool() -> sqlx::SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory SQLite should open");
        database::migrate(&pool)
            .await
            .expect("project migration should run");
        pool
    }

    #[tokio::test]
    async fn project_lifecycle_persists_and_remove_preserves_original_directory() {
        let pool = test_pool().await;
        let directory = tempfile::tempdir().expect("temporary project directory should exist");
        let selected_path = directory.path().to_string_lossy().into_owned();

        let created = add(&pool, selected_path.clone())
            .await
            .expect("selected directory should register");
        let expected_name = directory
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(created.display_name, expected_name);

        let projects = list(&pool).await.expect("project list should load");
        assert_eq!(projects, vec![created.clone()]);

        let opened = open(&pool, created.id.clone())
            .await
            .expect("registered project should open");
        assert_eq!(opened.id, created.id);

        remove(&pool, created.id)
            .await
            .expect("project should be removed from ASTRYX");
        assert!(
            directory.path().is_dir(),
            "removal must not delete user files"
        );
        assert!(list(&pool)
            .await
            .expect("project list should reload")
            .is_empty());
    }

    #[tokio::test]
    async fn registering_the_same_canonical_directory_twice_is_rejected() {
        let pool = test_pool().await;
        let directory = tempfile::tempdir().expect("temporary project directory should exist");
        let selected_path = directory.path().to_string_lossy().into_owned();

        add(&pool, selected_path.clone())
            .await
            .expect("first registration should succeed");
        let duplicate = add(&pool, selected_path).await;

        assert_eq!(
            duplicate
                .expect_err("duplicate root should be rejected")
                .code,
            "PROJECT_ALREADY_REGISTERED"
        );
    }

    #[tokio::test]
    async fn non_directory_paths_are_rejected() {
        let pool = test_pool().await;
        let directory = tempfile::tempdir().expect("temporary directory should exist");
        let file_path = directory.path().join("notes.txt");
        std::fs::write(&file_path, "not a repository directory")
            .expect("test file should be written");

        let error = add(&pool, file_path.to_string_lossy().into_owned())
            .await
            .expect_err("a file must not be registered as a project");
        assert_eq!(error.code, "INVALID_PROJECT_DIRECTORY");
    }
}
