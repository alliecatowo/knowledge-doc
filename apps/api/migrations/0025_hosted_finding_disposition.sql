CREATE UNIQUE INDEX hosted_review_tenant_identity ON hosted_review(workspace_id,repository_id,id);
CREATE TABLE hosted_finding_disposition (
  workspace_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  review_id TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('open','dismissed')),
  revision INTEGER NOT NULL CHECK(revision>0),
  last_change TEXT NOT NULL,
  PRIMARY KEY(workspace_id,repository_id,review_id,finding_id),
  FOREIGN KEY(workspace_id,repository_id,review_id) REFERENCES hosted_review(workspace_id,repository_id,id) ON DELETE CASCADE
);

ALTER TABLE proposal ADD COLUMN review_disposition_revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX retained_inbox_reviews ON hosted_review(workspace_id,repository_id,generation,head_sha,policy_digest,created_at DESC,id DESC)
  WHERE state='completed' AND findings_json IS NOT NULL;
