import { setImmediate } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type {
  Qualification,
  QualificationReport,
  Readings,
  Run,
  AuditEntry,
  Asset,
} from '@apogee/protocol'
import {
  Evaluation,
  parseSpecification,
  qualificationPdf,
  qualification,
  type Specification,
} from '@apogee/vv-engine'
import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { getRun } from './archive.js'
import type { Broadcast } from './broadcast.js'
import { ApiError, transaction } from './db.js'

async function readEvidence(client: PoolClient, run: Run, spec: Specification) {
  const { rows } = await client.query<{ cutoff: number | null }>(
    `SELECT (extract(epoch FROM min(time)-$2::timestamptz)*1000)::float8 AS cutoff
    FROM telemetry_frames WHERE run_id=$1 AND fsm_state IN (5,6,7) AND time >= $3`,
    [run.id, run.started_at, run.t0_ignition_at],
  )
  const engine = new Evaluation(spec, { ...run, meco_offset_ms: rows[0]?.cutoff ?? null })
  const channels = [
    ...new Set(spec.requirements.flatMap((rule) => ('channel' in rule ? [rule.channel] : []))),
  ]
  // Column names come only from the strict protocol enum in the frozen YAML parser.
  const projection = channels.map((name) => `,${name}`).join('')
  await client.query(
    `DECLARE vv_input NO SCROLL CURSOR FOR
    SELECT (extract(epoch FROM time-$2::timestamptz)*1000)::float8 AS elapsed_ms,seq_num${projection}
    FROM telemetry_frames WHERE run_id=$1 ORDER BY time,seq_num`,
    [run.id, run.started_at],
  )
  for (;;) {
    const { rows } = await client.query<
      Partial<Readings> & { elapsed_ms: number; seq_num: string }
    >('FETCH FORWARD 2048 FROM vv_input')
    for (const row of rows)
      engine.push({ elapsed_ms: row.elapsed_ms, seq_num: Number(row.seq_num), values: row })
    if (rows.length < 2048) break
  }
  await client.query('CLOSE vv_input')
  return engine.finish()
}

async function evaluate(db: Pool, id: string): Promise<QualificationReport> {
  const run = await getRun(db, id)
  if (!run.ended_at) throw new ApiError(409, 'Run has not finished acquisition')
  return transaction(db, async (client) => {
    const original = (
      await client.query<QualificationReport>('SELECT * FROM vv_reports WHERE run_id=$1', [id])
    ).rows[0]
    const yaml =
      original?.spec_yaml ??
      (
        await client.query<{ spec_yaml: string }>(
          'SELECT spec_yaml FROM specification_snapshots WHERE spec_sha256=$1',
          [run.spec_sha256],
        )
      ).rows[0]?.spec_yaml
    if (!yaml) throw new ApiError(409, 'Acquisition specification unavailable')
    const spec = parseSpecification(yaml)
    if (spec.id !== run.spec_id || spec.sha256 !== run.spec_sha256)
      throw new ApiError(409, 'Specification digest mismatch')
    const result = await readEvidence(client, run, spec)
    if (
      original?.qualification_status &&
      original.overall_verdict === result.overall_verdict &&
      isDeepStrictEqual(original.results, result.results)
    )
      return original

    const unit = (
      await client.query<{ qualification_status: Qualification }>(
        'SELECT qualification_status FROM hardware_assets WHERE id=$1 FOR UPDATE',
        [run.uut_id],
      )
    ).rows[0]
    if (!unit) throw new ApiError(404, 'Unit under test not found')
    const disposition = qualification(unit.qualification_status, result.overall_verdict)
    await client.query('UPDATE hardware_assets SET qualification_status=$1 WHERE id=$2', [
      disposition,
      run.uut_id,
    ])
    const stored = await client.query<QualificationReport>(
      `INSERT INTO vv_reports
    (run_id,uut_id,overall_verdict,spec_id,spec_sha256,spec_yaml,results,qualification_status)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (run_id) DO UPDATE SET overall_verdict=EXCLUDED.overall_verdict,
    results=EXCLUDED.results,qualification_status=EXCLUDED.qualification_status,generated_at=now()
    RETURNING *`,
      [
        id,
        run.uut_id,
        result.overall_verdict,
        spec.id,
        spec.sha256,
        spec.yaml,
        JSON.stringify(result.results),
        disposition,
      ],
    )
    const report = stored.rows[0]
    if (!report) throw Error('Qualification report was not persisted')
    return report
  })
}

