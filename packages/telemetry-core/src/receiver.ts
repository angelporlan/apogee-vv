import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import {
  CHANNELS,
  FSM,
  STATE_NAMES,
  decodeFrame,
  readings,
  type Integrity,
  type Readings,
  type TelemetryFrame,
} from '@apogee/protocol'
import type { Pool } from 'pg'
import { frameColumns, transaction, wordToSigned, type Capture } from './db.js'

export const monotonicUs = () => Number(process.hrtime.bigint() / 1000n)

export class SequenceTracker {
  private previous: TelemetryFrame | undefined
  private corruptSinceLast = 0
  readonly counters: Integrity = {
    total_frames: 0,
    corrupted_packet_count: 0,
    packet_loss_count: 0,
  }

  consume(bytes: Buffer, live: boolean) {
    const decoded = decodeFrame(bytes)
    if (
      !decoded.ok ||
      !STATE_NAMES[decoded.frame.fsm_state] ||
      !decoded.frame.channels.every(Number.isFinite) ||
      decoded.frame.timestamp_us > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      this.counters.corrupted_packet_count++
      this.corruptSinceLast++
      return
    }
    const frame = decoded.frame
    // Idle beacons and run data can cross in flight during a start or stop handshake.
    if (live === (frame.fsm_state === FSM.IDLE)) return
    if (this.previous && frame.timestamp_us <= this.previous.timestamp_us) return
    const gap = this.previous
      ? (frame.seq_num - this.previous.seq_num - 1) >>> 0
      : live
        ? frame.seq_num
        : 0
    if (gap > 0x7fffffff) return
    const lost = Math.max(0, gap - this.corruptSinceLast)
    this.counters.packet_loss_count += lost
    this.counters.total_frames++
    this.previous = frame
    this.corruptSinceLast = 0
    return { frame, lost, gap }
  }
}

const bulkInsert = `INSERT INTO telemetry_frames (${frameColumns})
 SELECT $2::timestamptz+elapsed_us*interval '1 microsecond',$1::uuid,seq_num,fsm_state,${CHANNELS.join(',')},mask
 FROM unnest($3::bigint[],$4::bigint[],$5::smallint[],${CHANNELS.map((_, i) => `$${6 + i}::real[]`).join(',')},$18::smallint[])
 AS f(elapsed_us,seq_num,fsm_state,${CHANNELS.join(',')},mask)`

export async function persistBatch(
  db: Pool,
  capture: Capture,
  frames: TelemetryFrame[],
  counters: Integrity,
) {
  await transaction(db, async (client) => {
    if (frames.length)
      await client.query(bulkInsert, [
        capture.id,
        new Date(capture.start),
        frames.map((f) => Number(f.timestamp_us)),
        frames.map((f) => f.seq_num),
        frames.map((f) => f.fsm_state),
        ...CHANNELS.map((_, i) => frames.map((f) => f.channels[i])),
        frames.map((f) => wordToSigned(f.valve_bitmask)),
      ])
    await client.query(
      `UPDATE test_runs SET total_frames=$2,packet_loss_count=$3,corrupted_packet_count=$4
    WHERE id=$1`,
      [
        capture.id,
        counters.total_frames,
        counters.packet_loss_count,
        counters.corrupted_packet_count,
      ],
    )
  })
}

export interface Observation {
  frame: TelemetryFrame
  values: Readings
  receivedUs: number
  lost: number
  gap: number
}

export class TelemetryLink {
  private readonly socket = createSocket('udp4')
  private tracker = new SequenceTracker()
  private capture: Capture | null = null
  private queue: TelemetryFrame[] = []
  private tail = Promise.resolve()
  private failure: Error | undefined
  private pending = 0
  private timer: NodeJS.Timeout | undefined
  private lastCorrupted = 0
  latest: Observation | undefined

  constructor(
    private db: Pool,
    private observe: (sample: Observation) => void,
    private alert: (error: Error) => void,
  ) {}

  get counters() {
    return { ...this.tracker.counters }
  }
  get runId() {
    return this.capture?.id ?? null
  }
  get ageMs() {
    return this.latest ? (monotonicUs() - this.latest.receivedUs) / 1000 : Infinity
  }

  async listen(port: number, host = '0.0.0.0') {
    this.socket.on('message', this.receive)
    this.socket.bind(port, host)
    await once(this.socket, 'listening')
    this.socket.on('error', this.alert)
    this.timer = setInterval(() => this.flush(), 150)
    return this.socket.address().port
  }

  begin(capture: Capture) {
    if (this.capture) throw Error('Live capture already active')
    this.capture = capture
    this.tracker = new SequenceTracker()
    this.lastCorrupted = 0
    this.failure = undefined
  }

  private receive = (bytes: Buffer) => {
    const receivedUs = monotonicUs()
    // A simulator restart can reset its idle beacon clock. Never resync an active run this way.
    if (!this.capture && this.ageMs > 500) this.tracker = new SequenceTracker()
    const sample = this.tracker.consume(bytes, Boolean(this.capture))
    if (!sample) return
    const observation = { ...sample, values: readings(sample.frame.channels), receivedUs }
    this.latest = observation
    this.observe(observation)
    if (!this.capture || this.failure) return
    this.queue.push(sample.frame)
    if (this.queue.length >= 500) this.flush()
  }

  private flush() {
    const capture = this.capture
    const counters = this.counters
    if (
      !capture ||
      this.failure ||
      (!this.queue.length && this.lastCorrupted === counters.corrupted_packet_count)
    )
      return
    if (this.pending >= 32) {
      this.failure = new Error('Telemetry persistence queue saturated')
      this.alert(this.failure)
      return
    }
    this.lastCorrupted = counters.corrupted_packet_count
    const batch = this.queue
    this.queue = []
    this.pending++
    this.tail = this.tail
      .then(async () => {
        if (!this.failure) await persistBatch(this.db, capture, batch, counters)
      })
      .catch((error: Error) => {
        this.failure = error
        this.alert(error)
      })
      .finally(() => {
        this.pending--
      })
  }

  async finish() {
    this.flush()
    const integrity = this.counters
    this.capture = null
    this.queue = []
    this.tracker = new SequenceTracker()
    this.latest = undefined
    await this.tail
    if (this.failure) throw this.failure
    return integrity
  }
  async close() {
    clearInterval(this.timer)
    this.socket.close()
    await this.finish()
  }
}
