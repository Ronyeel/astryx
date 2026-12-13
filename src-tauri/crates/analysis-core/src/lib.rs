//! Reusable analysis engine library, independent of Tauri and the desktop UI.

/// Returns the version of the analysis core API exposed to the desktop shell.
pub const fn engine_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
