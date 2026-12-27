import { createSocket } from 'node:dgram'
import { setTimeout as delay } from 'node:timers/promises'
import { Bench, buildSimulator } from '@apogee/hil-simulator'
import { VALVES, type Fault, type State } from '@apogee/protocol'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createRun, newCapture, transaction } from '../src/db.js'
import { buildServer } from '../src/index.js'
import { testDatabase } from './fixture.js'

const bench = new Bench()
const simulator = buildSimulator(bench)
const socket = createSocket('udp4')
let fixture: Awaited<ReturnType<typeof testDatabase>>
let core: Awaited<ReturnType<typeof buildServer>>
const operator_id = 'Stand operator'
const post = (url: string, fields: Record<string, unknown> = {}) =>
  core.app.inject({ method: 'POST', url, payload: { operator_id, ...fields } })
const command = (command: string, fields: Record<string, unknown> = {}) =>
  post('/api/commands', { command, ...fields })
const state = () => core.operations.status.state

async function until(check: () => boolean, timeout = 5000) {
  const end = performance.now() + timeout
  while (!check() && performance.now() < end) await delay(15)
  expect(check(), JSON.stringify(core.operations.status)).toBe(true)
}
const inState = (expected: State, timeout?: number) => until(() => state() === expected, timeout)

async function waitForAck(id: string, command: string) {
  await expect
    .poll(
      async () => {
        const result = await fixture.db.query(
          `SELECT 1 FROM command_audit_log
           WHERE run_id=$1 AND command_type=$2 AND ack_status='ACKED'`,
          [id, command],
        )
        return result.rowCount
      },
      { message: `Missing ${command} acknowledgement for ${id}`, timeout: 5000 },
    )
    .toBe(1)
}

async function injectFault(run_id: string, fault: Fault) {
  const response = await post('/api/faults/inject', { run_id, fault })
  expect(response.statusCode, response.body).toBe(200)
  expect(response.json()).toMatchObject({ ack: true, faults: [fault] })
}

function withRunWritesBlocked(id: string, exercise: () => Promise<void>) {
  return transaction(fixture.db, async (client) => {
    // Hold updates on this run while allowing the key-share locks required by audit inserts.
    await client.query('SELECT id FROM test_runs WHERE id=$1 FOR NO KEY UPDATE', [id])
    await exercise()
  })
}

beforeAll(async () => {
  fixture = await testDatabase()
  const simUrl = await simulator.listen({ host: '127.0.0.1', port: 0 })
  core = await buildServer({ udpPort: 0, pool: fixture.db, udpHost: '127.0.0.1', simUrl })
  await core.app.ready()
  bench.start((bytes) => socket.send(bytes, core.udpPort, '127.0.0.1'))
  await until(() => core.operations.status.udp_connected)
})
afterAll(async () => {
  await core?.app.close()
  await simulator.close()
  socket.close()
  await fixture?.close()
})

it('excludes a second core from a live bench namespace', async () => {
  await expect(buildServer({ pool: fixture.db, udpPort: 0 })).rejects.toThrow('already owns')
})

