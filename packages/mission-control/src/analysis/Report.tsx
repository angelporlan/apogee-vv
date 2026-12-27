import type { QualificationReport, RequirementResult, Run } from '@apogee/protocol/model'
import { ArrowUpRight, Download, FileCheck2, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { dateUTC, decimal, message, post, timecode } from '../api'
import { Badge, Blank, useNotice } from '../components'

function value(n: number | null, unit: string) {
  if (n == null) return 'No evidence'
  if (unit === 'ratio') return `${decimal(n * 100, 3)}%`
  return `${Number(n.toFixed(3))} ${unit}`
}
interface Props {
  run: Run
  report: QualificationReport | undefined
  error: string | undefined
  jump: (item: RequirementResult) => void
  refresh: () => void
}
export function Report({ run, report, error, jump, refresh }: Props) {
  const notify = useNotice()
  const [working, setWorking] = useState(false)
  async function evaluate() {
    setWorking(true)
    try {
      await post(`/runs/${run.id}/vv-evaluate`, {})
      refresh()
    } catch (err) {
      notify(message(err), 'error')
    } finally {
      setWorking(false)
    }
  }
  return (
    <section className="panel report">
      <header className="panel-title listing">
        <span>
          <FileCheck2 size={17} />
          Qualification Report {report && <Badge value={report.overall_verdict} />}
        </span>
        <div className="actions">
          <button
            type="button"
            className="link"
            disabled={working || !run.ended_at}
            onClick={() => void evaluate()}
          >
            <RefreshCw size={14} className={working ? 'spin' : ''} />
            {working ? 'Evaluating…' : 'Re-evaluate'}
          </button>
          {report && (
            <a href={`/api/runs/${run.id}/vv-report.pdf`} className="btn small" download>
              <Download size={15} />
              Download Qualification Report (PDF)
            </a>
          )}
        </div>
      </header>
      {!report ? (
        <Blank title={error ?? 'Evaluating raw evidence'} busy={!error} />
      ) : (
        <>
          <div className="report-info">
            <div>
              <strong>{report.spec_id}</strong>
              <span>Issued {dateUTC(report.generated_at)} UTC</span>
              <span>
                UUT at issue <Badge value={report.qualification_status} />
              </span>
            </div>
            <div className="mono digest">
              SHA-256 <code>{report.spec_sha256}</code>
            </div>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Requirement</th>
                  <th>Severity</th>
                  <th>Result</th>
                  <th>Measured</th>
                  <th>Limit</th>
                  <th>Margin</th>
                  <th>First excursion · {run.t0_offset_ms === null ? 'start' : 'T-0'}</th>
                </tr>
              </thead>
              <tbody>
                {report.results.map((r) => {
                  const first = r.first_violation_t_ms
                  const action = first !== null
                  return (
                    <tr key={r.id} className={action ? 'jump-row' : ''}>
                      <td>
                        {action ? (
                          <button
                            type="button"
                            onClick={() => jump(r)}
                            aria-label={`Inspect ${r.id}`}
                            className="link mono"
                          >
                            {r.id}
                            <ArrowUpRight size={13} />
                          </button>
                        ) : (
                          <span className="mono">{r.id}</span>
                        )}
                        <div className="result-title">{r.title}</div>
                      </td>
                      <td className="micro">{r.severity}</td>
                      <td>
                        <Badge value={r.status} />
                      </td>
                      <td className="mono">{value(r.measured_value, r.unit)}</td>
                      <td className="mono">≤ {value(r.threshold, r.unit)}</td>
                      <td className={`mono ${r.status === 'FAIL' ? 'bad' : ''}`}>
                        {r.margin_pct == null ? '—' : `${decimal(r.margin_pct, 1)}%`}
                      </td>
                      <td className="mono">
                        {first == null ? '—' : timecode(first, run.t0_offset_ms !== null)}
                        {action && r.status === 'PASS' && (
                          <div className="tolerated">Within allowance</div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <details className="spec">
            <summary>Frozen requirements · YAML</summary>
            <pre>{report.spec_yaml}</pre>
          </details>
        </>
      )}
    </section>
  )
}
