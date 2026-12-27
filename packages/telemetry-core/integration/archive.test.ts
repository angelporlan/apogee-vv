import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type {
  Annotation,
  Asset,
  QualificationReport,
  Run,
  Sample,
  TelemetryQuery,
} from '@apogee/protocol'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildServer } from '../src/index.js'
import { root, testDatabase } from './fixture.js'

let fixture: Awaited<ReturnType<typeof testDatabase>>
let core: Awaited<ReturnType<typeof buildServer>>
let run: Run
let baseline: Run
const get = async <T>(url: string): Promise<T> => {
  const res = await core.app.inject({ url })
  if (res.statusCode !== 200) throw Error(res.body.slice(0, 500))
  return res.json()
}
beforeAll(async () => {
  fixture = await testDatabase()
  core = await buildServer({ pool: fixture.db, udpPort: 0, udpHost: '127.0.0.1' })
  async function load(name: string, offset?: number) {
    const res = await core.app.inject({
      method: 'POST',
      url: `/api/runs/import-sample/${name}`,
      payload: { ...fixture.meta, name, t0_offset_ms: offset },
    })
    expect(res.statusCode, res.body.slice(0, 150)).toBe(201)
    return get<Run>(`/api/runs/${res.json().id}`)
  }
  baseline = await load('nominal-150k', 140000)
  run = await load('anomaly-spike-150k')
})
afterAll(async () => {
  await core?.app.close()
  await fixture?.close()
})

it('preserves a 68.4 bar spike in a 1,200-bucket envelope and recovers exactly 8 raw samples', async () => {
  const api = `/api/runs/${run.id}/telemetry?channels=p_chamber,t_nozzle&buckets=1200`
  const summary = await get<TelemetryQuery>(`${api}&fromMs=0&toMs=300000`)
  expect(summary).toMatchObject({ mode: 'envelope', sampleCount: 150000, bucketMs: 250 })
  expect(summary.timestampsMs).toHaveLength(1200)
  if (summary.mode !== 'envelope' || !summary.series.p_chamber)
    throw Error('Missing pressure envelope')
  const peak = Math.max(...summary.series.p_chamber.max)
  expect(peak).toBeCloseTo(68.4, 3)
  const peakIndex = summary.series.p_chamber.max.indexOf(peak)
  expect(summary.timestampsMs[peakIndex]).toBe(142250)
  expect(summary.series.p_chamber.avg[peakIndex]).toBeLessThan(45)
  const raw = await get<TelemetryQuery>(`${api}&fromMs=142300&toMs=142400`)
  if (raw.mode !== 'raw' || !raw.series.p_chamber) throw Error('Missing pressure series')
  expect(raw.sampleCount).toBe(51)
  expect(raw.series.p_chamber.flatMap((p, i) => (p > 62 ? [raw.timestampsMs[i]] : []))).toEqual([
    142350, 142352, 142354, 142356, 142358, 142360, 142362, 142364,
  ])
})

it('matches every pressure minimum, mean and maximum to the source CSV', async () => {
  const data = await get<TelemetryQuery>(
    `/api/runs/${run.id}/telemetry?channels=p_chamber&fromMs=0&toMs=300000&buckets=1200`,
  )
  if (data.mode !== 'envelope' || !data.series.p_chamber) throw Error('Missing pressure envelope')
  const actual = data.series.p_chamber
  const file = join(root, 'scripts/samples/hidden-spike-500hz-150k.csv')
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
  const buckets = Array.from({ length: 1200 }, () => ({
    min: Infinity,
    max: -Infinity,
    sum: 0,
    count: 0,
  }))
  for await (const row of lines) {
    if (row.startsWith('t_ms,')) continue
    const [elapsed, pressure] = row.split(',', 2)
    const bucket = buckets[Math.floor(Number(elapsed) / 250)]
    if (!bucket) throw Error(`Unexpected sample time ${elapsed}`)
    // PostgreSQL REAL stores a binary32 value and AVG accumulates it in double precision.
    const bar = Math.fround(Number(pressure))
    bucket.min = Math.min(bucket.min, bar)
    bucket.max = Math.max(bucket.max, bar)
    bucket.sum += bar
    bucket.count++
  }
  expect(data.timestampsMs).toEqual(buckets.map((_, i) => i * 250))
  expect(actual.min.map(Math.fround)).toEqual(buckets.map((b) => b.min))
  expect(actual.max.map(Math.fround)).toEqual(buckets.map((b) => b.max))
  for (const [i, bucket] of buckets.entries()) {
    expect(bucket.count).toBe(125)
    expect(actual.avg[i]).toBeCloseTo(bucket.sum / bucket.count, 9)
  }
})

it('keeps all 1,200 extrema and means identical across a non-aligned T-0 shift', async () => {
  const path = `/api/runs/${run.id}/telemetry?channels=p_chamber,t_nozzle&buckets=1200`
  const start = await get<TelemetryQuery>(`${path}&fromMs=0&toMs=300000`)
  const aligned = await get<TelemetryQuery>(`${path}&align=t0&fromMs=-140114&toMs=159886`)
  expect(aligned).toMatchObject({
    mode: 'envelope',
    sampleCount: 150000,
    bucketMs: 250,
    t0OffsetMs: 140114,
  })
  expect(aligned.timestampsMs).toEqual(start.timestampsMs.map((t) => t - 140114))
  expect(aligned.series).toEqual(start.series)
})

