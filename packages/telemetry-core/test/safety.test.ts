import { COMMANDS, STATE_NAMES, type State, type Readings } from '@apogee/protocol'
import { describe, expect, it } from 'vitest'
import { IgnitionToken, Protection, transition } from '../src/safety.js'
import type { Observation } from '../src/receiver.js'

function reading(us: number, changes: Partial<Readings> = {}, gap = 0): Observation {
  const values = {
    p_chamber: 1,
    thrust: 0,
    p_inj: 1,
    p_lox: 54,
    p_fuel: 54,
    p_n2: 192,
    t_nozzle: 22,
    t_chamber: 24,
    t_lox: -181,
    vib_z: 0.03,
    v_bus: 28,
    i_act: 0,
    ...changes,
  }
  return {
    receivedUs: us,
    lost: gap,
    gap,
    values,
    frame: {
      channels: Object.values(values),
      timestamp_us: BigInt(us),
      seq_num: 0,
      valve_bitmask: 0,
      fsm_state: 1,
    },
  }
}
const allowed: Record<State, Record<string, State>> = {
  IDLE: { PRE_CHECK: 'PRE_CHECK' },
  PRE_CHECK: { PRESSURIZE: 'PRESSURIZING', ABORT: 'ABORTED' },
  PRESSURIZING: { ARM: 'ARMED', ABORT: 'ABORTED' },
  ARMED: { IGNITE: 'IGNITION', ABORT: 'ABORTED' },
  IGNITION: { CUTOFF: 'COOLDOWN', ABORT: 'ABORTED' },
  COOLDOWN: { SAFE: 'SAFE', ABORT: 'ABORTED' },
  SAFE: { RESET: 'IDLE' },
  ABORTED: { COOLDOWN: 'COOLDOWN' },
}
describe('complete command matrix', () => {
  for (const state of STATE_NAMES) {
    it.each([...COMMANDS])(`${state} / %s`, (command) => {
      expect(transition(state, command)).toBe(allowed[state][command] ?? null)
    })
  }
})

it('binds token to identity and run, rejects replacement, replay and the exact expiry', () => {
  const token = new IgnitionToken()
  const first = token.issue('alpha', 'run', 200)
  const next = token.issue('alpha', 'run', 400)
  expect(token.consume(first, 'alpha', 'run', 500)).toBe(false)
  expect(token.consume(next, 'beta', 'run', 500)).toBe(false)
  expect(token.consume(next, 'alpha', 'other', 500)).toBe(false)
  expect(token.consume(next, 'alpha', 'run', 10000399)).toBe(true)
  expect(token.consume(next, 'alpha', 'run', 10000399)).toBe(false)
  const last = token.issue('alpha', 'run', 0)
  expect(token.consume(last, 'alpha', 'run', 10000000)).toBe(false)
})

describe('sensor evidence', () => {
  const pass = (monitor: Protection, state: State, us: number) =>
    monitor.interlocks(state, us).every((check) => check.ok)
  it('uses inclusive voltage limits and a strict pre-check freshness bound', () => {
    const p = new Protection()
    expect(pass(p, 'IDLE', 0)).toBe(false)
    for (const v_bus of [22.9, 23, 29, 29.1]) {
      p.observe('IDLE', reading(0, { v_bus }))
      expect(pass(p, 'IDLE', 499999)).toBe(v_bus === 23 || v_bus === 29)
      expect(pass(p, 'IDLE', 500000)).toBe(false)
    }
  })
  it('requires cold hardware and a clean two-second history', () => {
    const p = new Protection()
    p.observe('PRE_CHECK', reading(0, { t_nozzle: 60 }))
    expect(pass(p, 'PRE_CHECK', 1)).toBe(false)
    p.observe('PRE_CHECK', reading(100, {}, 1))
    for (let i = 1; i <= 4; i++) p.observe('PRE_CHECK', reading(100 + i * 499999))
    expect(pass(p, 'PRE_CHECK', 2000099)).toBe(false)
    expect(pass(p, 'PRE_CHECK', 2000100)).toBe(true)
  })
  it('requires 1.5 s of continuous, observed pressure and checks every guard at ignition', () => {
    const p = new Protection()
    const bounds = { p_lox: 52, p_fuel: 56.5 }
    for (let i = 0; i < 4; i++) p.observe('PRESSURIZING', reading(i * 499999, bounds))
    expect(pass(p, 'PRESSURIZING', 1500000)).toBe(false)
    p.observe('PRESSURIZING', reading(1500000, { p_lox: 56.5, p_fuel: 51.5 }))
    expect(pass(p, 'PRESSURIZING', 1500000)).toBe(true)
    p.observe('ARMED', reading(1510000, { v_bus: 22 }))
    expect(pass(p, 'ARMED', 1510000)).toBe(false)
    p.observe('ARMED', reading(1520000, { p_fuel: 51.499 }))
    p.observe('ARMED', reading(1530000))
    expect(pass(p, 'ARMED', 1530000)).toBe(false)
    p.observe('ARMED', reading(1540000, {}, 1))
    expect(pass(p, 'ARMED', 1540000)).toBe(false)
  })
  it('resets the high streak across missing or normal frames and aborts on the third high sample', () => {
    const p = new Protection()
    const hot = (n: number, gap = 0) => p.observe('IGNITION', reading(n, { p_chamber: 62.1 }, gap))
    expect(hot(1)).toBeUndefined()
    expect(hot(2)).toBeUndefined()
    expect(hot(4, 1)).toBeUndefined()
    expect(p.observe('IGNITION', reading(5, { p_chamber: 62, t_nozzle: 1150 }))).toBeUndefined()
    expect(hot(6)).toBeUndefined()
    expect(hot(7)).toBeUndefined()
    expect(hot(8)).toBe('REDLINE_P_CHAMBER_OVERPRESSURE')
  })
  it('monitors temperature only when armed or ignited and LOS strictly after 500 ms', () => {
    for (const state of STATE_NAMES) {
      const p = new Protection()
      expect(p.observe(state, reading(0, { t_nozzle: 1150.01 }))).toBe(
        ['ARMED', 'IGNITION'].includes(state) ? 'REDLINE_T_NOZZLE_OVERTEMP' : undefined,
      )
      expect(p.watchdog(state, 500000)).toBe(false)
      expect(p.watchdog(state, 500001)).toBe(
        ['PRE_CHECK', 'PRESSURIZING', 'ARMED', 'IGNITION'].includes(state),
      )
    }
  })
  it('requires safe pressure and temperature before closing or resetting', () => {
    const p = new Protection()
    p.observe('COOLDOWN', reading(0, { p_chamber: 2, t_nozzle: 110 }))
    expect(pass(p, 'COOLDOWN', 1)).toBe(false)
    p.observe('COOLDOWN', reading(1, { p_chamber: 1.9, t_nozzle: 120 }))
    expect(pass(p, 'COOLDOWN', 1)).toBe(false)
    p.observe('COOLDOWN', reading(2, { p_chamber: 1.9, t_nozzle: 119.9 }))
    expect(pass(p, 'COOLDOWN', 2)).toBe(true)
  })
})
