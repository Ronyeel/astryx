# ASTRYX

**ASTRYX is a local-first, lightweight code intelligence desktop app for exploring multi-language codebases (TypeScript, JavaScript, Rust, Python, Go, Java, C/C++, C#, and PHP).**

Point ASTRYX at a local repository to automatically index its files, symbols, dependencies, and circular imports into a local SQLite database and explore the codebase on a custom Canvas constellation map — designed to run smoothly on modest hardware.

## Install

### Linux

```sh
curl -fsSL https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.sh | sh
```

Installs the latest `.AppImage` to `~/.local/bin/astryx` and registers the desktop launcher (`astryx://`). To install a system package instead, set `ASTRYX_FORMAT=deb` or `ASTRYX_FORMAT=rpm`.

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.ps1 | iex
```

### Windows (Command Prompt / CMD)

```cmd
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.ps1 | iex"
```

> Installers download the latest prebuilt binary from [GitHub Releases](https://github.com/Ronyeel/astryx/releases). To pin a version, set `ASTRYX_VERSION=v0.1.0`.

## Features

- **Canvas constellation map**: Custom zero-DOM HTML5 2D Canvas graph renderer with module clustering, hover blast-radius highlighting, frustum culling, inertial panning, damped wheel zoom, and 0% idle CPU usage.
- **Auto-scan on import**: Adding or opening a repository automatically discovers and parses supported source files with live progress and cancellation support.
- **Multi-language Rust analysis engine**: Parallel structural analysis with Tree-sitter for `.ts`, `.tsx`, `.js`, `.jsx` (including `tsconfig.json`/`jsconfig.json` path aliases) plus fast zero-dependency extractors for **Rust, Python, Go, Java, C/C++, C#, and PHP**.
- **Blast radius & architectural lenses**: Switch between **Default**, **Hotspots** (coupling heat-map), and **Impact** (multi-hop upstream blast radius vs. downstream dependencies), plus `Ctrl+K` / `/` instant fuzzy jump with camera fly-to.
- **Windowed Rust syntax highlighting**: Source previews are tokenized in Rust over only the visible line window to keep the UI responsive.
- **Persistent SQLite history**: Project registrations and analysis snapshots stay on your machine in SQLite (WAL mode).
- **Location-aware AI assistant (optional)**: Multi-turn Gemini chat that automatically detects which file, folder, or dependency link you are inspecting on the map, backed by a free-tier model fallback pool and verified source citations.

## How It Works

1. Add a local repository folder from the **Projects** tab.
2. ASTRYX canonicalizes the path, respects ignore rules, and runs a bounded parallel Tree-sitter scan in Rust.
3. Extracted files, symbols, dependency edges, and cycle groups are stored atomically in local SQLite.
4. Explore the codebase in the **Map** tab (Explorer, Code Inspector, Canvas Constellation, and Details), inspect metrics/history from each project's `⋮` **View overview** menu, or ask architecture questions in the **AI** tab.

Local analysis runs 100% offline on your device. Nothing leaves your machine unless you explicitly sign in and send a message in the optional **AI** tab.

## Optional AI Assistant

ASTRYX includes an optional read-only Gemini assistant backed by a Supabase Edge Function so end users sign in with Google and never need to manage a Gemini API key locally.

- **Location-aware**: Automatically tracks your active file, isolated folder, or highlighted dependency edge from the **Map** tab.
- **Bounded read-only context**: Sends at most 90 graph nodes, 140 edges, 50 key symbols, 8 cycle samples, and bounded source excerpts (up to 160 lines for the selected file), plus up to 4 read-only tool calls scoped strictly to scanned files.
- **Model fallback**: The Edge Function cycles across a pool of free-tier Gemini Flash / Flash-Lite models with automatic cooldowns on transient 429/5xx errors.
- **Verified citations**: Every citation returned by the model is checked in Rust against real scanned file paths and line numbers before being shown.

> Review Google's and Supabase's data handling policies before using the optional AI feature on sensitive repositories.

### Maintainer Setup (Supabase + Google OAuth)

1. Copy `.env.example` to `.env` and fill in your Supabase project's public URL and publishable key:

   ```sh
   cp .env.example .env
   ```

2. In **Supabase Dashboard → Authentication → Providers**, enable **Google** and add your Google OAuth Client ID and Secret.
3. In **Supabase Dashboard → Authentication → URL Configuration → Redirect URLs**, add both:
   - `http://127.0.0.1:*/auth/callback` (ephemeral loopback server for clean browser return)
   - `astryx://auth/callback` (desktop deep-link fallback)
4. In **Supabase Dashboard → Edge Functions → Secrets**, set `GEMINI_API_KEY`. Never commit this key or place it in `.env`.
5. Link and deploy the Edge Function:

   ```sh
   supabase link --project-ref <project-ref>
   supabase db push
   supabase functions deploy gemini-explain
   ```

## Privacy & Local Storage

- Core scanning, dependency resolution, cycle detection, and syntax highlighting run locally in Rust.
- Project registrations and scan snapshots are stored in SQLite inside Tauri's app local data directory.
- Rolling JSON logs are written to Tauri's app log directory.
- Removing a project deletes only its ASTRYX metadata and saved scans; your source directory is never modified or deleted.

## Technology Stack

| Layer             | Technology                                        |
| ----------------- | ------------------------------------------------- |
| Desktop shell     | Tauri 2                                           |
| Frontend          | React 19, TypeScript 5.9, Tailwind CSS 4          |
| Graph renderer    | Custom HTML5 2D Canvas engine (`GraphCanvas.tsx`) |
| Build toolchain   | Vite 8, pnpm                                      |
| Analysis engine   | Rust, Tree-sitter, Rayon                          |
| Local persistence | SQLite (WAL), SQLx                                |
| Optional AI proxy | Supabase Auth & Edge Functions, Google Gemini API |

## Prerequisites

- **Node.js 20.19+**
- **pnpm 11+**
- **Rust stable (MSRV 1.77.2+)** and Cargo
- Platform-specific [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/)

## Getting Started

```sh
git clone https://github.com/Ronyeel/astryx.git
cd astryx
pnpm install
cp .env.example .env
pnpm tauri:dev
```

For UI-only iteration in a browser (Tauri desktop commands require `pnpm tauri:dev`):

```sh
pnpm dev
```

## Production Build

```sh
pnpm tauri:build
```

Bundles are written to `src-tauri/target/release/bundle/`.

## Development Commands

| Command                                                                                      | Purpose                                   |
| -------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `pnpm tauri:dev`                                                                             | Run the desktop app in development mode   |
| `pnpm tauri:build`                                                                           | Build release desktop bundles             |
| `pnpm typecheck`                                                                             | Run TypeScript project checks             |
| `pnpm lint`                                                                                  | Run ESLint                                |
| `pnpm format` / `pnpm format:check`                                                          | Format or verify formatting with Prettier |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --all-targets -- -D warnings` | Lint all Rust crates                      |
| `cargo test --manifest-path src-tauri/Cargo.toml --workspace`                                | Run Rust unit and integration tests       |

## Repository Layout

```text
.
├── src/
│   ├── App.tsx                       Main 3-tab desktop workbench shell
│   ├── components/
│   │   ├── AIWorkspace.tsx           Location-aware multi-turn AI chat UI
│   │   ├── architecture-map/         Canvas constellation engine, layout, code inspector
│   │   └── workspace/                Projects list and Project Info modal
│   ├── lib/                          Typed Tauri, Supabase, and Gemini adapters
│   └── styles.css                    Tailwind v4 theme tokens and syntax styles
├── src-tauri/
│   ├── crates/analysis-core/         Reusable Rust scanner, parser, and cycle detector
│   ├── migrations/                   Local SQLite schema migrations
│   ├── capabilities/                 Tauri window permissions
│   └── src/
│       ├── gemini/                   Modular AI context, tools, and HTTP client
│       ├── analysis_*.rs             Scan orchestration, control, and SQLite store
│       ├── highlighter.rs            Windowed JS/TS syntax highlighter
│       ├── oauth_callback.rs         Ephemeral localhost OAuth callback server
│       └── path_guard.rs             Safe canonical path validation
├── supabase/
│   ├── functions/gemini-explain/     Authenticated Gemini Edge Function proxy
│   └── migrations/                   Optional Supabase database migrations
├── .env.example                      Public Supabase client configuration template
└── CONTRIBUTING.md                   Contribution guidelines
```

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development guidelines, coding standards, and pull request expectations.
