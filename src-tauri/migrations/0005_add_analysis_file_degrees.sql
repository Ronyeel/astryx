ALTER TABLE analysis_files ADD COLUMN in_degree INTEGER NOT NULL DEFAULT 0 CHECK (in_degree >= 0);
ALTER TABLE analysis_files ADD COLUMN out_degree INTEGER NOT NULL DEFAULT 0 CHECK (out_degree >= 0);

UPDATE analysis_files
SET
    in_degree = (
        SELECT COUNT(*)
        FROM analysis_imports
        WHERE analysis_imports.analysis_id = analysis_files.analysis_id
          AND analysis_imports.resolution = 'internal'
          AND analysis_imports.target_path = analysis_files.relative_path
    ),
    out_degree = (
        SELECT COUNT(*)
        FROM analysis_imports
        WHERE analysis_imports.analysis_id = analysis_files.analysis_id
          AND analysis_imports.resolution = 'internal'
          AND analysis_imports.relative_path = analysis_files.relative_path
    );

CREATE INDEX IF NOT EXISTS analysis_files_degree_idx
    ON analysis_files (analysis_id, (in_degree + out_degree) DESC, relative_path ASC);
