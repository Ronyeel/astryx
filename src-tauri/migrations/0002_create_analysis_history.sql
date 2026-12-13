CREATE TABLE analyses (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    engine_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('complete', 'limited', 'cancelled')),
    source_file_count INTEGER NOT NULL CHECK (source_file_count >= 0),
    parsed_file_count INTEGER NOT NULL CHECK (parsed_file_count >= 0),
    symbol_count INTEGER NOT NULL CHECK (symbol_count >= 0),
    import_count INTEGER NOT NULL CHECK (import_count >= 0),
    internal_dependency_count INTEGER NOT NULL CHECK (internal_dependency_count >= 0),
    external_import_count INTEGER NOT NULL CHECK (external_import_count >= 0),
    unresolved_import_count INTEGER NOT NULL CHECK (unresolved_import_count >= 0),
    cycle_count INTEGER NOT NULL CHECK (cycle_count >= 0),
    files_with_errors INTEGER NOT NULL CHECK (files_with_errors >= 0),
    total_source_bytes INTEGER NOT NULL CHECK (total_source_bytes >= 0),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX analyses_project_history_idx
    ON analyses (project_id, created_at DESC, id DESC);

CREATE TABLE analysis_files (
    analysis_id TEXT NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
    relative_path TEXT NOT NULL,
    language TEXT NOT NULL CHECK (language IN ('typescript', 'javascript')),
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    parse_eligible INTEGER NOT NULL CHECK (parse_eligible IN (0, 1)),
    PRIMARY KEY (analysis_id, relative_path)
) WITHOUT ROWID;

CREATE TABLE analysis_symbols (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    analysis_id TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('function', 'class', 'method')),
    start_line INTEGER NOT NULL CHECK (start_line > 0),
    end_line INTEGER NOT NULL CHECK (end_line >= start_line),
    exported INTEGER NOT NULL CHECK (exported IN (0, 1)),
    FOREIGN KEY (analysis_id, relative_path)
        REFERENCES analysis_files (analysis_id, relative_path) ON DELETE CASCADE
);

CREATE INDEX analysis_symbols_search_idx
    ON analysis_symbols (analysis_id, kind, name COLLATE NOCASE);
CREATE INDEX analysis_symbols_location_idx
    ON analysis_symbols (analysis_id, relative_path, start_line);

CREATE TABLE analysis_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    analysis_id TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    source TEXT NOT NULL,
    line INTEGER NOT NULL CHECK (line > 0),
    re_export INTEGER NOT NULL CHECK (re_export IN (0, 1)),
    resolution TEXT NOT NULL CHECK (resolution IN ('internal', 'external', 'unresolved')),
    target_path TEXT,
    CHECK ((resolution = 'internal' AND target_path IS NOT NULL)
        OR (resolution != 'internal' AND target_path IS NULL)),
    FOREIGN KEY (analysis_id, relative_path)
        REFERENCES analysis_files (analysis_id, relative_path) ON DELETE CASCADE
);

CREATE INDEX analysis_imports_source_idx
    ON analysis_imports (analysis_id, relative_path, line);
CREATE INDEX analysis_imports_target_idx
    ON analysis_imports (analysis_id, target_path);

CREATE TABLE analysis_cycles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    analysis_id TEXT NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
    group_index INTEGER NOT NULL CHECK (group_index >= 0),
    UNIQUE (analysis_id, group_index)
);

CREATE TABLE analysis_cycle_members (
    cycle_id INTEGER NOT NULL REFERENCES analysis_cycles(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    relative_path TEXT NOT NULL,
    PRIMARY KEY (cycle_id, position),
    UNIQUE (cycle_id, relative_path)
) WITHOUT ROWID;

CREATE INDEX analysis_cycle_members_path_idx
    ON analysis_cycle_members (relative_path);
