CREATE TABLE pages_publication (
  workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, generation INTEGER NOT NULL,
  proposal_id TEXT NOT NULL REFERENCES proposal(id) ON DELETE CASCADE, plan_digest TEXT NOT NULL, installation_id TEXT NOT NULL,
  actor_id TEXT NOT NULL, commit_sha TEXT NOT NULL, index_sha TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY(workspace_id,repository_id,generation),
  FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE
);
