import { expect, it } from 'vitest'
import { CHANNELS, type Sample } from '@apogee/protocol/model'
import { LiveRingBufferStore } from '../src/telemetry/LiveRingBufferStore'

function frame(i: number): Sample {
  return {
    seq_num: i,
    fsm_state: 4,
    timestamp_us: String(i * 2000),
    valve_bitmask: 3,
    channels: CHANNELS.map((_, j) => i + j),
  }
}
it('retains the newest 3,000 frames in chronological order through multiple wraps', () => {
  const store = new LiveRingBufferStore()
  for (let i = 0; i < 6305; i++) store.append(frame(i))
  const view = store.view()
  expect(view).toBe(store.view())
  expect(store.size).toBe(3000)
  expect(view.time).toBeInstanceOf(Float64Array)
  expect(view.time[0]).toBe(6.61)
  expect(view.time.at(-1)).toBe(12.608)
  for (const [j, key] of CHANNELS.entries()) {
    expect(view.series[key]).toBeInstanceOf(Float64Array)
    expect(view.series[key][0]).toBe(3305 + j)
    expect(view.series[key].at(-1)).toBe(6304 + j)
  }
  const buffer = view.series.thrust.buffer
  store.append(frame(6305))
  expect(store.view().series.thrust.buffer).toBe(buffer)
})
it('refuses incomplete, non-finite, stale and duplicate packets, then resets the clock', () => {
  const ring = new LiveRingBufferStore(2)
  expect(ring.view().time).toHaveLength(0)
  expect(ring.append(frame(1))).toBe(true)
  expect(ring.append(frame(0))).toBe(false)
  expect(ring.append(frame(1))).toBe(false)
  expect(ring.append({ ...frame(2), channels: [0] })).toBe(false)
  expect(ring.append({ ...frame(2), channels: Array(12).fill(NaN) })).toBe(false)
  ring.clear()
  expect(ring.append(frame(0))).toBe(true)
  expect(ring.view().series.thrust[0]).toBe(1)
})
