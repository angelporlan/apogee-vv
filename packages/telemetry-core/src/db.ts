import { createHash, randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { z } from 'zod'
import { CHANNELS } from '@apogee/protocol'

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

export function database(options = '') {
  return new Pool(
    process.env.DATABASE_URL
      ? { options, connectionString: process.env.DATABASE_URL }
      : {
          options,
          host: process.env.PGHOST ?? '127.0.0.1',
          port: Number(process.env.PGPORT ?? 55432),
          database: process.env.PGDATABASE ?? 'apogee',
          user: process.env.PGUSER ?? 'apogee',
          password: process.env.PGPASSWORD ?? 'apogee-local',
        },
  )
}

export async function transaction<T>(db: Pool, operation: (client: PoolClient) => Promise<T>) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const result = await operation(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export const frameColumns = [
  'time',
  'run_id',
  'seq_num',
  'fsm_state',
  ...CHANNELS,
  'valve_bitmask',
].join(',')
export const wordToSigned = (value: number) => (value >= 32768 ? value - 65536 : value)
export const label = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\p{Cc}]+$/u)
export const runFields = z.object({
  name: label,
  uut_id: z.uuid(),
  bench_id: label,
  firmware_version: label,
  spec_id: label.default('hotfire-nominal-v1'),
})
export type RunFields = z.infer<typeof runFields>
export type Capture = { id: string; start: number }
export type Specification = { id: string; sha256: string; yaml: string }
export async function specifications(directory: string) {
  const result = new Map<string, Specification>()
  for (const file of (await readdir(directory)).filter((f) => f.endsWith('.yaml')).sort()) {
    const id = path.basename(file, '.yaml')
    const yaml = await readFile(path.join(directory, file), 'utf8')
    result.set(id, { id, yaml, sha256: createHash('sha256').update(yaml).digest('hex') })
  }
  if (!result.size) throw Error('At least one qualification specification is required')
  return result
}

export const newCapture = (): Capture => ({ id: randomUUID(), start: Date.now() })

export async function createRun(
  db: Pool | PoolClient,
  specs: Map<string, Specification>,
  capture: Capture,
  input: RunFields,
  source: { filename: string } | { rate: number },
) {
  const spec = specs.get(input.spec_id)
  if (!spec) throw new ApiError(400, 'Unknown qualification specification')
  const live = 'rate' in source
  const asset = await db.query<{ serial_number: string }>(
    'SELECT serial_number FROM hardware_assets WHERE id=$1',
    [input.uut_id],
  )
  const serial = asset.rows[0]?.serial_number
  if (!serial) throw new ApiError(404, 'Unit under test not found')
  await db.query(
    `INSERT INTO test_runs
  (id,name,uut_id,bench_id,firmware_version,spec_id,spec_sha256,started_at,ingestion_source,status,source_filename,sample_rate_hz)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      capture.id,
      input.name,
      input.uut_id,
      input.bench_id,
      input.firmware_version,
      spec.id,
      spec.sha256,
      new Date(capture.start),
      live ? 'LIVE_UDP' : 'OFFLINE_CSV',
      live ? 'RUNNING' : 'INGESTING',
      live ? null : source.filename,
      live ? source.rate : 100,
    ],
  )
  return serial
}
