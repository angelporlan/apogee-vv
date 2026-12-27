import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Evaluation, parseSpecification, qualification, type Context } from '../src/index.js'

const yaml = readFileSync(
  new URL('../../../specs/hotfire-nominal-v1.yaml', import.meta.url),
  'utf8',
)
const spec = parseSpecification(yaml)
describe('versioned verification baseline', () => {
  it('matches the independent digest of the original bytes', () => {
    expect(spec.sha256).toBe('46be02fc026c1a7a17d4ce4470a5e6a1f74561d995fe0e369aa4b4352a73bee8')
    expect(parseSpecification(`${yaml}\n`).sha256).not.toBe(spec.sha256)
    expect(spec.yaml).toBe(yaml)
  })
  it.each([
    ['p_chamber', 'unmapped'],
    ['REQ-PROP-02', 'REQ-PROP-01'],
    ['min: 41', 'min: 47'],
    ['from_ms: 0', 'from_ms: 1500'],
    ['type: rise_time', 'type: eval'],
    ['max_ratio: 0.005', 'max_ratio: 10'],
    ['CRITICAL', 'INFO'],
  ])('rejects invalid YAML contract changes to %s', (before, after) => {
    expect(() => parseSpecification(yaml.replace(before, after))).toThrow()
  })
})

const nominal = (ms: number) => Math.min(43, 1 + ms * 0.1)
function analyze(
  pressure = nominal,
  temperature = (ms: number): number => (ms < 1000 ? 100 : 900),
  settings: Partial<Context> = {},
  document = spec,
) {
  const context: Context = {
    sample_rate_hz: 500,
    t0_offset_ms: 0,
    meco_offset_ms: 8000,
    total_frames: 4000,
    packet_loss_count: 0,
    corrupted_packet_count: 0,
    ...settings,
  }
  const engine = new Evaluation(document, context)
  for (let i = 0; i < context.total_frames; i++) {
    const t = (i * 1000) / context.sample_rate_hz
    engine.push({
      seq_num: i,
      elapsed_ms: t,
      values: { p_chamber: pressure(t), t_nozzle: temperature(t) },
    })
  }
  return engine.finish()
}

describe('deterministic raw evidence', () => {
  it('reproduces all five nominal measurements', () => {
    const result = analyze()
    expect(analyze()).toEqual(result)
    expect(result.overall_verdict).toBe('PASS')
    const [rise, band, thermal, rate, loss] = result.results
    expect(rise).toMatchObject({ measured_value: 390, unit: 'ms', margin_pct: 51.25 })
    expect(band).toMatchObject({ measured_value: 0, violation_windows: [] })
    expect(thermal).toMatchObject({ measured_value: 900, unit: '°C' })
    expect(rate?.measured_value).toBeCloseTo(100, 5)
    expect(loss?.measured_value).toBe(0)
  })
  it('accepts 800 ms and rejects 802 ms with the actual late crossing time', () => {
    const at = (threshold: number) => analyze((ms) => (ms < threshold ? 1 : 43)).results[0]
    expect(at(800)).toMatchObject({ status: 'PASS', measured_value: 800 })
    expect(at(802)).toMatchObject({
      status: 'FAIL',
      measured_value: 802,
      first_violation_t_ms: 800,
      violation_windows: [{ from_t_ms: 800, to_t_ms: 802, peak_value: 802 }],
    })
  })
  it('preserves a tolerated 8-sample spike including its shape and margin', () => {
    const band = analyze((t) => (t >= 2350 && t < 2365 ? 68.4 : nominal(t))).results[1]
    expect(band).toMatchObject({
      status: 'PASS',
      measured_value: 16,
      margin_pct: 68,
      first_violation_t_ms: 2350,
      violation_windows: [{ from_t_ms: 2350, to_t_ms: 2366, peak_value: 68.4 }],
    })
  })
  it('integrates separate high and low excursions and respects the inclusive 50 ms limit', () => {
    const result = (duration: number) =>
      analyze((t) =>
        t >= 1600 && t < 1620 ? 46 : t >= 2500 && t < 2500 + duration ? 39 : nominal(t),
      )
    expect(result(30).results[1]).toMatchObject({ status: 'PASS', measured_value: 50 })
    const failed = result(32)
    expect(failed.overall_verdict).toBe('FAIL')
    expect(failed.results[1]).toMatchObject({ status: 'FAIL', measured_value: 52, margin_pct: -4 })
    expect(failed.results[1]?.violation_windows).toHaveLength(2)
  })
  it('clips the steady interval before cutoff and refuses an absent interval', () => {
    const pressure = (t: number) => (t > 2700 ? 10 : nominal(t))
    expect(analyze(pressure, undefined, { meco_offset_ms: 3200 }).results[1]?.status).toBe('PASS')
    expect(analyze(pressure, undefined, { meco_offset_ms: 1800 }).results[1]?.status).toBe('FAIL')
  })
  it('evaluates thermal evidence across the full recording including pre-ignition', () => {
    const limit = analyze(undefined, () => 1050)
    expect(limit.results[2]?.status).toBe('PASS')
    const hot = analyze(undefined, (t) => (t < 20 ? 1050.5 : 30), { t0_offset_ms: 100 })
    expect(hot.results[2]).toMatchObject({
      status: 'FAIL',
      first_violation_t_ms: -100,
      measured_value: 1050.5,
    })
  })
  it('detects hard starts at the configured gradient and honors spec changes', () => {
    expect(analyze((ms) => Math.min(43, 1 + ms * 0.14)).results[3]?.status).toBe('PASS')
    const hard = (ms: number) => Math.min(43, 1 + ms * 0.16)
    const result = analyze(hard)
    expect(result.overall_verdict).toBe('PASS_WITH_WARNINGS')
    expect(result.results[3]?.measured_value).toBeCloseTo(160)
    const relaxed = parseSpecification(
      yaml.replace('max_delta_per_sec: 140', 'max_delta_per_sec: 165'),
    )
    expect(analyze(hard, undefined, {}, relaxed).overall_verdict).toBe('PASS')
  })
  it('combines corruption and loss without rounding before comparison', () => {
    const at = (n: number) =>
      analyze(undefined, undefined, { packet_loss_count: 18, corrupted_packet_count: n })
    expect(at(2).overall_verdict).toBe('PASS')
    expect(at(3).overall_verdict).toBe('PASS_WITH_WARNINGS')
    expect(at(3).results[4]).toMatchObject({
      measured_value: 0.00525,
      unit: 'ratio',
      margin_pct: -5,
    })
  })
  it('treats missing ignition, no samples and mismatched counts as missing evidence', () => {
    expect(analyze(undefined, undefined, { t0_offset_ms: null }).results[0]).toMatchObject({
      status: 'FAIL',
      measured_value: null,
    })
    expect(analyze(undefined, undefined, { total_frames: 0 }).overall_verdict).toBe('FAIL')
    const evalRun = new Evaluation(spec, {
      total_frames: 10,
      sample_rate_hz: 100,
      t0_offset_ms: null,
      meco_offset_ms: null,
      packet_loss_count: 0,
      corrupted_packet_count: 0,
    })
    expect(() => evalRun.finish()).toThrow('Evidence count')
  })
  it('keeps quarantine across future successful runs', () => {
    expect(qualification('QUALIFIED', 'FAIL')).toBe('QUARANTINED')
    expect(qualification('QUARANTINED', 'PASS')).toBe('QUARANTINED')
    expect(qualification('PENDING', 'PASS_WITH_WARNINGS')).toBe('QUALIFIED')
  })
})
