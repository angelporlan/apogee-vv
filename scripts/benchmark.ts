import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, openAsBlob } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import {
  CHANNELS,
  FSM,
  type Asset,
  type AuditEntry,
  type Command,
  type QualificationReport,
  type Run,
  type Sample,
  type Station,
  type TelemetryQuery,
} from '@apogee/protocol'
import { generateSamples, samples } from './generate-samples.js'
import {
  abortTiming,
  checkEnvelope,
  checkRaw,
  delivery,
  frameCount,
  percentiles,
  rate,
  type Seen,
  type Sends,
} from './measurements.js'

const origin = `http://127.0.0.1:${process.env.API_PORT ?? 4000}`
const path = new URL(`./samples/${samples['anomaly-spike-150k']}`, import.meta.url)
const session = randomUUID().slice(0, 8).toUpperCase()
const operator_id = 'APOGEE-BENCHMARK'
const intervalMs = 50
const out = process.env.BENCHMARK_OUTPUT ?? 'output/benchmarks'
const compose = (...args: string[]) =>
  execFileSync('docker', ['compose', 'exec', '-T', ...args], {
    encoding: 'utf8',
    timeout: 15000,
  }).trim()

function environment() {
  const versions = compose(
    'db',
    'psql',
    '-X',
    '-U',
    'apogee',
    '-d',
    'apogee',
    '-Atc',
    "SELECT current_setting('server_version'),extversion FROM pg_extension WHERE extname='timescaledb'",
  )
  const [postgres, timescale] = versions.split('|')
  const docker = execFileSync(
    'docker',
    ['info', '--format', '{{.ServerVersion}} {{.NCPU}} {{.MemTotal}}'],
    { encoding: 'utf8' },
  )
    .trim()
    .split(' ')
  assert(timescale, 'TimescaleDB extension required')
  return {
    startedUtc: new Date().toISOString(),
    commit: existsSync('.git')
      ? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
      : null,
    dirty: existsSync('.git')
      ? Boolean(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim())
      : null,
    cpu: cpus()[0]?.model,
    docker: { version: docker[0], cpus: Number(docker[1]), memoryBytes: Number(docker[2]) },
    client: `${process.platform}/${process.arch} ${process.version}`,
    core: compose(
      'telemetry-core',
      'node',
      '-p',
      "[process.platform,process.arch,process.version].join(' ')",
    ),
    postgres,
    timescale,
  }
}

async function request<T>(route: string, body?: object): Promise<T> {
  const init =
    body instanceof FormData
      ? { method: 'POST', body }
      : body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}
  const response = await fetch(`${origin}/api${route}`, {
    ...init,
    signal: AbortSignal.timeout(60000),
  })
  if (!response.ok) throw Error(`${route} · HTTP ${response.status} · ${await response.text()}`)
  return (await response.json()) as T
}

type Health = Station & { rss_bytes: number; heap_used_bytes: number }
const health = () => request<Health>('/health')
const ready = (s: Station) => s.udp_connected && s.interlocks.every((i) => i.ok)
async function until(condition: (s: Station) => boolean, timeout = 15000) {
  const start = performance.now()
  for (;;) {
    const s = await health()
    if (condition(s)) return s
    if (performance.now() - start > timeout)
      throw Error(
        `Timed out in ${s.state} at frame ${s.total_frames} · ${s.abort_reason ?? 'no abort'}`,
      )
    await sleep(intervalMs)
  }
}

async function withMemory<T>(work: () => Promise<T>) {
  const first = await health()
  let rssPeak = first.rss_bytes,
    heapPeak = first.heap_used_bytes,
    observations = 1
  let done = false
  const monitor = async () => {
    while (!done) {
      await sleep(intervalMs)
      if (done) break
      const { rss_bytes, heap_used_bytes } = await health()
      if (done) break
      rssPeak = Math.max(rssPeak, rss_bytes)
      heapPeak = Math.max(heapPeak, heap_used_bytes)
      observations++
    }
  }
  const [value] = await Promise.all([
    work().finally(() => {
      done = true
    }),
    monitor(),
  ])
  assert(observations > 1 && heapPeak > 0 && rssPeak > 0, 'Missing core memory observations')
  return {
    value,
    memory: {
      intervalMs,
      observations,
      rssBaseline: first.rss_bytes,
      heapBaseline: first.heap_used_bytes,
      rssPeak,
      heapPeak,
    },
  }
}

