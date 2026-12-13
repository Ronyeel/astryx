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

    pub fn analysis_already_running() -> Self {
        Self {
            code: "ANALYSIS_ALREADY_RUNNING",
            message: "A code analysis is already running.",
        }
    }

    pub fn analysis_not_running() -> Self {
        Self {
            code: "ANALYSIS_NOT_RUNNING",
            message: "There is no analysis to cancel for this project.",
        }
    }

    pub fn analysis_not_found() -> Self {
        Self {
            code: "ANALYSIS_NOT_FOUND",
            message: "This saved analysis is no longer available.",
        }
    }

    pub fn invalid_search_query() -> Self {
        Self {
            code: "INVALID_SEARCH_QUERY",
            message: "Search text must be 160 characters or fewer.",
        }
    }

    pub fn source_not_available() -> Self {
        Self {
            code: "SOURCE_NOT_AVAILABLE",
            message: "This source file is no longer available in the selected project.",
        }
    }

    pub fn source_too_large() -> Self {
        Self {
            code: "SOURCE_TOO_LARGE",
            message: "This file is too large to display in the code inspector.",
        }
    }

    pub fn source_read_failed() -> Self {
        Self {
            code: "SOURCE_READ_FAILED",
            message: "The selected source file could not be read as text.",
        }
    }

    pub fn analysis_failed(error: impl std::fmt::Display) -> Self {
        tracing::error!(error = %error, "Repository analysis failed");
        Self {
            code: "ANALYSIS_FAILED",
            message: "The codebase could not be analyzed.",
        }
    }
}
