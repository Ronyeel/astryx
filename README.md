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
- **Optional Gemini AI explanations** through a secured service; users sign in with Google and do not enter an API key.
- **Cancellation and bounded processing** for large or slow repositories.
- **Progress reporting** during discovery and parsing.

## How It Works

1. Select a local project directory.
2. ASTRYX canonicalizes the path and stores the project registration.
3. The Rust analysis core inventories supported source files while respecting repository ignore rules.
4. Tree-sitter parses JavaScript and TypeScript syntax and extracts symbols and import references.
5. Relative imports are resolved to local files where possible.
6. The analysis is stored locally and rendered as an interactive architecture graph.

The application supports `.js`, `.jsx`, `.ts`, and `.tsx` source files. Analysis is structural: it does not replace a compiler or language server. Local analysis does not send source content to external services; optional AI requests are described below.

## AI Explanations

ASTRYX includes an optional Gemini assistant in its dedicated **AI assistant** workspace tab. Users sign in with Google and can:

- Ask questions about the analyzed project architecture.
- Get an explanation of the selected file.
- Request evidence-based suggestions for structural improvements.

No Gemini API key is required from end users. The Gemini key is stored as a Supabase Edge Function secret and never shipped in the desktop app. Google sign-in is required to protect the shared service. The hosted service limits users to 4 AI runs per minute and 20 per day, with global limits of 30 per minute and 200 per day.

### What gets sent

AI is opt-in. Nothing leaves the device for AI until you request an explanation. The app sends the request to the ASTRYX Supabase Edge Function, which forwards it to Google's Gemini API over HTTPS with:

- A bounded excerpt of the analyzed dependency graph (up to 120 file nodes and 160 relationships).
- The selected file's source excerpt when you ask about a file or have a file selected for a request (up to 96 KiB and 180 lines).
- Your question and instructions for producing an evidence-based response.
- When useful, the AI may request read-only tools to search scanned file paths, read up to six scanned-file excerpts (8 KiB and 120 lines each), or inspect a bounded part of the dependency graph. These tools cannot access files outside the current scan, execute commands, or modify files.

The entire repository is not uploaded. Tool results are also sent to Gemini as part of the conversation. Sensitive files are excluded from scans, and AI tools can read only files recorded in the current analysis. Review Google's and Supabase's data handling terms before using AI with sensitive source code; free-tier requests may be used by Google to improve its products.

### Service setup (maintainers)

1. Copy `.env.example` to `.env`. The Supabase URL and publishable key are public client configuration; they are not service secrets.
2. In Supabase Auth, enable Google as a provider and configure its Google OAuth credentials.
3. Add `astryx://auth/callback` to the Supabase project's allowed redirect URLs.
4. Add `GEMINI_API_KEY` in the Supabase project's **Edge Function Secrets**. Never put this key in the app, `.env`, or source control.
5. Link the Supabase CLI to the project, apply the migrations, and deploy the function:

   ```sh
   supabase link --project-ref <project-ref>
   supabase db push
   supabase functions deploy gemini-explain
   ```

The database migrations enforce per-user and global per-minute and daily limits, and cap each agent run at four tool continuations. The function requires a verified Supabase user session and keeps the Gemini credential server-side.

## Privacy and Local Storage

ASTRYX keeps core analysis local. The optional Gemini integration sends only the bounded context described in [AI Explanations](#ai-explanations) through Supabase and to Google, and only when you explicitly request an explanation.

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

| Layer                 | Technology                                      |
| --------------------- | ----------------------------------------------- |
| Desktop shell         | Tauri 2                                         |
| Frontend              | React 19, TypeScript 5.9                        |
| Build and development | Vite 8                                          |
| Graph interface       | React Flow                                      |
| Styling               | Tailwind CSS 4                                  |
| Analysis engine       | Rust, Tree-sitter                               |
| Persistence           | SQLite, SQLx                                    |
| AI service            | Supabase Auth and Edge Functions, Google Gemini |
| Package manager       | pnpm                                            |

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
cp .env.example .env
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
│   ├── assets/brand/             App logo assets
│   └── lib/                     Typed Tauri command adapters
├── src-tauri/
│   ├── src/                     Tauri commands, storage, and app setup
│   ├── crates/analysis-core/    Reusable Rust analysis engine
│   ├── migrations/              SQLite schema migrations
│   ├── capabilities/            Tauri window permissions
│   └── icons/                   Generated desktop and platform app icons
├── supabase/
│   ├── functions/               Authenticated Gemini proxy
│   └── migrations/              AI usage limits
├── .env.example                 Public Supabase client configuration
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
