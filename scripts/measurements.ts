import assert from 'node:assert/strict'
import { CHANNELS, type TelemetryQuery } from '@apogee/protocol'

export const rate = 500
export const frameCount = 30 * rate
export type Sends = (number | null)[]
export interface Seen {
  emittedUs: number
  pressure: number
}

function timestamp(value: unknown): number {
  assert(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    'Missing or invalid clock sample',
  )
  return value
}

/** Nearest rank. Reject a broken observation instead of silently discarding it. */
export function percentiles(values: number[]) {
  assert(
    values.length > 0 && values.every((v) => Number.isFinite(v) && v >= 0),
    'Invalid timing series',
  )
  const sorted = [...values].sort((a, b) => a - b)
  const rank = (p: number) => sorted[Math.ceil((sorted.length * p) / 100) - 1] as number
  return { p50: rank(50), p95: rank(95), p99: rank(99) }
}

export function delivery(sends: Sends, frames: Map<number, Seen>, count = frameCount) {
  // Frame N is the right boundary of [0,N). Using N-1 would measure one interval too few.
  const boundary = timestamp(sends[count])
  const spanUs = boundary - timestamp(sends[0])
  assert(spanUs > 0, 'Invalid UDP interval')
  const latency: number[] = []
  const rows = ['seq_num,send_us,emitted_us']
  let previous = 0
  for (let seq = 0; seq < count; seq++) {
    const sent = timestamp(sends[seq])
    const emitted = timestamp(frames.get(seq)?.emittedUs)
    assert(
      previous <= sent && sent <= boundary && sent <= emitted,
      `Clock mismatch at sequence ${seq}`,
    )
    latency.push((emitted - sent) / 1000)
    rows.push(`${seq},${sent},${emitted}`)
    previous = sent
  }
  const samples = count * CHANNELS.length
  return {
    csv: `${rows.join('\n')}\n`,
    stats: {
      frames: count,
      samples,
      boundarySendUs: boundary,
      spanUs,
      samplesPerSecond: (samples * 1e6) / spanUs,
      latencyMs: percentiles(latency),
    },
  }
}

export function abortTiming(
  sends: Sends,
  frames: Map<number, Seen>,
  payload: Record<string, unknown>,
) {
  assert.equal(payload.reason, 'REDLINE_P_CHAMBER_OVERPRESSURE')
  const seq = timestamp(payload.trigger_seq)
  const pressureBar = [seq - 3, seq - 2, seq - 1, seq].map((i) => {
    const pressure = frames.get(i)?.pressure
    assert(
      typeof pressure === 'number' && Number.isFinite(pressure),
      `Missing pressure at sequence ${i}`,
    )
    return pressure
  })
  assert(
    pressureBar.every((p, i) => (i === 0 ? p <= 62 : p > 62)),
    'Expected the third consecutive high pressure to trigger',
  )
  const sent = timestamp(sends[seq])
  const received = timestamp(payload.trigger_received_us)
  const state = timestamp(payload.state_us)
  const dispatch = timestamp(payload.dispatched_us)
  const ack = timestamp(payload.sim_ack_us)
  const db = timestamp(payload.db_confirmed_us)
  assert(
    sent <= received && received <= state && state <= dispatch && dispatch <= ack && dispatch <= db,
    'Out-of-order abort clocks',
  )
  const ms = (event: number) => (event - sent) / 1000
  return {
    triggerSeq: seq,
    pressureBar,
    clockUs: { sent, received, state, dispatch, ack, db },
    receiveMs: ms(received),
    stateMs: ms(state),
    dispatchMs: ms(dispatch),
    ackMs: ms(ack),
    dbMs: ms(db),
  }
}

export function checkEnvelope(query: TelemetryQuery) {
  assert.equal(query.mode, 'envelope')
  assert.equal(query.sampleCount, 150000)
  assert.equal(query.bucketMs, 250)
  assert.equal(query.timestampsMs.length, 1200)
  const pressure = query.series.p_chamber
  assert(pressure && pressure.max.length === 1200 && query.series.t_nozzle?.avg.length === 1200)
  const peakBar = Math.max(...pressure.max)
  const index = pressure.max.indexOf(peakBar)
  const bucketStartMs = query.timestampsMs[index]
  const meanBar = pressure.avg[index]
  assert.equal(bucketStartMs, 142250)
  assert(
    Math.abs(peakBar - 68.4) < 0.0001 && meanBar !== undefined && meanBar < 45,
    'Pressure excursion lost in downsampling',
  )
  return { peakBar, meanBar, bucketStartMs }
}

export function checkRaw(query: TelemetryQuery) {
  assert.equal(query.mode, 'raw')
  const pressure = query.series.p_chamber
  assert(pressure && pressure.length === query.timestampsMs.length)
  const spike = query.timestampsMs.filter((_, i) => Math.abs((pressure[i] ?? 0) - 68.4) < 0.0001)
  assert.deepEqual(spike, [142350, 142352, 142354, 142356, 142358, 142360, 142362, 142364])
  return spike
}
