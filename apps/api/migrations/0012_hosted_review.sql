CREATE TABLE hosted_review (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  model_id TEXT NOT NULL CHECK(model_id IN ('llama','gemma')),
  reader_task TEXT NOT NULL,
  generation INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  policy_digest TEXT NOT NULL,
  context_digest TEXT NOT NULL,
  disclosure_digest TEXT NOT NULL,
  request_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','dispatched','completed','failed','uncertain')),
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  findings_json TEXT,
  UNIQUE(workspace_id,repository_id,request_key),
  UNIQUE(workspace_id,repository_id,run_id,context_digest,model_id),
  FOREIGN KEY(workspace_id,repository_id,run_id) REFERENCES run(workspace_id,repository_id,id) ON DELETE CASCADE
);
CREATE INDEX hosted_review_repo ON hosted_review(workspace_id, repository_id, created_at DESC);
CREATE INDEX hosted_review_dispatch ON hosted_review(created_at, state);
CREATE INDEX hosted_review_actor ON hosted_review(actor_id, created_at);
CREATE INDEX hosted_review_expiry ON hosted_review(expires_at);