it('serializes competing starts, gates ignition and journals a third-frame abort', async () => {
  const starts = await Promise.all([
    post('/api/runs/start-live', fixture.meta),
    post('/api/runs/start-live', fixture.meta),
  ])
  expect(starts.map((r) => r.statusCode).sort()).toEqual([200, 409])
  const id = starts.find((r) => r.statusCode === 200)?.json().id
  expect((await command('IGNITE')).statusCode).toBe(409)
  expect((await command('PRESSURIZE')).json().state).toBe('PRESSURIZING')
  expect((await command('ARM')).statusCode).toBe(409)
  await until(() => core.operations.status.interlocks.every((c) => c.ok))
  expect((await command('ARM')).json().state).toBe('ARMED')
  expect((await command('IGNITE')).json().error).toBe('IGNITION_TOKEN_INVALID')
  const { token } = (await post('/api/commands/arm-token')).json()
  expect(token).toHaveLength(36)
  expect((await command('IGNITE', { token, operator_id: 'Other operator' })).statusCode).toBe(409)
  expect((await command('IGNITE', { token })).json().state).toBe('IGNITION')
  expect((await command('IGNITE', { token })).statusCode).toBe(409)
  await withRunWritesBlocked(id, async () => {
    await injectFault(id, 'CHAMBER_SPIKE')
    await inState('ABORTED', 1000)
    await until(() => bench.status.state === 'ABORTED', 1000)
    expect(bench.status.valves).toBe(VALVES.V_PURGE)
  })
  await waitForAck(id, 'AUTO_ABORT')
  const events = (
    await fixture.db.query('SELECT * FROM command_audit_log WHERE run_id=$1 ORDER BY issued_at', [
      id,
    ])
  ).rows
  const abort = events.find((e) => e.command_type === 'AUTO_ABORT')
  expect(abort).toMatchObject({
    ack_status: 'ACKED',
    payload: { reason: 'REDLINE_P_CHAMBER_OVERPRESSURE' },
  })
  expect(abort.payload.dispatch_ms).toBeLessThan(20)
  expect(abort.payload.dispatch_ms).toBeGreaterThanOrEqual(0)
  expect(JSON.stringify(events)).not.toContain(token)
  expect(events.filter((e) => e.ack_status === 'REJECTED').length).toBeGreaterThanOrEqual(5)
  await expect(
    fixture.db.query("UPDATE command_audit_log SET operator_id='mutated' WHERE run_id=$1", [id]),
  ).rejects.toThrow('append-only')
  await expect(
    fixture.db.query('DELETE FROM command_audit_log WHERE run_id=$1', [id]),
  ).rejects.toThrow('append-only')
  await inState('IDLE', 6500)
  const row = (await fixture.db.query('SELECT * FROM test_runs WHERE id=$1', [id])).rows[0]
  expect(row).toMatchObject({ status: 'ABORTED', abort_reason: 'REDLINE_P_CHAMBER_OVERPRESSURE' })
  expect(row.ended_at).toBeInstanceOf(Date)
  expect(row.t0_ignition_at).toBeInstanceOf(Date)
  const high = await fixture.db.query(
    'SELECT seq_num FROM telemetry_frames WHERE run_id=$1 AND p_chamber>62 ORDER BY seq_num',
    [id],
  )
  expect(Number(high.rows[2]?.seq_num)).toBe(abort.payload.trigger_seq)
})

it('times out signal loss, then returns through purge and cooldown', async () => {
  const { id } = (await post('/api/runs/start-live', fixture.meta)).json()
  await delay(100)
  const start = performance.now()
  await injectFault(id, 'LOSS_OF_SIGNAL')
  await inState('ABORTED', 1100)
  expect(performance.now() - start).toBeGreaterThan(450)
  expect(core.operations.status.abort_reason).toBe('LOSS_OF_SIGNAL_WATCHDOG')
  await inState('IDLE', 6500)
  const row = (
    await fixture.db.query('SELECT status,packet_loss_count FROM test_runs WHERE id=$1', [id])
  ).rows[0]
  expect(row).toMatchObject({ status: 'ABORTED', packet_loss_count: 300 })
})

it('permits manual abort even while the next transition is inhibited', async () => {
  await post('/api/runs/start-live', fixture.meta)
  await command('PRESSURIZE')
  expect((await command('ARM')).statusCode).toBe(409)
  expect((await command('ABORT')).json().state).toBe('ABORTED')
  await inState('IDLE', 6500)
})

it('executes a full 18-second demo through the same token and interlocks', async () => {
  const { id } = (await post('/api/runs/demo-nominal', fixture.meta)).json()
  await inState('IGNITION', 8500)
  await inState('SAFE', 13500)
  await inState('IDLE')
  await waitForAck(id, 'RESET')
  const run = (await fixture.db.query('SELECT * FROM test_runs WHERE id=$1', [id])).rows[0]
  expect(run.status).toBe('COMPLETED')
  expect((await core.qualification.report(id)).overall_verdict).toBe('PASS')
  const pdf = await core.app.inject({ url: `/api/runs/${id}/vv-report.pdf` })
  expect(pdf.headers['content-type']).toContain('application/pdf')
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
  expect(run.packet_loss_count).toBe(0)
  expect(Number(run.total_frames)).toBeGreaterThanOrEqual(1790)
  const audit = await fixture.db.query(
    'SELECT command_type FROM command_audit_log WHERE run_id=$1 ORDER BY id',
    [id],
  )
  expect(audit.rows.map((e) => e.command_type)).toEqual([
    'RUN_NOMINAL_DEMO',
    'PRESSURIZE',
    'ARM',
    'ARM_TOKEN',
    'IGNITE',
    'CUTOFF',
    'SAFE',
    'RESET',
  ])
})