it('uses signed T-0 windows, the exact switching boundary and actual replay state', async () => {
  const api = `/api/runs/${baseline.id}`
  const raw = await get<TelemetryQuery>(
    `${api}/telemetry?align=t0&fromMs=-800&toMs=4000&buckets=1200`,
  )
  expect(raw).toMatchObject({ mode: 'raw', t0OffsetMs: 140000, sampleCount: 2401 })
  expect(raw.timestampsMs[400]).toBe(0)
  const envelope = await get<TelemetryQuery>(
    `${api}/telemetry?align=t0&fromMs=-800&toMs=4001&buckets=1200`,
  )
  expect(envelope.mode).toBe('envelope')
  expect(envelope.timestampsMs[0]).toBe(-800)
  const frames = await get<Sample[]>(`${api}/frames?fromMs=139998&toMs=140000`)
  expect(frames).toMatchObject([
    { timestamp_us: '139998000', fsm_state: 3, valve_bitmask: 0 },
    { timestamp_us: '140000000', fsm_state: 4, valve_bitmask: 23 },
  ])
  expect(frames[1]?.channels).toHaveLength(12)
})

it.each([
  'channels=p_chamber%2Cbogus',
  'channels=seq_num',
  'channels=thrust%29',
  'fromMs=8&toMs=7',
  'buckets=0',
  'buckets=900000',
  'align=epoch',
])('rejects invalid selection %s', async (query) => {
  const res = await core.app.inject({ url: `/api/runs/${run.id}/telemetry?${query}` })
  expect(res.statusCode).toBe(400)
})

it('associates exposure and ordered runs with the correct unit', async () => {
  const result = await get<Asset & { runs: Run[] }>(`/api/uuts/${fixture.meta.uut_id}`)
  expect(result.total_runs).toBe(2)
  expect(result.ignition_seconds).toBeGreaterThan(15.7)
  expect(result.ignition_seconds).toBeLessThanOrEqual(16)
  expect(result.runs.map((r) => r.id)).toEqual([run.id, baseline.id])
  expect(
    (await core.app.inject({ url: `/api/uuts/${result.id}`, method: 'DELETE' })).statusCode,
  ).toBe(409)
  expect(await get(`/api/runs/${run.id}/commands`)).toEqual([])
})

it('registers a UUT once and preserves its as-built details', async () => {
  const payload = {
    serial_number: 'ASSEMBLY-A',
    part_type: 'CHAMBER',
    revision: 'Rev-D',
    metadata: { lot: 'TR-023' },
  }
  const create = () => core.app.inject({ url: '/api/uuts', method: 'POST', payload })
  const unit = await create()
  expect(unit.statusCode).toBe(201)
  expect(unit.json()).toMatchObject({
    ...payload,
    total_runs: 0,
    ignition_seconds: 0,
    qualification_status: 'PENDING',
  })
  expect((await create()).statusCode).toBe(409)
  expect((await get<Asset[]>('/api/uuts')).map((u) => u.serial_number)).toContain(
    payload.serial_number,
  )
  const url = `/api/uuts/${unit.json().id}`
  expect(
    (
      await core.app.inject({ url, method: 'PUT', payload: { ...payload, revision: 'Rev-E' } })
    ).json().revision,
  ).toBe('Rev-E')
  expect((await core.app.inject({ url, method: 'DELETE' })).statusCode).toBe(204)
})

it('anchors observations to one run and rejects cross-run access', async () => {
  const url = `/api/runs/${run.id}/annotations`
  const payload = {
    author_name: 'Test engineering',
    category: 'ANOMALY',
    channel: 'p_chamber',
    body: 'Pressure excursion',
    t_start_ms: 142350,
    t_end_ms: 142364,
  }
  const response = await core.app.inject({ url, method: 'POST', payload })
  expect(response.statusCode).toBe(201)
  const { id } = response.json()
  expect(await get<Annotation[]>(url)).toMatchObject([{ id, ...payload }])
  expect(
    (await core.app.inject({ url: `/api/runs/${baseline.id}/annotations/${id}`, method: 'DELETE' }))
      .statusCode,
  ).toBe(404)
  expect(
    (await core.app.inject({ url, method: 'POST', payload: { ...payload, t_end_ms: 300001 } }))
      .statusCode,
  ).toBe(400)
  expect(
    (
      await core.app.inject({
        url: `${url}/${id}`,
        method: 'PUT',
        payload: { ...payload, category: 'ACTION_ITEM' },
      })
    ).json().category,
  ).toBe('ACTION_ITEM')
  expect((await core.app.inject({ url: `${url}/${id}`, method: 'DELETE' })).statusCode).toBe(204)
  expect(await get(url)).toEqual([])
})

it('automatically qualifies imports and re-evaluates against the frozen bytes', async () => {
  const original = await get<QualificationReport>(`/api/runs/${baseline.id}/vv-report`)
  expect(original.overall_verdict).toBe('PASS')
  expect(original.qualification_status).toBe('QUALIFIED')
  expect(original.spec_sha256).toBe(baseline.spec_sha256)
  const spike = await get<QualificationReport>(`/api/runs/${run.id}/vv-report`)
  expect(spike.overall_verdict).toBe('PASS')
  expect(spike.results[1]).toMatchObject({
    measured_value: 16,
    status: 'PASS',
    violation_windows: [{ peak_value: 68.4 }],
  })
  const previous = new Map(core.specs)
  core.specs.clear()
  try {
    const evaluate = () =>
      core.app.inject({ method: 'POST', url: `/api/runs/${baseline.id}/vv-evaluate` })
    const [first, second] = await Promise.all([evaluate(), evaluate()])
    expect(first.json()).toEqual(original)
    expect(second.json()).toEqual(original)
  } finally {
    for (const [id, spec] of previous) core.specs.set(id, spec)
  }
  const count = await fixture.db.query(
    'SELECT count(*)::int AS n FROM vv_reports WHERE run_id=$1',
    [baseline.id],
  )
  expect(count.rows[0].n).toBe(1)
})
