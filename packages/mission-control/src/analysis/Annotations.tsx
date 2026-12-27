import {
  ANNOTATION_TYPES,
  CHANNELS,
  CHANNEL_META,
  type Annotation,
  type Run,
} from '@apogee/protocol/model'
import { MessageSquareText, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api, message, pretty, timecode } from '../api'
import { Badge, Dialog, Select, useNotice, useOperator } from '../components'

export interface Draft {
  ms: number
  note?: Annotation
}
interface Props {
  run: Run
  notes: Annotation[]
  active: string
  epoch: number
  ms: number
  draft: Draft | undefined
  edit: (draft: Draft | undefined) => void
  select: (id: string, note?: Annotation) => void
  error: string | undefined
  refresh: () => void
}

export function Annotations({
  run,
  notes,
  active,
  epoch,
  ms,
  draft,
  edit,
  select,
  error,
  refresh,
}: Props) {
  const operator = useOperator()
  const notify = useNotice()
  const [pending, setPending] = useState(false)
  const [issue, setIssue] = useState('')
  const [remove, setRemove] = useState<Annotation>()
  const path = `/runs/${run.id}/annotations`
  const close = () => {
    edit(undefined)
    setRemove(undefined)
    setIssue('')
  }
  async function save(form: HTMLFormElement) {
    const fields = new FormData(form)
    const original = draft?.note
    setPending(true)
    try {
      const saved = await api<Annotation>(original ? `${path}/${original.id}` : path, {
        method: original ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          author_name: operator,
          body: fields.get('body'),
          category: fields.get('category'),
          channel: fields.get('channel') || null,
          t_start_ms: Number(fields.get('ms')),
          t_end_ms: fields.get('end') ? Number(fields.get('end')) : null,
        }),
      })
      refresh()
      select(saved.id, saved)
      close()
      notify('Annotation saved', 'ok')
    } catch (error) {
      setIssue(message(error))
    } finally {
      setPending(false)
    }
  }
  async function deleteNote(note: Annotation) {
    setPending(true)
    try {
      await api(`${path}/${note.id}`, { method: 'DELETE' })
      if (note.id === active) select('')
      refresh()
      close()
      notify('Annotation removed')
    } catch (error) {
      setIssue(message(error))
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="panel annotations">
      <header className="panel-title listing">
        <span>
          <MessageSquareText size={16} />
          Annotations <b className="count">{notes.length}</b>
        </span>
        <button type="button" className="btn small" onClick={() => edit({ ms })}>
          <Plus size={15} />
          Add Annotation
        </button>
      </header>
      {error && <p className="inline-error">{error}</p>}
      {notes.length ? (
        <div className="notes">
          {notes.map((note, i) => (
            <article key={note.id} aria-current={active === note.id ? 'true' : undefined}>
              <button type="button" className="note-body" onClick={() => select(note.id)}>
                <span>
                  <b className="mono">A{String(i + 1).padStart(2, '0')}</b>
                  <span className="mono">{timecode(note.t_start_ms - epoch, epoch !== 0)}</span>
                  <Badge value={note.category} />
                  {note.channel && <span>{CHANNEL_META[note.channel].label}</span>}
                </span>
                <span className="note-text">{note.body}</span>
                <small>
                  {note.author_name} · {note.t_start_ms} ms
                  {note.t_end_ms !== null ? ` – ${note.t_end_ms} ms` : ''} from start
                </small>
              </button>
              <div className="actions">
                <button
                  aria-label="Edit annotation"
                  type="button"
                  className="icon-btn"
                  onClick={() => edit({ ms: note.t_start_ms, note })}
                >
                  <Pencil size={14} />
                </button>
                <button
                  aria-label="Delete annotation"
                  type="button"
                  className="icon-btn"
                  onClick={() => setRemove(note)}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        !error && (
          <p className="empty-row">
            Shift + click the trace to anchor a note to an exact millisecond.
          </p>
        )
      )}
      {draft && (
        <Dialog title={draft.note ? 'Edit annotation' : 'Add annotation'} onClose={close}>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault()
              void save(e.currentTarget)
            }}
          >
            <p className="subtle">{operator} · Offsets from run start</p>
            <div className="row">
              <label>
                Start (ms)
                <input
                  required
                  type="number"
                  step={1}
                  min={0}
                  max={run.duration_ms}
                  name="ms"
                  defaultValue={draft.ms}
                />
              </label>
              <label>
                End (ms, optional)
                <input
                  type="number"
                  step={1}
                  min={0}
                  max={run.duration_ms}
                  name="end"
                  defaultValue={draft.note?.t_end_ms ?? ''}
                />
              </label>
            </div>
            <label htmlFor="note-category">
              Category
              <Select
                id="note-category"
                name="category"
                defaultValue={draft.note?.category ?? 'OBSERVATION'}
              >
                {ANNOTATION_TYPES.map((c) => (
                  <option key={c} value={c}>
                    {pretty(c)}
                  </option>
                ))}
              </Select>
            </label>
            <label htmlFor="note-channel">
              Channel
              <Select id="note-channel" name="channel" defaultValue={draft.note?.channel ?? ''}>
                <option value="">All channels</option>
                {CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_META[c].label}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Note
              <textarea name="body" required maxLength={2000} defaultValue={draft.note?.body} />
            </label>
            {issue && (
              <p className="inline-error" role="alert">
                {issue}
              </p>
            )}
            <button className="btn primary" type="submit" disabled={pending}>
              Save annotation
            </button>
          </form>
        </Dialog>
      )}
      {remove && (
        <Dialog title="Delete annotation?" onClose={close}>
          <div className="form">
            <p className="note-text">{remove.body}</p>
            <p>This will remove the note from this run for all operators.</p>
            {issue && <p className="inline-error">{issue}</p>}
            <div className="actions">
              <button type="button" className="btn" onClick={close}>
                Cancel
              </button>
              <button
                className="btn danger"
                type="button"
                disabled={pending}
                onClick={() => void deleteNote(remove)}
              >
                Delete permanently
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  )
}
