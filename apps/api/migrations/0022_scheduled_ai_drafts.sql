-- Existing review grants and manually approved proposals do not acquire recurring write authority.
ALTER TABLE scheduled_review_grant ADD COLUMN draft_digest TEXT;
ALTER TABLE proposal ADD COLUMN scheduled_draft_grant TEXT;
CREATE UNIQUE INDEX one_scheduled_guide_draft ON proposal(run_id) WHERE scheduled_draft_grant IS NOT NULL;
