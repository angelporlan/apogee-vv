-- Retain the acquisition baseline even when qualification is interrupted or YAML files change.
CREATE TABLE IF NOT EXISTS specification_snapshots (
  spec_sha256 TEXT PRIMARY KEY,
  spec_id TEXT NOT NULL,
  spec_yaml TEXT NOT NULL,
  CHECK (spec_sha256 = encode(digest(convert_to(spec_yaml, 'UTF8'), 'sha256'), 'hex'))
);
INSERT INTO specification_snapshots (spec_sha256, spec_id, spec_yaml)
SELECT DISTINCT spec_sha256, spec_id, spec_yaml FROM vv_reports
ON CONFLICT DO NOTHING;

-- Preserve the unit disposition at issue time even after a later test quarantines it.
ALTER TABLE vv_reports ADD COLUMN IF NOT EXISTS qualification_status TEXT;
