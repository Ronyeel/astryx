use std::{io, path::Path, time::Duration};

use sqlx::{
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
    SqlitePool,
};

static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

pub async fn connect(database_path: &Path) -> io::Result<SqlitePool> {
    let options = SqliteConnectOptions::new()
        .filename(database_path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await
        .map_err(io::Error::other)?;

    migrate(&pool).await.map_err(io::Error::other)?;
    Ok(pool)
}

pub async fn migrate(pool: &SqlitePool) -> Result<(), sqlx::migrate::MigrateError> {
    MIGRATOR.run(pool).await
}

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn migration_creates_projects_table_and_enforces_unique_roots() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory SQLite should open");

        super::migrate(&pool)
            .await
            .expect("initial migration should succeed");

        let table_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'projects'",
        )
        .fetch_one(&pool)
        .await
        .expect("projects table should be queryable");
        assert_eq!(table_count, 1);

        sqlx::query(
            "INSERT INTO projects (id, root_path, canonical_path, display_name) VALUES (?, ?, ?, ?)",
        )
        .bind("project-one")
        .bind("/work/one")
        .bind("/work/one")
        .bind("one")
        .execute(&pool)
        .await
        .expect("first project should insert");

        let duplicate = sqlx::query(
            "INSERT INTO projects (id, root_path, canonical_path, display_name) VALUES (?, ?, ?, ?)",
        )
        .bind("project-two")
        .bind("/work/one")
        .bind("/work/one")
        .bind("duplicate")
        .execute(&pool)
        .await;

        assert!(duplicate.is_err(), "canonical project roots must be unique");
    }
}
