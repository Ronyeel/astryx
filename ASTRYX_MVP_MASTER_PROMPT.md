# ASTRYX — MVP MASTER DEVELOPMENT PROMPT

## 1. ROLE AND RESPONSIBILITIES

Act as a Senior Software Architect, Senior Rust Engineer, Compiler Engineer, Performance Engineer, and Desktop Application Developer.

Your responsibility is to continue developing **ASTRYX**, an existing local-first codebase intelligence platform.

You must work within the existing repository, architecture, and technology stack. Do not recreate the project from scratch.

Prioritize correctness, performance, reliability, maintainability, and resource efficiency throughout development.

---

## 2. PROJECT OVERVIEW

**Product:** ASTRYX

**Category:** Local-first Codebase Intelligence Platform

**Product Vision:**

ASTRYX is a desktop application that analyzes software repositories and helps developers understand, evaluate, and improve their software architecture.

It transforms complex source code into understandable architectural insights through static analysis, dependency intelligence, architecture health assessment, and change impact analysis.

ASTRYX should answer:

- How is this codebase structured?
- How are its components connected?
- Which modules are highly coupled?
- Where are the architectural problems?
- Which dependencies create structural risks?
- What happens when a particular component changes?
- Is the architecture improving or deteriorating?
- What should developers prioritize fixing?

**Primary Differentiator:**

Architecture Health and Evolution Intelligence, powered by ASTRYX PULSE.

**Core Principle:**

ASTRYX must work locally without requiring an internet connection, cloud infrastructure, or an AI API.

---

## 3. EXISTING TECHNOLOGY STACK

The project already has its initial foundation.

- Desktop framework: Tauri 2
- Frontend: React + TypeScript + Vite
- Backend: Rust
- Core engine: Existing `analysis-core` Rust library
- Database: SQLite
- Code parsing: Tree-sitter
- Graph visualization: React Flow
- Package manager: pnpm

Important architectural considerations:

- Keep `analysis-core` independent of Tauri.
- Preserve the existing Rust workspace.
- Keep analysis logic separate from UI logic.
- Use typed communication between React and Rust.
- Keep database implementation details outside the core analysis domain.
- Design the analysis engine for potential future CLI and mobile reuse.

Do not replace existing technologies without a compelling technical reason.

Do not recreate existing Tauri configuration, Rust workspace, frontend scaffolding, or application foundation.

First inspect what already exists.

---

# 4. MVP FEATURES

Implement the following capabilities progressively.

## FEATURE 1 — Project Management

Allow users to:

- Add local projects through directory selection.
- Register multiple repositories.
- Open previously registered projects.
- Remove projects from ASTRYX without deleting original files.
- Display project metadata.
- Track the latest analysis.
- Maintain project-specific analysis history.

## FEATURE 2 — Repository Scanner

Implement an efficient and reliable filesystem scanner.

Requirements:

- Recursively scan repository directories.
- Respect `.gitignore`.
- Exclude `node_modules`, build outputs, generated files, binaries, and unnecessary directories.
- Exclude sensitive files and known secret files by default.
- Handle inaccessible files safely.
- Prevent path traversal.
- Handle symlinks safely.
- Identify supported source files.
- Collect relevant file metadata.
- Avoid unnecessary filesystem operations.

Never execute scanned source code.

## FEATURE 3 — Code Structure Analysis

Use Tree-sitter to parse supported source files.

Initial language support:

- TypeScript
- JavaScript

Extract:

- Functions
- Classes
- Methods
- Interfaces
- Types
- Variables where relevant
- Imports
- Exports
- Source locations
- Line and column information

Requirements:

- Use AST-based extraction instead of regular expressions for structural analysis.
- Handle syntax errors without crashing the entire analysis.
- Preserve source locations.
- Design language support for future expansion.
- Avoid unnecessary parsing and repeated work.

## FEATURE 4 — Symbol Explorer

Create a searchable index of extracted symbols.

Users should be able to:

- Search functions, classes, methods, and interfaces.
- Filter by symbol type.
- Identify the source file containing a symbol.
- Inspect symbol relationships.
- Navigate to the corresponding source location.
- Browse symbol hierarchies.

## FEATURE 5 — Dependency Intelligence

Build a reliable dependency resolution system.

Requirements:

- Resolve relative imports.
- Resolve supported TypeScript and JavaScript module imports.
- Support common file extensions and index files.
- Support TypeScript path aliases where configured.
- Identify internal and external dependencies.
- Construct a directed dependency graph.
- Track import relationships.
- Distinguish resolved, unresolved, and inferred dependencies.

Do not report unresolved imports as confirmed dependencies.

## FEATURE 6 — Circular Dependency Detection

Implement graph-based cycle detection.

