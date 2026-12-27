import { createSocket } from 'node:dgram'
import { lookup } from 'node:dns/promises'
import { Bench, buildSimulator } from './index.js'

const host = process.env.UDP_TARGET_HOST ?? '127.0.0.1'
const port = Number(process.env.UDP_TARGET_PORT ?? 5500)
const bench = new Bench(process.env.SAMPLE_RATE_HZ === '500' ? 500 : 100)
const socket = createSocket('udp4')
const server = buildSimulator(bench)
let address: string | undefined
const refresh = async () => {
  try {
    address = (await lookup(host, { family: 4 })).address
  } catch {
    // Keep the previous endpoint during a transient service discovery failure.
  }
}
void refresh()
const resolution = setInterval(refresh, 2000)
socket.on('error', (error) => console.error('Bench link error', error.message))
bench.start((bytes) => {
  if (address) socket.send(bytes, port, address)
})
await server.listen({ host: '0.0.0.0', port: Number(process.env.SIM_PORT ?? 4100) })
console.log(`HIL simulator ready · ${host}:${port} UDP · ${bench.idleRate} Hz`)

async function shutdown() {
  clearInterval(resolution)
  await server.close()
  socket.close()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
