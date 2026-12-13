use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    pub code: &'static str,
    pub message: &'static str,
}

impl CommandError {
    pub fn database(operation: &'static str, error: sqlx::Error) -> Self {
        tracing::error!(operation, error = %error, "Database operation failed");
        Self {
            code: "DATABASE_ERROR",
            message: "Local storage is unavailable.",
        }
    }

    pub fn project_directory() -> Self {
        Self {
            code: "INVALID_PROJECT_DIRECTORY",
            message: "Select an accessible local directory.",
        }
    }

    pub fn unsupported_path() -> Self {
        Self {
            code: "UNSUPPORTED_PATH_ENCODING",
            message: "This directory path cannot be represented by the application.",
        }
    }

    pub fn project_already_registered() -> Self {
        Self {
            code: "PROJECT_ALREADY_REGISTERED",
            message: "This directory is already registered.",
        }
    }

    pub fn project_not_found() -> Self {
        Self {
            code: "PROJECT_NOT_FOUND",
            message: "This project is no longer registered.",
        }
    }

    pub fn project_directory_unavailable() -> Self {
        Self {
            code: "PROJECT_DIRECTORY_UNAVAILABLE",
            message: "The project directory is unavailable. It may have moved or been removed.",
        }
    }

    pub fn project_path_changed() -> Self {
        Self {
            code: "PROJECT_PATH_CHANGED",
            message: "The selected directory now points to a different location. Remove and add it again to register the new location.",
        }
    }
}
