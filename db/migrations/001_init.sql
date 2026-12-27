CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Hardware Traceability (UUT / As-Built)
CREATE TABLE IF NOT EXISTS hardware_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number TEXT UNIQUE NOT NULL,
  part_type TEXT NOT NULL,                    -- ENGINE | TURBOPUMP | CHAMBER | AVIONICS_BOX
  revision TEXT NOT NULL,                     -- e.g., Rev-B2
  qualification_status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | QUALIFIED | FAILED | QUARANTINED
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Test Runs (Live UDP or Offline CSV)
CREATE TABLE IF NOT EXISTS test_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  uut_id UUID NOT NULL REFERENCES hardware_assets(id),
  bench_id TEXT NOT NULL,                     -- e.g., TERUEL-B2 | HIL-SIM-01
  firmware_version TEXT NOT NULL,             -- e.g., ecu-v2.4.1
  ingestion_source TEXT NOT NULL,             -- LIVE_UDP | OFFLINE_CSV
  source_filename TEXT,
  spec_id TEXT NOT NULL,
  spec_sha256 TEXT NOT NULL,
  status TEXT NOT NULL,                       -- INGESTING | RUNNING | COMPLETED | ABORTED
  t0_ignition_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  sample_rate_hz INT NOT NULL DEFAULT 100,
  total_frames BIGINT NOT NULL DEFAULT 0,
  packet_loss_count INT NOT NULL DEFAULT 0,
  corrupted_packet_count INT NOT NULL DEFAULT 0,
  abort_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_runs_uut ON test_runs (uut_id, started_at DESC);

-- 3. Telemetry Hypertable (Wide format for low-latency ingestion & range scans)
CREATE TABLE IF NOT EXISTS telemetry_frames (
  time TIMESTAMPTZ NOT NULL,
  run_id UUID NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  seq_num BIGINT NOT NULL,
  fsm_state SMALLINT NOT NULL DEFAULT 0,
  p_chamber REAL NOT NULL,
  thrust REAL NOT NULL,
  p_inj REAL NOT NULL,
  p_lox REAL NOT NULL,
  p_fuel REAL NOT NULL,
  p_n2 REAL NOT NULL,
  t_nozzle REAL NOT NULL,
  t_chamber REAL NOT NULL,
  t_lox REAL NOT NULL,
  vib_z REAL NOT NULL,
  v_bus REAL NOT NULL,
  i_act REAL NOT NULL,
  valve_bitmask SMALLINT NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, time, seq_num)
);

SELECT create_hypertable('telemetry_frames', 'time', chunk_time_interval => INTERVAL '1 day', if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS idx_telemetry_run_time ON telemetry_frames (run_id, time ASC);

-- 4. Collaborative Annotations anchored to timestamp & optional channel
CREATE TABLE IF NOT EXISTS run_annotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  author_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'OBSERVATION', -- OBSERVATION | ANOMALY | ACTION_ITEM
  channel TEXT,
  t_start_ms BIGINT NOT NULL,                   -- Offset in ms from started_at
  t_end_ms BIGINT,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_annotations_run ON run_annotations (run_id, t_start_ms ASC);

-- 5. Append-Only Command Audit Log
CREATE TABLE IF NOT EXISTS command_audit_log (
  id BIGSERIAL PRIMARY KEY,
  run_id UUID REFERENCES test_runs(id) ON DELETE CASCADE,
  command_id UUID NOT NULL,
  operator_id TEXT NOT NULL,
  command_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  ack_status TEXT NOT NULL,                     -- SENT | ACKED | REJECTED | TIMEOUT
  rejection_reason TEXT,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  acked_at TIMESTAMPTZ,
  latency_ms INT
);

CREATE INDEX IF NOT EXISTS idx_audit_run ON command_audit_log (run_id, issued_at ASC);

-- 6. Automated V&V Qualification Reports
CREATE TABLE IF NOT EXISTS vv_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID UNIQUE NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  uut_id UUID NOT NULL REFERENCES hardware_assets(id),
  overall_verdict TEXT NOT NULL,                -- PASS | FAIL | PASS_WITH_WARNINGS
  spec_id TEXT NOT NULL,
  spec_sha256 TEXT NOT NULL,
  spec_yaml TEXT NOT NULL,
  results JSONB NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Initial Seed: Realistic UUT Hardware Assets
INSERT INTO hardware_assets (serial_number, part_type, revision, qualification_status, metadata)
VALUES
  ('TEPREL-C-SN004', 'ENGINE', 'Rev-B2', 'PENDING', '{"mass_kg": 185, "chamber_lot": "CH-2026-09", "notes": "Flight-like qualification unit"}'),
  ('TEPREL-C-SN005', 'ENGINE', 'Rev-B2', 'QUALIFIED', '{"mass_kg": 184.2, "chamber_lot": "CH-2026-11", "notes": "Baseline nominal reference engine"}'),
  ('TPUMP-LOX-019', 'TURBOPUMP', 'Rev-A4', 'PENDING', '{"max_rpm": 32000, "impeller_alloy": "Inconel 718"}'),
  ('ECU-AVIONICS-012', 'AVIONICS_BOX', 'Rev-C1', 'QUALIFIED', '{"mcu": "TMS570", "redundant_bus": true}')
ON CONFLICT (serial_number) DO NOTHING;