/** A single asynchronous reader bounds database pressure. Committed runs are the recovery queue. */
export class QualificationWorker {
  private jobs = new Map<string, Promise<QualificationReport>>()
  private tail = Promise.resolve()
  constructor(
    private db: Pool,
    private hub: Broadcast,
  ) {}

  async initialize(specs: Map<string, Specification>) {
    for (const spec of specs.values()) {
      await this.db.query(
        `INSERT INTO specification_snapshots (spec_sha256,spec_id,spec_yaml)
       VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [spec.sha256, spec.id, spec.yaml],
      )
    }
    const unfinished = await this.db.query<{
      id: string
    }>(`SELECT id FROM test_runs WHERE ended_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM vv_reports v WHERE v.run_id=test_runs.id) ORDER BY ended_at`)
    for (const { id } of unfinished.rows) this.schedule(id)
  }
  schedule(id: string): Promise<QualificationReport> {
    const previous = this.jobs.get(id)
    if (previous) return previous
    const job = this.tail.then(async () => {
      await setImmediate()
      return evaluate(this.db, id)
    })
    this.jobs.set(id, job)
    this.tail = job
      .then(
        (report) => {
          this.hub.publish({
            type: 'VV_COMPLETED',
            run_id: id,
            overall_verdict: report.overall_verdict,
            qualification_status: report.qualification_status,
          })
        },
        (error) => {
          console.error('Qualification failed', id, error)
          this.hub.publish({
            type: 'ALERT',
            run_id: id,
            message: 'Qualification failed. Evidence retained for retry.',
          })
        },
      )
      .finally(() => {
        this.jobs.delete(id)
      })
    return job
  }

  async report(id: string) {
    z.uuid().parse(id)
    const job = this.jobs.get(id)
    if (job) return job
    const result = await this.db.query<QualificationReport>(
      'SELECT * FROM vv_reports WHERE run_id=$1',
      [id],
    )
    if (!result.rows[0]) throw new ApiError(404, 'Qualification report not available')
    return result.rows[0]
  }
  drain() {
    return this.tail
  }
}

export function registerQualification(app: FastifyInstance, db: Pool, worker: QualificationWorker) {
  type ByRun = { Params: { id: string } }
  app.get<ByRun>('/api/runs/:id/vv-report', (req) => worker.report(req.params.id))
  app.get<ByRun>('/api/runs/:id/vv-report.pdf', async (req, reply) => {
    const run = await getRun(db, req.params.id)
    const report = await worker.report(run.id)
    const asset = (
      await db.query<Asset>(
        'SELECT serial_number,part_type,revision FROM hardware_assets WHERE id=$1',
        [run.uut_id],
      )
    ).rows[0]
    if (!asset) throw new ApiError(404, 'Unit under test not found')
    const audit = (
      await db.query<AuditEntry>(
        'SELECT * FROM command_audit_log WHERE run_id=$1 ORDER BY issued_at,id',
        [run.id],
      )
    ).rows
    const pdf = await qualificationPdf({ run, report, asset, audit })
    return reply
      .type('application/pdf')
      .header('Content-Disposition', `attachment; filename="apogee-vv-${run.id}.pdf"`)
      .send(pdf)
  })
  app.post<ByRun>('/api/runs/:id/vv-evaluate', async (req) => {
    const run = await getRun(db, req.params.id)
    if (!run.ended_at) throw new ApiError(409, 'Run has not finished acquisition')
    return worker.schedule(run.id)
  })
}
