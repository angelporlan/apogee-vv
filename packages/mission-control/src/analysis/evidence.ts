import type { AuditEntry, Channel, Sample, TelemetryQuery } from '@apogee/protocol/model'
import { nearest } from './viewState'

export function detailBounds(ms: number, duration: number, width = 800) {
  const from = Math.max(0, Math.min(duration - width, Math.round(ms - width / 2)))
  return { from, to: Math.max(1, Math.min(duration, from + width)) }
}

/** Never project a future actuator state back onto a preceding time or bridge a signal loss. */
export function frameAt(frames: Sample[] | undefined, ms: number, hz: number) {
  if (!frames?.length) return
  let lo = 0,
    hi = frames.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (Number(frames[mid]?.timestamp_us) <= ms * 1000) lo = mid + 1
    else hi = mid
  }
  const frame = frames[lo - 1]
  if (frame && ms - Number(frame.timestamp_us) / 1000 <= Math.max(2, 1500 / hz)) return frame
}

export function auditAt(entries: AuditEntry[], start: number, ms: number, duration: number) {
  return entries.filter((e) => ms >= duration || Date.parse(e.issued_at) - start <= ms).toReversed()
}

/** At overview scale a cursor reads the containing bucket, not the closest bucket start. */
export function readingAt(data: TelemetryQuery | undefined, key: Channel, ms: number, hz: number) {
  if (!data) return
  const times = data.timestampsMs
  let i = nearest(times, ms)
  if (i === -1) return
  if (data.mode === 'envelope') {
    if (Number(times[i]) > ms) i--
    const values = data.series[key]
    if (!values || i < 0 || ms >= Number(times[i]) + data.bucketMs) return
    return { value: values.avg[i], min: values.min[i], max: values.max[i] }
  }
  if (Math.abs(Number(times[i]) - ms) > 1000 / hz) return
  return { value: data.series[key]?.[i], min: undefined, max: undefined }
}

export function highest(data: TelemetryQuery, key: Channel) {
  const values = data.mode === 'envelope' ? data.series[key]?.max : data.series[key]
  if (!values?.length) return
  let index = 0
  for (let i = 1; i < values.length; i++) if (Number(values[i]) > Number(values[index])) index = i
  return { value: Number(values[index]), ms: Number(data.timestampsMs[index]) }
}

export function query(id: string, from: number, to: number, channels: Channel[], align: string) {
  return `/runs/${id}/telemetry?fromMs=${from}&toMs=${to}&channels=${channels.join(',')}&buckets=1200&align=${align}`
}
