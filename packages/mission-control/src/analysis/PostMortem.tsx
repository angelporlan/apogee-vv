import {
  CHANNEL_META,
  CHANNELS,
  STATE_NAMES,
  type Annotation,
  type AuditEntry,
  type Channel,
  type QualificationReport,
  type RequirementResult,
  type Run,
  type TelemetryQuery,
} from '@apogee/protocol/model'
import {
  ArrowLeft,
  Check,
  Copy,
  GitCompareArrows,
  ListFilter,
  NotebookPen,
  ShieldAlert,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { dateUTC, pretty, timecode, useResource } from '../api'
import { Audit } from '../Audit'
import { Badge, Blank, Dialog, Select, useNotice } from '../components'
import { useArchiveRevision } from '../Runs'
import { Schematic } from '../telemetry/Schematic'
import { Annotations, type Draft } from './Annotations'
import { auditAt, detailBounds, highest, query } from './evidence'
import { HistoryPlot } from './HistoryPlot'
import { Replay, useReplay } from './Replay'
import { Report } from './Report'
import { bounds, encodeView, origin, readView, realign, type ViewState } from './viewState'

const noNotes: Annotation[] = []
function CopyLink() {
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState('')
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(false), 2400)
      return () => clearTimeout(timer)
    }
  }, [copied])
  async function copy() {
    const url = window.location.href
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setManual(url)
    }
  }
  return (
    <>
      <button type="button" className="btn secondary" onClick={() => void copy()}>
        {copied ? (
          <>
            <Check size={15} />
            Link copied
          </>
        ) : (
          <>
            <Copy size={15} />
            Copy Deep Link
          </>
        )}
      </button>
      {manual && (
        <Dialog title="Copy Deep Link" onClose={() => setManual('')}>
          <div className="form">
            <label>
              Share this exact view
              <textarea readOnly value={manual} onFocus={(e) => e.target.select()} />
            </label>
          </div>
        </Dialog>
      )}
    </>
  )
}

