# Contributing to ASTRYX

Thank you for your interest in contributing to **ASTRYX**!

## Principles

- **Local-first & lightweight**: Keep heavy work (parsing, indexing, syntax highlighting, file I/O) in Rust and keep the React frontend lean so ASTRYX runs smoothly on low-spec hardware.
- **Safe by default**: All repository reads must stay strictly within registered project roots via `path_guard`. Never commit secrets, `.env` files, or API keys.
- **Restrained desktop UX**: Prefer clean, native-feeling workbench UI over decorative clutter.

## Development Setup

1. Fork and clone the repository.
2. Install dependencies:
   ```sh
   pnpm install
   cp .env.example .env
   ```
3. Run the desktop app in development mode:
   ```sh
   pnpm tauri:dev
   ```

## Before Opening a Pull Request

Run both frontend and Rust checks:

```sh
pnpm format:check
pnpm typecheck
pnpm lint
pnpm build
cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --workspace
```

Please keep commits focused (conventional commit messages such as `feat(map): ...`, `fix(auth): ...`, `perf(rust): ...`) and include tests for changes to `analysis-core`, SQLite persistence, or security boundaries.
