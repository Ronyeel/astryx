CREATE TABLE analysis_files_new (
    analysis_id TEXT NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
    relative_path TEXT NOT NULL,
    language TEXT NOT NULL CHECK (length(language) > 0),
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    parse_eligible INTEGER NOT NULL CHECK (parse_eligible IN (0, 1)),
    in_degree INTEGER NOT NULL DEFAULT 0 CHECK (in_degree >= 0),
    out_degree INTEGER NOT NULL DEFAULT 0 CHECK (out_degree >= 0),
    PRIMARY KEY (analysis_id, relative_path)
) WITHOUT ROWID;

INSERT INTO analysis_files_new (
    analysis_id,
    relative_path,
    language,
    size_bytes,
    parse_eligible,
    in_degree,
    out_degree
)
SELECT
    analysis_id,
    relative_path,
    language,
    size_bytes,
    parse_eligible,
    in_degree,
    out_degree
FROM analysis_files;

DROP TABLE analysis_files;

ALTER TABLE analysis_files_new RENAME TO analysis_files;

CREATE INDEX IF NOT EXISTS analysis_files_degree_idx
    ON analysis_files (analysis_id, (in_degree + out_degree) DESC, relative_path ASC);