it('reconciles an orphaned live run without replaying ignition', async () => {
  const c = newCapture()
  const serial = await createRun(fixture.db, core.specs, c, fixture.meta, { rate: 100 })
  bench.command({
    type: 'START_RUN',
    run_id: c.id,
    uut_serial: serial,
    firmware_version: 'test',
    rate: 100,
  })
  await core.operations.recover()
  const result = await fixture.db.query('SELECT status,abort_reason FROM test_runs WHERE id=$1', [
    c.id,
  ])
  expect(result.rows[0]).toEqual({ status: 'ABORTED', abort_reason: 'CORE_RESTART' })
  expect(bench.status.run_id).toBeNull()
})

it('quarantines the unit after a leak and retains the original disposition on later runs', async () => {
  const create = await core.app.inject({
    method: 'POST',
    url: '/api/uuts',
    payload: { serial_number: 'LEAK-01', part_type: 'ENGINE', revision: 'Rev-D' },
  })
  const uut_id = create.json().id
  const start = await post('/api/runs/demo-nominal', { ...fixture.meta, uut_id })
  const id = start.json().id
  await inState('IGNITION', 8500)
  await waitForAck(id, 'IGNITE')
  await delay(800)
  await injectFault(id, 'LOX_LEAK')
  await inState('IDLE', 14000)
  const report = await core.qualification.report(id)
  expect(report.overall_verdict).toBe('FAIL')
  expect(report.results[1]?.status).toBe('FAIL')
  expect(report.results[1]?.violation_windows[0]?.peak_value).toBeLessThan(40)
  expect(report.qualification_status).toBe('QUARANTINED')
  const sample = await postSample(uut_id)
  const result = await core.qualification.report(sample)
  expect(result.overall_verdict).toBe('PASS')
  expect(result.qualification_status).toBe('QUARANTINED')
  const unit = (await core.app.inject({ url: `/api/uuts/${uut_id}` })).json()
  expect(unit.qualification_status).toBe('QUARANTINED')
  expect(unit.runs.map((r: { overall_verdict: string }) => r.overall_verdict)).toEqual([
    'PASS',
    'FAIL',
  ])
})
async function postSample(uut_id: string) {
  const result = await core.app.inject({
    method: 'POST',
    url: '/api/runs/import-sample/nominal-150k',
    payload: { uut_id },
  })
  expect(result.statusCode).toBe(201)
  return result.json().id as string
}

it('records independent drop and CRC counters and REQ-COMMS-01 without corrupting nominal dynamics', async () => {
  const start = await post('/api/runs/demo-nominal', fixture.meta)
  expect(start.statusCode, start.body).toBe(200)
  const id = start.json().id
  await inState('ARMED', 7500)
  await withRunWritesBlocked(id, async () => {
    await inState('IGNITION', 3500)
    const early = await post('/api/faults/inject', { run_id: id, fault: 'UDP_DROP_15' })
    expect(early.statusCode).toBe(409)
    expect(early.json().error).toBe('COMMAND_IN_PROGRESS')
    expect(bench.status.faults).toEqual([])
  })
  await waitForAck(id, 'IGNITE')
  await injectFault(id, 'UDP_DROP_15')
  await inState('IDLE', 14000)
  const run = (await core.app.inject({ url: `/api/runs/${id}` })).json()
  expect(run.packet_loss_count).toBeGreaterThan(50)
  expect(run.corrupted_packet_count).toBeGreaterThan(0)
  const report = await core.qualification.report(id)
  expect(report.results[4]?.status).toBe('FAIL')
  expect(report.overall_verdict).toBe('PASS_WITH_WARNINGS')
})
