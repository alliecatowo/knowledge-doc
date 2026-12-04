-- Each deployment has a separate database, catalog, account binding and signing secret.
CREATE TABLE billing_customer (
  workspace_id TEXT PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
  stripe_customer TEXT NOT NULL UNIQUE,
  reconciled_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT
);
CREATE TABLE billing_projection (
  workspace_id TEXT PRIMARY KEY REFERENCES billing_customer(workspace_id) ON DELETE CASCADE,
  subscription_id TEXT UNIQUE,
  plan_id TEXT NOT NULL CHECK(plan_id IN ('free','plus','pro','team')),
  status TEXT NOT NULL CHECK(status IN ('free','active','trialing','past_due','paused','canceled')),
  capacity INTEGER NOT NULL CHECK(capacity >= 0),
  renews_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE checkout_attempt (
  workspace_id TEXT PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL UNIQUE, request_key TEXT NOT NULL,
  plan_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
  session_id TEXT
);
-- The receipt is also a durable outbox record. Only identifiers survive acceptance.
CREATE TABLE stripe_receipt (
  account_id TEXT NOT NULL, livemode INTEGER NOT NULL, event_id TEXT NOT NULL,
  customer_id TEXT NOT NULL, received_at INTEGER NOT NULL, completed_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(account_id,livemode,event_id)
);
CREATE INDEX stripe_pending ON stripe_receipt(completed_at,next_at,received_at);
