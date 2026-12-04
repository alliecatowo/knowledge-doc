-- Early deployments accepted 0003 before include_source reached the data_job table.
-- NATURAL LEFT JOIN fills the missing field with zero, preserving any existing opt-in.
CREATE TABLE data_job_v10 (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  request_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at INTEGER,
  include_source INTEGER NOT NULL DEFAULT 0 CHECK(include_source IN (0,1)),
  UNIQUE(workspace_id,kind,request_key)
);
INSERT INTO data_job_v10(id,workspace_id,kind,actor_id,status,request_key,created_at,expires_at,include_source)
  SELECT id,workspace_id,kind,actor_id,status,request_key,created_at,expires_at,include_source
  FROM data_job NATURAL LEFT JOIN (SELECT 0 AS include_source);
DROP TABLE data_job;
ALTER TABLE data_job_v10 RENAME TO data_job;
