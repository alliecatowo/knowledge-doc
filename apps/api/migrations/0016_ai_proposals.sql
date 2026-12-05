-- A retained reader review supplies this proposal's immutable preimage and replacement.
-- Keep the marker after content expiry so it can never enter automated maintenance.
ALTER TABLE proposal ADD COLUMN hosted_review_id TEXT;
