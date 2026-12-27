# Changelog

## [1.0.0](https://github.com/angelporlan/apogee-vv/releases/tag/v1.0.0) · 2026-12-27

First stable release of the local synthetic ground segment. Live UDP and recorded CSV runs share one traceable qualification process.

### Added

- A Docker benchmark for 500 Hz UDP delivery, streaming CSV import, TimescaleDB envelopes, browser rendering and automatic abort timing. The [archive](benchmarks/README.md) includes the host configuration, 15,000 timestamp pairs, individual HTTP trials and a standalone verifier.
- A [recorded investigation](docs/DEMO.md) linking a simulated anomaly to its source frames, nominal reference, command audit and PDF. The release includes the captioned MP4, two qualification reports, two deterministic CSV captures and SHA-256 checksums.
- [GitHub Actions](.github/workflows/ci.yml) for strict TypeScript, unit and database integration tests, benchmark verification, production image builds and Chromium acceptance.

### Changed

- TimescaleDB groups and sorts on native bucket timestamps before converting the output to the display axis. Integration checks compare every pressure bucket to the CSV and confirm that changing the ignition origin preserves both channels.
- The [operator guide](README.md) documents the 68-byte wire format, one-minute walkthrough, ring buffer, measured performance and interpretation of tolerated excursions.

### Fixed

- A WebSocket batch queued during a change of run could attribute idle frames to the active recording. The server now checks source identity at emission and flushes the last live frames before releasing the link.

### Deployment notes

Run `docker compose up -d --build --wait` on an idle station. Compose applies the [ordered SQL migrations](db/migrations) and reuses the telemetry volume. Back up existing records before an upgrade. Keep host bindings on loopback. Operator labels provide attribution only. The simulator is the sole command target.

[Changes since Mission Control](https://github.com/angelporlan/apogee-vv/compare/v0.5.0-mission-control...v1.0.0)

## [0.5.0-mission-control](https://github.com/angelporlan/apogee-vv/tree/v0.5.0-mission-control) · 2026-12-27

- Added four live plots, an SVG P&ID, interlock checks, two-step ignition, fault controls and a command journal.
- Added T-0 comparison, raw replay, annotations, shareable views, hardware history and streamed file upload.
- Served the production UI and WebSocket through a non-root Nginx container.

## [0.4.0-vv-engine](https://github.com/angelporlan/apogee-vv/tree/v0.4.0-vv-engine) · 2026-12-27

- Added five YAML rule types, raw evidence evaluation, immutable specification snapshots, unit quarantine and paginated PDF reports.

## [0.3.0-safety-query](https://github.com/angelporlan/apogee-vv/tree/v0.3.0-safety-query) · 2026-12-27

- Added the eight-state control model, single-use ignition grants, redlines, signal watchdog, prioritized aborts, append-only audit and restart recovery.
- Added hardware and annotation APIs, adaptive min–max queries and digital replay windows.

## [0.2.0-ingestion](https://github.com/angelporlan/apogee-vv/tree/v0.2.0-ingestion) · 2026-12-27

- Added the isolated simulator, four fault modes, UDP integrity tracking, batched writes, WebSocket events and transactional streaming CSV import.

## [0.1.0-protocol](https://github.com/angelporlan/apogee-vv/tree/v0.1.0-protocol) · 2026-12-27

- Established the pnpm workspace, strict TypeScript, engineering specification and Docker storage.
- Added the 68-byte binary codec, CRC-16/CCITT-FALSE tests, telemetry hypertable, four synthetic UUTs and two reproducible 500 Hz sample generators.
