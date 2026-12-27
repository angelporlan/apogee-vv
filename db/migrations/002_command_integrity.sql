-- Protect finalized audit attempts, including cascaded deletes.
CREATE OR REPLACE FUNCTION prevent_audit_mutation() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Command audit records are append-only' USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER command_audit_immutable
BEFORE UPDATE OR DELETE OR TRUNCATE ON command_audit_log
FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_mutation();

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_live_capture
  ON test_runs (ingestion_source)
  WHERE ingestion_source = 'LIVE_UDP' AND ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_test_run_history ON test_runs (started_at DESC);
