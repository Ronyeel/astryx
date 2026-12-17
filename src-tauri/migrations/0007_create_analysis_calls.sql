CREATE TABLE IF NOT EXISTS analysis_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  analysis_id TEXT NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
  caller_path TEXT NOT NULL,
  caller_symbol TEXT NOT NULL,
  callee_path TEXT NOT NULL,
  callee_symbol TEXT NOT NULL,
  line INTEGER NOT NULL CHECK (line >= 1)
);

CREATE INDEX IF NOT EXISTS idx_analysis_calls_caller
  ON analysis_calls (analysis_id, caller_path, caller_symbol);

CREATE INDEX IF NOT EXISTS idx_analysis_calls_callee
  ON analysis_calls (analysis_id, callee_path, callee_symbol);