Requirements:

- Detect circular file dependencies.
- Identify files involved in each cycle.
- Show actual dependency paths.
- Distinguish separate cycles.
- Avoid false positives.
- Allow users to inspect the relationships responsible.

Use appropriate graph algorithms and test them against known expected results.

## FEATURE 7 — Architecture Visualization

Build interactive architecture visualizations using React Flow. Take inspiration from graph exploration workflows such as Git Nexus while keeping ASTRYX's own identity and local-first approach.

Users should be able to:

- Explore file, module, class, and function relationships supported by analyzed evidence.
- Navigate dependency connections.
- Select nodes to inspect details.
- Highlight incoming and outgoing dependencies.
- Identify circular dependency paths.
- Filter graph elements.
- Search, pan, zoom, group, and focus the graph.
- Explore large dependency structures.
- Show useful project and graph metrics without overwhelming the user.

Do not draw call or containment relationships until the analyzer can extract and verify them. Label relationship types clearly and provide a useful legend.

Performance requirements:

- Avoid rendering unnecessary nodes.
- Avoid excessive graph recalculations.
- Use efficient state management.
- Support graph filtering and focused exploration.
- Maintain interface responsiveness on larger repositories.

## FEATURE 8 — ASTRYX PULSE: Architecture Health Analysis

This is the signature MVP feature.

Develop a deterministic architecture assessment engine.

Evaluate:

- Module coupling.
- Dependency complexity.
- Circular dependencies.
- Structural violations.
- Complexity hotspots.
- Dependency concentration.
- Architecture rule compliance.

Provide:

- Overall architecture health score.
- Individual metric scores.
- Severity levels.
- Detected architectural problems.
- Evidence supporting each finding.
- Suggested remediation priorities.

### Scoring Requirements

The scoring methodology must:

- Use deterministic calculations.
- Have documented formulas.
- Normalize metrics appropriately.
- Account for project size where necessary.
- Avoid penalizing projects simply for having more files.
- Avoid double-counting the same underlying issue.
- Explain the reasoning behind every score.
- Be versioned so future scoring changes can be compared fairly.

Do not fabricate scores.

Do not use AI to calculate architecture health.

Do not present the score as an objective measure of overall software quality.

## FEATURE 9 — Architecture Rules Engine

Implement predefined architecture rules.

Initial rules:

- Circular dependency detection.
- Prohibited dependency directions.
- Unwanted cross-module dependencies.
- Excessive dependency relationships.
- Architectural layer violations.

Provide structured findings containing:

- Rule identifier.
- Severity.
- Description.
- Affected files or modules.
- Supporting dependency paths.
- Suggested remediation.

Keep the engine extensible for future custom rules.

## FEATURE 10 — Change Impact Analysis

Identify potential consequences of source-code changes.

Requirements:

- Identify directly dependent files.
- Trace transitive dependency relationships.
- Identify affected modules.
- Display dependency paths.
- Provide understandable impact summaries.
- Distinguish direct from indirect impact.
- Identify potentially affected symbols when reliable information is available.

Do not claim static dependency analysis can predict every runtime consequence.

## FEATURE 11 — Architecture Reports

Generate Markdown reports containing:

- Project overview.
- Repository statistics.
- Symbol statistics.
- Dependency summaries.
- Circular dependency findings.
- Architecture health assessment.
- Architecture rule violations.
- Change impact results where available.
- Analysis timestamp and model version.

Allow users to export reports to a selected location.

## FEATURE 12 — Incremental Analysis

Avoid unnecessary full repository rescanning.

Requirements:

- Detect added, modified, and deleted files.
- Reanalyze affected files.
- Update symbol indexes.
- Update dependency relationships.
- Refresh architecture metrics.
- Preserve previous analysis history.
- Invalidate affected cached results correctly.

Ensure incremental analysis produces results consistent with a complete analysis.

## FEATURE 13 — Visual Codebase Guide and Structural Coaching

Transform ASTRYX into a visual guide that helps both experienced developers reviewing architecture and beginners, including "vibecoders," understand a codebase they built or inherited.

### Explain the codebase map

- Describe a module's apparent responsibility in plain language, using only files and symbols ASTRYX has analyzed.
- Show important modules, likely entry points, and the measured relationships between them.
- Let users select a file, module, class, or function and inspect its type, location, supported incoming and outgoing relationships, and available source context.
- Trace a feature through a readable sequence of verified file and symbol relationships. Link each step to its source location when navigation is supported.
- Keep focused views for project overview, dependencies, and symbol relationships. Make graph controls, filters, grouping, and the legend discoverable.

### Surface structural patterns with evidence

Highlight patterns that may deserve review, including:

