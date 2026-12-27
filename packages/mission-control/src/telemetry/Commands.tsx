import { NEXT_COMMAND, type Fault, type Station } from '@apogee/protocol/model'
import {
  CheckCircle2,
  CircleX,
  Droplets,
  Gauge,
  LockKeyhole,
  OctagonX,
  Play,
  RadioTower,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  Unplug,
  Zap,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { message, post, pretty } from '../api'
import { useNotice, useOperator } from '../components'
import { link } from './link'

const scenarios = [
  { fault: 'LOX_LEAK', label: 'LOX Leak', icon: Droplets },
  { fault: 'CHAMBER_SPIKE', label: 'Chamber Spike → Auto-Abort', icon: Gauge },
  { fault: 'UDP_DROP_15', label: '15% UDP Drop + CRC', icon: RadioTower },
  { fault: 'LOSS_OF_SIGNAL', label: 'Loss of Signal 3s', icon: Unplug },
] as const

export function EmergencyAbort() {
  const operator = useOperator()
  const notify = useNotice()
  const abort = useCallback(() => {
    const run = link.read().station?.run_id
    // This request has its own path. It must not be queued behind a pending sequence command.
    void post('/commands', {
      operator_id: operator,
      run_id: run ?? undefined,
      command: 'ABORT',
    }).catch((error) => notify(pretty(message(error)), 'error'))
  }, [operator, notify])
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.repeat && link.read().station?.run_id) {
        event.preventDefault()
        abort()
      }
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [abort])
  return (
    <button
      type="button"
      className="btn danger"
      onClick={abort}
      aria-keyshortcuts="Escape"
      aria-label="EMERGENCY ABORT"
    >
      <OctagonX size={18} />
      EMERGENCY ABORT <kbd>ESC</kbd>
    </button>
  )
}

export function OperationsRail({
  station,
  connected,
  start,
  busy,
}: {
  station: Station | undefined
  connected: boolean
  start: () => void
  busy: boolean
}) {
  const operator = useOperator()
  const notify = useNotice()
  const [working, setWorking] = useState(false)
  const [grant, setGrant] = useState<{
    run: string
    operator: string
    value: string
    expires: number
  }>()
  const state = station?.state ?? 'IDLE'
  const next = NEXT_COMMAND[state]
  const run = station?.run_id
  const identity = { operator_id: operator, run_id: run ?? undefined }
  const interlocks = station?.interlocks ?? []
  const ready = connected && station && interlocks.every((i) => i.ok)
  const locked = working || busy || !connected || !station
  const countdown = grant ? (grant.expires - performance.now()) / 1000 : 0
  const token =
    state === 'ARMED' && grant?.operator === operator && grant.run === run && countdown > 0
      ? grant.value
      : undefined
  const isScripted = (station?.demo || station?.abort_reason) && state !== 'IGNITION'
  const action =
    state === 'IDLE'
      ? 'Start Manual Run'
      : state === 'ARMED'
        ? token
          ? `CONFIRM IGNITION · ${countdown.toFixed(1)} s`
          : 'Arm Ignition Token'
        : state === 'IGNITION'
          ? 'Cutoff · MECO'
          : pretty(next)
  const allowed =
    ready &&
    !locked &&
    !isScripted &&
    (state === 'IDLE' || Boolean(run) || state === 'SAFE') &&
    !(state === 'SAFE' && run)
  const canFault = Boolean(
    run && !station?.abort_reason && !locked && state !== 'SAFE' && state !== 'COOLDOWN',
  )
  async function send(path: string, body: object) {
    setWorking(true)
    const begun = performance.now()
    try {
      const reply = await post<{ token?: string; expires_in_ms: number }>(path, {
        ...identity,
        ...body,
      })
      if (reply.token && run)
        setGrant({ run, operator, value: reply.token, expires: begun + reply.expires_in_ms })
    } catch (error) {
      notify(pretty(message(error)), 'error')
    } finally {
      setWorking(false)
    }
  }
  function advance() {
    if (state === 'IDLE') return start()
    if (state === 'ARMED' && !token) return void send('/commands/arm-token', {})
    setGrant(undefined)
    void send('/commands', { command: next, token })
  }
  const inject = (fault: Fault) => void send('/faults/inject', { fault })
  return (
    <div className="control-rail">
      <section className="panel control">
        <header className="panel-title">
          <span>
            <ShieldCheck size={17} />
            Interlocks
          </span>
          <span className={`micro ${ready ? 'good' : 'warn'}`}>{ready ? 'READY' : 'HOLD'}</span>
        </header>
        <div className="control-content">
          <div className="between">
            <span className="subtle">Next command</span>
            <strong className="mono">{next}</strong>
          </div>
          <div className="checks">
            {interlocks.map((i) => (
              <div key={i.key}>
                {i.ok && connected ? (
                  <CheckCircle2 size={15} className="good" />
                ) : (
                  <CircleX size={15} className="bad" />
                )}
                {i.label}
              </div>
            ))}
            {!interlocks.length && (
              <div>
                {station ? (
                  <>
                    <ShieldCheck size={16} className="good" />
                    No blocking interlocks
                  </>
                ) : (
                  'Waiting for station status'
                )}
              </div>
            )}
            {state === 'IGNITION' && (
              <div className="redlines">
                <span>Chamber redline</span>
                <b>62 bar × 3</b>
                <span>Nozzle redline</span>
                <b>1,150 °C</b>
              </div>
            )}
          </div>
          <button
            type="button"
            className={`btn wide ${token ? 'confirm' : state === 'IGNITION' ? 'cutoff' : 'secondary'}`}
            disabled={!allowed}
            onClick={advance}
          >
            {isScripted ? (
              <>
                <SlidersHorizontal size={15} />
                Automatic sequence
              </>
            ) : (
              <>
                {state === 'ARMED' ? (
                  token ? (
                    <Zap size={16} />
                  ) : (
                    <LockKeyhole size={15} />
                  )
                ) : (
                  <Play size={14} />
                )}{' '}
                {action}
              </>
            )}
          </button>
        </div>
      </section>
      <section className="panel faults">
        <header className="panel-title">
          <span>
            <TriangleAlert size={16} />
            HIL Fault Injection
          </span>
          <button
            className="link"
            type="button"
            disabled={!canFault || !station?.faults.length}
            onClick={() => void send('/faults/clear', {})}
          >
            Clear
          </button>
        </header>
        <div className="fault-list">
          {scenarios.map(({ label, fault, icon: Icon }) => {
            const armed = fault !== 'CHAMBER_SPIKE' || state === 'ARMED' || state === 'IGNITION'
            const active = station?.faults.includes(fault)
            return (
              <button
                type="button"
                key={fault}
                className={`btn fault ${active ? 'active' : ''}`}
                title={
                  !armed
                    ? 'Available in ARMED or IGNITION'
                    : !canFault
                      ? 'Start a test run first'
                      : label
                }
                disabled={!canFault || !armed || active}
                onClick={() => inject(fault)}
              >
                <Icon size={16} />
                {label}
                {active && <i className="dot warn" />}
              </button>
            )
          })}
        </div>
      </section>
    </div>
  )
}
