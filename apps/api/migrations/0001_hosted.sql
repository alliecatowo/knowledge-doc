-- Better Auth SQLite fields. OAuth and refresh tokens use application-level encryption.
CREATE TABLE user (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0, image TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
);
CREATE TABLE session (
  id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  expiresAt INTEGER NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, ipAddress TEXT, userAgent TEXT
);
CREATE INDEX session_user ON session(userId);
CREATE TABLE account (
  id TEXT PRIMARY KEY, accountId TEXT NOT NULL, providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, accessToken TEXT, refreshToken TEXT, idToken TEXT,
  accessTokenExpiresAt INTEGER, refreshTokenExpiresAt INTEGER, scope TEXT, password TEXT,
  createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, UNIQUE(providerId,accountId)
);
CREATE INDEX account_user ON account(userId);
CREATE TABLE verification (
  id TEXT PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL, expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
);
CREATE INDEX verification_identifier ON verification(identifier);
CREATE TABLE workspace (
  id TEXT PRIMARY KEY, display_name TEXT NOT NULL, personal_user_id TEXT UNIQUE REFERENCES user(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','deleting')), revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE membership (
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('owner','admin','maintainer','viewer','billing')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')), revision INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(workspace_id,user_id)
);
CREATE TABLE installation_flow (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(workspace_id,user_id) REFERENCES membership(workspace_id,user_id) ON DELETE CASCADE
);
CREATE TABLE installation (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE, account_id TEXT NOT NULL,
  account_name TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','suspended','deleted')), UNIQUE(workspace_id,id)
);
CREATE TABLE repository (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, installation_id TEXT NOT NULL, github_repo_id TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL, visibility TEXT NOT NULL, default_branch TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'preview'
    CHECK(state IN ('preview','active','paused','revoked','deleting')),
  revision INTEGER NOT NULL DEFAULT 0, maintenance_enabled INTEGER NOT NULL DEFAULT 0, review_enabled INTEGER NOT NULL DEFAULT 0,
  policy_digest TEXT, source_sha TEXT, approved_policy_digest TEXT, approved_at TEXT, approved_by TEXT REFERENCES user(id),
  last_schedule_at INTEGER NOT NULL DEFAULT 0, UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,installation_id) REFERENCES installation(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE repo_grant (
  workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('read','maintain','admin')),
  revision INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(workspace_id,repository_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES membership(workspace_id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE run (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES user(id),
  request_key TEXT NOT NULL, request_hash TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'check', expected_head TEXT,
  status TEXT NOT NULL DEFAULT 'queued', revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  completed_at TEXT, quality_gate TEXT, error_code TEXT, evaluation_id TEXT, artifact_key TEXT, expires_at INTEGER,
  UNIQUE(workspace_id,repository_id,request_key), UNIQUE(workspace_id,repository_id,id),
  FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX run_repo_time ON run(repository_id,created_at DESC);
CREATE TABLE proposal (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, run_id TEXT NOT NULL,
  engine_id TEXT NOT NULL, proposal_digest TEXT NOT NULL, expected_head_sha TEXT NOT NULL, policy_digest TEXT NOT NULL,
  summary TEXT NOT NULL, finding_ids TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'validated', revision INTEGER NOT NULL DEFAULT 0,
  actor_id TEXT, commit_sha TEXT, pr_url TEXT, UNIQUE(workspace_id,repository_id,proposal_digest),
  FOREIGN KEY(workspace_id,repository_id,run_id) REFERENCES run(workspace_id,repository_id,id) ON DELETE CASCADE
);
-- A repository writer holds this slot until its PR closes or its effect is resolved.
CREATE UNIQUE INDEX one_repo_writer ON proposal(repository_id) WHERE status IN ('publishing','open');
CREATE TABLE webhook_receipt (
  delivery TEXT PRIMARY KEY, event TEXT NOT NULL, body_hash TEXT NOT NULL, received_at INTEGER NOT NULL
);
CREATE TABLE job (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('assessment','publish','deletion','export')),
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE, resource_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending', next_at INTEGER NOT NULL DEFAULT 0, lease_id TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  UNIQUE(kind,resource_id)
);
CREATE INDEX job_due ON job(state,next_at);
CREATE TABLE audit (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  actor_id TEXT, action TEXT NOT NULL, resource_id TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX audit_workspace ON audit(workspace_id,at);
CREATE TABLE data_job (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, actor_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', request_key TEXT NOT NULL, created_at TEXT NOT NULL,
  expires_at INTEGER, UNIQUE(workspace_id,kind,request_key)
);
CREATE TABLE deletion_tombstone (
  workspace_id TEXT PRIMARY KEY, requested_at INTEGER NOT NULL, purged_at INTEGER
);