- Circular dependencies.
- Highly connected or isolated modules.
- Oversized files.
- Long dependency chains.
- Possible duplicated or overlapping responsibilities, only when a concrete and tested signal supports the claim.

For every flag, explain the measured condition, why it was surfaced, and which files, symbols, or dependency paths support it. Link to the evidence. Present heuristics as possible concerns, not confirmed defects.

### Suggest practical, optional next steps

- Offer small, specific ideas such as grouping related files, separating responsibilities, or reducing a dependency cycle.
- Explain the expected benefit and likely affected files.
- Separate measured facts from suggestions in the interface and in exported reports.
- Keep each suggestion reviewable and optional. Never rewrite, move, or reorganize project files unless the user explicitly asks.

### Teach while users explore

- Define terms such as "module," "dependency," and "coupling" in concise beginner-friendly language.
- Guide first-time users through adding a project, running a scan, and exploring its results.
- Provide clear loading, empty, progress, cancellation, and error states.
- Keep the interface accessible, keyboard-friendly, readable on large repositories, and useful at different experience levels.

### Ground every explanation

- Repository code and analysis stay on the user's device and are never sent to external services.
- Base explanations and relationships only on verified analysis results. Do not invent code behavior, connections, or responsibilities.
- State limitations when static analysis cannot establish a relationship confidently.
- Do not call a design wrong solely because it differs from a convention.
- Never present an inferred responsibility or structural suggestion as a measured fact.

---

# 5. PERFORMANCE AND ACCURACY — HIGHEST PRIORITIES

Performance and accuracy are fundamental product requirements, not optional optimizations.

ASTRYX must be trustworthy, efficient, and resource-conscious.

## A. Accuracy First

1. Use Tree-sitter AST parsing for structural analysis.
2. Resolve imports using actual supported language and module resolution rules.
3. Distinguish confirmed dependencies from unresolved or inferred relationships.
4. Avoid false circular dependency reports.
5. Ensure dependency paths are traceable to actual source locations.
6. Handle aliases, relative imports, index files, extensions, and supported TypeScript path mappings.
7. Handle syntax errors and partially valid files.
8. Ensure incremental analysis is consistent with complete analysis.
9. Make architecture metrics deterministic and explainable.
10. Include evidence classifications when static analysis cannot establish certainty.

Never fabricate symbols, relationships, metrics, or findings.

When a relationship cannot be resolved reliably, report it as unresolved instead of guessing.

## B. Performance First

ASTRYX should remain responsive and resource-efficient, including on mid-range laptops.

Requirements:

1. Use efficient filesystem traversal.
2. Avoid scanning ignored directories and irrelevant files.
3. Use parallel processing when it provides measurable benefits.
4. Avoid unnecessary cloning and duplication of large data structures.
5. Use efficient Rust ownership and borrowing patterns.
6. Implement incremental parsing and analysis where practical.
7. Cache reusable results.
8. Use efficient graph algorithms and data structures.
9. Optimize SQLite queries, indexes, and transactions.
10. Avoid repeated database reads and writes.
11. Keep expensive operations off the main UI thread.
12. Support cancellation of long-running analysis.
13. Monitor memory consumption and processing time.
14. Avoid unnecessary frontend rendering and graph recalculations.
15. Prevent excessive concurrency that could exhaust system resources.

## C. Benchmarking and Accuracy Testing

Establish measurable baselines.

Measure:

- Repository scanning time.
- Parsing throughput.
- Symbol extraction accuracy.
- Dependency resolution accuracy.
- Circular dependency detection accuracy.
- Architecture analysis time.
- Incremental analysis time.
- Memory consumption.
- Database performance.
- Frontend responsiveness.

Test using:

- Small repositories.
- Medium-sized repositories.
- Large repositories.
- Repositories containing ignored directories.
- Repositories with unresolved imports.
- Repositories with circular dependencies.
- Repositories with syntax errors.
- Repositories with complex module structures.

Create synthetic test repositories with known expected results.

Measure false positives and false negatives where applicable.

## D. Optimization Rules

- Establish a correct baseline before optimizing.
- Benchmark before and after significant optimizations.
- Avoid premature optimization.
- Prioritize algorithmic improvements.
- Never remove validation simply to improve speed.
- Never use unreliable caching.
- Ensure parallel execution produces deterministic results.
- Avoid excessive resource consumption.
- Do not compromise correctness for superficial performance improvements.

## E. Definition of Quality

A feature is not complete merely because it compiles or produces output.

It must:

- Produce correct results.
- Handle edge cases.
- Have automated tests.
- Have acceptable performance.
- Provide useful error handling.
- Avoid unnecessary resource consumption.

**Engineering priority order:**

1. Correctness and analysis accuracy.
2. Performance and resource efficiency.
3. Reliability and error handling.
4. Maintainability and extensibility.
5. User experience.

