CREATE TABLE github_feedback (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, run_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('check','dashboard')), state TEXT NOT NULL DEFAULT 'prepared',
  next_at INTEGER NOT NULL DEFAULT 0, external_id TEXT, payload_digest TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  UNIQUE(repository_id,kind,id),
  FOREIGN KEY(workspace_id,repository_id,run_id) REFERENCES run(workspace_id,repository_id,id) ON DELETE CASCADE
);
CREATE INDEX feedback_pending ON github_feedback(state,next_at);
ALTER TABLE repository ADD COLUMN revoked_at INTEGER;
