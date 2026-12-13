# ASTRYX

**ASTRYX is a local-first code intelligence desktop application for understanding JavaScript and TypeScript codebases.**

Register a repository, run a structural analysis, and explore its files, symbols, dependencies, and circular imports through an interactive architecture map. ASTRYX keeps source analysis and project history on the user's machine.

## Overview

ASTRYX combines a React interface with a Tauri and Rust backend:

- **Interactive architecture map** for browsing folders, files, symbols, and dependency relationships.
- **Local structural analysis** powered by Tree-sitter.
- **Symbol extraction** for functions, classes, and methods.
- **Import resolution** for relative local imports, external packages, and unresolved paths.
- **Cycle detection** for strongly connected dependency groups.
- **Search and source inspection** for files from the most recent analysis.
- **Persistent analysis history** backed by a local SQLite database.
- **Cancellation and bounded processing** for large or slow repositories.
- **Progress reporting** during discovery and parsing.

## How It Works

1. Select a local project directory.
2. ASTRYX canonicalizes the path and stores the project registration.
3. The Rust analysis core inventories supported source files while respecting repository ignore rules.
4. Tree-sitter parses JavaScript and TypeScript syntax and extracts symbols and import references.
5. Relative imports are resolved to local files where possible.
6. The analysis is stored locally and rendered as an interactive architecture graph.

The application supports `.js`, `.jsx`, `.ts`, and `.tsx` source files. Analysis is structural: it does not replace a compiler or language server and does not send source content to external services.

## Privacy and Local Storage

ASTRYX is designed to keep project data on the device:

- Source analysis runs locally.
- Project registrations and analysis snapshots are stored in SQLite in Tauri's application-local-data directory.
- Rolling JSON logs are written to Tauri's application log directory.
- Removing a project registration removes its saved project and analysis data; it does not delete the source directory.
- Generated directories, sensitive files, symlinks, oversized files, and analysis limits are reported in the scan summary.

## Current Scope

ASTRYX provides bounded structural analysis rather than a complete language-server implementation.

The current implementation:

- Resolves relative imports and direct local paths.
- Reports external package imports and unresolved local imports.
- Displays bounded symbol, file, and dependency samples.
- Supports package aliases and language-server-aware resolution only as future work.
- Uses configurable limits for file count, source volume, AST nodes, parse time, and total analysis duration.
- Exposes partial or limited results when scan limits are reached or a file cannot be processed.

## Technology

| Layer                 | Technology               |
| --------------------- | ------------------------ |
| Desktop shell         | Tauri 2                  |
| Frontend              | React 19, TypeScript 5.9 |
| Build and development | Vite 8                   |
| Graph interface       | React Flow               |
| Styling               | Tailwind CSS 4           |
| Analysis engine       | Rust, Tree-sitter        |
| Persistence           | SQLite, SQLx             |
| Package manager       | pnpm                     |

## Prerequisites

Install the following before building ASTRYX:

- **Node.js 20.19 or newer**
- **pnpm 11.29.0** or a compatible pnpm release
- **Rust stable** and Cargo
- The platform-specific **Tauri 2 system dependencies**

Follow the official [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your operating system.

## Getting Started

```sh
git clone https://github.com/Ronyeel/astryx.git
cd astryx
pnpm install
pnpm tauri:dev
```

To run the frontend outside the desktop shell:

```sh
pnpm dev
```

The browser version is suitable for interface development. Project and analysis commands require the Tauri desktop runtime.

## Production Build

```sh
pnpm tauri:build
```

Tauri produces platform-specific bundles in `src-tauri/target/release/bundle/`.

## Development Commands

### Frontend

| Command             | Purpose                               |
| ------------------- | ------------------------------------- |
| `pnpm dev`          | Start the Vite development server     |
| `pnpm build`        | Type-check and build the frontend     |
| `pnpm preview`      | Preview the production frontend build |
| `pnpm typecheck`    | Run the TypeScript project checks     |
| `pnpm lint`         | Run ESLint                            |
| `pnpm format`       | Format the workspace with Prettier    |
| `pnpm format:check` | Check workspace formatting            |

### Desktop

| Command            | Purpose                                           |
| ------------------ | ------------------------------------------------- |
| `pnpm tauri:dev`   | Start the desktop application in development mode |
| `pnpm tauri:build` | Create platform-specific desktop bundles          |

### Rust Workspace

```sh
cargo check --manifest-path src-tauri/Cargo.toml --workspace
cargo test --manifest-path src-tauri/Cargo.toml --workspace
```

## Repository Layout

```text
.
├── src/                         React and TypeScript application
│   ├── components/              UI and architecture-map components
│   └── lib/                     Typed Tauri command adapters
├── src-tauri/
│   ├── src/                     Tauri commands, storage, and app setup
│   ├── crates/analysis-core/    Reusable Rust analysis engine
│   ├── migrations/              SQLite schema migrations
│   ├── capabilities/            Tauri window permissions
│   └── icons/                   Application icon resources
├── package.json                 Frontend dependencies and scripts
└── pnpm-lock.yaml               pnpm dependency lockfile
```

## Contributing

Contributions are welcome. Before submitting a change:

1. Create a focused branch.
2. Run the relevant frontend and Rust checks.
3. Keep changes consistent with the existing architecture and formatting.
4. Include tests for behavior changes to the analysis engine or persistence layer.
5. Describe verification steps and known limitations in the pull request.
