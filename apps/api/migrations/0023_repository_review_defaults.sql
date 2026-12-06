CREATE TABLE repository_review_defaults (
  workspace_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  revision INTEGER NOT NULL CHECK(revision > 0),
  model_id TEXT NOT NULL CHECK(model_id IN ('llama','gemma','openai','anthropic','gemini')),
  index_repository INTEGER NOT NULL CHECK(index_repository IN (0,1)),
  CHECK(index_repository=0 OR model_id IN ('llama','gemma')),
  PRIMARY KEY(workspace_id,repository_id),
  FOREIGN KEY(workspace_id,repository_id) REFERENCES repository(workspace_id,id) ON DELETE CASCADE
);

ALTER TABLE reader_credential ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
UPDATE reader_credential SET generation=coalesce((
  SELECT r.generation FROM repository r
  WHERE r.workspace_id=reader_credential.workspace_id AND r.id=reader_credential.repository_id
    AND r.state IN ('active','preview','paused')
    AND (r.generation=0 OR EXISTS(
      SELECT 1 FROM audit a WHERE a.workspace_id=r.workspace_id AND a.resource_id=reader_credential.id
        AND a.action='reader_credential.saved' AND unixepoch(a.at)>r.revoked_at/1000
    ))
),-1);
