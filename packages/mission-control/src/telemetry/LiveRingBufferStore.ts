import { CHANNELS, type Channel, type Sample } from '@apogee/protocol/model'

export interface SeriesView {
  time: Float64Array
  series: Record<Channel, Float64Array>
}
function allocate(size: number): SeriesView {
  return {
    time: new Float64Array(size),
    series: Object.fromEntries(
      CHANNELS.map((c) => [c, new Float64Array(size)]),
    ) as SeriesView['series'],
  }
}

/** The writer owns fixed arrays. A reusable linear view handles the wrap once for all charts. */
export class LiveRingBufferStore {
  private readonly ring: SeriesView
  private readonly scratch: SeriesView
  private next = 0
  private used = 0
  private cached: SeriesView | undefined
  version = 0
  latest: Sample | undefined
  constructor(readonly capacity = 3000) {
    if (!Number.isInteger(capacity) || capacity <= 0) throw RangeError('Capacity must be positive')
    this.ring = allocate(capacity)
    this.scratch = allocate(capacity)
  }
  get size() {
    return this.used
  }
  clear() {
    this.next = 0
    this.used = 0
    this.cached = undefined
    this.latest = undefined
    this.version++
  }
  append(sample: Sample) {
    const seconds = Number(sample.timestamp_us) / 1e6
    if (
      !Number.isFinite(seconds) ||
      sample.channels.length !== CHANNELS.length ||
      !sample.channels.every(Number.isFinite)
    )
      return false
    if (this.latest && seconds <= Number(this.latest.timestamp_us) / 1e6) return false
    this.ring.time[this.next] = seconds
    for (const [index, name] of CHANNELS.entries())
      this.ring.series[name][this.next] = Number(sample.channels[index])
    this.used = Math.min(this.used + 1, this.capacity)
    this.next = (this.next + 1) % this.capacity
    this.latest = sample
    this.cached = undefined
    this.version++
    return true
  }
  view(): SeriesView {
    if (this.cached) return this.cached
    const ordered = (source: Float64Array, target: Float64Array) => {
      if (this.used < this.capacity || this.next === 0) return source.subarray(0, this.used)
      target.set(source.subarray(this.next))
      target.set(source.subarray(0, this.next), this.capacity - this.next)
      return target
    }
    const series = {} as SeriesView['series']
    for (const name of CHANNELS)
      series[name] = ordered(this.ring.series[name], this.scratch.series[name])
    this.cached = { time: ordered(this.ring.time, this.scratch.time), series }
    return this.cached
  }
}
