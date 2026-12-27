import { expect, it } from 'vitest'
import type { Sample, TelemetryQuery, AuditEntry } from '@apogee/protocol/model'
import { frameAt, readingAt, highest, detailBounds, auditAt } from '../src/analysis/evidence'
it('preserves excursions and uses the containing interval when the cursor approaches the next bucket', () => {
  const data: TelemetryQuery = {
    mode: 'envelope',
    timestampsMs: [-250, 0, 500],
    bucketMs: 250,
    sampleCount: 375,
    t0OffsetMs: 1000,
    series: { p_chamber: { min: [1, 42, 42], avg: [1, 43.9, 43], max: [1, 68.4, 44] } },
  }
  expect(readingAt(data, 'p_chamber', -1, 500)?.value).toBe(1)
  expect(readingAt(data, 'p_chamber', 248, 500)).toEqual({ value: 43.9, min: 42, max: 68.4 })
  expect(readingAt(data, 'p_chamber', 250, 500)).toBeUndefined()
  expect(readingAt(data, 'p_chamber', -257, 500)).toBeUndefined()
  expect(highest(data, 'p_chamber')).toEqual({ value: 68.4, ms: 0 })
})
it('avoids inventing a comparison when the second capture has no evidence', () => {
  const data: TelemetryQuery = {
    mode: 'raw',
    timestampsMs: [0, 10, 20, 90],
    sampleCount: 4,
    t0OffsetMs: 0,
    series: { thrust: [0, 1, 2, 3] },
  }
  expect(readingAt(data, 'thrust', 11, 100)?.value).toBe(1)
  expect(readingAt(data, 'thrust', 45, 100)).toBeUndefined()
  expect(readingAt(data, 'thrust', -100, 100)).toBeUndefined()
  expect(highest(data, 'p_chamber')).toBeUndefined()
})
it('only replays known, recent valve samples, including the first timestamp', () => {
  const frames = [0, 10, 20, 3020].map(
    (t, i): Sample => ({
      seq_num: i,
      timestamp_us: String(t * 1000),
      fsm_state: 1,
      valve_bitmask: i,
      channels: [],
    }),
  )
  expect(frameAt(frames, 0, 100)?.seq_num).toBe(0)
  expect(frameAt(frames, 9, 100)?.seq_num).toBe(0)
  expect(frameAt(frames, 3019, 100)).toBeUndefined()
  expect(frameAt(frames, 3020, 100)?.seq_num).toBe(3)
  expect(frameAt(frames, -5, 100)).toBeUndefined()
})
it('retains the selected instant when centering detail at a recording edge', () => {
  expect(detailBounds(20, 300000)).toEqual({ from: 0, to: 800 })
  expect(detailBounds(299999, 300000)).toEqual({ from: 299200, to: 300000 })
  expect(detailBounds(4, 500)).toEqual({ from: 0, to: 500 })
  expect(detailBounds(142350, 300000)).toEqual({ from: 141950, to: 142750 })
})
it('keeps post-run reset visible only at the end of replay', () => {
  const entries = [-5, 1000, 2500].map(
    (t) => ({ issued_at: new Date(t).toISOString() }) as AuditEntry,
  )
  expect(auditAt(entries, 0, 999, 1800)).toEqual([entries[0]])
  expect(auditAt(entries, 0, 1000, 1800)).toEqual([entries[1], entries[0]])
  expect(auditAt(entries, 0, 1800, 1800)).toEqual(entries.toReversed())
})
