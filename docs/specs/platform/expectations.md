# Acceptance and verification matrix

| ID     | Covers  | Observable acceptance                                                                                                          | Verifier                                  |
| ------ | ------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| AC-001 | REQ-001 | Match a known CRC vector and exact offsets. Reject every single-bit mutation and bad sizes.                                    | Codec unit tests                          |
| AC-002 | REQ-002 | Reapply SQL without duplicating assets. Confirm one hypertable and four baseline serials.                                      | PostgreSQL integration                    |
| AC-003 | REQ-003 | Verify headers, count, 2 ms spacing, location, amplitude and determinism of both captures.                                     | Generator checks                          |
| AC-004 | REQ-004 | Observe nominal ramps, valve masks and each of the four injected faults.                                                       | Simulator tests and live exercises        |
| AC-005 | REQ-005 | At 100 Hz expect no gaps on the isolated link. Corrupt datagrams and skipped sequence numbers have independent counters.       | UDP + SQL integration                     |
| AC-006 | REQ-006 | A 150,000-row import commits once. A bad column reports the exact line and rolls back all writes.                              | Multipart + COPY integration              |
| AC-007 | REQ-007 | Reject every illegal edge, token replay, expiry, wrong operator and unmet dwell. Preserve both accepted and rejected history.  | Matrix, time and audit tests              |
| AC-008 | REQ-008 | Abort on the third high frame, overtemperature or link silence. Reject stale acknowledgements. Manual abort remains available. | Unit clocks and HIL integration           |
| AC-009 | REQ-009 | A 1,200-bucket envelope retains 68.4 bar. A close zoom exposes eight samples. Reject invalid channels. Verify signed T-0.      | TimescaleDB queries                       |
| AC-010 | REQ-010 | UUT history and exposure match its runs. Cross-run annotation access cannot mutate another run.                                | API integration                           |
| AC-011 | REQ-011 | Test boundaries, missing evidence, windows, all verdicts, frozen YAML digest and quarantine persistence.                       | Rule and persistence tests                |
| AC-012 | REQ-012 | Read a generated PDF, verify identifier, requirements and audit content.                                                       | PDF signature, extraction and page review |
| AC-013 | REQ-013 | Ring wrap retains chronological order. Operate live demo, manual ignition and abort. Verify a populated schematic and charts.  | Store tests and browser exercise          |
| AC-014 | REQ-014 | Open a copied URL in a fresh context. Match window, comparison, selection and highlighted annotation. Scrub and inspect state. | URL tests and browser exercise            |
| AC-015 | REQ-015 | Register a unit, upload a capture, load samples, inspect history and retrieve a report.                                        | Browser exercise                          |
| AC-016 | NFR-001 | Record actual throughput, p50/p95/p99 latency, RSS, import, query and abort times. Fail on missing evidence or a lost spike.   | Docker benchmark                          |
| AC-017 | NFR-002 | Build and test the workspace, verify healthy services, CI conclusion, remote tags and published release.                       | Build, Compose and GitHub checks          |

## Invariants

- **INV-001** · Only a valid fresh frame advances link health. Browser or SQL backpressure cannot be a prerequisite for an abort decision.
- **INV-002** · A single live run owns the bench. Abort invalidates pending progression. An ignition token cannot authorize a different operator, run or second use.
- **INV-003** · Invalid input cannot create a partial imported run. Identifiers in dynamic SQL come from the protocol allowlist.
- **INV-004** · A report and the associated UUT decision share a commit. Qualification uses raw evidence. A display average never substitutes for the measured maximum.
- **INV-005** · Run-relative evidence remains anchored when the display origin changes. Replaying a run cannot command the simulator.

Timing checks characterize a particular host and workload. They cannot establish hard real-time guarantees or hardware safety.