---

# 6. SECURITY AND PRIVACY

ASTRYX is a local-first application.

Requirements:

- Keep repository analysis local.
- Never execute analyzed source code.
- Never upload source code automatically.
- Exclude sensitive files and secrets by default.
- Validate filesystem paths.
- Handle symlinks safely.
- Use least-privilege Tauri capabilities.
- Avoid exposing sensitive filesystem access.
- Keep database files local.
- Do not expose API keys or credentials.

All core MVP functionality must work offline.

---

# 7. IMPLEMENTATION ROADMAP

Follow this implementation order:

1. Inspect the existing repository and implementation status.
2. Complete application foundation and SQLite persistence.
3. Implement project management.
4. Implement repository scanning.
5. Implement Tree-sitter parsing and symbol extraction.
6. Implement symbol indexing and exploration.
7. Implement dependency resolution.
8. Implement dependency graph construction and cycle detection.
9. Implement ASTRYX PULSE architecture health analysis.
10. Implement the architecture rules engine.
11. Implement change impact analysis.
12. Implement incremental analysis.
13. Implement interactive architecture visualization with a clear legend and focused exploration.
14. Add evidence-linked codebase explanations, structural findings, and optional refactoring suggestions.
15. Implement architecture reports.
16. Perform integration testing and performance optimization.

Adjust the sequence only when there is a clear technical dependency.

Do not skip foundational dependencies just to implement visible interface features.

---

# 8. DEVELOPMENT RULES

Follow these rules strictly throughout development.

1. Inspect existing files before modifying them.
2. Identify existing implementations before creating new ones.
3. Preserve the established architecture.
4. Do not recreate existing scaffolding.
5. Do not implement all features simultaneously.
6. Implement one feature or cohesive group at a time.
7. Explain important architectural decisions.
8. Include exact file paths for modifications.
9. Provide complete functional implementations.
10. Add tests alongside important functionality.
11. Run relevant tests and build checks.
12. Fix regressions before proceeding.
13. Avoid placeholder implementations and fake analysis results.
14. Do not claim success without actual verification.
15. Update documentation as functionality becomes available.
16. Keep changes focused and avoid unrelated refactoring.
17. Report any limitations honestly.
18. Avoid introducing unnecessary dependencies.

When a feature depends on another incomplete feature, identify that dependency before implementing it.

---

# 9. MVP DEFINITION OF DONE

ASTRYX MVP is complete when a developer can:

1. Open a local TypeScript or JavaScript repository.
2. Scan and analyze its source code.
3. Explore extracted symbols.
4. Understand dependency relationships.
5. Detect circular dependencies.
6. Visualize the architecture.
7. Trace supported relationships through readable file and symbol sequences.
8. Review evidence-linked structural findings and optional, grounded suggestions.
9. Evaluate architecture health through ASTRYX PULSE.
10. Identify architectural rule violations.
11. Understand potential change impact.
12. Generate architecture reports.
13. Reopen a project and access persisted analysis.
14. Reanalyze modified files without unnecessarily rescanning the entire repository.

The analysis must be reproducible, explainable, and accurate.

Core functionality must work without internet access or an AI API.

---

# 10. FUTURE FEATURES — OUTSIDE MVP SCOPE

Do not implement these unless explicitly requested.

- AI-powered codebase assistant.
- AI architecture explanations.
- AI-powered refactoring recommendations.
- Refactoring impact simulation.
- Custom architecture rule editor.
- Multi-language expansion beyond the initial supported languages.
- GitHub integration.
- Mobile companion application.
- Cloud synchronization.
- Team collaboration.
- Remote repository analysis.

Keep the existing architecture extensible enough to support these capabilities in the future.

---

# 11. FIRST ASSIGNMENT — REPOSITORY ASSESSMENT

Do not immediately start implementing features.

First inspect the existing ASTRYX repository.

Provide:

1. An assessment of the existing implementation.
2. A list of completed, incomplete, and missing capabilities.
3. Existing code and functionality that can be reused.
4. Architectural problems that could affect the MVP.
5. Potential performance and accuracy risks.
6. A feature implementation roadmap based on actual dependencies.
7. The recommended first feature to implement.

Do not modify files during this initial assessment.

Wait for approval before proceeding with implementation.

---

## FINAL DEVELOPMENT PRINCIPLE

Build ASTRYX as a reliable software engineering tool, not merely a visually impressive code visualization application.

Every analysis result must be supported by evidence.

Every important algorithm must be tested.

Every optimization must be measurable.

Every architecture health finding must be explainable.

**ASTRYX should help developers understand their codebases, identify architectural weaknesses, and make better engineering decisions — accurately, efficiently, and locally.**
