ALTER TABLE analyses ADD COLUMN files_unavailable INTEGER NOT NULL DEFAULT 0 CHECK (files_unavailable >= 0);
ALTER TABLE analyses ADD COLUMN files_timed_out INTEGER NOT NULL DEFAULT 0 CHECK (files_timed_out >= 0);
ALTER TABLE analyses ADD COLUMN files_skipped_by_limit INTEGER NOT NULL DEFAULT 0 CHECK (files_skipped_by_limit >= 0);
ALTER TABLE analyses ADD COLUMN oversized_file_count INTEGER NOT NULL DEFAULT 0 CHECK (oversized_file_count >= 0);
ALTER TABLE analyses ADD COLUMN sensitive_file_count INTEGER NOT NULL DEFAULT 0 CHECK (sensitive_file_count >= 0);
ALTER TABLE analyses ADD COLUMN symlink_count INTEGER NOT NULL DEFAULT 0 CHECK (symlink_count >= 0);
ALTER TABLE analyses ADD COLUMN inaccessible_entry_count INTEGER NOT NULL DEFAULT 0 CHECK (inaccessible_entry_count >= 0);
ALTER TABLE analyses ADD COLUMN visited_directory_count INTEGER NOT NULL DEFAULT 0 CHECK (visited_directory_count >= 0);
