ALTER TABLE run ADD COLUMN options_json TEXT;
ALTER TABLE proposal ADD COLUMN mode TEXT NOT NULL DEFAULT 'maintenance' CHECK(mode IN ('maintenance','source_docstrings','bootstrap','configuration'));
ALTER TABLE proposal ADD COLUMN file_count INTEGER NOT NULL DEFAULT 1 CHECK(file_count BETWEEN 1 AND 30);
CREATE UNIQUE INDEX one_run_per_head_proposal ON proposal(run_id,engine_id);
CREATE TABLE creation_request (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, operation TEXT NOT NULL, request_key TEXT NOT NULL,
  request_hash TEXT NOT NULL, resource_id TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(user_id,operation,request_key)
);
