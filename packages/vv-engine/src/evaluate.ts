import {
  CHANNEL_META,
  type Integrity,
  type Qualification,
  type Readings,
  type RequirementResult,
  type Verdict,
  type Violation,
} from '@apogee/protocol'
import type { Rule, Specification } from './specification.js'

export interface Evidence {
  elapsed_ms: number
  seq_num: number
  values: Partial<Readings>
}
export interface Context extends Integrity {
  sample_rate_hz: number
  t0_offset_ms: number | null
  meco_offset_ms: number | null
}

export function verdict(results: RequirementResult[]): Verdict {
  if (!results.length || results.some((r) => r.status === 'FAIL' && r.severity === 'CRITICAL'))
    return 'FAIL'
  return results.some((r) => r.status === 'FAIL') ? 'PASS_WITH_WARNINGS' : 'PASS'
}
export function qualification(previous: Qualification, outcome: Verdict): Qualification {
  return previous === 'QUARANTINED' || outcome === 'FAIL' ? 'QUARANTINED' : 'QUALIFIED'
}

const round = (v: number) => Math.round(v * 1e9) / 1e9
class RuleAccumulator {
  private value: number | null = null
  private previous: { t: number; y: number } | undefined
  private windows: Violation[] = []
  private bandDuration = 0
  private observed = false
  private observedEnd = -Infinity
  private lastSequence = -1
  private lost = 0
  private readonly period: number
  constructor(
    private rule: Rule,
    private context: Context,
  ) {
    this.period = 1000 / context.sample_rate_hz
  }

  private excursion(from: number, to: number, peak: number, center?: number) {
    const last = this.windows.at(-1)
    if (last && from <= last.to_t_ms + 1e-6) {
      last.to_t_ms = Math.max(last.to_t_ms, to)
      if (
        center === undefined
          ? peak > last.peak_value
          : Math.abs(peak - center) > Math.abs(last.peak_value - center)
      )
        last.peak_value = peak
    } else this.windows.push({ from_t_ms: from, to_t_ms: to, peak_value: peak })
  }

  private get bandEnd() {
    const r = this.rule
    if (r.type !== 'steady_state_band') throw Error('Expected band requirement')
    const { meco_offset_ms: meco, t0_offset_ms: t0 } = this.context
    return meco === null || t0 === null
      ? r.window.to_ms
      : Math.min(r.window.to_ms, meco - t0 - r.before_meco_ms)
  }

  read(point: Evidence, until: number) {
    const r = this.rule
    const ref = this.context.t0_offset_ms
    const t = point.elapsed_ms - (ref ?? 0)
    // Clip a zero-order hold to one nominal period. Do not invent evidence over a lost packet.
    const end = Math.min(until - (ref ?? 0), t + this.period)
    if (r.type === 'packet_loss_ratio') {
      const gap = (point.seq_num - this.lastSequence - 1) >>> 0
      this.lastSequence = point.seq_num
      if (gap) {
        this.lost += gap
        if (this.context.total_frames && this.lost / this.context.total_frames > r.max_ratio)
          this.excursion(t - gap * this.period, t, this.lost / this.context.total_frames)
      }
      return
    }
    const y = point.values[r.channel]
    if (y === undefined || !Number.isFinite(y))
      throw Error(`Missing finite observation for ${r.channel}`)
    if (r.type === 'max_threshold') {
      this.value = this.value === null ? y : Math.max(this.value, y)
      if (y > r.limit) this.excursion(t, end, y)
      return
    }
    if (ref === null) return
    if (r.type === 'steady_state_band') {
      this.observedEnd = Math.max(this.observedEnd, end)
      const from = Math.max(t, r.window.from_ms),
        to = Math.min(end, this.bandEnd)
      if (from >= to) return
      this.observed = true
      if (y < r.min || y > r.max) {
        this.bandDuration += to - from
        this.excursion(from, to, y, (r.min + r.max) / 2)
      }
      return
    }
    if (t < r.window.from_ms || t > r.window.to_ms) return
    if (r.type === 'rise_time') {
      this.observed = true
      this.observedEnd = t
      if (this.value === null && y >= r.target_value) this.value = t
      return
    }
    if (this.previous) {
      const rate = round(((y - this.previous.y) * 1000) / (t - this.previous.t))
      this.value = this.value === null ? rate : Math.max(this.value, rate)
      if (rate > r.max_delta_per_sec) this.excursion(this.previous.t, t, rate)
    }
    this.previous = { t, y }
  }

  result(): RequirementResult {
    const r = this.rule
    let threshold: number, unit: string
    switch (r.type) {
      case 'rise_time': {
        threshold = r.max_duration_ms
        unit = 'ms'
        if (
          this.observed &&
          (this.value === null || this.value > threshold) &&
          this.observedEnd >= threshold
        )
          this.excursion(threshold, this.value ?? this.observedEnd, this.value ?? this.observedEnd)
        break
      }
      case 'steady_state_band':
        threshold = r.max_violation_ms
        unit = 'ms'
        this.value =
          this.observed && this.observedEnd >= this.bandEnd ? round(this.bandDuration) : null
        break
      case 'max_threshold':
        threshold = r.limit
        unit = CHANNEL_META[r.channel].unit
        break
      case 'max_rate_of_change':
        threshold = r.max_delta_per_sec
        unit = `${CHANNEL_META[r.channel].unit}/s`
        break
      case 'packet_loss_ratio':
        threshold = r.max_ratio
        unit = 'ratio'
        this.value = this.context.total_frames
          ? (this.context.packet_loss_count + this.context.corrupted_packet_count) /
            this.context.total_frames
          : null
        break
    }
    const value = this.value
    return {
      id: r.id,
      title: r.title,
      severity: r.severity,
      status: value !== null && value <= threshold ? 'PASS' : 'FAIL',
      measured_value: value,
      threshold,
      unit,
      margin_pct:
        value === null || threshold === 0 ? null : round(((threshold - value) * 100) / threshold),
      first_violation_t_ms: this.windows[0]?.from_t_ms ?? null,
      violation_windows: this.windows,
    }
  }
}

/** Streaming, ordered input. Memory scales with requirements and disjoint violation windows. */
export class Evaluation {
  private previous: Evidence | undefined
  private readonly rules: RuleAccumulator[]
  private count = 0
  constructor(
    spec: Specification,
    private context: Context,
  ) {
    if (!Number.isFinite(context.sample_rate_hz) || context.sample_rate_hz <= 0)
      throw Error('Invalid sample rate')
    this.rules = spec.requirements.map((rule) => new RuleAccumulator(rule, context))
  }
  push(point: Evidence) {
    if (
      !Number.isFinite(point.elapsed_ms) ||
      (this.previous && point.elapsed_ms <= this.previous.elapsed_ms)
    )
      throw Error('Evidence must be strictly time-ordered')
    if (this.previous) for (const r of this.rules) r.read(this.previous, point.elapsed_ms)
    this.previous = point
    this.count++
  }
  finish() {
    if (this.count !== this.context.total_frames)
      throw Error('Evidence count differs from committed frame count')
    if (this.previous) {
      for (const r of this.rules)
        r.read(this.previous, this.previous.elapsed_ms + 1000 / this.context.sample_rate_hz)
      this.previous = undefined
    }
    const results = this.rules.map((rule) => rule.result())
    return { results, overall_verdict: verdict(results) }
  }
}
