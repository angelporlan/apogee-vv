# Operator API

The direct service listens at `http://127.0.0.1:4000`. Use the same routes through the UI origin. JSON is the default content type. The command routes are intended for the bundled simulator on a trusted local station. Operator names are recorded labels. No authentication or equipment adapter is provided.

## Acquisition and command sequence

| Method and route               | Contract                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/health`              | Station, interlocks, active run, signal age flag, integrity counters and process memory                                                                                        |
| `GET /api/specs`               | Specification IDs and digests                                                                                                                                                  |
| `POST /api/runs/start-live`    | Reserve a unit and start guarded PRE_CHECK. Accepts name, uut_id, bench_id, firmware_version, spec_id, sample_rate_hz (100 or 500) and operator_id. Returns id and command_id. |
| `POST /api/runs/demo-nominal`  | Same input and gates, then run the scheduled sequence. An empty JSON object selects the default simulated engine.                                                              |
| `POST /api/commands/arm-token` | Submit operator_id and run_id while ARMED. The returned token expires after 10 s.                                                                                              |
| `POST /api/commands`           | Submit command, operator_id and run_id. Send token with IGNITE only. An illegal transition or interlock returns 409.                                                           |
| `POST /api/faults/inject`      | Submit operator_id, run_id and fault. Allowed faults are LOX_LEAK, CHAMBER_SPIKE, UDP_DROP_15 and LOSS_OF_SIGNAL.                                                              |
| `POST /api/faults/clear`       | Clear the active simulated faults.                                                                                                                                             |
| `GET /api/runs/:id/commands`   | Chronological outcomes, reasons, operators and acknowledgement latencies                                                                                                       |

For manual operation start a live run. Issue **PRESSURIZE** when the link is clean and the nozzle is cold. Wait for 1.5 s of verified tank pressure before **ARM**. Request a grant, then send **IGNITE** with the same operator and run. Use **CUTOFF** for MECO. After cooldown send **SAFE** and **RESET**. **ABORT** interrupts any active phase. The system initiates purge and cooldown. Never depend on this software for real equipment protection.

An `FSM_CHANGE` event reports the simulated state immediately. At ignition the core still has to persist T-0. Clients issuing dependent commands should wait for the successful command response or the matching `IGNITE` entry with `ack_status=ACKED` in the run's command journal. A fault injection attempted during that write returns HTTP 409 with `COMMAND_IN_PROGRESS` and leaves the simulator unchanged. **ABORT** remains available during the write.

## Recorded data

`POST /api/runs/import-csv` accepts a single multipart file and the fields `name`, `uut_id`, `bench_id`, `firmware_version`, `spec_id`, and optional `t0_offset_ms`. Send metadata first for direct COPY. Quoted CSV fields, CRLF and a UTF-8 BOM are accepted. Use finite decimals, increasing integer milliseconds, unsigned 16-bit masks and state codes 0–7. A failed parse returns HTTP 400 with a one-based line and column. The transaction rolls back.

```csv
t_ms,p_chamber,thrust,p_inj,p_lox,p_fuel,p_n2,t_nozzle,t_chamber,t_lox,vib_z,v_bus,i_act,valve_bitmask,fsm_state
```

`POST /api/runs/import-sample/nominal-150k` and `POST /api/runs/import-sample/anomaly-spike-150k` accept JSON metadata. Both use the same importer as uploads.

## Analysis and hardware

| Method and route                                                                   | Contract                                                                                                            |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GET /api/uuts` · `GET /api/uuts/:id`                                              | Exposure and run counts. Detail includes ordered run history.                                                       |
| `POST /api/uuts`                                                                   | Supply serial_number, part_type, revision and optional metadata. Serial numbers are unique.                         |
| `PUT /api/uuts/:id` · `DELETE /api/uuts/:id`                                       | Replace or remove an unused registration. Run history locks the as-built identity.                                  |
| `GET /api/runs` · `GET /api/runs/:id`                                              | Newest first. Optional uut_id filter on the collection.                                                             |
| `GET /api/runs/:id/telemetry`                                                      | Supply fromMs, toMs, comma-separated channels, buckets (1–5000) and align (start or t0). Coordinates are inclusive. |
| `GET /api/runs/:id/frames`                                                         | Retrieve raw digital and analog samples by start-relative fromMs and toMs, maximum span 10 s.                       |
| `GET /api/runs/:id/annotations` · `POST /api/runs/:id/annotations`                 | Anchor author_name, category, optional channel, t_start_ms, optional t_end_ms and body.                             |
| `PUT /api/runs/:id/annotations/:annId` · `DELETE /api/runs/:id/annotations/:annId` | Replace or remove a note only under its owning run.                                                                 |

## WebSocket

Connect to `/ws` for JSON events. Expect an initial STATUS and a TELEMETRY batch every 50 ms, including zero-frame batches during signal loss. Samples preserve the full integer microsecond timestamp as a decimal string. FSM_CHANGE, AUTO_ABORT, ABORT, ALERT, COMMAND_AUDIT and RUN_FINISHED bypass coalescing. Send the string PING for a PONG response. A slow consumer is disconnected after its queued data exceeds 1 MiB. On reconnect, reload the current station and command history.

The `run_id` identifies the source of each non-empty batch. A null value denotes idle telemetry. A pending idle batch is discarded when a run takes ownership. Rebuild sample ordering with `seq_num` and `timestamp_us`. The batch field `emitted_us` uses the core's monotonic clock and has no calendar epoch. Treat an empty batch as a station update.

For a pressure redline, the `AUTO_ABORT` command payload records `trigger_seq`, `trigger_received_us`, `state_us`, `dispatched_us`, `sim_ack_us` and `db_confirmed_us`. The latter two appear when their operations succeed. The broadcast precedes those completions. Fetch the command journal for the final outcome. The payload's `dispatch_ms` starts at core receipt. The [benchmark](../benchmarks/README.md) additionally measures transit from the simulator send call.

## Verification and validation

- `GET /api/runs/:id/vv-report` returns the frozen YAML, digest, measured values, violation windows, verdict and disposition at issue time. It awaits an in-flight evaluation.
- `POST /api/runs/:id/vv-evaluate` replays committed raw evidence against the archived specification. Concurrent requests share a job. Identical results retain the report ID and issue time.
- `GET /api/runs/:id/vv-report.pdf` renders the qualification report and all command attempts as a PDF attachment.
- `VV_COMPLETED` is published after the report and unit decision commit. A failed evaluation retains the original recording for explicit retry. Restart recovery finds completed runs without reports.

Rule timestamps use milliseconds relative to T-0 when present, otherwise the recording origin. A null measurement means that the available evidence cannot establish compliance. The steady-state result measures cumulative time outside the band. Its windows include tolerated excursions. The communication ratio is a fraction in JSON and is displayed as a percentage in the PDF.
