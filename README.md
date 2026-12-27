# Apogee-VV

**Ground segment, telemetry ingestion and automated verification for a simulated rocket engine test stand.**

[![Verification](https://github.com/angelporlan/apogee-vv/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/angelporlan/apogee-vv/actions/workflows/ci.yml)
[**90-second demo · MP4**](https://github.com/angelporlan/apogee-vv/releases/download/v1.0.0/apogee-vv-demo.mp4) · [Qualification report · PDF](https://github.com/angelporlan/apogee-vv/releases/download/v1.0.0/apogee-vv-abort.pdf) · [Benchmark evidence](benchmarks/README.md) · [v1.0.0 release](https://github.com/angelporlan/apogee-vv/releases/tag/v1.0.0)

A 250 ms average can hide a 15 ms pressure excursion. Apogee-VV preserves the peak, links each requirement to the underlying samples and records which hardware revision, firmware and test specification were in use. Live UDP and recorded CSV runs share the same archive and qualification process.

[![Mission Control during simulated ignition, with four live plots, valve states, interlocks and an acknowledged command history](docs/figures/live-operations.png)](https://github.com/angelporlan/apogee-vv/releases/download/v1.0.0/apogee-vv-demo.mp4)

> **Simulation only.** All telemetry and hardware identities are synthetic. The only command target is the bundled simulator. Keep the station on a trusted local machine. This software has no physical control interface or safety certification.

## Try it in 60 seconds

A local Docker Engine with Compose v2 is enough. The first build downloads the images, applies the migrations and generates both 150,000-row captures. Start the walkthrough once the services are healthy.

```sh
git clone https://github.com/angelporlan/apogee-vv.git
cd apogee-vv
docker compose up -d --build --wait
```

1. Open [Live Operations](http://127.0.0.1:8080/). Wait for green **WS** and **UDP** indicators. Select **500 Hz** and press **Run Nominal Demo (18s)**. Watch the valve states, ignition and cutoff.
2. Select **Review run** in the command audit. Inspect the five results and download the **Qualification Report**. The nominal run should show `PASS`.
3. Open [Hardware Assets](http://127.0.0.1:8080/uuts). Under **Reference captures**, load **5-min Run with Hidden 15 ms Overpressure Spike**. Select **Peak 68.4 bar** to switch from 1,200 buckets to the original 500 Hz samples.
4. Choose the nominal run under **Compare with Run**. Both traces align at ignition. Add an annotation and select **Copy Deep Link**. Reopen it in a fresh tab on the same station to restore the window, channels, comparison, alignment and selected note.

For a failed run, follow the [fault investigation](docs/DEMO.md) on a separate simulated unit. To pause the station and retain its archive, run `docker compose stop` while the bench is idle.

## What the pressure trace reveals

The [hidden-spike capture](https://github.com/angelporlan/apogee-vv/releases/download/v1.0.0/hidden-spike-500hz-150k.csv) peaks at **68.4 bar** at 142.350 s. Its 250 ms bucket averages **44.62 bar**, inside the 41–45 bar steady band. TimescaleDB returns the minimum, mean and maximum for each channel so the peak survives the overview.

![The 44.62 bar bucket mean hides a 68.4 bar maximum. The raw view resolves eight samples, 2 ms apart.](docs/figures/chamber-pressure.svg)

The [query planner](packages/telemetry-core/src/query.ts) switches to raw samples when the estimated point count is at most twice the requested bucket count. Zooming changes the display resolution. The V&V engine always evaluates the original samples.

**Why does the offline test pass?** Eight high samples at 2 ms spacing count as 16 ms of exposure under the sample-and-hold rule. `REQ-PROP-02` allows 50 ms in total. The [CSV report](https://github.com/angelporlan/apogee-vv/releases/download/v1.0.0/apogee-vv-hidden-spike.pdf) retains the excursion. Live protection has a separate trigger. The third consecutive frame above 62 bar while armed or firing initiates `AUTO_ABORT`.

## Measured performance

[Recorded on 27 December 2026](benchmarks/v1.0.0/measurements.json) with [the benchmark runner](scripts/benchmark.ts) at [89a8c4e](https://github.com/angelporlan/apogee-vv/commit/89a8c4e6fe0f59493c21e99b9fa56e957602971a). The Docker stack ran on an Apple M4 with Node 22.23.2, PostgreSQL 16.16 and TimescaleDB 2.32.3. The release uses the same application code.

| Workload                                                     | Observed result                                          |
| ------------------------------------------------------------ | -------------------------------------------------------- |
| 500 Hz UDP · 15,000 frames · 180,000 readings                | 6000.57 readings/s over 29.997131 s · 0 lost · 0 corrupt |
| UDP send → WebSocket batch · p50 / p95 / p99                 | 25.287 ms / 47.918 ms / 50.447 ms                        |
| Live core · sampled peak RSS / used heap                     | 117.80 MiB / 34.91 MiB                                   |
| Chromium · console FPS during simulated ignition             | 60 / 60 / 60 / 60 / 60                                   |
| Multipart CSV · 150,000 rows                                 | 1705.225 ms · 87,965 rows/s                              |
| Import core · sampled peak RSS / used heap                   | 131.93 MiB / 42.08 MiB                                   |
| Two channels · 150,000 rows → 1,200 buckets · HTTP p50 / p95 | 20.708 ms / 22.666 ms                                    |
| Excursion at 142.350 s · max / mean                          | 68.4 / 44.62 bar · 8 raw samples                         |
| Third high UDP send → ABORTED / dispatch                     | 5.506 ms / 6.028 ms                                      |
| Same send → simulator ACK / database confirmation            | 11.242 ms / 9.262 ms                                     |

The UDP clock stops at the core's broadcast timestamp, before JSON serialization and browser delivery. The browser reports animation callbacks separately. The query distribution covers 30 complete HTTP responses after two warm-ups. The abort clock starts at the simulator's third high send. These observations characterize one workload on a general-purpose OS. They establish no worst-case timing guarantee.

Run `node scripts/verify-benchmark.mjs` to recompute the published timing results from the [15,000 timestamp pairs](benchmarks/v1.0.0/udp-trace.csv.gz) and measurement file. The [measurement procedure](benchmarks/README.md) describes the clocks, memory sampling and how to repeat the run against Docker.

## Architecture

```mermaid
flowchart TD
  UI["Mission Control<br/>React · uPlot · SVG"] <-->|"HTTP + WebSocket"| Core
  HIL["HIL simulator<br/>100 / 500 Hz"] <-->|"68 B UDP · HTTP control"| Core
  CSV["Recorded CSV"] -->|"Streaming upload"| Core
  Core["Telemetry Core · Fastify<br/>FSM · redlines"] -->|"Run closed"| VV["V&V engine<br/>Frozen YAML · SHA-256"]
  Core <-->|"Batch writes and queries"| DB[("PostgreSQL 16<br/>TimescaleDB")]
  VV <-->|"Evidence and verdict"| DB
  VV --> PDF["Qualification PDF<br/>Command audit"]
  classDef service fill:#10273a,stroke:#38bdf8,color:#f0f9ff
  classDef evidence fill:#20203b,stroke:#a78bfa,color:#f5f3ff
  class Core,HIL,UI service
  class DB,VV,PDF,CSV evidence
```

- **Live acquisition.** The [simulator](packages/hil-simulator/src/plant.ts) models a LOX/RP-1 stand with nitrogen pressurization. It has no database connection. The [core](packages/telemetry-core/src/operations.ts) owns the state machine, interlocks, single-use ignition grants and append-only command audit. It evaluates redlines before SQL or display batching.
- **Offline ingestion.** The [CSV pipeline](packages/telemetry-core/src/import.ts) validates each row and streams it into PostgreSQL with `COPY`. An invalid field identifies its line and column and rolls back the transaction. An explicit ignition offset takes priority over automatic detection.
- **Display.** One WebSocket carries 50 ms telemetry batches and immediate critical events. A [3,000-frame circular buffer](packages/mission-control/src/telemetry/LiveRingBufferStore.ts) holds timestamps and twelve channels in fixed `Float64Array` storage. One animation loop feeds all four uPlot canvases directly. The window spans 30 s at 100 Hz or 6 s at 500 Hz. React receives instrument snapshots at up to 10 Hz.
- **Post-mortem.** The [replay scrubber](packages/mission-control/src/analysis/Replay.tsx) reads recorded frames and digital states. A note remains anchored to the source sample when the time axis moves to T-0. The comparison trace uses its own ignition epoch.

[System boundaries and state diagram](docs/ARCHITECTURE.md) · [REST and WebSocket API](docs/API.md) · [Engineering decisions](docs/DECISIONS.md)

## Binary telemetry

Each UDP datagram contains one 68-byte, big-endian frame. A single live run owns the link. The [codec](packages/protocol/src/index.ts) and [wire definitions](packages/protocol/src/model.ts) are shared by the simulator and receiver.

| Bytes | Field                | Encoding                                                                          |
| ----- | -------------------- | --------------------------------------------------------------------------------- |
| 0–1   | Sync word            | `uint16` · `0xA55A`                                                               |
| 2     | Version              | `uint8` · `0x01`                                                                  |
| 3     | FSM state            | `uint8` · IDLE through ABORTED                                                    |
| 4–7   | Sequence number      | `uint32` · starts at zero                                                         |
| 8–15  | Elapsed microseconds | `uint64` · decimal string on WebSocket                                            |
| 16–63 | Analog channels      | 12 × IEEE 754 `float32`                                                           |
| 64–65 | Actuator mask        | `uint16` · bits 0–4 encode main LOX, main fuel, pressurization, purge and igniter |
| 66–67 | CRC-16/CCITT-FALSE   | Bytes 0–65 · polynomial `0x1021` · initial value `0xFFFF`                         |

The [codec tests](packages/protocol/test/codec.test.ts) check an independent binary fixture and flip each of its 544 bits individually. The receiver tracks missing and corrupt packets separately.

## Requirements traceability

At acquisition, the core binds the test run to the Unit Under Test (UUT), as-built revision, bench, firmware and SHA-256 of the [YAML specification](specs/hotfire-nominal-v1.yaml). The [evaluator](packages/vv-engine/src/evaluate.ts) reads committed frames in time order. Re-evaluation uses the original YAML bytes.

| Requirement    | Acceptance criterion in the synthetic model                                                                | Severity |
| -------------- | ---------------------------------------------------------------------------------------------------------- | -------- |
| `REQ-PROP-01`  | Reach 40 bar within 800 ms of ignition                                                                     | Critical |
| `REQ-PROP-02`  | Accumulate at most 50 ms outside 41–45 bar from T+1.5 s to the earlier of T+7.5 s and 500 ms before cutoff | Critical |
| `REQ-THERM-01` | Keep nozzle temperature at or below 1,050 °C throughout the run                                            | Critical |
| `REQ-DYN-01`   | Limit pressure rise to 140 bar/s during the first second                                                   | Warning  |
| `REQ-COMMS-01` | Keep missing plus corrupt packets at or below 0.5% of valid frames                                         | Warning  |

A critical failure produces `FAIL` and quarantines the unit. Warning-only failures produce `PASS_WITH_WARNINGS`. A later pass preserves any existing quarantine. The database commits each report and unit decision together. The PDF preserves the disposition at issue time and includes the command journal available at download.

## Verify the workspace

Use Node.js 22.23.2, pnpm 11.22.0 and Poppler's `pdftotext`. Start the Compose stack above for integration and browser tests.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm exec biome format .
pnpm test:integration
pnpm exec playwright install --only-shell chromium
pnpm test:browser
```

Integration tests create isolated schemas. Browser tests operate the running simulator and retain synthetic `QA-` units in its archive. Use an idle test station. The benchmark likewise creates separate `BENCH-` units.

[Verification ledger](PLAN.md) · [Acceptance matrix](docs/specs/platform/expectations.md) · [CI workflow](.github/workflows/ci.yml) · [Changelog](CHANGELOG.md)
