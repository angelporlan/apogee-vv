import { randomUUID } from 'node:crypto'
import { decodeFrame, isOpen, readings, VALVES } from '@apogee/protocol'
import { describe, expect, it } from 'vitest'
import { Bench, Plant, buildSimulator } from '../src/index.js'

function advance(plant: Plant, seconds: number) {
  for (let i = 1; i < Math.round(plant.rate * seconds); i++) plant.step()
  return readings(plant.step().frame.channels)
}

describe('discrete HIL plant', () => {
  it.each([100, 500] as const)('meets nominal sensor and actuator ranges at %i Hz', (rate) => {
    const plant = new Plant(rate)
    expect(plant.step().frame.timestamp_us).toBe(0n)
    plant.setState('PRE_CHECK')
    expect(plant.valves).toBe(VALVES.V_PURGE)
    expect(advance(plant, 2).v_bus).toBeGreaterThan(27.5)
    plant.setState('PRESSURIZING')
    expect(advance(plant, 1.5).p_lox).toBeGreaterThan(52)
    expect(advance(plant, 1.5).p_fuel).toBeGreaterThan(51.5)
    plant.setState('ARMED')
    advance(plant, 1.5)
    plant.setState('IGNITION')
    expect(isOpen(plant.valves, 'IGNITER')).toBe(true)
    expect(advance(plant, 0.55).p_chamber).toBeGreaterThan(39)
    expect(isOpen(plant.valves, 'IGNITER')).toBe(false)
    const result = advance(plant, 7.45)
    expect(result.p_chamber).toBeCloseTo(43, 0)
    expect(result.thrust).toBeCloseTo(30, 0)
    expect(result.t_nozzle).toBeGreaterThan(850)
    expect(result.t_nozzle).toBeLessThan(980)
    expect(result.p_n2).toBeGreaterThan(180)
    plant.setState('COOLDOWN')
    const cooled = advance(plant, 3.5)
    expect(cooled.p_chamber).toBeLessThan(2)
    expect(cooled.t_nozzle).toBeLessThan(120)
    expect(plant.timeUs).toBe(18e6 + 1e6 / rate)
  })
  it('simulates gradual LOX loss and a bounded high-pressure excursion', () => {
    const p = new Plant()
    p.setState('IGNITION')
    const baseline = advance(p, 3)
    p.inject('LOX_LEAK')
    const leaking = advance(p, 3)
    expect(baseline.p_lox - leaking.p_lox).toBeCloseTo(7.5, 0)
    expect(leaking.p_chamber).toBeLessThan(40)
    expect(leaking.vib_z).toBeGreaterThan(baseline.vib_z)
    p.clearFaults()
    p.inject('CHAMBER_SPIKE')
    for (let i = 0; i < 8; i++) {
      const pressure = readings(p.step().frame.channels).p_chamber
      expect(pressure).toBeGreaterThan(66)
      expect(pressure).toBeLessThan(69)
    }
    expect(readings(p.step().frame.channels).p_chamber).toBeLessThan(45)
    p.setState('ABORTED')
    expect(p.valves).toBe(VALVES.V_PURGE)
  })
  it('suppresses exactly three seconds without freezing the plant clock', () => {
    const p = new Plant(500)
    p.inject('LOSS_OF_SIGNAL')
    for (let i = 0; i < 1500; i++) expect(p.step().bytes).toBeNull()
    const recovered = p.step()
    expect(recovered.frame.seq_num).toBe(1500)
    expect(recovered.frame.timestamp_us).toBe(3000000n)
    expect(recovered.bytes).toHaveLength(68)
  })
  it('drops approximately 15% and flips one payload bit on 2% of transmissions', () => {
    const p = new Plant()
    p.inject('UDP_DROP_15')
    let lost = 0,
      corrupt = 0
    for (let i = 0; i < 20000; i++) {
      const { bytes } = p.step()
      if (!bytes) lost++
      else if (!decodeFrame(bytes).ok) corrupt++
    }
    expect(lost / 20000).toBeCloseTo(0.15, 2)
    expect(corrupt / (20000 - lost)).toBeCloseTo(0.02, 2)
  })
})

it('validates control messages and rejects a late command after abort', async () => {
  const bench = new Bench()
  const app = buildSimulator(bench)
  const send = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/sim/command', payload })
  const run_id = randomUUID()
  expect((await send({ type: 'SET_RATE', rate: 501 })).statusCode).toBe(400)
  const start = {
    type: 'RUN_NOMINAL_DEMO',
    run_id,
    uut_serial: 'S-1',
    firmware_version: 'ecu-1',
    rate: 500,
  }
  const ack = (await send(start)).json()
  expect(ack).toMatchObject({ ack: true, state: 'PRE_CHECK', sim_timestamp_us: '0', rate: 500 })
  expect(
    ack.sequence.reduce((total: number, item: { after_ms: number }) => total + item.after_ms, 0),
  ).toBe(18000)
  expect((await send(start)).statusCode).toBe(409)
  expect((await send({ type: 'INJECT_FAULT', run_id, fault: 'LOX_LEAK' })).json().faults).toEqual([
    'LOX_LEAK',
  ])
  expect((await send({ type: 'CLEAR_FAULTS', run_id })).json().faults).toEqual([])
  expect(
    (await send({ type: 'SET_STATE', state: 'ABORTED', run_id, revision: 2 })).json().valves,
  ).toBe(8)
  expect(
    (await send({ type: 'SET_STATE', state: 'IGNITION', run_id, revision: 1 })).statusCode,
  ).toBe(409)
  expect((await send({ type: 'STOP_RUN', run_id: randomUUID() })).statusCode).toBe(409)
  expect((await send({ type: 'STOP_RUN', run_id })).json().state).toBe('IDLE')
  expect((await app.inject('/sim/health')).json().run_id).toBeNull()
  await app.close()
})
