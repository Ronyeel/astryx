# ASTRYX

ASTRYX is a local-first code intelligence desktop application. Repository source is analyzed on the user's machine; external services are not part of the core analysis path.

## Workspace

- `ASTRYX_MVP_MASTER_PROMPT.md` — product and engineering brief, including the visual codebase guide requirements.
- `src/` — React and TypeScript desktop interface.
- `src-tauri/src/` — Tauri application shell and typed command boundary.
- `src-tauri/crates/analysis-core/` — reusable Rust analysis library, independent of Tauri.
- `src-tauri/migrations/` — versioned SQLite schema migrations.
- `src-tauri/capabilities/` — narrowly scoped Tauri window permissions.
- `src/lib/` — typed frontend adapters for Tauri commands.

The Rust workspace owns Rust crates. The root `package.json` owns the frontend toolchain; a JavaScript workspace is intentionally not configured until there is more than one JavaScript package.

## Prerequisites

- Node.js 20.19 or newer.
- pnpm 11.29.0, selected by the `packageManager` field.
- Rust stable and Cargo.
- Tauri's platform prerequisites for the operating system. See the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) guide.

## Development

```sh
pnpm install
pnpm tauri:dev
```

Useful checks:

```sh
pnpm typecheck
pnpm lint
pnpm format:check
cargo check --manifest-path src-tauri/Cargo.toml --workspace
cargo test --manifest-path src-tauri/Cargo.toml --workspace
```

`pnpm dev` runs the frontend in a browser for layout work; Tauri-only commands such as `app_info` require the desktop runtime.

The desktop app creates its SQLite database under Tauri's application-local-data directory and writes rolling JSON logs under the application log directory. The project screen lets users add a directory with the native folder picker, reopen registered directories, and remove a registration without deleting the user's files. A selected directory is canonicalized by Rust; duplicate canonical paths are rejected.

The local analysis workflow inventories JavaScript and TypeScript files, then uses Tree-sitter to extract functions, classes, methods, and import references. It resolves relative imports and reports circular dependency groups. It respects repository ignore rules, skips common generated and sensitive paths, avoids following symlinks, caps files and parsing work, reports progress, and supports cancellation. Source contents stay in memory and are never sent to a service. Structural metadata and relationships are saved as local SQLite analysis snapshots, with recent history available when reopening a project. Results show bounded samples; package aliases and language-server resolution are later steps.

# astryx
