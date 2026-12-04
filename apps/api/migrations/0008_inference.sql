CREATE TABLE inference_credential (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 label TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','verified','invalid','revoked')),
 envelope TEXT, revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
 UNIQUE(workspace_id,id)
);
CREATE UNIQUE INDEX one_active_openai_key ON inference_credential(workspace_id) WHERE state!='revoked';
CREATE TABLE inference_grant (
 workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, credential_id TEXT NOT NULL,
 PRIMARY KEY(workspace_id,repository_id,credential_id),
 FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,credential_id) REFERENCES inference_credential(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE inference_consent (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, credential_id TEXT NOT NULL,
 key_revision INTEGER NOT NULL, repo_generation INTEGER NOT NULL, policy_digest TEXT NOT NULL,
 disclosure_digest TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL CHECK(state IN ('approved','revoked')),
 FOREIGN KEY(workspace_id,repository_id,credential_id) REFERENCES inference_grant(workspace_id,repository_id,credential_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX one_repo_consent ON inference_consent(workspace_id,repository_id) WHERE state='approved';
CREATE TABLE inference_effect (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 state TEXT NOT NULL CHECK(state IN ('prepared','dispatched','completed','uncertain','failed','canceled')),
 result TEXT, cost INTEGER, created_at TEXT NOT NULL
);
ALTER TABLE usage_reservation ADD COLUMN billing_kind TEXT NOT NULL DEFAULT 'hosted' CHECK(billing_kind IN ('hosted','byok'));
