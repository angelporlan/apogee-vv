import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fastifyCors } from '@fastify/cors'
import { fastifyMultipart } from '@fastify/multipart'
import Fastify from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { ApiError, database, specifications } from './db.js'
import { importCsv, sample, upload } from './import.js'
import { TelemetryLink } from './receiver.js'
import { Broadcast, localOrigin } from './broadcast.js'

export interface ServerOptions {
  pool?: Pool
  root?: string
  udpPort?: number
  udpHost?: string
}

export async function buildServer(options: ServerOptions = {}) {
  const app = Fastify({ bodyLimit: 1024 * 1024 })
  const db = options.pool ?? database()
  const root =
    options.root ??
    process.env.RESOURCE_ROOT ??
    fileURLToPath(new URL('../../../', import.meta.url))
  const specs = await specifications(path.join(root, 'specs'))
  const samples = path.join(root, 'scripts/samples')
  await db.query('SELECT id FROM test_runs LIMIT 0')
  await app.register(fastifyCors, {
    origin: (origin, cb) => cb(null, localOrigin(origin)),
    methods: ['GET', 'POST', 'DELETE'],
  })
  await app.register(fastifyMultipart, {
    limits: { files: 1, fileSize: 256 * 1024 * 1024, fields: 10, fieldSize: 1024 },
  })
  app.addHook('onRequest', async (req) => {
    if (!localOrigin(req.headers.origin)) throw new ApiError(403, 'Local operator origin required')
  })
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ApiError)
      return reply.code(error.statusCode).send({ error: error.message, ...error.details })
    if (error instanceof z.ZodError)
      return reply.code(400).send({ error: 'Invalid request', issues: error.issues })
    if (
      error &&
      typeof error === 'object' &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      return reply
        .code(error.statusCode)
        .send({ error: error instanceof Error ? error.message : 'Invalid request' })
    }
    console.error(error)
    return reply.code(500).send({ error: 'Internal acquisition error' })
  })
  function snapshot() {
    return { run_id: link.runId, udp_connected: link.ageMs < 500, ...link.counters }
  }
  const hub = new Broadcast(app.server, snapshot)
  const link: TelemetryLink = new TelemetryLink(
    db,
    ({ frame }) => hub.push(link.runId, frame),
    (error) => {
      console.error(error)
      hub.publish({ type: 'ALERT', message: error.message })
    },
  )
  const udpPort = await link.listen(
    options.udpPort ?? Number(process.env.UDP_PORT ?? 5500),
    options.udpHost,
  )
  app.get('/api/health', async () => {
    await db.query('SELECT 1')
    const { rss, heapUsed } = process.memoryUsage()
    return {
      status: 'ok',
      ...snapshot(),
      udp_port: udpPort,
      rss_bytes: rss,
      heap_used_bytes: heapUsed,
    }
  })
  app.get('/api/specs', async () =>
    [...specs.values()].map((spec) => ({ spec_id: spec.id, spec_sha256: spec.sha256 })),
  )
  app.post('/api/runs/import-csv', async (req, reply) => {
    const run = await importCsv(db, specs, upload(req))
    return reply.code(201).send(run)
  })
  app.post<{ Params: { sampleName: string } }>(
    '/api/runs/import-sample/:sampleName',
    async (req, reply) => {
      const run = await importCsv(db, specs, sample(samples, req.params.sampleName, req.body))
      return reply.code(201).send(run)
    },
  )
  app.addHook('preClose', async () => hub.close())
  app.addHook('onClose', async () => {
    await link.close()
    if (!options.pool) await db.end()
  })
  return { app, link, hub, udpPort, specs }
}
