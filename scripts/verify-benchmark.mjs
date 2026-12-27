// Independently replay the arithmetic from the published evidence. Requires only Node.js.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'

const dir = process.argv[2] ?? resolve(import.meta.dirname, '../benchmarks/v1.0.0')
const { udp, csv, query, abort } = JSON.parse(
  readFileSync(resolve(dir, 'measurements.json'), 'utf8'),
)
const trace = readFileSync(resolve(dir, 'udp-trace.csv.gz'))
assert.equal(createHash('sha256').update(trace).digest('hex'), udp.traceSha256)
const [header, ...lines] = gunzipSync(trace).toString('utf8').trimEnd().split('\n')
assert.equal(header, 'seq_num,send_us,emitted_us')
assert.equal(lines.length, 15000)
assert.equal(udp.frames, lines.length)
assert.equal(udp.persistedFrames, lines.length)
assert.equal(udp.samples, 12 * lines.length)
let first,
  previous = 0
const durations = lines.map((line, index) => {
  const [seq, sent, emitted] = line.split(',').map(Number)
  assert.equal(seq, index)
  assert(Number.isSafeInteger(sent) && Number.isSafeInteger(emitted))
  assert(sent >= previous && sent <= emitted && sent <= udp.boundarySendUs)
  first ??= sent
  previous = sent
  return (emitted - sent) / 1000
})

function verify(values, expected) {
  const sorted = values.toSorted((a, b) => a - b)
  assert(sorted.length > 0 && sorted.every((t) => Number.isFinite(t) && t >= 0))
  for (const p of [50, 95, 99])
    assert.equal(sorted[Math.ceil((sorted.length * p) / 100) - 1], expected[`p${p}`])
}
verify(durations, udp.latencyMs)
assert.equal(udp.spanUs, udp.boundarySendUs - first)
assert.equal(udp.samplesPerSecond, (udp.samples * 1e6) / udp.spanUs)
assert.equal(csv.rows, 150000)
assert.equal(csv.rowsPerSecond, (csv.rows * 1000) / csv.elapsedMs)
assert.equal(query.trialsMs.length, 30)
verify(query.trialsMs, query.responseMs)
assert.equal(query.peakBar, 68.4)
assert(query.meanBar < 45)
assert.deepEqual(
  query.timestampsMs,
  Array.from({ length: 8 }, (_, i) => 142350 + 2 * i),
)
assert.equal(abort.pressureBar.length, 4)
assert(abort.pressureBar.every((p, i) => (i === 0 ? p <= 62 : p > 62)))
const c = abort.clockUs
assert(
  c.sent <= c.received &&
    c.received <= c.state &&
    c.state <= c.dispatch &&
    c.dispatch <= Math.min(c.ack, c.db),
)
for (const key of ['received', 'state', 'dispatch', 'ack', 'db']) {
  const field = key === 'received' ? 'receiveMs' : `${key}Ms`
  assert.equal(abort[field], (c[key] - c.sent) / 1000)
}
console.log(
  'Verified the UDP trace, sample rate, latency ranks, import rate, query trials, spike and abort clocks.',
)
