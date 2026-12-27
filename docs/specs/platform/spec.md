# Ground segment behavioral specification

**Status** · Implemented and verified for v1.0.0. See the [acceptance matrix](expectations.md) and [verification ledger](../../../PLAN.md).

An operator needs to rehearse a static-fire sequence and a test engineer needs to review recorded evidence for an identifiable unit. Both workflows must produce the same traceable qualification record. All data and command targets are simulated. The platform is a single-station tool for a trusted local user.

| ID      | Contract                                                                                                                                                                                                                                  |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REQ-001 | The codec MUST round-trip the fixed 68-byte big-endian frame, including the uint64 clock, twelve float32 channels and a uint16 mask. Reject malformed length, magic, version or CCITT-FALSE checksum.                                     |
| REQ-002 | The database MUST preserve UUT identity, run metadata, samples, annotations, audit and one report per run across restarts.                                                                                                                |
| REQ-003 | The fixture generator MUST reproduce two 300 s, 500 Hz CSVs differing only by eight chamber-pressure samples starting at 142350 ms.                                                                                                       |
| REQ-004 | An isolated simulator MUST produce nominal dynamics at 100 or 500 Hz and support LOX leakage, pressure spike, 15% packet drop with bit corruption, and three-second signal loss.                                                          |
| REQ-005 | Live ingestion MUST detect losses and corruption, persist ordered batches, coalesce browser telemetry and send critical events immediately.                                                                                               |
| REQ-006 | Streaming import MUST reject non-finite, malformed and misordered records atomically. Use explicit ignition offset or the first chamber pressure above 10 bar.                                                                            |
| REQ-007 | The core MUST own the gated state sequence in the architecture and issue single-use, operator-bound, 10 s ignition tokens. All attempts MUST have an audit outcome.                                                                       |
| REQ-008 | Manual abort MUST bypass interlocks. Three consecutive pressure samples above 62 bar or one nozzle temperature above 1150 °C while armed or firing MUST trigger abort. Enforce a 500 ms fresh-link limit from pre-check through ignition. |
| REQ-009 | Queries MUST use whitelisted channels, bounded windows, start or ignition alignment and preserve extrema above twice the selected bucket count.                                                                                           |
| REQ-010 | A UUT MUST expose its ordered history, ignition exposure and verdicts. An annotation MUST belong to exactly one run, author and source time.                                                                                              |
| REQ-011 | Evaluate rise, steady band, thermal maximum, pressure gradient and link loss using versioned YAML. A critical failure MUST quarantine the asset. A warning alone MUST preserve eligibility for qualification.                             |
| REQ-012 | JSON and PDF MUST agree on the as-built identity, run, UTC provenance, requirements, measurements, verdict, integrity and audit.                                                                                                          |
| REQ-013 | Live Operations MUST show four charts, bench schematic, interlocks, fault injection, demo, two-step ignition, Escape abort, audit and measured link and render statistics.                                                                |
| REQ-014 | Post-Mortem MUST restore zoom, channels, comparison, alignment and active annotation from the URL. Replay MUST synchronize historical bench state and commands.                                                                           |
| REQ-015 | Hardware Assets MUST support registration, history, file upload with progress, and one-click import of either sample.                                                                                                                     |
| NFR-001 | Target a 60 Hz render loop independent of packet rate. Measure 500 Hz for 30 s, latency distribution, memory, full import time, envelope response and abort dispatch under Docker. Target dispatch below 20 ms from the third high frame. |
| NFR-002 | Publish verified builds and annotated milestones. Require strict TypeScript, unit and integration coverage, production image builds and CI before release.                                                                                |

## Assumptions and risk

- **ASSUMP-001** · Operator names provide attribution only. The application is intentionally local. Do not expose it on an untrusted network.
- **ASSUMP-002** · The default nominal sequence uses 2 s pre-check, 3 s pressurization, 1.5 s armed dwell, 8 s ignition and 3.5 s cooldown. Scheduler jitter may extend a phase. A failed interlock cannot be bypassed by the demo.
- **ASSUMP-003** · A display window aligned to ignition uses signed offsets. If ignition is absent, use run start and report the missing reference.
- **RISK-001** · A stale control response cannot supersede an abort. Refuse concurrent starts. Surface a control timeout and preserve audit evidence.
- **RISK-002** · Reject unknown identifiers, out-of-range windows and oversized uploads. A disconnected browser can reconnect to the current state. Clear stale data on run changes.
- **RISK-003** · Do not evaluate partially committed evidence. Report evaluation failure separately from acquisition, retain the committed run and allow explicit retry.
