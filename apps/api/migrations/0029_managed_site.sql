-- One active, atomically replaced bundle per repository generation. An unpublished
-- slot retains an empty revision guard so an older in-flight build cannot revive it.
CREATE TABLE managed_site (
  workspace_id TEXT NOT NULL, repository_id TEXT NOT NULL, generation INTEGER NOT NULL,
  id TEXT NOT NULL UNIQUE, version TEXT NOT NULL, actor_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','public')),
  head_sha TEXT, published_at TEXT, page_count INTEGER NOT NULL DEFAULT 0,
  bundle_json TEXT, scope_json TEXT, plan_digest TEXT, dirty INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(workspace_id,repository_id,generation),
  FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX managed_site_pending ON managed_site(dirty,retry_at) WHERE dirty=1;
