import type {} from '@fastify/multipart'
import { createReadStream } from 'node:fs'
import { basename, join } from 'node:path'
import { Transform, type Readable, type TransformCallback } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { CSV_COLUMNS } from '@apogee/protocol'
import { CsvError, parse } from 'csv-parse'
import type { FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { from } from 'pg-copy-streams'
import { z } from 'zod'
import {
  ApiError,
  createRun,
  frameColumns,
  newCapture,
  runFields,
  transaction,
  wordToSigned,
  type Capture,
  type Specification,
} from './db.js'

const numberSyntax = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
const fieldsSchema = runFields
  .extend({
    t0_offset_ms: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.coerce.number().int().nonnegative().optional(),
    ),
  })
  .strict()
const sampleNames = {
  'nominal-150k': 'nominal-500hz-150k.csv',
  'anomaly-spike-150k': 'hidden-spike-500hz-150k.csv',
} as const

function invalid(line: number, index: number, reason: string) {
  const column = CSV_COLUMNS[index] ?? `field_${index + 1}`
  return new ApiError(400, `CSV line ${line}, column ${column} · ${reason}`, {
    line,
    column,
    column_index: index + 1,
  })
}

/** Validate and emit bounded blocks. Only validated numbers, UUIDs and ISO times reach COPY. */
export class CsvTransform extends Transform {
  count = 0
  firstMs = 0
  lastMs = -1
  t0: number | null = null
  private header = false
  private block = ''
  constructor(private readonly capture: Capture) {
    super({ writableObjectMode: true })
  }
  get rate() {
    return this.count < 2
      ? 100
      : Math.max(1, Math.round(((this.count - 1) * 1000) / (this.lastMs - this.firstMs)))
  }

  override _transform(row: string[], _encoding: BufferEncoding, done: TransformCallback) {
    try {
      const line = this.header ? this.count + 2 : 1
      if (row.length !== CSV_COLUMNS.length)
        throw invalid(line, Math.min(row.length, CSV_COLUMNS.length), 'Unexpected column count')
      if (!this.header) {
        const mismatch = CSV_COLUMNS.findIndex((column, i) => column !== row[i])
        if (mismatch >= 0) throw invalid(1, mismatch, 'Unexpected column header')
        this.header = true
        done()
        return
      }
      const values = row.map((value, i) => {
        const n = Number(value)
        if (!numberSyntax.test(value) || !Number.isFinite(Math.fround(n)))
          throw invalid(line, i, 'Expected a finite decimal value')
        return n
      })
      const ms = Number(values[0]),
        mask = Number(values[13]),
        state = Number(values[14])
      if (!Number.isSafeInteger(ms) || ms < 0 || ms <= this.lastMs || ms > 604800000)
        throw invalid(line, 0, 'Expected increasing integer milliseconds within seven days')
      if (!Number.isInteger(mask) || mask < 0 || mask > 65535)
        throw invalid(line, 13, 'Expected a uint16 valve mask')
      if (!Number.isInteger(state) || state < 0 || state > 7)
        throw invalid(line, 14, 'Expected a state code from 0 to 7')
      if (Number(values[1]) > 10 && this.t0 === null) this.t0 = ms
      if (this.count === 0) this.firstMs = ms
      this.lastMs = ms
      const iso = new Date(this.capture.start + ms).toISOString()
      this.block += `${iso},${this.capture.id},${this.count++},${state},${row.slice(1, 13).join(',')},${wordToSigned(mask)}\n`
      if (this.block.length >= 65536) {
        this.push(this.block)
        this.block = ''
      }
      done()
    } catch (error) {
      done(error as Error)
    }
  }
  override _flush(done: TransformCallback) {
    if (!this.count) return done(invalid(this.header ? 2 : 1, 0, 'No telemetry records'))
    if (this.block) this.push(this.block)
    done()
  }
}

