# Engineering decisions

## DEC-001 · A single simulated bench per core

The fixed packet has no run identifier. Admit a single live run, reset sequence tracking at handover and ignore stale traffic. The simulator shares only the bench network with the core. Physical equipment and public control endpoints are outside scope.

## DEC-002 · Two clocks and one evidence timeline

Elapsed sample time preserves source ordering. Wall clock UTC labels reports and operator actions. A monotonic clock drives link timeouts and local latency. Clock differences across processes must be disclosed when measuring transport latency.

## DEC-003 · Preserve tolerated excursions

A 500 Hz sample interval is 2 ms. The nominal 15 ms spike at 142.350 s occupies eight sample instants from 142.350 s to 142.364 s. Under a zero-order hold it contributes 16 ms. It must remain visible even when the 50 ms cumulative allowance yields a passing band check. A sustained leak is the critical failure example.

## DEC-004 · Recoverable local deployment

Keep the original private Git remote and history separate. Publish only the new engineering history and synthetic data generation logic. Generate large, deterministic CSVs locally and in Docker to avoid storing identical datasets in Git. Attach the generated captures to the release for direct use.

## DEC-005 · Qualification is evidence-based

A missing ignition or absent required observation window cannot prove a pass. Existing quarantine survives subsequent nominal runs until independent review. Store the exact specification bytes with the report. Re-evaluation must use that snapshot.

## DEC-006 · Integrity accounting

Sequence gaps include missing and corrupt frames. Charge CRC or framing failures to corruption immediately, then subtract already counted failures from the next forward gap. Ignore duplicates and regressions. Use the full gap when breaking a consecutive-frame redline streak. A trailing lost datagram with no later sequence evidence is unobservable to this receiver.

## DEC-007 · Streaming import and time bounds

Direct COPY is the default when metadata arrives first. Stage file-first multipart data in a transaction-local table until the identity is available. Reject non-finite floats, invalid state and mask codes, and non-increasing integer offsets. Bound the workstation service to 256 MiB per CSV and a seven-day axis. A signed PostgreSQL SMALLINT carries all 16 bits of the unsigned mask via two's complement.

## DEC-008 · Specification identity at acquisition

The default YAML is versioned alongside ingestion so the run has a real SHA-256 digest from its first write. The evaluator owns semantic validation and report generation. A different digest must never silently replace the acquisition reference.
