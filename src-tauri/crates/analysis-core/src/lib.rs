//! Reusable analysis engine library, independent of Tauri and the desktop UI.

pub mod analyzer;
pub mod call_graph;
pub mod dependency;
pub mod multi_lang;
pub mod scanner;

/// Returns the version of the analysis core API exposed to the desktop shell.
pub const fn engine_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
