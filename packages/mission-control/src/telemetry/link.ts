import { useSyncExternalStore } from 'react'
import type { AuditEntry, Sample, Station, Verdict } from '@apogee/protocol/model'
import { LiveRingBufferStore, type SeriesView } from './LiveRingBufferStore'

type ControlEvent =
  | { type: 'COMMAND_AUDIT'; entry: AuditEntry }
  | { type: 'VV_COMPLETED'; run_id: string; overall_verdict: Verdict }
  | { type: 'RUN_FINISHED'; run_id: string }
  | { type: 'ALERT'; message: string }
  | { type: 'AUTO_ABORT' | 'ABORT'; reason: string }
interface Snapshot {
  connected: boolean
  station: Station | undefined
  frame: Sample | undefined
  fps: number
  hz: number
  latency: number | null
}
type Draw = (data: SeriesView, now: number, arrival: number) => void

class BenchLink {
  readonly ring = new LiveRingBufferStore()
  private socket: WebSocket | undefined
  private subscribers = new Set<() => void>()
  private events = new Set<(e: ControlEvent) => void>()
  private plots = new Set<Draw>()
  private station: Station | undefined
  private snapshot: Snapshot = {
    connected: false,
    station: undefined,
    frame: undefined,
    fps: 0,
    hz: 0,
    latency: null,
  }
  private source: string | null = null
  private fps = 0
  private hz = 0
  private pingsAt = 0
  private latency: number | null = null
  private lastUpdate = 0
  private lastCount = performance.now()
  private arrival = 0
  private renderCount = 0
  private frameCount = 0
  private raf = 0
  private pingTimer = 0
  private reconnect = 0
  private stopped = false

  read = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
    }
  }
  listen = (listener: (event: ControlEvent) => void) => {
    this.events.add(listener)
    return () => {
      this.events.delete(listener)
    }
  }
  draw = (callback: Draw) => {
    this.plots.add(callback)
    return () => {
      this.plots.delete(callback)
    }
  }
  private notify() {
    this.snapshot = {
      station: this.station,
      connected: this.socket?.readyState === WebSocket.OPEN,
      frame: this.ring.latest,
      fps: this.fps,
      hz: this.hz,
      latency: this.latency,
    }
    for (const listener of this.subscribers) listener()
  }
  private tick = (now: number) => {
    if (this.stopped) return
    this.renderCount++
    if (this.plots.size && this.ring.size > 1) {
      const view = this.ring.view()
      for (const draw of this.plots) draw(view, now, this.arrival)
    }
    const duration = now - this.lastCount
    if (duration >= 1000) {
      this.fps = Math.round((1000 * this.renderCount) / duration)
      this.hz = Math.round((1000 * this.frameCount) / duration)
      this.lastCount = now
      this.renderCount = 0
      this.frameCount = 0
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.pingsAt = performance.now()
        this.socket.send('PING')
      }
    }
    if (now - this.lastUpdate >= 100) {
      this.lastUpdate = now
      this.notify()
    }
    this.raf = requestAnimationFrame(this.tick)
  }
  private connect = () => {
    const address = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`
    const socket = new WebSocket(address)
    this.socket = socket
    socket.onopen = () => this.notify()
    socket.onmessage = (event) => {
      const data = JSON.parse(event.data)
      if (data.type === 'PONG') {
        this.latency = performance.now() - this.pingsAt
        return
      }
      if (['TELEMETRY', 'STATUS', 'FSM_CHANGE'].includes(data.type)) {
        const { frames, type, ...state } = data
        this.station = state
        if (this.source !== state.run_id) {
          this.ring.clear()
          this.source = state.run_id
        }
        if (frames?.length) {
          const first = frames[0] as Sample
          if (
            this.ring.latest &&
            Number(first.timestamp_us) < Number(this.ring.latest.timestamp_us)
          )
            this.ring.clear()
          for (const frame of frames) {
            if (this.ring.append(frame)) this.frameCount++
          }
          this.arrival = performance.now()
        }
        if (type !== 'TELEMETRY') this.notify()
      } else for (const listener of this.events) listener(data)
    }
    socket.onclose = () => {
      this.latency = null
      this.notify()
      if (!this.stopped) this.reconnect = window.setTimeout(this.connect, 1000)
    }
  }
  start() {
    this.stopped = false
    this.connect()
    this.raf = requestAnimationFrame(this.tick)
    this.pingTimer = window.setInterval(() => {
      if (this.socket?.readyState === WebSocket.OPEN && document.hidden) {
        this.pingsAt = performance.now()
        this.socket.send('PING')
      }
    }, 10000)
  }
  stop() {
    this.stopped = true
    this.socket?.close()
    cancelAnimationFrame(this.raf)
    clearInterval(this.pingTimer)
    clearTimeout(this.reconnect)
  }
}

export const link = new BenchLink()
export function useBench() {
  return useSyncExternalStore(link.subscribe, link.read)
}
