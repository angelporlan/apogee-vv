# Apogee-VV delivery record

[System specification](docs/specs/platform/spec.md) · [Verification matrix](docs/specs/platform/expectations.md) · [Architecture](docs/ARCHITECTURE.md) · [Decisions](docs/DECISIONS.md)

## Sequential release gates

Each gate requires a recursive build, strict TypeScript check, tests, and a healthy Docker Compose deployment of the services present at the milestone. Commits isolate reviewable changes. Annotated tags follow verification. Measured values below come from executed checks.

- [x] **0 · Engineering baseline** — Publish the workspace, architecture, requirements and verification strategy. Confirm PostgreSQL readiness and verify the build tooling.
- [x] **1 · v0.1.0-protocol** — AC-001–003. Verify 68-byte wire compatibility, bit errors, idempotent migrations, four seeded assets and two deterministic 150,000-row captures.
- [x] **2 · v0.2.0-ingestion** — AC-004–006. Run HIL on a private link. Verify 100 Hz UDP delivery, bounded batching and rollback on invalid CSV.
- [x] **3 · v0.3.0-safety-query** — AC-007–010. Exercise transition matrix, token use, abort priority, watchdog, append-only audit, annotation isolation and peak-preserving time queries.
- [x] **4 · v0.4.0-vv-engine** — AC-011–012. Verify frozen requirements, five deterministic evaluators, qualification state and a readable PDF with command history.
- [x] **5 · v0.5.0-mission-control** — AC-013–015. Operate the live bench, verify ring buffers, replay, annotations, comparison, deep links, UUT registration and import in the integrated stack.
- [x] **6 · v1.0.0** — AC-016–017. Run the Docker benchmark, capture the results, publish operator instructions and changelog, verify GitHub Actions and release the tested commit.

## Verification ledger

The repository started with an isolated, private project scaffold. Its history remains on the local `scaffold-initial` branch. Only the new `main` history and Apogee-VV milestones are intended for public distribution.

**Gate 0** · TypeScript 5.9.3 strict checks, build, 2 baseline tests and Biome passed. PostgreSQL 16.16 with TimescaleDB 2.32.3 accepts loopback connections at port 55432. Docker runtime image has Node 22.23.2. The macOS development shell has Node 26.3.0 and pnpm 11.22.0.

**Gate 1** · The independent fixture, all 544 single-bit mutations and 16 tests passed. Reapplying SQL inserted 0 duplicate assets. PostgreSQL reports 6 tables, one telemetry hypertable and 4 baseline serial numbers. Each 15,507,065-byte CSV has 150,000 samples plus its header. The only modified field is chamber pressure at 142350–142364 ms.

**Gate 2** · 34 unit checks and 5 integration tests passed. A 100 Hz datagram test delivered 125 of 125 frames to both WebSocket and TimescaleDB. The multipart test stored 150,000 rows over 299.998 s between first and last samples. A NaN at line 3002, column t_lox left no partial run. All three running services passed Compose health checks.

**Gate 3** · 113 unit checks and 23 integration tests passed, including every state/command pair, a complete demo, independent manual and automatic aborts, an interrupted run and duplicate-core exclusion. The third high frame triggered abort dispatch within the 20 ms integration bound. The 1,200-bucket query retained 68.4 bar while that bucket averaged below 45 bar. Raw zoom exposed all eight high samples. Docker reported a healthy bench, API and database.

**Gate 4** · 134 unit checks and 26 integration tests passed. The Docker endpoint generated a 4,203-byte A4 report for the 150,000-frame spike capture. Extracted run ID, serial, SHA-256, five requirements, 16 ms exposure and 68.4 bar peak matched JSON. Poppler rendered the report and the multi-page audit test with 36 commands. Live leak and communication faults produced FAIL and PASS_WITH_WARNINGS respectively. A later pass retained quarantine.

**Gate 5** · The strict recursive build, 144 unit checks, 26 integration tests and 4 Chromium workflows passed. The integrated browser suite took 44.3 s on the local Docker stack. It registered units, rejected malformed CSV, uploaded 150,000 rows, opened both sample buttons, restored an annotated three-channel comparison in a fresh context and downloaded a PDF. At 500 Hz the console reported 60 FPS in five successive one-second ignition observations. The live demo, manual grant, pressure abort and Escape path passed. Nginx runs as uid 101 on the isolated console network. All four services passed their health checks.

**Gate 6** · The workspace build, strict type checks, lint, formatting, 150 unit checks, 29 integration tests and 4 Chromium workflows passed. The archive test independently recalculated the 1,200 pressure buckets from the CSV. All four services passed Compose health checks after a production rebuild. The migration process exited successfully and archived frame counts and verdicts survived the restart.

- **AC-016** · The [Docker measurement](benchmarks/README.md) at [89a8c4e](https://github.com/angelporlan/apogee-vv/commit/89a8c4e6fe0f59493c21e99b9fa56e957602971a) paired all 15,000 frames and verified each persisted sequence. Throughput was 6,000.57 readings/s with zero losses or CRC errors. UDP send to broadcast took 47.918 ms at p95 and 50.447 ms at p99. All five browser observations reported 60 FPS. Importing 150,000 rows took 1,705.225 ms. The two-channel envelope returned in 22.666 ms at p95. The third high send preceded the state change by 5.506 ms, command dispatch by 6.028 ms and database confirmation by 9.262 ms.
- **AC-017** · [GitHub Actions](https://github.com/angelporlan/apogee-vv/actions/workflows/ci.yml) verifies main and the annotated release tag independently. The [release](https://github.com/angelporlan/apogee-vv/releases/tag/v1.0.0) carries the MP4, PDF reports, source captures and checksums. The [changelog](CHANGELOG.md) links the five preceding milestones.
- **Evidence review** · The [recorded fault investigation](docs/DEMO.md) resolves the annotation to the first failed sample and verifies the trigger sequence. Both PDF reports were rendered and compared with the API. The fault report lists all 11 command IDs once in chronological order. The hidden-spike report preserves the tolerated 16 ms interval. The local and Docker-generated CSV and YAML files have matching SHA-256 digests.
- **Command timing** · CI exposed a race in the communications test. It attempted injection as soon as the simulator entered IGNITION and ignored a possible HTTP 409 during the T-0 write. The [regression test](packages/telemetry-core/integration/operations.test.ts) reproduces the rejection under a row lock, checks the subsequent acknowledgement and retains the loss and CRC thresholds. A separate lock during the pressure excursion verifies that purge starts before SQL completion.

## Change and recovery policy

Run migrations before starting dependent services. Retain the data volume across rebuilds. In case of regression, switch the application to a previously verified tag using a compatible schema, or restore a tested backup in a separate database. A live run must be reconciled before another begins. Never replay an ignition command on recovery.
