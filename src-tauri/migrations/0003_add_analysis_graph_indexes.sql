CREATE INDEX IF NOT EXISTS analysis_imports_outgoing_graph_idx
    ON analysis_imports (analysis_id, resolution, relative_path);

CREATE INDEX IF NOT EXISTS analysis_imports_incoming_graph_idx
    ON analysis_imports (analysis_id, resolution, target_path);
