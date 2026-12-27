import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type { AuditEntry } from '@apogee/protocol'
import type { Broadcast } from './broadcast.js'
import { ApiError } from './db.js'
import { monotonicUs } from './receiver.js'

export interface Trace {
  id: string
  run: string | null
  payload: Record<string, unknown>
}
export class Audit {
  constructor(
    private db: Pool,
    private hub: Broadcast,
  ) {}

  async attempt<T>(
    run: string | null,
    operator: string,
    type: string,
    action: (trace: Trace) => Promise<T>,
  ) {
    const begun = monotonicUs()
    const issued = new Date()
    const trace: Trace = { id: randomUUID(), run, payload: {} }
    const record = async (status: AuditEntry['ack_status'], reason: string | null) => {
      const latency = Math.round((monotonicUs() - begun) / 1000)
      const result = await this.db.query<AuditEntry>(
        `INSERT INTO command_audit_log
        (run_id,command_id,operator_id,command_type,payload,ack_status,rejection_reason,issued_at,acked_at,latency_ms)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [
          trace.run,
          trace.id,
          operator,
          type,
          trace.payload,
          status,
          reason,
          issued,
          new Date(),
          latency,
        ],
      )
      this.hub.publish({ type: 'COMMAND_AUDIT', entry: result.rows[0] })
    }
    let value: T
    try {
      // Call synchronously up to the first I/O boundary. Abort dispatch precedes audit I/O.
      value = await action(trace)
    } catch (error) {
      const isApi = error instanceof ApiError
      await record(
        isApi && error.statusCode === 504 ? 'TIMEOUT' : 'REJECTED',
        isApi ? error.message : 'INVALID_REQUEST',
      )
      throw error
    }
    await record('ACKED', null)
    return value
  }
}
