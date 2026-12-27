import type { Run } from '@apogee/protocol/model'
import { ArrowUpRight, Files, FolderOpen, Search, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { dateUTC, timecode, useResource } from './api'
import { Badge, Blank, Select } from './components'
import { link } from './telemetry/link'

export function useArchiveRevision() {
  const [version, update] = useState(0)
  useEffect(
    () =>
      link.listen((e) => {
        if (
          e.type === 'VV_COMPLETED' ||
          e.type === 'RUN_FINISHED' ||
          (e.type === 'COMMAND_AUDIT' &&
            ['START_RUN', 'RUN_NOMINAL_DEMO', 'RESET'].includes(e.entry.command_type))
        )
          update((n) => n + 1)
      }),
    [],
  )
  return version
}

export function RunTable({ runs, compact = false }: { runs: Run[]; compact?: boolean }) {
  if (!runs.length) return <p className="empty-row">No test runs in this selection.</p>
  return (
    <div className="table-scroll">
      <table className="run-table">
        <thead>
          <tr>
            <th>Test run</th>
            {!compact && <th>Unit under test</th>}
            <th>Started · UTC</th>
            <th>Source</th>
            <th>Duration</th>
            <th>Frames</th>
            <th>V&amp;V verdict</th>
            <th aria-label="Open run" />
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id}>
              <td>
                <Link to={run.ended_at ? `/runs/${run.id}` : '/'}>{run.name}</Link>
                <div className="micro">
                  {run.id.slice(0, 8)} · {run.bench_id}
                </div>
              </td>
              {!compact && <td className="mono">{run.serial_number}</td>}
              <td className="mono">{dateUTC(run.started_at)}</td>
              <td>
                <span className="source">
                  {run.ingestion_source === 'LIVE_UDP' ? 'Live UDP' : 'Offline CSV'}{' '}
                  <small>{run.sample_rate_hz} Hz</small>
                </span>
              </td>
              <td className="mono">{timecode(run.duration_ms)}</td>
              <td className="mono">{run.total_frames.toLocaleString('en-US')}</td>
              <td>
                <Badge value={run.overall_verdict ?? (run.ended_at ? 'PENDING' : run.status)} />
                {run.abort_reason && <span className="run-aborted">ABORTED</span>}
              </td>
              <td>
                <ArrowUpRight size={15} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Runs() {
  const revision = useArchiveRevision()
  const { data: runs, error, loading } = useResource<Run[]>('/runs', revision)
  const [filter, setFilter] = useState('')
  const [verdict, setVerdict] = useState('')
  const matches = runs?.filter(
    (r) =>
      (!verdict || r.overall_verdict === verdict) &&
      [r.name, r.serial_number, r.bench_id, r.id, r.source_filename, r.firmware_version]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
  )
  return (
    <main className="archive">
      <div className="bar page-title">
        <div>
          <h1>Post-Mortem &amp; Replay</h1>
          <p>Review acquired telemetry, compare test runs and inspect qualification evidence.</p>
        </div>
        <Link to="/uuts#import" className="btn primary">
          <Upload size={15} />
          Import CSV
        </Link>
      </div>
      <section className="panel">
        <header className="panel-title listing">
          <span>
            <Files size={17} />
            Test runs <b className="count">{matches?.length ?? 0}</b>
          </span>
          <div className="actions">
            <label className="search">
              <Search size={16} />
              <input
                aria-label="Search test runs"
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Find a run, serial or bench"
              />
            </label>
            <Select
              aria-label="Filter verdict"
              value={verdict}
              onChange={(e) => setVerdict(e.target.value)}
            >
              <option value="">All verdicts</option>
              <option value="PASS">Pass</option>
              <option value="PASS_WITH_WARNINGS">Pass with warnings</option>
              <option value="FAIL">Fail</option>
            </Select>
          </div>
        </header>
        {loading || error ? (
          <Blank title={error ?? 'Loading test history'} busy={loading} />
        ) : !runs?.length ? (
          <Blank title="No recordings yet">
            <FolderOpen size={24} />
            <div className="actions">
              <Link to="/" className="btn">
                Run a demo
              </Link>
              <Link to="/uuts#import" className="btn secondary">
                Load a sample
              </Link>
            </div>
          </Blank>
        ) : (
          <RunTable runs={matches ?? []} />
        )}
      </section>
    </main>
  )
}
