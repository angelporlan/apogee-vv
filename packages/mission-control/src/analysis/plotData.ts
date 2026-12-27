import { CHANNEL_META, type Channel, type TelemetryQuery } from '@apogee/protocol/model'
import uPlot from 'uplot'
import { axis, clockAxis } from '../plot'

/** One shared scale per physical unit. A gap marker breaks the trace across missing evidence. */
export function traces(
  channels: Channel[],
  primary: TelemetryQuery,
  rate: number,
  comparison: TelemetryQuery | undefined,
  compareRate: number,
) {
  const series: uPlot.Series[] = [{}]
  const bands: uPlot.Band[] = []
  const scales: uPlot.Scales = { x: { time: false } }
  const axes: uPlot.Axis[] = [
    {
      ...clockAxis,
      size: 27,
      space: 87,
      values: (_u, values) => values.map((t) => `${Number((t / 1000).toFixed(3))}s`),
    },
  ]
  const units = new Map<string, string>()
  for (const key of channels) {
    const { unit, color } = CHANNEL_META[key]
    if (units.has(unit)) continue
    const scale = units.size === 0 ? 'y' : `scale-${units.size}`
    units.set(unit, scale)
    scales[scale] = { auto: true }
    if (units.size <= 2)
      axes.push({
        ...axis,
        scale,
        size: 53,
        space: 36,
        side: units.size === 1 ? 3 : 1,
        stroke: color,
        grid: units.size === 1 ? { stroke: '#263245', width: 1 } : { show: false },
        values: (_u, values) => values.map((v) => String(Number(v.toPrecision(5)))),
      })
  }
  function table(data: TelemetryQuery, hz: number, baseline: boolean): uPlot.AlignedData {
    const t = data.timestampsMs
    const period = data.mode === 'envelope' ? data.bucketMs : 1000 / hz
    const x: number[] = []
    const indices: number[] = []
    for (const [i, ms] of t.entries()) {
      if (i > 0 && ms - Number(t[i - 1]) > 1.5 * period) {
        x.push(Number(t[i - 1]) + period)
        indices.push(-1)
      }
      x.push(ms)
      indices.push(i)
    }
    const columns: uPlot.AlignedData = [x]
    const add = (values: number[], line: uPlot.Series) => {
      columns.push(indices.map((i) => (i < 0 ? null : Number(values[i]))))
      series.push(line)
      return series.length - 1
    }
    // Draw the first selected channel on top to keep a short peak legible.
    for (const key of channels.toReversed()) {
      const { color, label, unit } = CHANNEL_META[key]
      const base = { label, scale: units.get(unit) ?? 'y', spanGaps: false }
      const line: uPlot.Series = {
        ...base,
        stroke: baseline ? `${color}cb` : color,
        width: baseline ? 1.6 : 2,
        ...(baseline ? { dash: [6, 5] } : {}),
        points: {
          show: data.mode === 'raw' && t.length <= 450,
          size: t.length < 110 ? 5 : 3,
          fill: color,
          width: 0,
        },
      }
      if (data.mode === 'envelope') {
        const values = data.series[key]
        if (!values) continue
        const edge = { ...base, width: 1, stroke: `${color}80`, points: { show: false } }
        const high = add(values.max, edge)
        const low = add(values.min, { ...edge })
        bands.push({ series: [high, low], fill: `${color}${baseline ? '1c' : '3d'}` })
        add(values.avg, line)
      } else {
        const values = data.series[key]
        if (values) add(values, line)
      }
    }
    return columns
  }
  const primaryTable = table(primary, rate, false)
  const data = comparison?.sampleCount
    ? uPlot.join([primaryTable, table(comparison, compareRate, true)])
    : primaryTable
  return { series, axes, scales, bands, data }
}
