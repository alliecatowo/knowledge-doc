CREATE TABLE marketplace_delivery (
  scope TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  ingest_token TEXT NOT NULL,
  action TEXT,
  account_id TEXT,
  account_type TEXT,
  effective_at INTEGER,
  disposition TEXT NOT NULL CHECK(disposition IN ('observed','ignored','reconcile')),
  received_at INTEGER NOT NULL,
  PRIMARY KEY(scope, delivery_id)
);
CREATE INDEX marketplace_delivery_age ON marketplace_delivery(received_at);

CREATE TABLE marketplace_account (
  scope TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_type TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'unknown' CHECK(state IN ('unknown','free','not_subscribed','unsupported')),
  pending_at INTEGER,
  state_since INTEGER,
  future_check_at INTEGER,
  checked_at INTEGER,
  next_check_at INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  PRIMARY KEY(scope, account_id)
);
CREATE INDEX marketplace_reconciliation_due ON marketplace_account(scope,next_check_at);
