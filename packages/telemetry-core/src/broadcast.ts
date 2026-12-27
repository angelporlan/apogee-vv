import type { Server } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import type { Sample, TelemetryFrame } from '@apogee/protocol'
import { monotonicUs } from './receiver.js'

export function localOrigin(origin: string | undefined) {
  if (!origin) return true
  try {
    const url = new URL(origin)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    )
  } catch {
    return false
  }
}

export class Broadcast {
  private readonly ws: WebSocketServer
  private readonly ticker: NodeJS.Timeout
  private readonly heartbeat: NodeJS.Timeout
  private readonly alive = new WeakSet<WebSocket>()
  private batch: Sample[] = []
  private source: string | null = null

  constructor(
    server: Server,
    private snapshot: () => { run_id: string | null },
  ) {
    this.ws = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: 2048,
      verifyClient: (info: { origin: string }) => localOrigin(info.origin),
    })
    this.ws.on('connection', (client) => {
      this.alive.add(client)
      client.on('pong', () => this.alive.add(client))
      client.on('error', () => client.terminate())
      client.on('message', (message) => {
        if (message.toString() === 'PING')
          client.send(JSON.stringify({ type: 'PONG', utc_ms: Date.now() }))
      })
      client.send(JSON.stringify({ type: 'STATUS', ...this.snapshot() }))
    })
    this.heartbeat = setInterval(() => {
      for (const client of this.ws.clients) {
        if (!this.alive.has(client)) {
          client.terminate()
          continue
        }
        this.alive.delete(client)
        client.ping()
      }
    }, 15000)
    this.ticker = setInterval(() => this.flush(), 50)
  }
  push(runId: string | null, frame: TelemetryFrame) {
    if (!this.ws.clients.size) return
    if (runId !== this.source) {
      this.batch = []
      this.source = runId
    }
    this.batch.push({ ...frame, timestamp_us: String(frame.timestamp_us) })
  }

  flush() {
    if (!this.ws.clients.size) {
      this.batch = []
      return
    }
    const station = this.snapshot()
    // Idle beacons can straddle START_RUN or arrive while STOP_RUN drains the last SQL batch.
    // The station may already have changed owners without another call to push().
    const frames = this.source === station.run_id ? this.batch : []
    this.batch = []
    this.publish({ type: 'TELEMETRY', ...station, frames, emitted_us: monotonicUs() })
  }
  publish(event: object) {
    if (!this.ws.clients.size) return
    const payload = JSON.stringify(event)
    for (const client of this.ws.clients) {
      if (client.readyState !== WebSocket.OPEN) continue
      if (client.bufferedAmount > 1024 * 1024) {
        client.terminate()
        continue
      }
      client.send(payload)
    }
  }
  close() {
    clearInterval(this.ticker)
    clearInterval(this.heartbeat)
    for (const client of this.ws.clients) client.terminate()
    this.ws.close()
  }
}
