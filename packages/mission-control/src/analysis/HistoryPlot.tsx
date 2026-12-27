import {
  CHANNEL_META,
  type Annotation,
  type QualificationReport,
  type Run,
  type TelemetryQuery,
} from '@apogee/protocol/model'
import { Activity, LocateFixed, RotateCcw } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import uPlot from 'uplot'
import { decimal, timecode } from '../api'
import { fitChart } from '../plot'
import { type ViewState, origin } from './viewState'
import { highest, readingAt } from './evidence'
import { evidenceLayers, interactions, type PlotCommands } from './overlays'
import { traces } from './plotData'

interface Props {
  run: Run
  data: TelemetryQuery
  comparison: TelemetryQuery | undefined
  compareRate: number
  report: QualificationReport | undefined
  annotations: Annotation[]
  view: ViewState
  elapsed: number
  reset: () => void
  inspectPeak: (start: number, width: number) => void
  events: Omit<PlotCommands, 'cursor'>
}

export function HistoryPlot({
  run,
  data,
  comparison,
  compareRate,
  report,
  annotations,
  view,
  elapsed,
  reset,
  inspectPeak,
  events,
}: Props) {
  const node = useRef<HTMLDivElement>(null)
  const [cursor, hover] = useState<number>()
  const playhead = useRef<HTMLDivElement>(null)
  const callbacks = useRef(events)
  const epoch = origin(run, view.align)
  const visible = elapsed - epoch
  useLayoutEffect(() => {
    callbacks.current = events
  }, [events])
  useEffect(() => {
    const el = node.current
    const marker = playhead.current
    if (!el || !marker) return
    const { data: points, ...config } = traces(
      view.ch,
      data,
      run.sample_rate_hz,
      comparison,
      compareRate,
    )
    const commands: PlotCommands = {
      cursor: hover,
      seek: (t) => callbacks.current.seek(t),
      note: (t) => callbacks.current.note(t),
      zoom: (a, b) => callbacks.current.zoom(a, b),
      pick: (id) => callbacks.current.pick(id),
    }
    const chart = new uPlot(
      {
        ...config,
        width: el.clientWidth,
        height: el.clientHeight,
        padding: [16, config.axes.length > 2 ? 0 : 26, 0, 0],
        legend: { show: false },
        cursor: {
          bind: { dblclick: () => null },
          drag: { x: false, y: false, setScale: false },
          points: { show: false },
          y: false,
          lock: false,
        },
        plugins: [
          evidenceLayers({
            annotations,
            report,
            t0: run.t0_offset_ms,
            origin: epoch,
            active: view.ann,
            peak: data.mode === 'envelope' ? highest(data, 'p_chamber') : undefined,
            selectNote: commands.pick,
          }),
        ],
        hooks: {
          draw: [
            (u) => {
              marker.style.left = `${u.bbox.left / uPlot.pxRatio}px`
              marker.style.width = `${u.bbox.width / uPlot.pxRatio}px`
              marker.style.top = `${u.bbox.top / uPlot.pxRatio}px`
              marker.style.height = `${u.bbox.height / uPlot.pxRatio}px`
            },
          ],
        },
      },
      points,
      el,
    )
    chart.setScale('x', { min: view.from, max: view.to })
    const detach = interactions(chart, commands)
    const destroy = fitChart(el, chart)
    hover(undefined)
    return () => {
      detach()
      destroy()
    }
  }, [
    view,
    annotations,
    data,
    comparison,
    compareRate,
    epoch,
    run.sample_rate_hz,
    run.t0_offset_ms,
    report,
  ])
  const time = cursor ?? visible
  const peak = highest(data, 'p_chamber')
  const mode =
    data.mode === 'envelope'
      ? `ENVELOPE ${data.timestampsMs.length} buckets`
      : `RAW ${run.sample_rate_hz} Hz`
  return (
    <section className="panel history-plot">
      <header className="panel-title listing">
        <span>
          <Activity size={17} />
          Telemetry{' '}
          <span className="badge accent" data-testid="mode">
            {mode}
          </span>
        </span>
        <div className="actions">
          {peak && (
            <button
              type="button"
              className="link peak"
              onClick={() => inspectPeak(peak.ms, data.mode === 'envelope' ? data.bucketMs : 0)}
              title="Inspect maximum chamber pressure"
            >
              <LocateFixed size={14} />
              Peak {decimal(peak.value, 1)} bar
            </button>
          )}
          <button type="button" className="btn small" onClick={reset}>
            <RotateCcw size={14} />
            Reset Zoom
          </button>
        </div>
      </header>
      <div className="history-traces">
        <span className="read-time">
          {cursor == null ? 'PLAYHEAD' : 'CURSOR'}
          <b>{timecode(time, view.align === 't0')}</b>
        </span>
        {view.ch.map((key) => {
          const a = readingAt(data, key, time, run.sample_rate_hz)
          const b = readingAt(comparison, key, time, compareRate)
          const delta = a?.value != null && b?.value != null ? a.value - b.value : undefined
          const { label, color, unit } = CHANNEL_META[key]
          return (
            <span
              className="cursor-reading"
              key={key}
              title={
                a?.min != null
                  ? `Min ${decimal(a.min)} · Mean ${decimal(a.value)} · Max ${decimal(a.max)} ${unit}`
                  : label
              }
            >
              <span>
                <i className="trace" style={{ background: color }} />
                {label}
              </span>
              <b style={{ color }}>
                {decimal(a?.value)} <small>{unit}</small>
              </b>
              {comparison && (
                <small data-testid={`delta-${key}`}>
                  Δ {delta != null && delta > 0 ? '+' : ''}
                  {decimal(delta)} {unit}
                </small>
              )}
            </span>
          )
        })}
      </div>
      <div className="history-area">
        <div className="chart-area" ref={node} />
        <div className="playhead" ref={playhead}>
          <i
            hidden={visible < view.from || visible > view.to}
            style={{ left: `${((visible - view.from) * 100) / (view.to - view.from)}%` }}
          />
        </div>
        {!data.sampleCount && <span className="no-frame">No telemetry in this interval</span>}
      </div>
      <div className="chart-key">
        {data.mode === 'envelope' && (
          <span>
            <i className="band-key" />
            Min–max · mean
          </span>
        )}
        {comparison && (
          <span>
            <i className="dash-key" />
            Baseline · Δ primary − baseline
          </span>
        )}
        {!!report?.results.some((r) => r.violation_windows.length) && (
          <span>
            <i className="window-key" />
            V&amp;V excursion
          </span>
        )}
        <span className="chart-help">Drag to zoom · Click to seek · Shift + click to annotate</span>
      </div>
    </section>
  )
}
