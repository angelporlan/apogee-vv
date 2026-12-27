# Benchmark evidence · v1.0.0

The recording began at **2026-12-27 13:10:55 UTC** on [89a8c4e](https://github.com/angelporlan/apogee-vv/commit/89a8c4e6fe0f59493c21e99b9fa56e957602971a), with a clean working tree. The release adds observations, tests and documentation. The application code is identical to the measured revision.

[Measurements and trial durations](v1.0.0/measurements.json) · [15,000 timestamp pairs](v1.0.0/udp-trace.csv.gz) · [Runner](../scripts/benchmark.ts) · [Analysis](../scripts/measurements.ts)

| Workload | Observed result |
| --- | --- |
| 500 Hz UDP · 15,000 frames · 180,000 readings | 6000.57 readings/s over 29.997131 s · 0 lost · 0 corrupt |
| UDP send → WebSocket batch · p50 / p95 / p99 | 25.287 ms / 47.918 ms / 50.447 ms |
| Live core · sampled peak RSS / used heap | 117.80 MiB / 34.91 MiB |
| Chromium · console FPS during simulated ignition | 60 / 60 / 60 / 60 / 60 |
| Multipart CSV · 150,000 rows | 1705.225 ms · 87,965 rows/s |
| Import core · sampled peak RSS / used heap | 131.93 MiB / 42.08 MiB |
| Two channels · 150,000 rows → 1,200 buckets · HTTP p50 / p95 | 20.708 ms / 22.666 ms |
| Excursion at 142.350 s · max / mean | 68.4 / 44.62 bar · 8 raw samples |
| Third high UDP send → ABORTED / dispatch | 5.506 ms / 6.028 ms |
| Same send → simulator ACK / database confirmation | 11.242 ms / 9.262 ms |

## Check the archived run without Docker

From the repository root, use Node 22.23.2 or a compatible later runtime.

```sh
node scripts/verify-benchmark.mjs
```

The [independent verifier](../scripts/verify-benchmark.mjs) needs only Node's standard library. It checks the SHA-256 of the compressed trace, the sequence and time ordering, throughput, all published latency ranks, import rate, query ranks, spike positions and abort timing arithmetic. These checks cover consistency of the saved observations. A fresh acquisition exercises the services themselves.

## Repeat the experiment

Start from an idle local simulator with Docker Compose, Node and pnpm installed. The browser option requires the Playwright Chromium headless shell. During a run keep the machine awake and leave control of the bench to the runner.

```sh
docker compose up -d --build --wait
pnpm install --frozen-lockfile
pnpm --filter @apogee/protocol build
pnpm exec playwright install --only-shell chromium
pnpm benchmark --browser
node scripts/verify-benchmark.mjs output/benchmarks
```

Use `pnpm benchmark` to omit the browser observer. Both modes save `measurements.json`, `results.md` and `udp-trace.csv.gz` under `output/benchmarks/`. Set `BENCHMARK_OUTPUT` to retain multiple runs. Set `API_PORT` or `UI_PORT` in the shell if overriding the Compose defaults. The process creates three dedicated synthetic `BENCH-` assets and three retained recordings, including an intentional quarantine. It never uses the operator's selected UUT.

## Measurement boundaries

| Component | Method |
| --- | --- |
| Host | Apple M4, macOS arm64, Node 26.3.0 test client. Docker Engine 29.4.3 reported 10 CPUs and 8,321,712,128 bytes of VM memory. |
| Services | Linux arm64, Node 22.23.2, PostgreSQL 16.16, TimescaleDB 2.32.3. The benchmark used the production images with an isolated test schema in the same database. |
| Source clocks | The simulator and core use `process.hrtime.bigint()` in the same Linux VM, truncated to integer microseconds. The private timing buffer retains the first 20,000 sends of a run. Comparison requires a common monotonic clock. |
| Sample rate | Record sequences 0–14,999 and use send 15,000 as the exclusive boundary. Compute `180000 × 10⁶ / (send[15000] − send[0])`. Read back the three 10-second intervals and check every stored sequence and elapsed timestamp. |
| UDP → WebSocket | Pair the instant just before the UDP send call with the core's broadcast timestamp for the same run and sequence. The 50 ms batching interval is included. JSON serialization, browser delivery and painting are outside this interval. |
| Display | A second client opens the production UI in headless Chromium 156.0.8078.4 at 1440 × 940. The observer reads the console's rounded animation callback rate, ingestion rate and PING/PONG round trip five times, 1.1 s apart during ignition. |
| Memory | Query the core process via `/api/health` with a 50 ms delay between responses. Record baseline and largest sampled RSS and used JS heap. Live and import had 558 and 23 observations respectively. Shorter peaks may be missed. Other processes and container memory are excluded. |
| Streaming import | Send the 15,507,065-byte hidden-spike capture as a multipart upload with metadata first. Measure request through parsed HTTP 201 after COPY and commit. Await the asynchronous V&V report separately before querying. |
| Envelope | Request chamber pressure and nozzle temperature over 0–300,000 ms on the direct API. Use two warm-ups followed by 30 sequential HTTP GETs, including JSON parsing. No response cache or forced cold-cache reset. Verify the count, peak and bucket on every response. |
| Abort | In a separate 500 Hz run, check the last normal sample and three consecutive samples above 62 bar. Start at the simulator send of the third high sample. Read the core state change, request dispatch, simulator acknowledgement and confirmed SQL update from the single acknowledged AUTO_ABORT entry. |

Nearest-rank percentiles use the one-based sorted index `ceil(p × n / 100)`. The measured 30-second source window spans 29.997131 s of wall-independent monotonic time. The scheduler can produce small deviations from the target cadence.

## How to interpret the evidence

At t = 142.350 s, the 15 ms synthetic excursion hits eight sample instants. The 250 ms bucket beginning at 142.250 s averages 44.62385 bar and reaches 68.4 bar. Raw retrieval confirms timestamps 142350 through 142364 ms in 2 ms increments. V&V counts 16 ms under a sample-and-hold model. The offline requirement permits 50 ms of cumulative deviation.

![A single high maximum in a 250 ms bucket resolves to eight high samples spaced 2 ms apart](../docs/figures/chamber-pressure.svg)

The left plot shows 11 of the 1,200 buckets, with means at bucket centers and a vertical range at the excursion. The right plot holds each observation until the following sample. Both axes use time from run start. The [archive integration test](../packages/telemetry-core/integration/archive.test.ts) streams the original CSV independently, rounds each observation to the storage precision and checks every pressure minimum, mean and maximum against the API.

The live protection test is independent. The third high sequence was 3531. Receipt took 4.950 ms from send. The state transitioned at 5.506 ms and dispatch began by 6.028 ms. The SQL update to `ABORTED` completed at 9.262 ms and the simulator acknowledged at 11.242 ms. The command journal is persisted after those outcomes. The runner reports a missed target if dispatch or the SQL update reaches 20 ms.

One run on a general-purpose OS describes this workload. It cannot establish worst-case latency, a sustained display guarantee, equipment suitability or safety certification.
