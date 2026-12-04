ALTER TABLE proposal ADD COLUMN reconcile_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX proposal_reconcile_due ON proposal(status,reconcile_at);
