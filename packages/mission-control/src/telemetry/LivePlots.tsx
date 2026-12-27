import { CHANNELS, CHANNEL_META, type Channel, type Sample } from '@apogee/protocol/model'
import { useEffect, useRef } from 'react'
import uPlot from 'uplot'
import { decimal } from '../api'
import { axis, clockAxis, fitChart } from '../plot'
import { link } from './link'

interface DisplayChannel {
  key: Channel
  name: string
  secondary?: boolean
}
interface Graph {
  title: string
  keys: DisplayChannel[]
  minSpan: number
  secondSpan?: number
}
const charts: Graph[] = [
  {
    title: 'Chamber & injector pressure',
    minSpan: 0.6,
    keys: [
      { key: 'p_chamber', name: 'Chamber' },
      { key: 'p_inj', name: 'Injector' },
    ],
  },
  {
    title: 'Tank pressures',
    minSpan: 0.7,
    secondSpan: 1.6,
    keys: [
      { key: 'p_lox', name: 'LOX' },
      { key: 'p_fuel', name: 'RP-1' },
      { key: 'p_n2', name: 'N₂', secondary: true },
    ],
  },
  {
    title: 'Thermal response',
    minSpan: 5,
    keys: [
      { key: 't_nozzle', name: 'Nozzle' },
      { key: 't_chamber', name: 'Chamber' },
    ],
  },
  {
    title: 'Thrust & axial vibration',
    minSpan: 0.4,
    secondSpan: 0.2,
    keys: [
      { key: 'thrust', name: 'Thrust' },
      { key: 'vib_z', name: 'Axial Z', secondary: true },
    ],
  },
]

function range(span: number): uPlot.Range.Function {
  return (_, lo, hi) => {
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo == null || hi == null) return [0, span]
    if (hi - lo >= span) return uPlot.rangeNum(lo, hi, 0.12, true)
    const mid = (Math.round(((lo + hi) * 5) / span) * span) / 10
    return [mid - span * 0.62, mid + span * 0.62]
  }
}

function LivePlot({
  graph,
  frame,
  rate,
}: {
  graph: Graph
  frame: Sample | undefined
  rate: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const span = useRef<HTMLSpanElement>(null)
  const { title, keys } = graph
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const secondary = keys.find((k) => k.secondary)
    const primary = keys[0]
    const capacity = link.ring.capacity / rate
    let windowSeconds = capacity
    const chart = new uPlot(
      {
        width: el.clientWidth,
        height: el.clientHeight,
        padding: [10, secondary ? 0 : 16, 0, 0],
        legend: { show: false },
        cursor: { show: false },
        scales: {
          x: { time: false },
          y: { range: range(graph.minSpan) },
          right: { range: range(graph.secondSpan ?? 1) },
        },
        axes: [
          {
            ...clockAxis,
            values: (u, splits) =>
              splits.map((v) => `${Number((v - Number(u.scales.x?.max)).toFixed(1))}s`),
            splits: (_u, _idx, _min, max, dim) => {
              const count = dim > 340 ? 5 : 3
              return Array.from(
                { length: count },
                (_, i) => max - (windowSeconds * (count - i)) / count,
              )
            },
          },
          {
            ...axis,
            stroke:
              secondary && primary ? CHANNEL_META[primary.key].color : (axis.stroke ?? '#95a5ba'),
          },
          ...(secondary
            ? [
                {
                  ...axis,
                  scale: 'right',
                  side: 1 as const,
                  stroke: CHANNEL_META[secondary.key].color,
                  grid: { show: false },
                },
              ]
            : []),
        ],
        series: [
          {},
          ...keys.map(({ key, name, secondary }) => ({
            label: name,
            stroke: CHANNEL_META[key].color,
            width: 1.65,
            scale: secondary ? 'right' : 'y',
            points: { show: false },
            pxAlign: 0,
          })),
        ],
      },
      undefined,
      el,
    )
    const destroy = fitChart(el, chart)
    let previous: Float64Array | undefined
    let data: Float64Array[] = []
    const detach = link.draw((view, now, arrival) => {
      const last = view.time[view.time.length - 1]
      if (last === undefined) return
      if (previous !== view.time) {
        data = [view.time, ...keys.map(({ key }) => view.series[key])]
        previous = view.time
        const elapsed = last - Number(view.time[0])
        const nextSpan = Math.min(capacity, elapsed < 3 ? 3 : 6 * Math.ceil(elapsed / 6))
        if (nextSpan !== windowSeconds && span.current) {
          windowSeconds = nextSpan
          span.current.textContent = `${windowSeconds} s`
        }
      }
      // Scroll the time axis smoothly between batches without generating synthetic points.
      const edge = last + Math.min(0.1, Math.max(0, now - arrival) / 1000)
      chart.batch(() => {
        chart.setData(data, false)
        chart.setScale('x', { min: edge - windowSeconds, max: edge })
      })
    })
    return () => {
      detach()
      destroy()
    }
  }, [graph, keys, rate])
  return (
    <section className="panel scope" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <span className="micro" ref={span}>
          {link.ring.capacity / rate} s
        </span>
      </header>
      <div className="readouts">
        {keys.map(({ key, name }) => {
          const meta = CHANNEL_META[key]
          const n = frame?.channels[CHANNELS.indexOf(key)]
          return (
            <div key={key} className="reading">
              <span>
                <i className="trace" style={{ background: meta.color }} />
                {name}
              </span>
              <strong style={{ color: meta.color }}>
                {decimal(n, key.startsWith('t_') || key === 'p_n2' ? 1 : 2)}{' '}
                <small>{meta.unit}</small>
              </strong>
            </div>
          )
        })}
      </div>
      <div ref={ref} className="chart-area" />
    </section>
  )
}

export function LivePlots({ frame, rate }: { frame: Sample | undefined; rate: number }) {
  return (
    <div className="scopes">
      {charts.map((graph) => (
        <LivePlot key={graph.title} graph={graph} frame={frame} rate={rate} />
      ))}
    </div>
  )
}
