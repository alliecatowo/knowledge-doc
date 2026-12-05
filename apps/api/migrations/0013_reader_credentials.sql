ALTER TABLE hosted_review RENAME TO prior_hosted_review;
CREATE TABLE hosted_review (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  model_id TEXT NOT NULL CHECK(model_id IN ('llama','gemma','openai','anthropic','gemini')),
  provider TEXT NOT NULL DEFAULT 'cloudflare',
  cost_micro_usd INTEGER NOT NULL DEFAULT 0,
  credential_id TEXT,
  credential_revision INTEGER,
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
INSERT INTO hosted_review(id,workspace_id,repository_id,run_id,actor_id,model_id,reader_task,generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json) SELECT id,workspace_id,repository_id,run_id,actor_id,model_id,reader_task,generation,head_sha,policy_digest,context_digest,disclosure_digest,request_key,state,created_at,expires_at,findings_json FROM prior_hosted_review;
DROP TABLE prior_hosted_review;
CREATE INDEX hosted_review_repo ON hosted_review(workspace_id, repository_id, created_at DESC);
CREATE INDEX hosted_review_dispatch ON hosted_review(created_at, state);
CREATE INDEX hosted_review_actor ON hosted_review(actor_id, created_at);
CREATE INDEX hosted_review_expiry ON hosted_review(expires_at);

CREATE TABLE reader_credential (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('openai','anthropic','gemini')),
  label TEXT NOT NULL, envelope TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE(workspace_id,repository_id,provider),
  FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE
);
