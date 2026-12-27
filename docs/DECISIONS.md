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
