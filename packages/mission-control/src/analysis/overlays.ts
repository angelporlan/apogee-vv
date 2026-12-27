import { CHANNEL_META, type Annotation, type QualificationReport } from '@apogee/protocol/model'
import uPlot from 'uplot'
import { timecode } from '../api'

interface Layers {
  annotations: Annotation[]
  report: QualificationReport | undefined
  t0: number | null
  origin: number
  peak: { ms: number; value: number } | undefined
  active: string
  selectNote: (id: string) => void
}

/** Violation windows have an ignition epoch. Notes always have the run epoch. */
export function evidenceLayers({
  annotations,
  report,
  t0,
  origin,
  active,
  selectNote,
  peak,
}: Layers): uPlot.Plugin {
  const labels = new Map<Annotation, HTMLButtonElement>()
  return {
    hooks: {
      ready: (u) => {
        for (const [i, note] of annotations.entries()) {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = `plot-note${active === note.id ? ' selected' : ''}`
          button.textContent = `A${String(i + 1).padStart(2, '0')}`
          button.title = `${timecode(note.t_start_ms)} · ${note.body}`
          button.setAttribute('aria-label', `Open annotation ${i + 1} at ${note.t_start_ms} ms`)
          button.addEventListener('click', () => selectNote(note.id))
          labels.set(note, button)
          u.over.appendChild(button)
        }
        placeLabels(u)
      },
      drawAxes: (u) => {
        const {
          ctx,
          bbox: { left, width, top, height },
        } = u
        const pos = (ms: number) => u.valToPos(ms - origin, 'x', true)
        ctx.save()
        ctx.beginPath()
        ctx.rect(left, top, width, height)
        ctx.clip()
        ctx.fillStyle = 'rgba(231,76,60,.23)'
        for (const result of report?.results ?? []) {
          for (const window of result.violation_windows) {
            const x = pos((t0 ?? 0) + window.from_t_ms)
            const end = pos((t0 ?? 0) + window.to_t_ms)
            if (end >= left && x <= left + width)
              ctx.fillRect(x, top, Math.max(3 * uPlot.pxRatio, end - x), height)
          }
        }
        const marker = (x: number, color: string, dash: number[]) => {
          ctx.strokeStyle = color
          ctx.lineWidth = uPlot.pxRatio * 1.25
          ctx.setLineDash(dash.map((d) => d * uPlot.pxRatio))
          ctx.beginPath()
          ctx.moveTo(x, top)
          ctx.lineTo(x, top + height)
          ctx.stroke()
        }
        if (t0 != null) {
          const x = pos(t0)
          marker(x, '#a78bfa', [5, 4])
          if (x >= left && x < left + width) {
            ctx.fillStyle = '#c2abff'
            ctx.font = `${11 * uPlot.pxRatio}px "IBM Plex Mono",monospace`
            ctx.fillText(
              'T-0',
              Math.min(left + width - 24 * uPlot.pxRatio, x + 4 * uPlot.pxRatio),
              top + height - 8 * uPlot.pxRatio,
            )
          }
        }
        for (const note of annotations)
          marker(pos(note.t_start_ms), active === note.id ? '#ffd88a' : '#d89a3d', [3, 4])
        ctx.restore()
      },
      draw: (u) => {
        placeLabels(u)
        const scale = u.series.find((s) => s.label === CHANNEL_META.p_chamber.label)?.scale
        if (!peak || !scale) return
        const { ctx, bbox } = u
        const d = uPlot.pxRatio
        const x = u.valToPos(peak.ms, 'x', true)
        const y = u.valToPos(peak.value, scale, true)
        const side = x > bbox.left + bbox.width * 0.55 ? -1 : 1
        ctx.save()
        ctx.fillStyle = '#38bdf8'
        ctx.strokeStyle = '#38bdf8'
        ctx.lineWidth = d
        ctx.beginPath()
        ctx.arc(x, y, 3.5 * d, 0, Math.PI * 2)
        ctx.fill()
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x + side * 22 * d, y)
        ctx.stroke()
        ctx.fillStyle = '#b8eaff'
        ctx.font = `${11 * d}px "IBM Plex Mono",monospace`
        ctx.textAlign = side === 1 ? 'left' : 'right'
        ctx.fillText(`${peak.value.toFixed(1)} bar`, x + side * 26 * d, y + 4 * d)
        ctx.restore()
      },
      destroy: () => {
        for (const element of labels.values()) element.remove()
        labels.clear()
      },
    },
  }
  function placeLabels(u: uPlot) {
    const lanes: number[] = []
    for (const [note, el] of labels) {
      const x = u.valToPos(note.t_start_ms - origin, 'x')
      el.hidden = x < 0 || x > u.over.clientWidth
      if (el.hidden) continue
      const right = x + 54 <= u.over.clientWidth
      const edge = right ? x + 7 : Math.max(0, x - 39)
      el.style.setProperty('--leader', right ? '-8px' : '100%')
      const free = lanes.findIndex((last) => edge - last >= 36)
      const lane = free === -1 ? lanes.length : free
      lanes[lane] = edge
      el.style.left = `${edge}px`
      el.style.bottom = `${4 + (lane % 6) * 23}px`
    }
  }
}

export interface PlotCommands {
  cursor: (ms: number | undefined) => void
  seek: (ms: number) => void
  note: (ms: number) => void
  zoom: (from: number, to: number) => void
  pick: (id: string) => void
}

export function interactions(u: uPlot, commands: PlotCommands) {
  const over = u.over
  const position = (e: PointerEvent) =>
    Math.min(over.clientWidth, Math.max(0, e.clientX - over.getBoundingClientRect().left))
  const time = (x: number) => Math.round(u.posToVal(x, 'x'))
  let start: number | undefined
  function down(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest('button'))
      return
    start = position(event)
    over.setPointerCapture(event.pointerId)
  }
  function move(event: PointerEvent) {
    const x = position(event)
    commands.cursor(time(x))
    if (start != null)
      u.setSelect(
        { left: Math.min(start, x), width: Math.abs(start - x), top: 0, height: over.clientHeight },
        false,
      )
  }
  function clear() {
    start = undefined
    u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false)
  }
  function up(event: PointerEvent) {
    if (start == null || !event.isPrimary) return
    const end = position(event)
    const left = Math.min(end, start),
      right = Math.max(end, start)
    clear()
    if (right - left >= 5 && time(right) > time(left)) commands.zoom(time(left), time(right))
    else if (event.shiftKey) commands.note(time(end))
    else commands.seek(time(end))
  }
  function leave() {
    commands.cursor(undefined)
  }
  over.addEventListener('pointerdown', down)
  over.addEventListener('pointermove', move)
  over.addEventListener('pointerup', up)
  over.addEventListener('pointercancel', clear)
  over.addEventListener('pointerleave', leave)
  return () => {
    over.removeEventListener('pointerdown', down)
    over.removeEventListener('pointermove', move)
    over.removeEventListener('pointerup', up)
    over.removeEventListener('pointercancel', clear)
    over.removeEventListener('pointerleave', leave)
  }
}
