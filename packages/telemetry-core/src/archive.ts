import { ANNOTATION_TYPES, ASSET_TYPES, CHANNELS, type Asset, type Run } from '@apogee/protocol'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { ApiError, label } from './db.js'
import { replayFrames, telemetry } from './query.js'

const runSelection = `SELECT r.*,r.total_frames::float8 AS total_frames,h.serial_number,v.overall_verdict,
 round(extract(epoch FROM COALESCE(r.ended_at,now())-r.started_at)*1000)::float8 AS duration_ms,
 round(extract(epoch FROM r.t0_ignition_at-r.started_at)*1000)::float8 AS t0_offset_ms
 FROM test_runs r JOIN hardware_assets h ON h.id=r.uut_id LEFT JOIN vv_reports v ON v.run_id=r.id`

async function runs(db: Pool, filter: { id?: string; uut?: string } = {}): Promise<Run[]> {
  const where = filter.id ? 'WHERE r.id=$1' : filter.uut ? 'WHERE r.uut_id=$1' : ''
  const { rows } = await db.query<Run>(
    `${runSelection} ${where} ORDER BY r.started_at DESC,r.id`,
    where ? [filter.id ?? filter.uut] : [],
  )
  return rows.map((run) => ({
    ...run,
    started_at: new Date(run.started_at).toISOString(),
    ended_at: run.ended_at ? new Date(run.ended_at).toISOString() : null,
    t0_ignition_at: run.t0_ignition_at ? new Date(run.t0_ignition_at).toISOString() : null,
  }))
}
export async function getRun(db: Pool, id: string) {
  const run = (await runs(db, { id: z.uuid().parse(id) }))[0]
  if (!run) throw new ApiError(404, 'Test run not found')
  return run
}

// Measure until first observed cutoff or abort. Preserve elapsed exposure across missing frames.
const assetSelection = `SELECT h.*,stats.total_runs,stats.ignition_seconds FROM hardware_assets h
 CROSS JOIN LATERAL (
  SELECT count(*)::int AS total_runs, COALESCE(sum(
    CASE WHEN r.t0_ignition_at IS NOT NULL THEN GREATEST(0,extract(epoch FROM
      COALESCE((SELECT time FROM telemetry_frames f WHERE f.run_id=r.id AND f.time>=r.t0_ignition_at
        AND f.fsm_state IN (5,6,7) ORDER BY time LIMIT 1),r.ended_at,now())-r.t0_ignition_at)) ELSE 0 END
  ),0)::float8 AS ignition_seconds FROM test_runs r WHERE r.uut_id=h.id
 ) stats`
const assetInput = z
  .object({
    serial_number: label,
    part_type: z.enum(ASSET_TYPES),
    revision: label,
    metadata: z.record(z.string(), z.unknown()).default({}),
  })
  .strict()
const annotationInput = z
  .object({
    author_name: label,
    category: z.enum(ANNOTATION_TYPES).default('OBSERVATION'),
    channel: z.enum(CHANNELS).nullish(),
    t_start_ms: z.int().nonnegative(),
    t_end_ms: z.int().nonnegative().nullish(),
    body: z.string().trim().min(1).max(2000),
  })
  .strict()
const returnedAnnotation = '*,t_start_ms::float8 AS t_start_ms,t_end_ms::float8 AS t_end_ms'
type ById = { Params: { id: string } }
type ByAnnotation = { Params: { id: string; annId: string } }

async function asset(db: Pool, id: string) {
  const row = (await db.query<Asset>(`${assetSelection} WHERE h.id=$1`, [z.uuid().parse(id)]))
    .rows[0]
  if (!row) throw new ApiError(404, 'Unit under test not found')
  return row
}

