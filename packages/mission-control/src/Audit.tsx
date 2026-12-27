import type { AuditEntry } from '@apogee/protocol/model'
import { ScrollText } from 'lucide-react'
import type { ReactNode } from 'react'
import { pretty, timecode } from './api'
import { Badge } from './components'

export function Audit({
  entries,
  extra,
  start,
  empty = 'No commands recorded for this run.',
}: {
  entries: AuditEntry[]
  extra?: ReactNode
  start?: number
  empty?: string
}) {
  return (
    <section className="panel audit">
      <header className="panel-title">
        <span>
          <ScrollText size={16} />
          Command audit <b className="count">{entries.length}</b>
        </span>
        {extra}
      </header>
      {entries.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{start === undefined ? 'Issued · UTC' : 'Elapsed'}</th>
                <th>Command</th>
                <th>Operator</th>
                <th>Outcome</th>
                <th>Latency</th>
                <th>Detail</th>
                <th>Command ID</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.command_id}>
                  <td className="mono" title={e.issued_at}>
                    {start === undefined
                      ? e.issued_at.slice(11, 23)
                      : timecode(Date.parse(e.issued_at) - start)}
                  </td>
                  <td className="mono strong">{e.command_type}</td>
                  <td>{e.operator_id}</td>
                  <td>
                    <Badge value={e.ack_status} />
                  </td>
                  <td className="mono">{e.latency_ms} ms</td>
                  <td>
                    {pretty(
                      String(
                        e.rejection_reason ??
                          e.payload.reason ??
                          e.payload.fault ??
                          e.payload.serial_number ??
                          '—',
                      ),
                    )}
                  </td>
                  <td className="mono subtle" title={e.command_id}>
                    {e.command_id.slice(0, 8)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty-row">{empty}</p>
      )}
    </section>
  )
}
