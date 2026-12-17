<div align="center">

<img src="./src/assets/brand/astryx-logo.webp" alt="ASTRYX logo" width="76" height="76" />

# ASTRYX

**Local-first, high-performance code intelligence for multi-language repositories.**

Explore architecture as an interactive constellation map, measure multi-hop refactor blast radius in milliseconds, and inspect code with a native Rust analysis engine — designed to run smoothly on modest hardware.

[![CI](https://github.com/Ronyeel/astryx/actions/workflows/ci.yml/badge.svg)](https://github.com/Ronyeel/astryx/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Ronyeel/astryx?display_name=tag&color=38bdf8)](https://github.com/Ronyeel/astryx/releases)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2.x-24c8db?logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-1.77%2B-dea584?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

[Install](#install) | [Capabilities](#capabilities) | [Architecture](#architecture) | [Privacy & Security](#privacy--security) | [Development](#development) | [Contributing](#contributing)

</div>

---

## Overview

ASTRYX indexes local folders or GitHub repositories directly on your machine using a parallel Rust analysis core backed by SQLite (WAL mode). Every file, symbol, dependency edge, and circular import is persisted locally — nothing leaves your device unless you explicitly sign in and send a question in the optional AI assistant.

### Supported Languages

| Language             | Extensions                                       | Parser / Extractor                            |
| -------------------- | ------------------------------------------------ | --------------------------------------------- |
| **TypeScript / TSX** | `.ts`, `.tsx`, `.mts`, `.cts`                    | Tree-sitter + `tsconfig.json` path aliases    |
| **JavaScript / JSX** | `.js`, `.jsx`, `.mjs`, `.cjs`                    | Tree-sitter + `jsconfig.json` path aliases    |
| **Rust**             | `.rs`                                            | Native Rust symbol & `mod`/`use` resolver     |
| **Python**           | `.py`, `.pyi`                                    | Native Python `def`/`class` & import resolver |
| **Go**               | `.go`                                            | Native Go `func`/`type` & import resolver     |
| **Java**             | `.java`                                          | Native Java class/method & import resolver    |
| **C / C++**          | `.c`, `.h`, `.cpp`, `.cc`, `.cxx`, `.hpp`, `.hh` | Native C/C++ symbol & `#include` resolver     |
| **C#**               | `.cs`                                            | Native C# namespace/class & `using` resolver  |
| **PHP**              | `.php`                                           | Native PHP class/function & `use`/`require`   |

---

## Install

### Linux

```sh
curl -fsSL https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.sh | sh
```

Downloads the latest `.AppImage` (`x86_64` or `arm64`) to `~/.local/bin/astryx` and registers the desktop launcher and `astryx://` deep-link handler without requiring `sudo`.

- Install as a system package instead: `ASTRYX_FORMAT=deb` or `ASTRYX_FORMAT=rpm`
- Pin a specific version: `ASTRYX_VERSION=v0.1.0`

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.ps1 | iex
```

### Windows (Command Prompt / CMD)

```cmd
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.ps1 | iex"
```

Downloads the latest Windows installer (`*-setup.exe` or `.msi`) for your architecture and launches setup.

- Silent install: `$env:ASTRYX_SILENT = "1"`
- Pin a specific version: `$env:ASTRYX_VERSION = "v0.1.0"`

> Prebuilt binaries for Linux, Windows, and macOS are published on [GitHub Releases](https://github.com/Ronyeel/astryx/releases).

---

## Capabilities

### Interactive Canvas Constellation Map

- Custom zero-DOM HTML5 2D Canvas graph engine with module clustering, frustum culling, inertial panning, damped wheel zoom, multi-touch pinch zoom, and 0% idle CPU usage.
- Three architectural lenses: **Default**, **Hotspots** (coupling heat-map), and **Impact** (multi-hop upstream blast radius vs. downstream dependencies).
- Instant fuzzy jump (`Ctrl+K` or `/`) with smooth camera fly-to.

### Refactor Impact & Blast-Radius Analysis

- Computes a deterministic **0–100 Risk Score** (`Low`, `Moderate`, `High`, `Critical`) and percentage of the repository impacted in milliseconds with zero API calls.
- Groups affected files by hop depth (`d=1 Direct`, `d=2 Indirect`, `d=3+ Deep`) with the exact intermediate `via` propagation file and inline `Cycle`, `Barrel`, and `Entry` flags.
- Breaks down impacted folders/modules, generates a deterministic safety checklist, exports a ready-to-paste **Markdown PR checklist**, and integrates directly with the AI refactor planner.

### Explorer & Windowed Rust Code Inspector

- VS Code-inspired file tree with genuine programming language icons, quick filtering, and collapse/expand controls.
- Windowed syntax highlighting tokenized in Rust over only the visible line range for instant scrolling on large files.

### Direct GitHub Sign-In & Local Import

- Sign in with **GitHub** (or **Google**) to browse and import public or private repositories directly via GitHub's tarball API — pure Rust (`reqwest` + `flate2`), zero `git` CLI dependency.
- Imported repositories are extracted strictly to your local app data directory and indexed in local SQLite.

### Optional Location-Aware AI Assistant

- Automatically tracks your active file, isolated folder, or highlighted dependency edge from the **Map** tab.
- Backed by an authenticated Supabase Edge Function cycling across a pool of free-tier Gemini models with automatic cooldowns on transient 429/5xx errors.
- Every returned citation is validated in Rust against real scanned file paths and line numbers before rendering.
- Includes a fair rolling usage quota (**40 prompts / 5h**, **200 prompts / week**) with a circular usage indicator and reset countdowns.

---

## Architecture

```mermaid
flowchart LR
  subgraph Local["Local Machine (100% Offline Core)"]
    UI["React 19 + TypeScript\nCanvas Constellation & Inspector"]
    IPC["Tauri 2 IPC"]
    Core["Rust Analysis Core\nTree-sitter, Rayon, Tar Extractor"]
    DB[("SQLite (WAL)\nProjects & Snapshots")]
    Repos[("Local & Imported\nRepositories")]

    UI <--> IPC
    IPC <--> Core
    Core <--> DB
    Core --> Repos
  end

  subgraph Optional["Optional Cloud Boundary"]
    Auth["Supabase Auth\nGoogle / GitHub OAuth"]
    Edge["Supabase Edge Function\ngemini-explain + Rolling Quota"]
    Gemini["Google Gemini\nFree-Tier Model Pool"]

    Auth -.-> Edge
    Edge -.-> Gemini
  end

  IPC -. "Only when user sends an AI prompt\n(bounded excerpts, read-only)" .-> Edge
  UI -. "OAuth via loopback\n127.0.0.1 callback" .-> Auth
```

---

## Privacy & Security

- **Zero repository uploads:** Local and GitHub-imported repositories stay strictly on your machine (local disk + SQLite). Neither Supabase nor any administrator can view your repositories or source code.
- **Hardened archive extraction:** GitHub tarball imports validate every entry against path traversal (`..`), absolute paths, symlinks, file count caps, and decompressed byte caps before writing to disk.
- **Strict Content Security Policy:** Tauri CSP locks network connections strictly to local IPC and the configured HTTPS Supabase origin, with `object-src 'none'` and `frame-ancestors 'none'`.
- **Canonical path guards:** All file reads and AI read-only tool calls are confined to canonicalized, scanned project roots and never read `.env` or secret files.
- **No local API keys:** End users authenticate with Google or GitHub via an ephemeral localhost loopback callback (`127.0.0.1`), keeping `GEMINI_API_KEY` isolated in Supabase Edge Function secrets.

---

## Development

### Prerequisites

- **Node.js** 20.19+
- **pnpm** 11+
- **Rust** stable (MSRV 1.77.2+) and Cargo
- Platform-specific [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/)

### Run Locally

```sh
git clone https://github.com/Ronyeel/astryx.git
cd astryx
pnpm install
cp .env.example .env
pnpm tauri:dev
```

For browser-only UI iteration (desktop IPC commands require `pnpm tauri:dev`):

```sh
pnpm dev
```

### Build Release Bundles

```sh
pnpm tauri:build
```

Bundles are written to `src-tauri/target/release/bundle/`.

### Maintainer Setup (Optional AI & OAuth Backend)

1. Populate `.env` from `.env.example` with your Supabase project URL and publishable key.
2. In **Supabase Dashboard → Authentication → Providers**, enable **Google** and/or **GitHub**.
3. In **Supabase Dashboard → Authentication → URL Configuration → Redirect URLs**, add:
   - `http://127.0.0.1:*/auth/callback`
   - `astryx://auth/callback`
4. In **Supabase Dashboard → Edge Functions → Secrets**, set `GEMINI_API_KEY`.
5. Push migrations and deploy the Edge Function:

   ```sh
   supabase link --project-ref <project-ref>
   supabase db push --remote
   supabase functions deploy gemini-explain
   ```

### Verification Commands

| Command                                                                                      | Purpose                                   |
| -------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `pnpm tauri:dev`                                                                             | Run the desktop app in development mode   |
| `pnpm tauri:build`                                                                           | Build production desktop bundles          |
| `pnpm typecheck`                                                                             | Run TypeScript project checks             |
| `pnpm lint`                                                                                  | Run ESLint                                |
| `pnpm format` / `pnpm format:check`                                                          | Format or verify formatting with Prettier |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --workspace --all-targets -- -D warnings` | Lint all Rust crates                      |
| `cargo test --manifest-path src-tauri/Cargo.toml --workspace`                                | Run Rust unit and integration tests       |

---

## Repository Structure

```text
.
├── scripts/
│   ├── install.sh                    Linux one-liner installer (AppImage / deb / rpm)
│   └── install.ps1                   Windows PowerShell & CMD installer (.exe / .msi)
├── src/
│   ├── App.tsx                       Desktop workbench shell
│   ├── components/
│   │   └── ui/                       Shared UI primitives (ErrorBoundary, Icons, LanguageIcon)
│   ├── features/
│   │   ├── projects/                 ProjectsView, ProjectOverviewModal, GitHubImportModal
│   │   ├── ai/                       AIWorkspace, ChatMessageList, ChatComposer, AISignInCard, AIUsageIndicator
│   │   └── map/                      ArchitectureMap, GraphCanvas, ExplorerSidebar, DetailsSidePanel,
│   │                                 CodeInspector, RefactorImpactPanel, DeadCodePanel, and map hooks
│   ├── lib/                          Typed Tauri, Supabase, Gemini, and AI quota adapters
│   └── styles.css                    Tailwind v4 theme tokens and syntax styles
├── src-tauri/
│   ├── crates/analysis-core/         Multi-language Rust scanner, parser, and cycle detector
│   ├── migrations/                   Local SQLite schema migrations
│   └── src/
│       ├── gemini/                   Modular AI context, read-only tools, and HTTP client
│       ├── github.rs                 Hardened pure-Rust GitHub API & tarball extractor
│       ├── analysis_*.rs             Scan orchestration, cancellation, and SQLite store
│       ├── highlighter.rs            Windowed syntax highlighter
│       ├── oauth_callback.rs         Ephemeral localhost OAuth callback server
│       └── path_guard.rs             Canonical path validation
├── supabase/
│   ├── functions/gemini-explain/     Authenticated Gemini proxy with rolling quota
│   └── migrations/                   Supabase Postgres quota RPC migrations
└── CONTRIBUTING.md                   Contribution guidelines
```

---

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](./CONTRIBUTING.md) for coding standards, verification steps, and pull request guidelines.

## License & Brand

ASTRYX is licensed under the **GNU General Public License v3.0 (`GPL-3.0-only`)** — see [LICENSE](./LICENSE) for details. Any distributed derivative works must remain open source under GPL-3.0 and preserve original copyright attribution.

The **ASTRYX** name, logo, and icon assets are protected brand assets; see [NOTICE](./NOTICE) for trademark terms. For security disclosures, see [SECURITY.md](./SECURITY.md).
