import type { TelemetryQuery } from '@apogee/protocol'
import { describe, expect, it } from 'vitest'
import { abortTiming, checkEnvelope, checkRaw, delivery, percentiles } from './measurements.js'

describe('benchmark evidence', () => {
  const sends = [1000, 3000, 5000, 7000, 9000]
  const seen = new Map([62, 63, 64, 65].map((pressure, i) => [i, { pressure, emittedUs: 10000 }]))
  const audit = {
    reason: 'REDLINE_P_CHAMBER_OVERPRESSURE',
    trigger_seq: 3,
    trigger_received_us: 7100,
    state_us: 7200,
    dispatched_us: 7450,
    sim_ack_us: 8000,
    db_confirmed_us: 7900,
  }
  it('uses the nearest rank, preserves the observations and rejects incomplete distributions', () => {
    const observations = Array.from({ length: 30 }, (_, i) => 30 - i)
    expect(percentiles(observations)).toEqual({ p50: 15, p95: 29, p99: 30 })
    expect(observations[0]).toBe(30)
    for (const invalid of [[], [1, Number.NaN], [-1], [Infinity]])
      expect(() => percentiles(invalid)).toThrow()
  })
  it('measures a half-open interval using an additional boundary send', () => {
    const { stats, csv } = delivery(sends, seen, 4)
    expect(stats).toMatchObject({
      spanUs: 8000,
      frames: 4,
      samples: 48,
      samplesPerSecond: 6000,
      latencyMs: { p50: 5, p95: 9, p99: 9 },
    })
    expect(csv.trim().split('\n')).toHaveLength(5)
  })
  it('fails on unpaired sends, missing broadcasts and clocks from incompatible origins', () => {
    expect(() => delivery(sends.slice(0, 4), seen, 4)).toThrow()
    expect(() => delivery(sends, new Map(), 4)).toThrow()
    expect(() => delivery([1000, null, 5000], seen, 2)).toThrow()
    expect(() => delivery([1000, 11000, 13000], seen, 2)).toThrow()
  })
  it('measures independent ACK and database completion relative to the third send', () => {
    expect(abortTiming(sends, seen, audit)).toMatchObject({
      stateMs: 0.2,
      dispatchMs: 0.45,
      ackMs: 1,
      dbMs: 0.9,
    })
  })
  it('rejects a fourth pressure sample, a data gap or an impossible ACK', () => {
    expect(() =>
      abortTiming(sends, new Map(seen).set(0, { pressure: 63, emittedUs: 10000 }), audit),
    ).toThrow()
    expect(() => abortTiming(sends, new Map(), audit)).toThrow()
    expect(() => abortTiming(sends, seen, { ...audit, sim_ack_us: 7200 })).toThrow()
  })
  it('requires the peak at the right bucket and all eight raw timestamps', () => {
    const baseline = Array<number>(1200).fill(43)
    const max = [...baseline]
    max[569] = 68.4
    const band = { min: baseline, avg: baseline, max }
    const overview: TelemetryQuery = {
      mode: 'envelope',
      sampleCount: 150000,
      bucketMs: 250,
      t0OffsetMs: null,
      timestampsMs: baseline.map((_, i) => 250 * i),
      series: { p_chamber: band, t_nozzle: band },
    }
    expect(checkEnvelope(overview).peakBar).toBe(68.4)
    max[569] = 43
    expect(() => checkEnvelope(overview)).toThrow()
    max[570] = 68.4
    expect(() => checkEnvelope(overview)).toThrow()
    const timestampsMs = Array.from({ length: 8 }, (_, i) => 142350 + 2 * i)
    const raw: TelemetryQuery = {
      mode: 'raw',
      timestampsMs,
      sampleCount: 8,
      t0OffsetMs: null,
      series: { p_chamber: timestampsMs.map(() => 68.4) },
    }
    expect(checkRaw(raw)).toHaveLength(8)
    timestampsMs[7] = 142366
    expect(() => checkRaw(raw)).toThrow()
  })
})
