import type { Run, Sample } from '@apogee/protocol/model'
import { FastForward, Pause, Play, SkipBack } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { timecode, useResource } from '../api'
import { Select } from '../components'
import { frameAt } from './evidence'

export function useReplay(run: Run, from: number, to: number) {
  const [clock, setClock] = useState(from)
  const [speed, changeSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)
  const ms = Math.min(to, Math.max(from, Math.round(clock)))
  const chunk = Math.floor(ms / 5000) * 5000
  const start = Math.max(0, chunk - Math.ceil(1000 / run.sample_rate_hz))
  const end = Math.min(run.duration_ms, start + 10000)
  // Overlap windows so playback can cross the next boundary while the query resolves.
  const frames = useResource<Sample[]>(`/runs/${run.id}/frames?fromMs=${start}&toMs=${end}`)
  const last = useRef<{ id: string; data: Sample[] } | null>(null)
  useEffect(() => {
    if (frames.data) last.current = { id: run.id, data: frames.data }
  }, [frames.data, run.id])
  const known = frames.data ?? (last.current?.id === run.id ? last.current.data : undefined)
  const frame = frameAt(known, ms, run.sample_rate_hz)
  const buffered = Boolean(frames.data || frame || frames.error)
  useEffect(() => {
    if (!playing || !buffered) return
    let prior = performance.now()
    let raf = 0
    function tick(now: number) {
      if (now - prior >= 1000 / 30 - 1) {
        const difference = (now - prior) * speed
        prior = now
        setClock((t) => Math.min(to, Math.max(t, from) + difference))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, from, to, speed, buffered])
  useEffect(() => {
    if (ms >= to && playing) setPlaying(false)
  }, [ms, to, playing])
  const seek = useCallback((t: number) => {
    setPlaying(false)
    setClock(t)
  }, [])
  return {
    from,
    to,
    ms,
    speed,
    playing,
    frame,
    error: frames.error,
    loading: !buffered,
    seek,
    toggle: () => {
      if (ms >= to) setClock(from)
      setPlaying(!playing)
    },
    changeSpeed,
  }
}

export function Replay({
  player,
  epoch,
  t0,
  relative,
}: {
  player: ReturnType<typeof useReplay>
  epoch: number
  t0: number | null
  relative: boolean
}) {
  const { ms, from, to, playing, seek, changeSpeed, speed, toggle } = player
  return (
    <section className="panel replay" aria-label="Post-Mortem Replay">
      <div className="replay-controls">
        <button
          type="button"
          className="icon-btn"
          onClick={() => seek(from)}
          title="Jump to window start"
          aria-label="Jump to window start"
        >
          <SkipBack size={16} />
        </button>
        <button type="button" className="btn secondary" onClick={toggle}>
          {playing ? (
            <>
              <Pause size={15} />
              Pause
            </>
          ) : (
            <>
              <Play size={15} />
              Play
            </>
          )}
        </button>
        <Select
          aria-label="Replay speed"
          value={speed}
          onChange={(event) => changeSpeed(Number(event.target.value))}
        >
          {[0.25, 1, 4].map((rate) => (
            <option key={rate} value={rate}>
              {rate}x
            </option>
          ))}
        </Select>
        <output className="mono" aria-label="Replay time">
          {timecode(ms - epoch, relative)}
        </output>
        <input
          type="range"
          min={from}
          max={to}
          value={ms}
          onChange={(e) => seek(Number(e.target.value))}
          aria-label="Replay scrubber"
          aria-valuetext={timecode(ms - epoch, relative)}
        />
        <span className="mono subtle">{timecode(to - epoch, relative)}</span>
        {t0 !== null && t0 >= from && t0 <= to && (
          <button type="button" className="link" onClick={() => seek(t0)}>
            <FastForward size={14} />
            T-0
          </button>
        )}
      </div>
      {player.error && <p className="inline-error">{player.error}</p>}
    </section>
  )
}
