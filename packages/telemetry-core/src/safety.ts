import { randomUUID } from 'node:crypto'
import {
  NEXT_COMMAND,
  type State,
  type AbortReason,
  type Command,
  type Interlock,
} from '@apogee/protocol'
import type { Observation } from './receiver.js'

const destinations: Record<Command, State> = {
  PRE_CHECK: 'PRE_CHECK',
  PRESSURIZE: 'PRESSURIZING',
  ARM: 'ARMED',
  IGNITE: 'IGNITION',
  CUTOFF: 'COOLDOWN',
  SAFE: 'SAFE',
  RESET: 'IDLE',
  ABORT: 'ABORTED',
  COOLDOWN: 'COOLDOWN',
}
export const monitored = (state: State) =>
  state === 'PRE_CHECK' || state === 'PRESSURIZING' || state === 'ARMED' || state === 'IGNITION'
export function transition(state: State, command: Command): State | null {
  if (command === 'ABORT') return monitored(state) || state === 'COOLDOWN' ? 'ABORTED' : null
  return NEXT_COMMAND[state] === command ? destinations[command] : null
}

export class IgnitionToken {
  private grant: { value: string; operator: string; runId: string; expires: number } | undefined
  issue(operator: string, runId: string, nowUs: number) {
    const value = randomUUID()
    this.grant = { value, operator, runId, expires: nowUs + 10_000_000 }
    return value
  }
  consume(value: string | undefined, operator: string, runId: string, nowUs: number) {
    const grant = this.grant
    if (
      !grant ||
      grant.operator !== operator ||
      grant.runId !== runId ||
      grant.value !== value ||
      nowUs >= grant.expires
    )
      return false
    this.clear()
    return true
  }
  clear() {
    this.grant = undefined
  }
}

const between = (value: number | undefined, low: number, high: number) =>
  value !== undefined && value >= low && value <= high
export class Protection {
  private high = 0
  private tanksSince: number | undefined
  private lastGap = -Infinity
  private last: Observation | undefined

  resetRun() {
    this.high = 0
    this.tanksSince = undefined
    this.lastGap = -Infinity
  }

  observe(state: State, sample: Observation): AbortReason | undefined {
    const { receivedUs, values, gap } = sample
    if (gap || (this.last && receivedUs - this.last.receivedUs > 500000)) {
      this.lastGap = receivedUs
      this.tanksSince = undefined
      this.high = 0
    }
    this.last = sample
    if (
      (state === 'PRESSURIZING' || state === 'ARMED') &&
      between(values.p_lox, 52, 56.5) &&
      between(values.p_fuel, 51.5, 56.5)
    ) {
      this.tanksSince ??= receivedUs
    } else this.tanksSince = undefined
    if (state !== 'ARMED' && state !== 'IGNITION') {
      this.high = 0
      return
    }
    this.high = values.p_chamber > 62 ? this.high + 1 : 0
    if (values.t_nozzle > 1150) return 'REDLINE_T_NOZZLE_OVERTEMP'
    if (this.high >= 3) return 'REDLINE_P_CHAMBER_OVERPRESSURE'
  }

  watchdog(state: State, nowUs: number) {
    return monitored(state) && (!this.last || nowUs - this.last.receivedUs > 500000)
  }

  interlocks(state: State, nowUs: number): Interlock[] {
    const v = this.last?.values
    const fresh = {
      key: 'LINK',
      label: 'UDP age < 500 ms',
      ok: Boolean(this.last && nowUs - this.last.receivedUs < 500000),
    }
    const bus = { key: 'BUS', label: 'DC bus · 23–29 V', ok: between(v?.v_bus, 23, 29) }
    const cold = { key: 'COLD', label: 'Nozzle < 60 °C', ok: Boolean(v && v.t_nozzle < 60) }
    const clean = {
      key: 'CLEAN',
      label: 'No frame gaps · 2 s',
      ok: nowUs - this.lastGap >= 2000000,
    }
    const tanks = [
      { key: 'LOX', label: 'LOX · 52–56.5 bar', ok: between(v?.p_lox, 52, 56.5) },
      { key: 'FUEL', label: 'RP-1 · 51.5–56.5 bar', ok: between(v?.p_fuel, 51.5, 56.5) },
      {
        key: 'DWELL',
        label: 'Both tanks stable · 1.5 s',
        ok:
          this.tanksSince !== undefined &&
          Boolean(this.last && this.last.receivedUs - this.tanksSince >= 1500000),
      },
    ]
    switch (state) {
      case 'IDLE':
        return [fresh, bus]
      case 'PRE_CHECK':
        return [fresh, cold, clean]
      case 'PRESSURIZING':
        return [fresh, ...tanks]
      case 'ARMED':
        return [fresh, bus, cold, clean, ...tanks]
      case 'COOLDOWN':
      case 'SAFE':
        return [
          fresh,
          { key: 'CHAMBER', label: 'Chamber < 2 bar', ok: Boolean(v && v.p_chamber < 2) },
          { key: 'NOZZLE', label: 'Nozzle < 120 °C', ok: Boolean(v && v.t_nozzle < 120) },
        ]
      case 'IGNITION':
      case 'ABORTED':
        return []
    }
  }
}
