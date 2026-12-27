import {
  type Asset,
  type AuditEntry,
  type Run,
  type Station,
  STATE_NAMES,
  type State,
} from '@apogee/protocol/model'
import {
  Activity,
  ArrowUpRight,
  Boxes,
  Cable,
  ChevronRight,
  Clock3,
  Layers3,
  MonitorPlay,
  Play,
  RadioTower,
  Timer,
  TriangleAlert,
  Zap,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { decimal, message, post, pretty, timecode, useResource } from '../api'
import { Audit } from '../Audit'
import { Badge, Select, useNotice, useOperator } from '../components'
import { EmergencyAbort, OperationsRail } from './Commands'
import { link, useBench } from './link'
import { LivePlots } from './LivePlots'
import { Schematic } from './Schematic'

function LiveAudit({ id, connected }: { id: string | null; connected: boolean }) {
  const [version, refresh] = useState(0)
  const commands = useResource<AuditEntry[]>(
    id && connected ? `/runs/${id}/commands` : null,
    version,
  )
  const run = useResource<Run>(id && connected ? `/runs/${id}` : null, version)
  useEffect(
    () =>
      link.listen((e) => {
        if (
          (e.type === 'COMMAND_AUDIT' && e.entry.run_id === id) ||
          ((e.type === 'RUN_FINISHED' || e.type === 'VV_COMPLETED') && e.run_id === id)
        )
          refresh((v) => v + 1)
      }),
    [id],
  )
  return (
    <Audit
      entries={(commands.data ?? []).toReversed()}
      empty={
        commands.error ??
        (id
          ? 'Awaiting command acknowledgement.'
          : 'Start a demo or manual run to record command outcomes.')
      }
      extra={
        run.data && (
          <span className="audit-meta">
            {run.data.overall_verdict && <Badge value={run.data.overall_verdict} />}
            {run.data.ended_at ? (
              <Link className="link" to={`/runs/${id}`}>
                Review run <ArrowUpRight size={14} />
              </Link>
            ) : (
              <span className="micro">LIVE · {id?.slice(0, 8)}</span>
            )}
          </span>
        )
      }
    />
  )
}

function Sequence({ state }: { state: State }) {
  const current = STATE_NAMES.indexOf(state)
  return (
    <ol className="sequence" aria-label="Test sequence">
      {STATE_NAMES.slice(0, 7).map((s, i) => (
        <li
          key={s}
          aria-current={state === s ? 'step' : undefined}
          className={i < current && current < 7 ? 'done' : ''}
        >
          {i > 0 && <ChevronRight size={12} />}
          <span>{pretty(s)}</span>
        </li>
      ))}
    </ol>
  )
}

function StationMetrics({ snapshot }: { snapshot: ReturnType<typeof useBench> }) {
  const { frame, hz, fps, latency, station, connected } = snapshot
  const loss = station?.packet_loss_count ?? 0,
    crc = station?.corrupted_packet_count ?? 0
  const values = [
    { name: 'Render', val: fps || '—', unit: 'FPS', icon: MonitorPlay },
    { name: 'Ingest', val: connected ? hz : 0, unit: 'Hz', icon: Activity },
    { name: 'WS RTT', val: latency === null ? '—' : decimal(latency, 1), unit: 'ms', icon: Timer },
    {
      name: 'Frames',
      val: station?.total_frames.toLocaleString('en-US') ?? '—',
      unit: '',
      icon: Layers3,
    },
    { name: 'Dropped', val: loss, unit: '', icon: Cable, tone: loss ? 'warn' : 'good' },
    { name: 'Corrupt', val: crc, unit: '', icon: TriangleAlert, tone: crc ? 'bad' : 'good' },
    { name: 'DC bus', val: decimal(frame?.channels[10]), unit: 'V', icon: Zap },
    { name: 'Actuators', val: decimal(frame?.channels[11]), unit: 'A', icon: Boxes },
  ]
  return (
    <div className="station-metrics">
      {values.map(({ name, val, unit, icon: Icon, tone }) => (
        <div key={name}>
          <span>
            <Icon size={14} />
            {name}
          </span>
          <b className={tone}>
            {val}
            {unit && <small> {unit}</small>}
          </b>
        </div>
      ))}
    </div>
  )
}

function RunClock({ station, time }: { station: Station | undefined; time: number }) {
  const fired = station?.t0_offset_ms != null
  return (
    <span className="run-clock mono" title={fired ? 'Time from ignition' : 'Elapsed run time'}>
      <Clock3 size={15} />
      {fired ? 'T' : 'MET '}
      {timecode(station?.run_id ? time - (station.t0_offset_ms ?? 0) : 0, fired)}
    </span>
  )
}

export function Live() {
  const snapshot = useBench()
  const { frame, station, connected } = snapshot
  const operator = useOperator()
  const notify = useNotice()
  const [choice, choose] = useState('')
  const [rate, setRate] = useState<number>()
  const [starting, setStarting] = useState(false)
  const assets = useResource<Asset[]>(connected ? '/uuts' : null)
  const current = useResource<Run>(station?.run_id ? `/runs/${station.run_id}` : null)
  const defaultAsset =
    assets.data?.find((a) => a.serial_number === 'TEPREL-C-SN004') ?? assets.data?.[0]
  const selected = choice || defaultAsset?.id || ''
  const state = station?.state ?? 'IDLE'
  const occupied = state !== 'IDLE' || starting
  const requestedRate = rate ?? station?.rate ?? 100
  const guarded = station?.interlocks.some((i) => !i.ok)
  async function start(demo: boolean) {
    setStarting(true)
    try {
      await post(demo ? '/runs/demo-nominal' : '/runs/start-live', {
        uut_id: selected,
        operator_id: operator,
        sample_rate_hz: requestedRate,
      })
    } catch (error) {
      notify(pretty(message(error)), 'error')
    } finally {
      setStarting(false)
    }
  }
  const fresh = connected && station?.udp_connected
  return (
    <main className="live">
      <h1 className="visually-hidden">Live Operations</h1>
      <div className="bench-bar">
        <div className="bench-identity">
          <RadioTower size={19} />
          <strong>HIL-SIM-01</strong>
          <Badge value={state} />
        </div>
        <RunClock station={station} time={Number(frame?.timestamp_us ?? 0) / 1000} />
        <div className="bench-actions">
          <Select
            aria-label="Unit under test"
            disabled={occupied}
            value={current.data?.uut_id ?? selected}
            onChange={(e) => choose(e.target.value)}
          >
            {assets.data?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.serial_number}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Sample rate"
            disabled={occupied}
            value={occupied ? station?.rate : requestedRate}
            onChange={(e) => setRate(Number(e.target.value))}
          >
            <option value="100">100 Hz</option>
            <option value="500">500 Hz</option>
          </Select>
          <button
            className="btn primary"
            type="button"
            disabled={occupied || !fresh || guarded || !selected}
            onClick={() => void start(true)}
          >
            <Play size={15} fill="currentColor" />
            {station?.demo ? 'Demo in progress' : 'Run Nominal Demo (18s)'}
          </button>
        </div>
        <EmergencyAbort />
      </div>
      {(!fresh || station?.abort_reason || assets.error) && (
        <div className="inline-error" role="alert">
          <TriangleAlert size={16} />
          {station?.abort_reason
            ? pretty(station.abort_reason)
            : (assets.error ??
              (!connected
                ? 'WebSocket offline · Reconnecting to the station'
                : 'UDP signal lost · Last readings held'))}
        </div>
      )}
      <StationMetrics snapshot={snapshot} />
      <div className="bench-grid">
        <LivePlots frame={frame} rate={station?.rate ?? 100} />
        <Schematic frame={frame} />
        <OperationsRail
          station={station}
          connected={connected}
          start={() => void start(false)}
          busy={starting || (!selected && state === 'IDLE')}
        />
      </div>
      <Sequence state={state} />
      <LiveAudit id={station?.run_id ?? station?.last_run_id ?? null} connected={connected} />
    </main>
  )
}