function Channels({ view, update }: { view: ViewState; update: (v: Partial<ViewState>) => void }) {
  const [open, show] = useState(false)
  function toggle(c: Channel) {
    const next = view.ch.includes(c) ? view.ch.filter((v) => v !== c) : [...view.ch, c]
    if (next.length) update({ ch: next })
  }
  return (
    <>
      <button className="btn" type="button" onClick={() => show(true)}>
        <ListFilter size={16} />
        Channels <b className="count">{view.ch.length}</b>
      </button>
      {open && (
        <Dialog title="Visible channels" onClose={() => show(false)}>
          <div className="form">
            <div className="channel-grid">
              {CHANNELS.map((c) => (
                <label key={c}>
                  <input
                    type="checkbox"
                    checked={view.ch.includes(c)}
                    disabled={view.ch.length === 1 && view.ch[0] === c}
                    onChange={() => toggle(c)}
                  />
                  <i className="trace" style={{ background: CHANNEL_META[c].color }} />
                  {CHANNEL_META[c].label} <small>{CHANNEL_META[c].unit}</small>
                </label>
              ))}
            </div>
            <p className="subtle">
              Each unit uses its own scale. The first two unit scales have visible axes. All values
              appear in the cursor legend.
            </p>
            <button type="button" className="btn primary" onClick={() => show(false)}>
              Done
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}

export function PostMortem() {
  const { runId } = useParams()
  const version = useArchiveRevision()
  const {
    data: run,
    error,
    loading,
  } = useResource<Run>(`/runs/${encodeURIComponent(runId ?? '')}`, version)
  if (!run?.ended_at)
    return (
      <main>
        <Blank
          busy={loading}
          title={error ?? (loading ? 'Loading test run' : 'Acquisition in progress')}
        >
          {!loading && (
            <Link to={run ? '/' : '/runs'}>
              {run ? 'Open Live Operations' : 'Back to test runs'}
            </Link>
          )}
        </Blank>
      </main>
    )
  return <RunAnalysis key={run.id} run={run} version={version} />
}

function RunAnalysis({ run, version }: { run: Run; version: number }) {
  const notify = useNotice()
  const navigate = useNavigate()
  const { search } = useLocation()
  const view = useMemo(() => readView(search, run), [search, run])
  const canonical = encodeView(view)
  useEffect(() => {
    if (search !== canonical)
      void navigate({ search: canonical }, { replace: true, preventScrollReset: true })
  }, [canonical, search, navigate])
  function update(patch: Partial<ViewState>) {
    void navigate(
      { search: encodeView({ ...view, ...patch }) },
      { replace: true, preventScrollReset: true },
    )
  }
  const [revision, reload] = useState(0)
  const [noteRevision, reloadNotes] = useState(0)
  const [draft, setDraft] = useState<Draft>()
  const runs = useResource<Run[]>('/runs', version)
  const commandLog = useResource<AuditEntry[]>(`/runs/${run.id}/commands`, version)
  const notes = useResource<Annotation[]>(`/runs/${run.id}/annotations`, noteRevision)
  const report = useResource<QualificationReport>(`/runs/${run.id}/vv-report`, version + revision)
  const epoch = origin(run, view.align)
  const full = bounds(run, view.align)
  const player = useReplay(run, view.from + epoch, view.to + epoch)
  const main = useResource<TelemetryQuery>(query(run.id, view.from, view.to, view.ch, view.align))
  const baseline = runs.data?.find((r) => r.id === view.compare)
  const comparison = useResource<TelemetryQuery>(
    view.compare ? query(view.compare, view.from, view.to, view.ch, view.align) : null,
  )
  const top = useRef<HTMLDivElement>(null)
  const peakTarget = useRef(false)
  const restored = useRef('')
  const actualNotes = notes.data ?? noNotes
  const active = actualNotes.find((n) => n.id === view.ann)
  const seek = player.seek
  useEffect(() => {
    if (!view.ann) {
      restored.current = ''
      return
    }
    if (active && restored.current !== active.id) {
      restored.current = active.id
      if (active.t_start_ms >= view.from + epoch && active.t_start_ms <= view.to + epoch)
        seek(active.t_start_ms)
    }
  }, [view.ann, active, view.from, view.to, epoch, seek])
  function zoom(from: number, to: number) {
    const first = Math.max(full.from, Math.round(from))
    const last = Math.min(full.to, Math.round(to))
    if (first >= last) return
    seek(first + epoch)
    update({ from: first, to: last })
  }
  function detail(ms: number) {
    const target = detailBounds(ms, run.duration_ms)
    return { from: target.from - epoch, to: target.to - epoch }
  }
  useEffect(() => {
    if (peakTarget.current && main.data) {
      peakTarget.current = false
      const peak = highest(main.data, 'p_chamber')
      if (peak) seek(peak.ms + epoch)
    }
  }, [main.data, seek, epoch])
  function inspectPeak(start: number, width: number) {
    const range = detailBounds(
      start + epoch + Math.floor(width / 2),
      run.duration_ms,
      Math.max(800, width + 2),
    )
    peakTarget.current = width > 0
    seek(start + epoch)
    update({ from: range.from - epoch, to: range.to - epoch, ann: '' })
  }
  function jump(item: RequirementResult) {
    if (item.first_violation_t_ms === null) return
    const ms = Math.max(0, Math.round(item.first_violation_t_ms + (run.t0_offset_ms ?? 0)))
    const related: Channel = item.id === 'REQ-THERM-01' ? 't_nozzle' : 'p_chamber'
    seek(ms)
    update({
      ...detail(ms),
      ch: view.ch.includes(related) ? view.ch : [related, ...view.ch],
      ann: '',
    })
    top.current?.scrollIntoView({ block: 'start' })
  }
  function select(id: string, note?: Annotation) {
    const target = note ?? actualNotes.find((n) => n.id === id)
    if (!target) {
      update({ ann: '' })
      return
    }
    seek(target.t_start_ms)
    const outside = target.t_start_ms < player.from || target.t_start_ms > player.to
    update({ ann: id, ...(outside ? detail(target.t_start_ms) : {}) })
  }
  function chooseBaseline(value: string) {
    const other = runs.data?.find((r) => r.id === value)
    const align = other
      ? run.t0_offset_ms != null && other.t0_offset_ms != null
        ? 't0'
        : 'start'
      : view.align
    if (other && align === 'start')
      notify('An ignition epoch is missing. Comparing from run start.')
    update({ ...realign(view, run, align), compare: value })
  }
  const edit = (value: Draft | undefined) => {
    if (value) seek(value.ms)
    setDraft(value)
  }
  const audit = auditAt(
    commandLog.data ?? [],
    Date.parse(run.started_at),
    player.ms,
    run.duration_ms,
  )
  return (
    <main className="analysis">
      <div className="bar run-breadcrumb">
        <Link to="/runs" className="link">
          <ArrowLeft size={15} />
          Test runs
        </Link>
        <span className="mono">{run.id}</span>
      </div>
      <div className="bar run-heading">
        <div>
          <div className="actions">
            <h1>{run.name}</h1>
            <Badge value={report.data?.overall_verdict ?? run.status} />
          </div>
          <div className="run-line">
            <Link to={`/uuts?unit=${run.uut_id}`}>{run.serial_number}</Link>
            <span>{run.bench_id}</span>
            <span>{run.firmware_version}</span>
            <span>
              {pretty(run.ingestion_source)} · {run.sample_rate_hz} Hz
            </span>
            <span>{dateUTC(run.started_at)} UTC</span>
          </div>
        </div>
        <div className="actions">
          <button className="btn" type="button" onClick={() => edit({ ms: player.ms })}>
            <NotebookPen size={15} />
            Add Annotation
          </button>
          <CopyLink />
        </div>
      </div>
      {run.abort_reason && (
        <p className="inline-error">
          <ShieldAlert size={16} />
          ABORTED · {pretty(run.abort_reason)}
        </p>
      )}
      <div className="review-tools" ref={top}>
        <Channels view={view} update={update} />
        <div className="segmented">
          <button
            type="button"
            aria-pressed={view.align === 'start'}
            onClick={() => update(realign(view, run, 'start'))}
          >
            Run start
          </button>
          <button
            type="button"
            aria-pressed={view.align === 't0'}
            onClick={() => update(realign(view, run, 't0'))}
          >
            T-0
          </button>
        </div>
        <div className="compare-select">
          <GitCompareArrows size={16} />
          <Select
            aria-label="Compare with Run"
            value={view.compare}
            onChange={(e) => chooseBaseline(e.target.value)}
          >
            <option value="">Compare with Run…</option>
            {runs.data
              ?.filter((r) => r.id !== run.id && r.ended_at)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} · {r.serial_number} · {r.id.slice(0, 8)}
                </option>
              ))}
          </Select>
        </div>
        <span className="mono interval">
          {timecode(view.from, view.align === 't0')} – {timecode(view.to, view.align === 't0')}
        </span>
      </div>
      {view.align === 't0' && (run.t0_offset_ms === null || baseline?.t0_offset_ms === null) && (
        <p className="warn">Missing T-0. The affected recording uses its start time.</p>
      )}
      {comparison.error && (
        <p className="inline-error">Comparison unavailable · {comparison.error}</p>
      )}
      {view.compare && comparison.data?.sampleCount === 0 && (
        <p className="warn">The baseline contains no samples in this interval.</p>
      )}
      {runs.error && <p className="inline-error">{runs.error}</p>}
      <div className="review-grid">
        <div className="review-col">
          {main.data ? (
            <HistoryPlot
              run={run}
              view={view}
              data={main.data}
              comparison={comparison.data}
              compareRate={baseline?.sample_rate_hz ?? run.sample_rate_hz}
              report={report.data}
              annotations={actualNotes}
              elapsed={player.ms}
              inspectPeak={inspectPeak}
              reset={() => zoom(full.from, full.to)}
              events={{
                zoom,
                seek: (t) => seek(t + epoch),
                note: (t) => edit({ ms: t + epoch }),
                pick: select,
              }}
            />
          ) : (
            <div className="panel history-plot">
              <Blank title={main.error ?? 'Querying telemetry'} busy={main.loading}>
                {main.error && (
                  <button type="button" className="btn" onClick={() => zoom(full.from, full.to)}>
                    Reset Zoom
                  </button>
                )}
              </Blank>
            </div>
          )}
          <Replay
            player={player}
            t0={run.t0_offset_ms}
            epoch={epoch}
            relative={view.align === 't0'}
          />
        </div>
        <div className="replay-side">
          <Schematic frame={player.frame} historical />
          <div className="frame-state">
            <span className="mono">
              {player.frame
                ? `SEQ ${player.frame.seq_num.toLocaleString('en-US')}`
                : player.loading
                  ? 'Loading frame'
                  : 'No frame at this instant'}
            </span>
            {player.frame && <Badge value={STATE_NAMES[player.frame.fsm_state] ?? 'UNKNOWN'} />}
          </div>
        </div>
      </div>
      <div className="evidence-stats">
        <span>
          Visible frames <b>{main.data?.sampleCount.toLocaleString('en-US') ?? '—'}</b>
        </span>
        <span>
          Total frames <b>{run.total_frames.toLocaleString('en-US')}</b>
        </span>
        <span>
          Dropped <b>{run.packet_loss_count}</b>
        </span>
        <span>
          Corrupt <b>{run.corrupted_packet_count}</b>
        </span>
        <span>
          Ignition <b>{run.t0_offset_ms == null ? 'Not detected' : timecode(run.t0_offset_ms)}</b>
        </span>
        <span>
          Duration <b>{timecode(run.duration_ms)}</b>
        </span>
      </div>
      <Report
        run={run}
        report={report.data}
        error={report.error}
        jump={jump}
        refresh={() => reload((n) => n + 1)}
      />
      <div className="review-logs">
        <Annotations
          run={run}
          notes={actualNotes}
          epoch={epoch}
          active={view.ann}
          ms={player.ms}
          edit={edit}
          draft={draft}
          select={select}
          refresh={() => reloadNotes((n) => n + 1)}
          error={notes.error}
        />
        <Audit
          entries={audit}
          start={Date.parse(run.started_at)}
          extra={<span className="micro">Through {timecode(player.ms)}</span>}
          empty={
            commandLog.error ??
            (run.ingestion_source === 'OFFLINE_CSV'
              ? 'Offline recording · No command journal.'
              : 'No commands issued by this instant.')
          }
        />
      </div>
    </main>
  )
}
