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

## DEC-009 · Command ownership and recovery

Hold an advisory lock per database and schema for one core lifetime. Reserve the bench before the first asynchronous start operation. The simulator accepts increasing state revisions for the active run. An abort increments the revision, clears pending timers and invalidates the grant before waiting for a response. On startup, reconcile any unfinished live run as aborted. Never resume its script.

Each command produces a final append-only audit row. The database refuses UPDATE, DELETE and TRUNCATE on the audit table. Tokens exist only in process memory. A power failure before acknowledgement can still interrupt an uncommitted attempt. A database administrator can change triggers. This local demonstrator does not provide tamper-proof storage.

## DEC-010 · Query and replay coordinates

Start-relative milliseconds are the durable annotation coordinates. Both request bounds and returned samples use the selected display reference. Anchor SQL buckets to the requested lower limit. Preserve the number of source frames in sampleCount and expose bucket count through timestampsMs.length. Fetch digital replay evidence in windows of up to 10 seconds on a separate route. UUT exposure integrates elapsed time from ignition to first observed cooldown, safe or abort frame and falls back to run end when no cutoff was recorded.

## DEC-011 · Sequence policy

Starting a live capture performs the guarded IDLE to PRE_CHECK transition. The simulator supplies the demo schedule. The core verifies it, evaluates each transition, and obtains a normal single-use grant for scripted ignition. The operator can preempt progression. Abort requests carry no blocking interlocks. A nominal demo or aborted run returns automatically to IDLE after SAFE. Manual completion waits for RESET.

## DEC-012 · Freeze the source before qualification

Store YAML by its byte-level SHA-256 digest at startup. PostgreSQL verifies the digest when accepting a snapshot. Re-evaluation reads the original report or acquisition snapshot, so a changed file with the same name cannot change the run. A second evaluation with unchanged evidence preserves the original issue time and disposition.

The qualification worker serializes jobs, reads ordered evidence through a PostgreSQL cursor in batches of 2,048 and writes the report and unit decision in one transaction. Committed runs lacking a report form the restart queue. A failed evaluation remains retryable. The API acknowledges a CSV commit independently of qualification latency.

## DEC-013 · Evidence semantics

- Use signed milliseconds relative to ignition. Evaluate all-run thermal evidence even before T-0. The rise requirement records the earliest observed crossing. No interpolation is assumed.
- Integrate each out-of-band sample up to the next observation or one sample period, whichever comes first. Clip to the steady window and the observed cutoff less the specified reserve. Do not extrapolate across signal losses. A missing required window fails with a null measurement.
- Compute positive pressure rise gradients from adjacent observed samples inside the configured window. Round derivative arithmetic to nine decimal places before the limit comparison. Communication integrity uses the exact combined count divided by valid frames.
- Preserve disjoint excursion windows even if cumulative exposure remains within tolerance. The peak is the observation farthest outside the band. Margin is the remaining allowance divided by the configured limit, expressed as a percentage. A zero denominator has no defined margin.
- The five rules determine the test verdict. The unit disposition is a separate, sticky decision. A passing run can therefore coexist with a quarantined unit. No operator control is provided to clear quarantine.

## DEC-014 · Reading the qualification record

Generate A4 evidence on demand with PDFKit. Keep the disposition at issue time on the report. Append the current chronological command journal, including later RESET attempts. The command log uses original UTC issue times. Poppler verifies extracted IDs, accents and pagination across long histories.

## DEC-015 · One display clock, two update rates

The browser owns a single WebSocket. A fixed circular buffer stores microsecond timestamps converted to seconds and all twelve channels as Float64 arrays. Each new batch invalidates one shared chronological view. On wrap, reusable scratch arrays allow all four plots to read contiguous views. The animation loop moves the axis between batches without interpolating samples. Capacity is 30 s at 100 Hz and 6 s at 500 Hz. The time span grows as evidence arrives.

React subscribes to a 10 Hz snapshot for instruments and a separate event stream for decisions. The display reports animation callbacks, accepted samples and a PING/PONG round trip independently. Background tabs can throttle animation callbacks. The transport benchmark measures simulator send to core broadcast separately.

## DEC-016 · Share the measured interval

Use the router's history replacement for view changes. Each coordinate is expressed in the selected axis, with signed milliseconds for ignition alignment. A change of reference preserves the same primary samples. The second run uses its own ignition epoch. If an epoch is absent the comparison selector defaults to run start. Only channels in the protocol are selectable.

At overview scale the legend reads the containing bucket. A pressure peak marker comes from the bucket maximum. Selecting it queries a narrower window and seeks the measured maximum. A red stripe denotes an excursion, even if the total duration passes the requirement. Raw samples and notes remain independent of plot decimation. Digital replay uses the most recent preceding frame and leaves a gap when evidence expires. Only the end of replay includes later reset acknowledgements.

## DEC-017 · Same-origin deployment

A non-root Nginx process serves the Vite build, resolves the core through Docker DNS, forwards WebSocket upgrades and streams requests without staging entire uploads on disk. Browser history routes fall back to the application entry point. The UI can reach only the API network. PostgreSQL and the simulated plant never share a network. Bind published ports to loopback.

## DEC-018 · Acquisition identity at broadcast time

A run may start between two 50 ms WebSocket ticks. During finalization the simulator can also resume idle beacons before SQL has drained. Recheck the source of a buffered batch against the current run ID at emission. Publish an empty heartbeat on mismatch. The last active batch is explicitly flushed before releasing the input. A socket regression test covers both boundaries.

## DEC-019 · Aggregate in the native time domain

Group and order on the bucket's native timestamp. Convert only the output timestamps to relative milliseconds. Moving the conversion outside the grouping key removes repeated numeric conversions from the input scan. Compare the entire min, mean and max arrays for the same recording under two display origins, including an ignition epoch offset by 140,114 ms.

## DEC-020 · Separate the clocks and publish the observations

Use the shared Docker VM's monotonic clock for simulator send, core receipt, broadcast and protection outcomes. Keep the timing endpoint inside the simulator container network. Pair by run and sequence and reject incomplete or out-of-order evidence. A separate client times multipart import and complete JSON responses. Record animation callbacks in the production console with a second WebSocket client. Retain the timing pairs, trial durations, workload, host versions and source commit in [the benchmark archive](../benchmarks/README.md).

CI checks the published arithmetic on every revision. Run a fresh characterization on a known host for publication. The release values describe a single observed workload. Shared CI machines have independent scheduling and resource limits.

## DEC-021 · Verify state changes and acknowledgements separately

The simulator can enter IGNITION while the core is still writing T-0. Report the physical state immediately. Use the command response or the run's ACKED journal entry to sequence dependent requests. An early fault request must receive a visible rejection without changing the plant. A redline must still reach the simulator during a blocked database write.

The integration suite holds a PostgreSQL row lock on one simulated run to reproduce both cases. It checks the rejected request, releases the lock, waits for the ignition acknowledgement and verifies that the accepted fault produces both gaps and CRC failures. In a separate pressure test the simulated purge valve must open before the lock is released.
