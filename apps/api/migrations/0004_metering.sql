CREATE TABLE spend_limit (
  workspace_id TEXT PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
  limit_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK(limit_micro_usd BETWEEN 0 AND 9007199254740991),
  revision INTEGER NOT NULL DEFAULT 0
);
-- One effect has one maximum provider cost. Uncertain requests retain their reservation.
CREATE TABLE usage_reservation (
  workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  effect_id TEXT NOT NULL,
  period TEXT NOT NULL,
  max_cost INTEGER NOT NULL CHECK(max_cost BETWEEN 0 AND 9007199254740991),
  units INTEGER NOT NULL CHECK(units BETWEEN 1 AND 3),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','settled','released')),
  actual_cost INTEGER CHECK(actual_cost BETWEEN 0 AND max_cost),
  PRIMARY KEY(workspace_id,effect_id)
);
CREATE INDEX usage_by_period ON usage_reservation(workspace_id,period,status);
