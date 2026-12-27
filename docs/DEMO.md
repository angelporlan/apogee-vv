# A fault investigation in 90 seconds

[Watch the recording · 90 s MP4](https://github.com/angelporlan/apogee-vv/releases/download/v1.0.0/apogee-vv-demo.mp4) · [Read the two-page report](https://github.com/angelporlan/apogee-vv/releases/download/v1.0.0/apogee-vv-abort.pdf) · [Inspect the recorded JSON](examples/recorded-run.json)

**Why did the simulated run stop, and why did the unit fail qualification?** The command audit and the qualification report answer different questions. A pressure spike caused the automatic abort. Earlier in the run, a simulated LOX leak had already driven chamber pressure below the steady band.

## Follow the recording

The MP4 contains six chapters with on-screen English captions. The station ran in Docker with synthetic data. The cursor and captions guide the viewer through the production console. The PDF shown is the file downloaded from that run.

| Time  | What to inspect                                                                                                                                           |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 00:00 | The nominal 500 Hz run exercises the interlocks and ignition sequence. The first unit earns a `PASS`.                                                     |
| 00:23 | A separate unit starts a manual run. The operator confirms ignition, injects a LOX leak and later injects a chamber spike. The core records `AUTO_ABORT`. |
| 00:42 | The qualification report shows one critical failure. Selecting `REQ-PROP-02` opens the first excursion at raw resolution.                                 |
| 00:50 | The comparison aligns both runs to ignition. The operator anchors an anomaly on the pressure trace and copies the link.                                   |
| 01:04 | The 4× replay follows stored actuator states. The PDF shows the measured duration, allowed duration, specification digest and audit.                      |
| 01:20 | The unit history shows `QUARANTINED`. A later nominal run cannot clear the hold.                                                                          |

## Check the evidence without starting the stack

The [recorded extract](examples/recorded-run.json) contains both run identities, the full report, all eleven command outcomes, one annotation and three short windows of raw frames. Channel 0 is chamber pressure and channel 3 is LOX tank pressure. The frame timestamps are decimal microseconds from each run's own start.

| Observation              | Fault run · SIM-ENGINE-006 | Reference · TEPREL-C-SN004 |
| ------------------------ | -------------------------: | -------------------------: |
| Ignition offset          |                   5,807 ms |                   6,583 ms |
| Source time at T+2.689 s |                   8,496 ms |                   9,272 ms |
| Sequence number          |                      4,248 |                      4,636 |
| Chamber pressure         |              40.992424 bar |              42.975426 bar |
| LOX tank pressure        |              51.770477 bar |              53.989140 bar |

**First excursion.** Frame 4,247 was still inside the band at 41.002846 bar. Frame 4,248 is the first low observation. The annotation is stored at 8,496 ms, which is 5,807 + 2,689 ms. Pressure stayed outside the band through the end of the evaluation window at T+5.765 s. That accounts for **3,076 ms** against a **50 ms** allowance.

**Abort.** Later, sequences 6,032 through 6,034 measured 67.86786, 67.982124 and 68.07954 bar. The `AUTO_ABORT` entry identifies 6,034 as its trigger. The core had already made its decision when the simulator reported state 7 on frame 6,036. Actuator telemetry and command acknowledgements have distinct timestamps.

To inspect the decision with Node.js from the repository root, run

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const data = JSON.parse(readFileSync('docs/examples/recorded-run.json', 'utf8'))
const { run, report, annotations, commands, frames } = data
const band = report.results.find(r => r.id === 'REQ-PROP-02')
const first = run.t0_offset_ms + band.first_violation_t_ms
assert.equal(first, annotations[0].t_start_ms)
assert.equal(first * 1000, Number(frames.first_excursion[2].timestamp_us))
const event = commands.find(c => c.command_type === 'AUTO_ABORT')
const i = frames.auto_abort.findIndex(f => f.seq_num === event.payload.trigger_seq)
assert(i >= 3 && frames.auto_abort[i - 3].channels[0] <= 62)
assert(frames.auto_abort.slice(i - 2, i + 1).every(f => f.channels[0] > 62))
console.log(band.id, band.status, band.measured_value, band.unit, event.payload.reason)
JS
```

The [benchmark](../benchmarks/README.md) used a separate run. Its latency starts at the simulator's UDP send. The command payload's `dispatch_ms` in this recording starts at the core's receipt of the trigger.

## Repeat the investigation

1. [Start the stack](../README.md#try-it-in-60-seconds) and complete the nominal demo. Keep that run as the comparison baseline.
2. In **Hardware Assets (UUT)**, register a separate synthetic engine with a unique serial. This exercise will quarantine it.
3. In **Live Operations**, select the new unit and 500 Hz. Choose **Start Manual Run**, then **PRESSURIZE**. Once all tank checks pass, choose **ARM**, **Arm Ignition Token** and **CONFIRM IGNITION** within the ten-second grant.
4. During simulated ignition, choose **LOX Leak**. Watch chamber pressure fall below 41 bar. Allow at least a second of low pressure before selecting **Chamber Spike → Auto-Abort**. The qualification window ends 500 ms before the observed cutoff.
5. After cooldown, choose **Review run**. Inspect the abort reason and select `REQ-PROP-02`. Compare with the nominal run, add an `ANOMALY` on chamber pressure and select **Copy Deep Link**.
6. Reopen the link against the same archive. Check the selected note, the two overlaid traces and the T-0 alignment. Download the report and inspect the UUT history.

Run identifiers, timestamps and sampled pressures vary on each execution. The URL references records on the local station. It contains view settings and identifiers only. Share the PDF or the recorded extract with reviewers who lack access to that archive.