/** Subscribe before START_RUN. A first datagram may precede the HTTP acknowledgement. */
async function openStream() {
  const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/ws`)
  const frames = new Map<number, Seen>()
  let source: string | undefined
  let fault: unknown
  let initialized = false
  socket.addEventListener('error', () => {
    fault = Error('WebSocket failure')
  })
  socket.addEventListener('message', (event) => {
    try {
      const packet = JSON.parse(String(event.data)) as {
        type: string
        run_id: string | null
        frames: Sample[]
        emitted_us: number
      }
      if (packet.type === 'STATUS') initialized = true
      if (packet.type !== 'TELEMETRY' || !packet.run_id || !packet.frames.length) return
      source ??= packet.run_id
      assert.equal(source, packet.run_id, 'Unexpected second run on socket')
      for (const frame of packet.frames) {
        assert.notEqual(frame.fsm_state, FSM.IDLE, `Idle beacon in run ${source}`)
        assert.equal(frame.channels.length, CHANNELS.length)
        assert(
          frame.channels.every(Number.isFinite) && !frames.has(frame.seq_num),
          `Invalid or duplicate sequence ${frame.seq_num} in ${source}`,
        )
        frames.set(frame.seq_num, {
          emittedUs: packet.emitted_us,
          pressure: Number(frame.channels[0]),
        })
      }
    } catch (error) {
      fault = error
    }
  })
  const start = performance.now()
  while (!initialized) {
    if (fault || performance.now() - start > 5000) {
      socket.close()
      throw fault ?? Error('Missing initial WebSocket status')
    }
    await sleep(10)
  }
  return {
    close: () => socket.close(),
    evidence: (id: string) => {
      if (fault) throw fault
      assert.equal(socket.readyState, WebSocket.OPEN)
      assert.equal(source, id)
      // Read private simulator diagnostics only after the timed operation.
      const clock = JSON.parse(
        compose(
          'hil-simulator',
          'node',
          '-e',
          "fetch('http://127.0.0.1:4100/sim/timing').then(r=>r.text()).then(s=>process.stdout.write(s))",
        ),
      ) as { run_id: string; send_us: Sends }
      assert.equal(clock.run_id, id, 'Stale simulator timing buffer')
      return { frames, sends: clock.send_us }
    },
  }
}

async function metadata(label: string) {
  const unit = await request<Asset>('/uuts', {
    serial_number: `BENCH-${session}-${label}`,
    part_type: 'ENGINE',
    revision: 'SIM-1',
    metadata: { notes: 'Synthetic benchmark only' },
  })
  return {
    name: `Benchmark · ${label} · ${session}`,
    uut_id: unit.id,
    bench_id: 'HIL-SIM-01',
    firmware_version: 'ecu-v2.4.1',
    spec_id: 'hotfire-nominal-v1',
  }
}

const identity = (run_id: string) => ({ run_id, operator_id })
const command = (id: string, command: Command, token?: string) =>
  request('/commands', { ...identity(id), command, token })

async function capture(abort: boolean) {
  const fields = await metadata(abort ? 'REDLINE' : 'UDP')
  const stream = await openStream()
  let id: string | undefined
  try {
    const run = await request<{ id: string }>(abort ? '/runs/demo-nominal' : '/runs/start-live', {
      ...fields,
      operator_id,
      sample_rate_hz: rate,
    })
    id = run.id
    if (abort) {
      await until((s) => s.run_id === run.id && s.state === 'IGNITION')
      await sleep(500)
      await request('/faults/inject', { ...identity(id), fault: 'CHAMBER_SPIKE' })
      await until((s) => s.last_run_id === run.id && s.state === 'IDLE')
    } else {
      const at = (state: Station['state'], minimum = 0) =>
        until(
          (s) => s.run_id === run.id && s.state === state && s.total_frames >= minimum && ready(s),
        )
      await at('PRE_CHECK', 12 * rate)
      await command(id, 'PRESSURIZE')
      await at('PRESSURIZING')
      await command(id, 'ARM')
      await at('ARMED')
      const grant = await request<{ token: string }>('/commands/arm-token', identity(id))
      await command(id, 'IGNITE', grant.token)
      await sleep(8000)
      await command(id, 'CUTOFF')
      await at('COOLDOWN', frameCount + 1)
      await command(id, 'SAFE')
      await until((s) => s.state === 'SAFE' && !s.run_id && ready(s))
      await command(id, 'RESET')
    }
    const archived = await request<Run>(`/runs/${id}`)
    assert.equal(archived.sample_rate_hz, rate)
    assert.equal(archived.status, abort ? 'ABORTED' : 'COMPLETED')
    return { id, archived, ...stream.evidence(id) }
  } catch (error) {
    // Never interrupt an unrelated run, even if a different client takes over.
    const current = await health().catch(() => null)
    if (id && current?.run_id === id && !current.abort_reason) await command(id, 'ABORT')
    if (id && current?.state === 'SAFE' && current.last_run_id === id && !current.run_id)
      await command(id, 'RESET')
    throw error
  } finally {
    stream.close()
  }
}

async function live() {
  const {
    value: { id, archived, sends, frames },
    memory,
  } = await withMemory(() => capture(false))
  const { stats, csv } = delivery(sends, frames)
  assert.equal(archived.packet_loss_count, 0)
  assert.equal(archived.corrupted_packet_count, 0)
  // Read every persisted sequence independently through the raw replay API.
  let verified = 0
  for (let from = 0; from < 30000; from += 10000) {
    const raw = await request<Sample[]>(`/runs/${id}/frames?fromMs=${from}&toMs=${from + 9999}`)
    for (const frame of raw) {
      assert.equal(frame.seq_num, verified)
      assert.equal(Number(frame.timestamp_us), (verified * 1e6) / rate)
      verified++
    }
  }
  assert.equal(verified, frameCount)
  const report = await request<QualificationReport>(`/runs/${id}/vv-report`)
  assert.equal(report.overall_verdict, 'PASS')
  const trace = gzipSync(csv)
  await writeFile(join(out, 'udp-trace.csv.gz'), trace)
  return {
    id,
    ...stats,
    persistedFrames: verified,
    lost: archived.packet_loss_count,
    corrupt: archived.corrupted_packet_count,
    memory,
    traceSha256: createHash('sha256').update(trace).digest('hex'),
  }
}

async function offline() {
  const form = new FormData()
  for (const [key, value] of Object.entries(await metadata('CSV'))) form.set(key, value)
  const blob = await openAsBlob(path, { type: 'text/csv' })
  form.set('file', blob, samples['anomaly-spike-150k'])
  const {
    value: { run, elapsedMs },
    memory,
  } = await withMemory(async () => {
    const start = performance.now()
    const run = await request<Pick<Run, 'id' | 'total_frames' | 'status' | 'sample_rate_hz'>>(
      '/runs/import-csv',
      form,
    )
    return { run, elapsedMs: performance.now() - start }
  })
  assert.equal(run.status, 'COMPLETED')
  assert.equal(run.total_frames, 150000)
  assert.equal(run.sample_rate_hz, rate)
  const report = await request<QualificationReport>(`/runs/${run.id}/vv-report`)
  const band = report.results.find((r) => r.id === 'REQ-PROP-02')
  assert.equal(band?.measured_value, 16)
  return {
    id: run.id,
    bytes: blob.size,
    rows: run.total_frames,
    elapsedMs,
    rowsPerSecond: (run.total_frames * 1000) / elapsedMs,
    memory,
    specSha256: report.spec_sha256,
    exposureMs: band.measured_value,
  }
}

async function envelope(id: string) {
  const url = `/runs/${id}/telemetry?channels=p_chamber,t_nozzle&buckets=1200&align=start`
  const times: number[] = []
  const trial = async () => {
    const start = performance.now()
    const data = await request<TelemetryQuery>(`${url}&fromMs=0&toMs=300000`)
    times.push(performance.now() - start)
    return checkEnvelope(data)
  }
  const evidence = await trial()
  await trial()
  const warmupMs = times.splice(0)
  for (let i = 0; i < 30; i++) await trial()
  const timestampsMs = checkRaw(await request<TelemetryQuery>(`${url}&fromMs=142300&toMs=142420`))
  return { ...evidence, timestampsMs, warmupMs, trialsMs: times, responseMs: percentiles(times) }
}

async function redline() {
  const { id, archived, sends, frames } = await capture(true)
  const commands = await request<AuditEntry[]>(`/runs/${id}/commands`)
  const events = commands.filter((e) => e.command_type === 'AUTO_ABORT')
  const event = events[0]
  assert(
    event && events.length === 1 && event.ack_status === 'ACKED',
    'Missing or ambiguous abort acknowledgement',
  )
  assert.equal(archived.abort_reason, event.payload.reason)
  const report = await request<QualificationReport>(`/runs/${id}/vv-report`)
  assert.equal(report.qualification_status, 'QUARANTINED')
  return { id, ...abortTiming(sends, frames, event.payload) }
}

async function benchmark() {
  const host = environment()
  const station = await health()
  assert(
    station.state === 'IDLE' && !station.run_id && ready(station),
    'Requires an idle local simulator with a healthy UDP link',
  )
  if (!existsSync(path)) await generateSamples()
  await mkdir(out, { recursive: true })
  console.error('Measuring 30 seconds at 500 Hz and verifying archived sequences…')
  const { udp, ui } = process.argv.includes('--browser')
    ? await (await import('./benchmark-browser.js')).withConsole(live)
    : { udp: await live(), ui: null }
  console.error('Streaming the 150,000-row capture and verifying the pressure excursion…')
  const csv = await offline()
  const query = await envelope(csv.id)
  console.error('Injecting a simulated pressure excursion and checking the abort audit…')
  const abort = await redline()
  return { host, udp, ui, csv, query, abort }
}

const ms = (value: number) => `${value.toFixed(3)} ms`
const memory = (value: number) => `${(value / 1048576).toFixed(2)} MiB`
function table({ udp, ui, csv, query, abort }: Awaited<ReturnType<typeof benchmark>>) {
  const lat = udp.latencyMs
  const display = ui
    ? `\n| Chromium · console FPS during simulated ignition | ${ui.readings.map((r) => r.fps).join(' / ')} |`
    : ''
  return `| Workload | Observed result |
| --- | --- |
| 500 Hz UDP · ${udp.frames.toLocaleString('en-US')} frames · ${udp.samples.toLocaleString('en-US')} readings | ${udp.samplesPerSecond.toFixed(2)} readings/s over ${(udp.spanUs / 1e6).toFixed(6)} s · ${udp.lost} lost · ${udp.corrupt} corrupt |
| UDP send → WebSocket batch · p50 / p95 / p99 | ${ms(lat.p50)} / ${ms(lat.p95)} / ${ms(lat.p99)} |
| Live core · sampled peak RSS / used heap | ${memory(udp.memory.rssPeak)} / ${memory(udp.memory.heapPeak)} |${display}
| Multipart CSV · 150,000 rows | ${ms(csv.elapsedMs)} · ${Math.round(csv.rowsPerSecond).toLocaleString('en-US')} rows/s |
| Import core · sampled peak RSS / used heap | ${memory(csv.memory.rssPeak)} / ${memory(csv.memory.heapPeak)} |
| Two channels · 150,000 rows → 1,200 buckets · HTTP p50 / p95 | ${ms(query.responseMs.p50)} / ${ms(query.responseMs.p95)} |
| Excursion at ${((query.timestampsMs[0] as number) / 1000).toFixed(3)} s · max / mean | ${query.peakBar.toFixed(1)} / ${query.meanBar.toFixed(2)} bar · ${query.timestampsMs.length} raw samples |
| Third high UDP send → ABORTED / dispatch | ${ms(abort.stateMs)} / ${ms(abort.dispatchMs)} |
| Same send → simulator ACK / database confirmation | ${ms(abort.ackMs)} / ${ms(abort.dbMs)} |`
}

const result = await benchmark()
const markdown = table(result)
await writeFile(join(out, 'measurements.json'), `${JSON.stringify(result, null, 2)}\n`)
await writeFile(join(out, 'results.md'), `${markdown}\n`)
console.log(markdown)
assert(
  result.abort.dispatchMs < 20 && result.abort.dbMs < 20,
  '20 ms abort target missed. Evidence retained.',
)
