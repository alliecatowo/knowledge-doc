-- Workspace budgets span many assessments. A repository can also bound all effects of a single run.
ALTER TABLE usage_reservation ADD COLUMN run_id TEXT;
CREATE INDEX usage_by_run ON usage_reservation(workspace_id,run_id,status) WHERE run_id IS NOT NULL;
