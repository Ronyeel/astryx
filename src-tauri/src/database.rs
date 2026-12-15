use std::{io, path::Path, time::Duration};

use sqlx::{
    migrate::Migrator,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};

static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

// The first is the original migration 2. The second was recorded briefly by a
// build that changed migration 2 after it had already run on the local database.
const LEGACY_ANALYSIS_HISTORY_CHECKSUMS: [&str; 2] = [
    "D5E8124DAB70E5919504B8897DEB0E8E777623B992530D1679A595E8D19FF94F402F8E6A41142A0E973E21C4B92E1502",
    "376146F25B7FB6F582E9AE9BC6DF2ABB2B11678020A46A6D0A0F23231E6FA149757561104C00390812C972CC4ECBBCC4",
];

pub async fn connect(database_path: &Path) -> io::Result<SqlitePool> {
    let options = SqliteConnectOptions::new()
        .filename(database_path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .pragma("temp_store", "MEMORY")
        .pragma("cache_size", "-16000")
        .pragma("mmap_size", "67108864")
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
    repair_known_analysis_history_checksum(pool).await?;
    MIGRATOR.run(pool).await
}

async fn repair_known_analysis_history_checksum(
    pool: &SqlitePool,
) -> Result<(), sqlx::migrate::MigrateError> {
    let migrations_table_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations')",
    )
    .fetch_one(pool)
    .await
    .map_err(sqlx::migrate::MigrateError::Execute)?;
    if !migrations_table_exists {
        return Ok(());
    }

    let checksum: Option<String> = sqlx::query_scalar(
        "SELECT upper(hex(checksum)) FROM _sqlx_migrations WHERE version = 2 AND success = 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(sqlx::migrate::MigrateError::Execute)?;
    let Some(checksum) = checksum else {
        return Ok(());
    };
    if !LEGACY_ANALYSIS_HISTORY_CHECKSUMS.contains(&checksum.as_str()) {
        return Ok(());
    }

    let current_checksum = MIGRATOR
        .iter()
        .find(|migration| migration.version == 2)
        .map(|migration| migration.checksum.as_ref())
        .expect("migration 2 is part of the embedded migration set");
    let result = sqlx::query(
        "UPDATE _sqlx_migrations SET checksum = ? WHERE version = 2 AND success = 1 AND upper(hex(checksum)) = ?",
    )
    .bind(current_checksum)
    .bind(&checksum)
    .execute(pool)
    .await
    .map_err(sqlx::migrate::MigrateError::Execute)?;

    if result.rows_affected() != 1 {
        return Err(sqlx::migrate::MigrateError::Execute(sqlx::Error::Protocol(
            "Could not repair the known local analysis migration checksum".to_owned(),
        )));
    }

    Ok(())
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

    #[tokio::test]
    async fn upgrades_the_legacy_analysis_schema_without_losing_projects() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory SQLite should open");
        super::migrate(&pool)
            .await
            .expect("initial migrations should succeed");

        sqlx::query("INSERT INTO projects (id, root_path, canonical_path, display_name) VALUES (?, ?, ?, ?)")
            .bind("project-one")
            .bind("/work/one")
            .bind("/work/one")
            .bind("one")
            .execute(&pool)
            .await
            .expect("project should be saved before migration repair");

        for column in [
            "files_unavailable",
            "files_timed_out",
            "files_skipped_by_limit",
            "oversized_file_count",
            "sensitive_file_count",
            "symlink_count",
            "inaccessible_entry_count",
            "visited_directory_count",
        ] {
            sqlx::query(&format!("ALTER TABLE analyses DROP COLUMN {column}"))
                .execute(&pool)
                .await
                .expect("legacy schema should omit scan counters");
        }
        sqlx::query("DELETE FROM _sqlx_migrations WHERE version = 4")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE _sqlx_migrations SET checksum = X'376146F25B7FB6F582E9AE9BC6DF2ABB2B11678020A46A6D0A0F23231E6FA149757561104C00390812C972CC4ECBBCC4' WHERE version = 2",
        )
        .execute(&pool)
        .await
        .unwrap();

        super::migrate(&pool)
            .await
            .expect("the known prior migration checksum should be repaired safely");

        let column_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('analyses') WHERE name IN ('files_unavailable', 'files_timed_out', 'files_skipped_by_limit', 'oversized_file_count', 'sensitive_file_count', 'symlink_count', 'inaccessible_entry_count', 'visited_directory_count')",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(column_count, 8);
        let index_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('analysis_imports_outgoing_graph_idx', 'analysis_imports_incoming_graph_idx')",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(index_count, 2);
        let project_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects WHERE id = ?")
            .bind("project-one")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(project_count, 1, "repair should preserve project data");
    }
}
