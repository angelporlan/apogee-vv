import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { openAsBlob } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Bench } from '@apogee/hil-simulator'
import { CSV_COLUMNS, FSM, type Sample } from '@apogee/protocol'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { createRun, newCapture } from '../src/db.js'
import { buildServer } from '../src/index.js'
import { root, testDatabase } from './fixture.js'

let fixture: Awaited<ReturnType<typeof testDatabase>>
let core: Awaited<ReturnType<typeof buildServer>>
let base: string
beforeAll(async () => {
  fixture = await testDatabase()
  core = await buildServer({ pool: fixture.db, udpPort: 0, udpHost: '127.0.0.1' })
  base = await core.app.listen({ host: '127.0.0.1', port: 0 })
})
afterAll(async () => {
  await core?.app.close()
  await fixture?.close()
})

it('never labels a queued idle beacon as part of a live WebSocket batch', async () => {
  const capture = newCapture()
  const ws = new WebSocket(`${base.replace('http:', 'ws:')}/ws`)
  const observed: number[] = []
  const drained = new Promise<void>((resolve) => {
    ws.on('message', (raw) => {
      const packet = JSON.parse(raw.toString())
      if (packet.type === 'TELEMETRY' && packet.run_id === capture.id)
        observed.push(...packet.frames.map((f: Sample) => f.fsm_state))
      if (packet.type === 'END_CHECK') resolve()
    })
  })
  await once(ws, 'open')
  const beacon = {
    seq_num: 0,
    timestamp_us: 0n,
    channels: Array(12).fill(1),
    valve_bitmask: 0,
    fsm_state: FSM.IDLE,
  }
  try {
    core.hub.push(null, beacon)
    core.link.begin(capture)
    core.hub.flush()
    core.hub.push(capture.id, { ...beacon, fsm_state: FSM.PRE_CHECK })
    core.hub.flush()
    // STOP_RUN already acknowledged while the session is draining its final SQL writes.
    core.hub.push(null, beacon)
    core.hub.flush()
    core.hub.publish({ type: 'END_CHECK' })
    await drained
    expect(observed).toEqual([FSM.PRE_CHECK])
  } finally {
    ws.terminate()
    await core.link.finish()
  }
})

it('persists and broadcasts a complete 100 Hz UDP interval over real sockets', async () => {
  const capture = newCapture()
  const serial = await createRun(fixture.db, core.specs, capture, fixture.meta, { rate: 100 })
  const ws = new WebSocket(`${base.replace('http:', 'ws:')}/ws`)
  const socket = createSocket('udp4')
  const bench = new Bench()
  const seen: number[] = []
  let batches = 0
  ws.on('message', (raw) => {
    const packet = JSON.parse(raw.toString())
    if (packet.type === 'TELEMETRY' && packet.run_id === capture.id) {
      seen.push(...packet.frames.map((f: Sample) => f.seq_num))
      batches++
    }
  })
  await once(ws, 'open')
  core.link.begin(capture)
  bench.command({
    type: 'START_RUN',
    run_id: capture.id,
    uut_serial: serial,
    firmware_version: 'ecu-test',
    rate: 100,
  })
  let sent = 0
  try {
    bench.start((bytes) => {
      if (sent < 125) {
        sent++
        socket.send(bytes, core.udpPort, '127.0.0.1')
      }
    })
    await delay(1550)
    expect(sent).toBe(125)
    expect(core.link.counters).toEqual({
      total_frames: 125,
      corrupted_packet_count: 0,
      packet_loss_count: 0,
    })
    expect(seen).toEqual(Array.from({ length: 125 }, (_, i) => i))
    expect(batches).toBeGreaterThan(10)
    expect(batches).toBeLessThan(80)
  } finally {
    bench.stop()
    ws.terminate()
    socket.close()
    await core.link.finish()
  }
  const result = await fixture.db.query(
    'SELECT count(*)::int AS n,max(seq_num)::int AS last FROM telemetry_frames WHERE run_id=$1',
    [capture.id],
  )
  expect(result.rows[0]).toEqual({ n: 125, last: 124 })
})

async function submit(file: Blob, first = false, extra: Record<string, string> = {}) {
  const form = new FormData()
  if (first) form.set('file', file, 'capture.csv')
  for (const [name, value] of Object.entries({ ...fixture.meta, ...extra })) form.set(name, value)
  if (!first) form.set('file', file, 'capture.csv')
  return fetch(`${base}/api/runs/import-csv`, { method: 'POST', body: form })
}

it('commits all 150,000 rows through multipart, COPY and the hypertable', async () => {
  const file = await openAsBlob(path.join(root, 'scripts/samples/nominal-500hz-150k.csv'))
  const response = await submit(file)
  const result = (await response.json()) as { id: string; t0OffsetMs: number }
  expect(response.status, JSON.stringify(result)).toBe(201)
  expect(result).toMatchObject({ total_frames: 150000, sample_rate_hz: 500, status: 'COMPLETED' })
  expect(result.t0OffsetMs).toBeGreaterThan(140000)
  const rows = await fixture.db.query(
    `SELECT r.status,count(*)::int AS n,max(f.seq_num)::int AS last,
    extract(epoch FROM max(f.time)-min(f.time))::float8 AS duration
    FROM test_runs r JOIN telemetry_frames f ON f.run_id=r.id WHERE r.id=$1 GROUP BY r.id`,
    [result.id],
  )
  expect(rows.rows[0]).toEqual({ status: 'COMPLETED', n: 150000, last: 149999, duration: 299.998 })
})

const csv = CSV_COLUMNS.join(',')
const values = ',1,0,1,1,1,195,22,22,-181,0.05,28,2.4,65535,1'
it('accepts file-first uploads and honors an explicit zero epoch', async () => {
  const response = await submit(new Blob([`${csv}\n0${values}\n10${values}`]), true, {
    t0_offset_ms: '0',
  })
  expect(await response.json()).toMatchObject({ total_frames: 2, t0OffsetMs: 0 })
})

it('rolls back after a late NaN, including metadata and already copied rows', async () => {
  const counts = async () =>
    (
      await fixture.db.query(
        'SELECT (SELECT count(*) FROM test_runs) AS runs, (SELECT count(*) FROM telemetry_frames) AS frames',
      )
    ).rows[0]
  const before = await counts()
  const rows = Array.from({ length: 3000 }, (_, i) => `${i}${values}`)
  const response = await submit(
    new Blob([[csv, ...rows, `3000${values.replace('-181', 'NaN')}`].join('\n')]),
  )
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ line: 3002, column: 't_lox', column_index: 10 })
  expect(await counts()).toEqual(before)
})

it('rejects unknown files, invalid metadata and non-local origins', async () => {
  expect(
    (
      await core.app.inject({
        method: 'POST',
        url: '/api/runs/import-sample/unknown',
        payload: fixture.meta,
      })
    ).statusCode,
  ).toBe(404)
  expect((await submit(new Blob([csv]), false, { uut_id: 'invalid' })).status).toBe(400)
  expect(
    (await core.app.inject({ url: '/api/health', headers: { origin: 'https://remote.invalid' } }))
      .statusCode,
  ).toBe(403)
})
