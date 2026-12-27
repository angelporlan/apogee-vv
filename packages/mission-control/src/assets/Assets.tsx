import { ASSET_TYPES, type Asset, type Run } from '@apogee/protocol/model'
import {
  Box,
  Boxes,
  CalendarClock,
  Cpu,
  Flame,
  FolderClock,
  Plus,
  ShieldCheck,
  Tag,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { dateUTC, decimal, message, post, pretty, useResource } from '../api'
import { Badge, Blank, Dialog, Select } from '../components'
import { RunTable, useArchiveRevision } from '../Runs'
import { CsvImport } from './Import'

function Register({ done, close }: { done: (a: Asset) => void; close: () => void }) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function save(form: HTMLFormElement) {
    const f = new FormData(form)
    const description = String(f.get('notes')).trim()
    setSaving(true)
    try {
      const registration = await post<Asset>('/uuts', {
        serial_number: f.get('serial_number'),
        part_type: f.get('part_type'),
        revision: f.get('revision'),
        metadata: description ? { notes: description } : {},
      })
      done(registration)
    } catch (error) {
      setError(message(error))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog title="Register unit under test" onClose={close}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          void save(e.currentTarget)
        }}
      >
        <label>
          Serial number
          <input name="serial_number" maxLength={128} required pattern=".*\S.*" />
        </label>
        <div className="row">
          <label htmlFor="part">
            Part type
            <Select id="part" name="part_type">
              {ASSET_TYPES.map((part) => (
                <option key={part} value={part}>
                  {pretty(part)}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Revision
            <input name="revision" required maxLength={128} pattern=".*\S.*" />
          </label>
        </div>
        <label>
          As-built notes (optional)
          <textarea name="notes" maxLength={2000} />
        </label>
        <p className="subtle">The first test run locks this unit’s as-built identity.</p>
        {error && (
          <p role="alert" className="inline-error">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary" disabled={saving}>
          Register unit
        </button>
      </form>
    </Dialog>
  )
}

function Details({ asset }: { asset: Asset }) {
  const metadata = Object.entries(asset.metadata)
  return (
    <section className="panel asset-detail">
      <header className="panel-title listing">
        <span>
          <Box size={17} />
          As-built identity
        </span>
        <Badge value={asset.qualification_status} />
      </header>
      <div className="asset-title">
        <h2>{asset.serial_number}</h2>
        <span className="micro">
          {pretty(asset.part_type)} · {asset.revision}
        </span>
      </div>
      <div className="exposure">
        <div>
          <FolderClock size={17} />
          <span>Test runs</span>
          <strong>{asset.total_runs}</strong>
        </div>
        <div>
          <Flame size={17} />
          <span>Ignition time</span>
          <strong>{decimal(asset.ignition_seconds, 3)} s</strong>
        </div>
      </div>
      <dl className="asset-record">
        <dt>
          <Tag size={14} />
          Registry ID
        </dt>
        <dd className="mono">{asset.id}</dd>
        <dt>
          <CalendarClock size={14} />
          Registered
        </dt>
        <dd>{dateUTC(asset.created_at)} UTC</dd>
        {metadata.map(([k, v]) => (
          <div key={k}>
            <dt>{pretty(k)}</dt>
            <dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
          </div>
        ))}
      </dl>
      {asset.qualification_status === 'QUARANTINED' && (
        <div className="inline-error">
          <ShieldCheck size={17} />A subsequent pass cannot release this quarantine.
        </div>
      )}
    </section>
  )
}

export function Assets() {
  const [params, change] = useSearchParams()
  const { hash } = useLocation()
  const [register, setRegister] = useState(false)
  const [importing, setImporting] = useState(false)
  const [revision, refresh] = useState(0)
  const version = useArchiveRevision() + revision
  const { data: assets, error, loading } = useResource<Asset[]>('/uuts', version)
  const chosen = params.get('unit')
  const unit =
    chosen ?? assets?.find((a) => a.serial_number === 'TEPREL-C-SN004')?.id ?? assets?.[0]?.id ?? ''
  const detail = useResource<Asset & { runs: Run[] }>(
    unit ? `/uuts/${encodeURIComponent(unit)}` : null,
    version,
  )
  const select = (id: string) => change({ unit: id }, { replace: true, preventScrollReset: true })
  useEffect(() => {
    if (hash === '#import' && !loading)
      document.getElementById('import')?.scrollIntoView({ block: 'start' })
  }, [hash, loading])
  return (
    <main className="assets">
      <div className="bar page-title">
        <div>
          <h1>
            Hardware Assets <span className="subtle">(UUT)</span>
          </h1>
          <p>Trace unit revisions, accumulated ignition time and test outcomes.</p>
        </div>
        <button
          type="button"
          className="btn primary"
          onClick={() => setRegister(true)}
          disabled={importing}
        >
          <Plus size={16} />
          Register UUT
        </button>
      </div>
      {register && (
        <Register
          close={() => setRegister(false)}
          done={(a) => {
            setRegister(false)
            refresh((v) => v + 1)
            select(a.id)
          }}
        />
      )}
      {loading || error ? (
        <Blank title={error ?? 'Loading registry'} busy={loading} />
      ) : !assets?.length ? (
        <Blank title="Register a unit to attach test evidence." />
      ) : (
        <div className="hardware-grid">
          <div className="hardware-left">
            <section className="panel registry">
              <header className="panel-title listing">
                <span>
                  <Boxes size={17} />
                  Unit registry <b className="count">{assets.length}</b>
                </span>
              </header>
              <div className="asset-list">
                {assets.map((a) => (
                  <button
                    type="button"
                    key={a.id}
                    onClick={() => select(a.id)}
                    disabled={importing}
                    aria-pressed={a.id === unit}
                  >
                    <span>
                      <strong>{a.serial_number}</strong>
                      <Badge value={a.qualification_status} />
                    </span>
                    <span className="micro">
                      {pretty(a.part_type)} · {a.revision}
                    </span>
                    <span>
                      {a.total_runs} {a.total_runs === 1 ? 'run' : 'runs'} ·{' '}
                      {decimal(a.ignition_seconds, 3)} s ignition
                    </span>
                  </button>
                ))}
              </div>
            </section>
            {detail.data ? (
              <Details asset={detail.data} />
            ) : (
              <div className="panel">
                <Blank title={detail.error ?? 'Loading unit'} busy={detail.loading} />
              </div>
            )}
            <section className="panel unit-history">
              <header className="panel-title">
                <span>
                  <Cpu size={16} />
                  Test history
                </span>
                <span className="micro">{detail.data?.serial_number}</span>
              </header>
              {detail.data ? (
                <RunTable compact runs={detail.data.runs} />
              ) : (
                <Blank title={detail.error ?? 'Loading history'} busy={detail.loading} />
              )}
            </section>
          </div>
          <CsvImport
            units={assets}
            selected={unit}
            select={select}
            busy={importing}
            setBusy={setImporting}
          />
        </div>
      )}
    </main>
  )
}