async function copyCsv(client: PoolClient, source: Readable, capture: Capture, staged: boolean) {
  const table = staged ? 'staged_frames' : 'telemetry_frames'
  if (staged)
    await client.query('CREATE TEMP TABLE staged_frames (LIKE telemetry_frames) ON COMMIT DROP')
  const copy = client.query(from(`COPY ${table} (${frameColumns}) FROM STDIN WITH (FORMAT csv)`))
  const transform = new CsvTransform(capture)
  try {
    await pipeline(
      source,
      parse({ bom: true, trim: true, relax_column_count: true, max_record_size: 4096 }),
      transform,
      copy,
    )
  } catch (error) {
    if (error instanceof CsvError)
      throw invalid(
        Number(error.lines ?? transform.count + 2),
        Number(error.index ?? 0),
        error.code,
      )
    throw error
  }
  if (copy.rowCount !== transform.count) throw Error('COPY evidence count mismatch')
  return transform
}

type Part =
  | { name: string; value: unknown }
  | { filename: string; stream: Readable & { truncated?: boolean } }
export async function* upload(request: FastifyRequest): AsyncGenerator<Part> {
  if (!request.isMultipart()) throw new ApiError(400, 'Expected a multipart CSV upload')
  for await (const part of request.parts()) {
    if (part.type === 'file')
      yield { filename: basename(part.filename.replaceAll('\\', '/')), stream: part.file }
    else yield { name: part.fieldname, value: part.value }
  }
}
export async function* sample(directory: string, id: string, body: unknown): AsyncGenerator<Part> {
  if (!Object.hasOwn(sampleNames, id)) throw new ApiError(404, 'Unknown reference capture')
  const filename = sampleNames[id as keyof typeof sampleNames]
  const fields = fieldsSchema.parse(body)
  for (const [name, value] of Object.entries(fields)) yield { name, value }
  yield { filename, stream: createReadStream(join(directory, filename)) }
}

export async function importCsv(
  db: Pool,
  specs: Map<string, Specification>,
  parts: AsyncIterable<Part>,
) {
  return transaction(db, async (client) => {
    const capture = newCapture()
    const fields: Record<string, unknown> = Object.create(null)
    let csv: CsvTransform | undefined
    let filename = ''
    let staged = false
    for await (const part of parts) {
      if ('name' in part) {
        if (Object.hasOwn(fields, part.name)) throw new ApiError(400, 'Duplicate form field')
        fields[part.name] = part.value
        continue
      }
      if (csv) throw new ApiError(400, 'Expected one CSV file')
      filename = z.string().min(1).max(255).parse(part.filename)
      // Browsers may send the file first. Stage only that ordering in a transaction-local table.
      staged = !['name', 'uut_id', 'bench_id', 'firmware_version', 'spec_id'].every((name) =>
        Object.hasOwn(fields, name),
      )
      if (!staged) await createRun(client, specs, capture, fieldsSchema.parse(fields), { filename })
      csv = await copyCsv(client, part.stream, capture, staged)
      if (part.stream.truncated) throw new ApiError(413, 'CSV upload exceeded the file size limit')
    }
    if (!csv) throw new ApiError(400, 'CSV file required')
    const metadata = fieldsSchema.parse(fields)
    if (staged) {
      await createRun(client, specs, capture, metadata, { filename })
      await client.query(
        `INSERT INTO telemetry_frames (${frameColumns}) SELECT ${frameColumns} FROM staged_frames`,
      )
    }
    const offset = metadata.t0_offset_ms ?? csv.t0
    if (offset !== null && offset > csv.lastMs)
      throw new ApiError(400, 'Ignition offset exceeds the recording')
    await client.query(
      `UPDATE test_runs SET total_frames=$2,sample_rate_hz=$3,
     t0_ignition_at=$4,ended_at=$5,status='COMPLETED' WHERE id=$1`,
      [
        capture.id,
        csv.count,
        csv.rate,
        offset === null ? null : new Date(capture.start + offset),
        new Date(capture.start + csv.lastMs + Math.round(1000 / csv.rate)),
      ],
    )
    return {
      id: capture.id,
      total_frames: csv.count,
      sample_rate_hz: csv.rate,
      t0OffsetMs: offset,
      status: 'COMPLETED',
    }
  })
}
