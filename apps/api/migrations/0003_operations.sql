ALTER TABLE repository ADD COLUMN schedule_json TEXT;
ALTER TABLE repository ADD COLUMN next_schedule_at INTEGER;
ALTER TABLE run ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run ADD COLUMN writer_until INTEGER;
ALTER TABLE repository ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE proposal ADD COLUMN writer_until INTEGER;
CREATE TABLE invitation (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE, github_user_id TEXT NOT NULL,
  role TEXT NOT NULL, repo_grants TEXT NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
);
CREATE TABLE finding_decision (
  workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, finding_id TEXT NOT NULL, decision TEXT NOT NULL,
  reason TEXT NOT NULL, expires_at TEXT, revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(workspace_id,repository_id,finding_id),
  FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE
);
ALTER TABLE data_job ADD COLUMN include_source INTEGER NOT NULL DEFAULT 0;
