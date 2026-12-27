import { isChannel, type Channel, type Alignment } from '@apogee/protocol/model'
export interface ViewState {
  from: number
  to: number
  ch: Channel[]
  compare: string
  align: Alignment
  ann: string
}
export type Timeline = { duration_ms: number; t0_offset_ms: number | null }
export const origin = (run: Timeline, alignment: Alignment) =>
  alignment === 't0' ? (run.t0_offset_ms ?? 0) : 0
export function bounds(run: Timeline, align: Alignment) {
  const start = origin(run, align)
  return { from: start ? -start : 0, to: Math.max(1, run.duration_ms) - start }
}
const identifier = (s: string | null) =>
  s && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s) ? s : ''
const defaults: Channel[] = ['p_chamber', 'p_lox', 'vib_z']
export function readView(search: string, run: Timeline): ViewState {
  const params = new URLSearchParams(search)
  const align = params.get('align') === 't0' ? 't0' : 'start'
  const full = bounds(run, align)
  const clamp = (key: string, fallback: number) => {
    const value = params.get(key)
    if (!value || !Number.isFinite(Number(value))) return fallback
    return Math.max(full.from, Math.min(full.to, Math.round(Number(value))))
  }
  const from = clamp('from', full.from),
    to = clamp('to', full.to)
  const ch = [...new Set((params.get('ch') ?? '').split(',').filter(isChannel))]
  return {
    ...(to > from ? { from, to } : full),
    align,
    ch: ch.length ? ch : [...defaults],
    compare: identifier(params.get('compare')),
    ann: identifier(params.get('ann')),
  }
}
export function encodeView(v: ViewState) {
  const p = new URLSearchParams({
    from: String(Math.round(v.from)),
    to: String(Math.round(v.to)),
    ch: v.ch.join(','),
  })
  if (v.compare) p.set('compare', v.compare)
  p.set('align', v.align)
  if (v.ann) p.set('ann', v.ann)
  return `?${p.toString().replaceAll('%2C', ',')}`
}
export function realign(v: ViewState, run: Timeline, align: Alignment): ViewState {
  const shift = origin(run, v.align) - origin(run, align)
  return { ...v, align, from: v.from + shift, to: v.to + shift }
}
export function nearest(values: ArrayLike<number>, target: number) {
  let lo = 0,
    hi = values.length - 1
  if (hi < 0) return -1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (Number(values[mid]) < target) lo = mid + 1
    else hi = mid
  }
  return lo > 0 && target - Number(values[lo - 1]) <= Number(values[lo]) - target ? lo - 1 : lo
}