export function registerArchive(app: FastifyInstance, db: Pool) {
  app.get(
    '/api/uuts',
    async () => (await db.query<Asset>(`${assetSelection} ORDER BY h.serial_number`)).rows,
  )
  app.post('/api/uuts', async (req, reply) => {
    const a = assetInput.parse(req.body)
    const result = await db.query(
      `INSERT INTO hardware_assets (serial_number,part_type,revision,metadata)
    VALUES ($1,$2,$3,$4) ON CONFLICT(serial_number) DO NOTHING RETURNING id`,
      [a.serial_number, a.part_type, a.revision, a.metadata],
    )
    if (!result.rowCount) throw new ApiError(409, 'Serial number already registered')
    return reply.code(201).send(await asset(db, result.rows[0].id))
  })
  app.get<ById>('/api/uuts/:id', async (req) => {
    const unit = await asset(db, req.params.id)
    return { ...unit, runs: await runs(db, { uut: unit.id }) }
  })
  app.put<ById>('/api/uuts/:id', async (req) => {
    const current = await asset(db, req.params.id)
    const value = assetInput.parse(req.body)
    const result = await db.query(
      `UPDATE hardware_assets h SET serial_number=$2,part_type=$3,revision=$4,metadata=$5
    WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM test_runs r WHERE r.uut_id=h.id)`,
      [current.id, value.serial_number, value.part_type, value.revision, value.metadata],
    )
    if (!result.rowCount) throw new ApiError(409, 'As-built identity is locked by run history')
    return asset(db, current.id)
  })
  app.delete<ById>('/api/uuts/:id', async (req, reply) => {
    const current = await asset(db, req.params.id)
    const result = await db.query(
      `DELETE FROM hardware_assets h WHERE id=$1
      AND NOT EXISTS(SELECT 1 FROM test_runs r WHERE r.uut_id=h.id)`,
      [current.id],
    )
    if (!result.rowCount) throw new ApiError(409, 'As-built identity is locked by run history')
    return reply.code(204).send()
  })
  app.get('/api/runs', async (req) => {
    const { uut_id } = z.object({ uut_id: z.uuid().optional() }).parse(req.query)
    return runs(db, uut_id ? { uut: uut_id } : {})
  })
  app.get<ById>('/api/runs/:id', (req) => getRun(db, req.params.id))
  app.get<ById>('/api/runs/:id/telemetry', async (req) =>
    telemetry(db, await getRun(db, req.params.id), req.query),
  )
  app.get<ById>('/api/runs/:id/frames', async (req) =>
    replayFrames(db, await getRun(db, req.params.id), req.query),
  )
  app.get<ById>('/api/runs/:id/commands', async (req) => {
    const run = await getRun(db, req.params.id)
    return (
      await db.query('SELECT * FROM command_audit_log WHERE run_id=$1 ORDER BY issued_at,id', [
        run.id,
      ])
    ).rows
  })
  app.get<ById>('/api/runs/:id/annotations', async (req) => {
    const run = await getRun(db, req.params.id)
    return (
      await db.query(
        `SELECT ${returnedAnnotation} FROM run_annotations WHERE run_id=$1 ORDER BY run_annotations.t_start_ms,created_at`,
        [run.id],
      )
    ).rows
  })
  async function saveAnnotation(id: string, body: unknown, annId?: string) {
    const run = await getRun(db, id)
    const a = annotationInput.parse(body)
    if (
      a.t_start_ms > run.duration_ms ||
      (a.t_end_ms != null && (a.t_end_ms < a.t_start_ms || a.t_end_ms > run.duration_ms))
    )
      throw new ApiError(400, 'Annotation must be within the run window')
    const values = [
      run.id,
      a.author_name,
      a.category,
      a.channel ?? null,
      a.t_start_ms,
      a.t_end_ms ?? null,
      a.body,
    ]
    const { rows } = annId
      ? await db.query(
          `UPDATE run_annotations SET author_name=$2,category=$3,channel=$4,
       t_start_ms=$5,t_end_ms=$6,body=$7 WHERE run_id=$1 AND id=$8 RETURNING ${returnedAnnotation}`,
          [...values, z.uuid().parse(annId)],
        )
      : await db.query(
          `INSERT INTO run_annotations (run_id,author_name,category,channel,t_start_ms,t_end_ms,body)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${returnedAnnotation}`,
          values,
        )
    if (!rows.length) throw new ApiError(404, 'Annotation not found for this test run')
    return rows[0]
  }
  app.post<ById>('/api/runs/:id/annotations', async (req, reply) =>
    reply.code(201).send(await saveAnnotation(req.params.id, req.body)),
  )
  app.put<ByAnnotation>('/api/runs/:id/annotations/:annId', (req) =>
    saveAnnotation(req.params.id, req.body, req.params.annId),
  )
  app.delete<ByAnnotation>('/api/runs/:id/annotations/:annId', async (req, reply) => {
    const { id, annId } = z.object({ id: z.uuid(), annId: z.uuid() }).parse(req.params)
    const result = await db.query('DELETE FROM run_annotations WHERE run_id=$1 AND id=$2', [
      id,
      annId,
    ])
    if (!result.rowCount) throw new ApiError(404, 'Annotation not found for this test run')
    return reply.code(204).send()
  })
}
