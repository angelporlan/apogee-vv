import {
  CHANNELS,
  isChannel,
  type Channel,
  type Envelope,
  type Run,
  type TelemetryQuery,
  type Sample,
  type StateCode,
} from '@apogee/protocol'
import type { Pool } from 'pg'
import { z } from 'zod'
import { ApiError } from './db.js'

const millis = z.coerce.number().int().min(-604800000).max(604800000)
const querySchema = z
  .object({
    fromMs: millis.default(0),
    toMs: millis.default(300000),
    buckets: z.coerce.number().int().min(1).max(5000).default(1200),
    align: z.enum(['start', 't0']).default('start'),
    channels: z.string().max(200).default('p_chamber,t_nozzle'),
  })
  .strict()
  .refine((q) => q.toMs > q.fromMs, { message: 'Invalid telemetry interval' })

export function channelSelection(names: string): Channel[] {
  const channels = [...new Set(names.split(','))]
  if (!channels.every(isChannel)) throw new ApiError(400, 'Unknown telemetry channel')
  return channels
}
export function queryPlan(run: Run, params: unknown) {
  const q = querySchema.parse(params)
  const channels = channelSelection(q.channels)
  const span = q.toMs - q.fromMs
  const epoch = Date.parse(run.started_at) + (q.align === 't0' ? (run.t0_offset_ms ?? 0) : 0)
  const bucketMs =
    (span * run.sample_rate_hz) / 1000 <= q.buckets * 2
      ? 0
      : Math.max(1, Math.ceil(span / q.buckets))
  return {
    channels,
    bucketMs,
    epoch: new Date(epoch),
    from: new Date(epoch + q.fromMs),
    to: new Date(epoch + q.toMs),
  }
}

const frameFilter = 'FROM telemetry_frames WHERE run_id=$1 AND time >= $2 AND time <= $3'
type Point = { t_ms: number; count: number } & Record<string, number>

export async function telemetry(db: Pool, run: Run, params: unknown): Promise<TelemetryQuery> {
  const { channels, bucketMs, epoch, from, to } = queryPlan(run, params)
  const args = [run.id, from, to, epoch]
  if (!bucketMs) {
    const { rows } = await db.query<Point>(
      `SELECT (extract(epoch FROM time-$4::timestamptz)*1000)::float8 AS t_ms,${channels.join(',')}
     ${frameFilter} ORDER BY time,seq_num LIMIT 20002`,
      args,
    )
    if (rows.length > 20001)
      throw new ApiError(422, 'Irregular sampling density. Select a smaller window.')
    const series: Partial<Record<Channel, number[]>> = {}
    for (const name of channels) series[name] = rows.map((point) => Number(point[name]))
    return {
      mode: 'raw',
      timestampsMs: rows.map((point) => point.t_ms),
      sampleCount: rows.length,
      t0OffsetMs: run.t0_offset_ms,
      series,
    }
  }
  // Anchoring buckets at the requested lower limit makes bucket boundaries reproducible.
  const aggregates = channels.flatMap((name) =>
    ['min', 'avg', 'max'].map((fn) => `${fn}(${name}) AS ${name}_${fn}`),
  )
  // Group by timestamptz so only the output buckets pay for conversion to axis milliseconds.
  const bucket = "time_bucket($5::int * interval '1 millisecond',time,$2::timestamptz)"
  const { rows } = await db.query<Point>(
    `SELECT (extract(epoch FROM (${bucket} - $4::timestamptz))*1000)::float8 AS t_ms,
    count(*)::int AS count,${aggregates.join(',')}
    ${frameFilter} GROUP BY ${bucket} ORDER BY ${bucket}`,
    [...args, bucketMs],
  )
  const series: Partial<Record<Channel, Envelope>> = {}
  for (const name of channels) {
    const numbers = (suffix: string) => rows.map((row) => Number(row[`${name}_${suffix}`]))
    series[name] = { min: numbers('min'), avg: numbers('avg'), max: numbers('max') }
  }
  return {
    mode: 'envelope',
    bucketMs,
    sampleCount: rows.reduce((n, r) => n + r.count, 0),
    t0OffsetMs: run.t0_offset_ms,
    timestampsMs: rows.map((row) => row.t_ms),
    series,
  }
}

/** Replay uses actual digital states, never the valve mask of an averaged bucket. */
export async function replayFrames(db: Pool, run: Run, params: unknown): Promise<Sample[]> {
  const { fromMs, toMs } = z
    .object({ fromMs: millis.min(0), toMs: millis.min(0) })
    .strict()
    .refine((q) => q.toMs >= q.fromMs && q.toMs - q.fromMs <= 10000)
    .parse(params)
  const start = Date.parse(run.started_at)
  const { rows } = await db.query<{
    timestamp_us: string
    seq_num: string
    fsm_state: StateCode
    valve_bitmask: number
    channels: number[]
  }>(
    `SELECT (extract(epoch FROM time-$4::timestamptz)*1000000)::bigint AS timestamp_us,
   seq_num,fsm_state,(valve_bitmask::int & 65535) AS valve_bitmask,ARRAY[${CHANNELS.join(',')}] AS channels
   ${frameFilter} ORDER BY time,seq_num`,
    [run.id, new Date(start + fromMs), new Date(start + toMs), run.started_at],
  )
  return rows.map((row) => ({ ...row, seq_num: Number(row.seq_num) }))
}
