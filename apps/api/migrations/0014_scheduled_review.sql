CREATE TABLE scheduled_review_grant (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL,
  approved_by TEXT NOT NULL, approved_at TEXT NOT NULL, revision INTEGER NOT NULL,
  generation INTEGER NOT NULL, default_branch TEXT NOT NULL, policy_digest TEXT NOT NULL,
  disclosure_digest TEXT NOT NULL, model_id TEXT NOT NULL CHECK(model_id IN ('llama','gemma')),
  reader_task TEXT NOT NULL, max_credits INTEGER NOT NULL CHECK(max_credits BETWEEN 1 AND 20),
  expires_at INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(workspace_id,repository_id),
  FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE
);
ALTER TABLE run ADD COLUMN scheduled_ai_grant TEXT;
ALTER TABLE hosted_review ADD COLUMN scheduled_ai_grant TEXT;
CREATE INDEX hosted_review_grant ON hosted_review(scheduled_ai_grant,state,head_sha);
