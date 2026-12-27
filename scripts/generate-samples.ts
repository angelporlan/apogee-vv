import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { CSV_COLUMNS, FSM, VALVES, toMask } from '@apogee/protocol'

export const samples = {
  'nominal-150k': 'nominal-500hz-150k.csv',
  'anomaly-spike-150k': 'hidden-spike-500hz-150k.csv',
} as const

const ignitionMs = 140000
const cutoffMs = ignitionMs + 8000
const mainFlow = toMask('V_LOX_MAIN', 'V_FUEL_MAIN', 'V_N2_PRESS')

function stateAt(ms: number) {
  if (ms < ignitionMs - 6500) return FSM.IDLE
  if (ms < ignitionMs - 4500) return FSM.PRE_CHECK
  if (ms < ignitionMs - 1500) return FSM.PRESSURIZING
  if (ms < ignitionMs) return FSM.ARMED
  if (ms < cutoffMs) return FSM.IGNITION
  if (ms < cutoffMs + 3500) return FSM.COOLDOWN
  return FSM.SAFE
}

/** Independent reference capture. A fixed seed makes both files identical outside the spike. */
export function* capture(spike: boolean) {
  let seed = 0x5ca1ab1e
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x80000000 - 1
  }
  yield `${CSV_COLUMNS.join(',')}\n`
  let block = ''
  for (let t = 0; t < 300000; t += 2) {
    const state = stateAt(t)
    const firing = state === FSM.IGNITION
    const elapsed = Math.max(0, Math.min(8000, t - ignitionMs))
    const after = Math.max(0, t - cutoffMs)
    const charge =
      (1 - Math.exp(-Math.max(0, t - ignitionMs + 4500) / 340)) * Math.exp(-after / 520)
    const x = elapsed / 130
    const combustion = (1 - (1 + x) * Math.exp(-x)) * Math.exp(-after / 95)
    const chamber = 1 + 42 * combustion + 0.002 * noise() + 0.04 * combustion * Math.sin(t * 0.115)
    const igniter = firing && elapsed < 250
    const mask = firing
      ? mainFlow | (igniter ? VALVES.IGNITER : 0)
      : state === FSM.COOLDOWN || state === FSM.PRE_CHECK
        ? VALVES.V_PURGE
        : state === FSM.PRESSURIZING
          ? VALVES.V_N2_PRESS
          : 0
    const values = [
      spike && t >= 142350 && t < 142365 ? 68.4 : chamber,
      0.7 * (chamber - 1) * 1.02 + 0.025 * noise(),
      chamber * 1.18 + 0.02 * noise(),
      1.2 + 53.3 * charge - 0.6 * combustion + 0.03 * noise(),
      1.2 + 52.8 * charge - 0.5 * combustion + 0.03 * noise(),
      198 - 5 * charge - (9 * elapsed) / 8000 + 0.1 * noise(),
      22 + 888 * (1 - Math.exp(-elapsed / 1750)) * Math.exp(-after / 1100) + 0.4 * noise(),
      22 + 1220 * (1 - Math.exp(-elapsed / 880)) * Math.exp(-after / 1300) + 0.6 * noise(),
      -182.2 + (1.6 * t) / 300000 + 0.08 * noise(),
      0.05 + combustion * (3 + 1.05 * noise()) + 0.02 * noise(),
      28 - (mask ? 0.18 : 0) + 0.04 * noise(),
      (firing ? 6.7 : mask ? 2.1 : 0.04) + (igniter ? 2.5 : 0) + 0.025 * noise(),
    ]
    block += `${[t, ...values.map((v) => v.toFixed(4)), mask, state].join(',')}\n`
    if (block.length >= 65536) {
      yield block
      block = ''
    }
  }
  if (block) yield block
}

export async function generateSamples() {
  const directory = new URL('./samples/', import.meta.url)
  await mkdir(directory, { recursive: true })
  for (const [id, name] of Object.entries(samples)) {
    await pipeline(
      capture(id === 'anomaly-spike-150k'),
      createWriteStream(new URL(name, directory)),
    )
    console.log(`${name} · 150,000 frames at 500 Hz`)
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await generateSamples()
