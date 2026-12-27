import { CSV_COLUMNS, type Asset, type SpecificationSummary } from '@apogee/protocol/model'
import {
  Activity,
  ArrowUpRight,
  ChartNoAxesCombined,
  FileSpreadsheet,
  FolderUp,
  TriangleAlert,
  Upload,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { message, post, useResource } from '../api'
import { Select } from '../components'

interface Receipt {
  id: string
  total_frames: number
}
function upload(payload: FormData, progress: (value: number) => void) {
  return new Promise<Receipt>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', '/api/runs/import-csv')
    request.responseType = 'json'
    request.upload.onprogress = (e) => {
      if (e.lengthComputable) progress(Math.floor((e.loaded * 100) / e.total))
    }
    request.onload = () => {
      if (request.status === 201 && request.response?.id) resolve(request.response)
      else {
        const issue = request.response?.issues?.[0]
        const reason = issue
          ? `${issue.path.join('.')} · ${issue.message}`
          : request.response?.error
        reject(Error(reason || `CSV import failed (HTTP ${request.status})`))
      }
    }
    request.onerror = () =>
      reject(Error('Connection interrupted. Check the archive before retrying.'))
    request.send(payload)
  })
}
const samples = [
  {
    id: 'nominal-150k',
    title: '5-min Nominal Hot-Fire',
    size: '150k rows @ 500 Hz',
    Icon: Activity,
  },
  {
    id: 'anomaly-spike-150k',
    title: '5-min Run with Hidden 15 ms Overpressure Spike',
    size: '150k rows',
    Icon: ChartNoAxesCombined,
  },
]

interface Props {
  units: Asset[]
  selected: string
  select: (unit: string) => void
  busy: boolean
  setBusy: (busy: boolean) => void
}
export function CsvImport({ units, selected, select, busy, setBusy }: Props) {
  const specs = useResource<SpecificationSummary[]>('/specs')
  const [file, setFile] = useState<File>()
  const [dragging, drag] = useState(false)
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState('')
  const [bench, setBench] = useState('HIL-SIM-01')
  const [firmware, setFirmware] = useState('ecu-v2.4.1')
  const [spec, setSpec] = useState('')
  const [name, setName] = useState('')
  const [offset, setOffset] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const active = useRef(true)
  const navigate = useNavigate()
  useEffect(
    () => () => {
      active.current = false
    },
    [],
  )
  const specId = spec || specs.data?.[0]?.spec_id
  function accept(files: FileList | null) {
    drag(false)
    if (busy || !files?.length) return
    const first = files[0]
    if (
      !first ||
      files.length !== 1 ||
      !first.name.toLowerCase().endsWith('.csv') ||
      first.size > 256 * 1024 * 1024 ||
      first.size === 0
    ) {
      setError('Select one non-empty CSV file up to 256 MiB.')
      setFile(undefined)
      return
    }
    setError('')
    setFile(first)
    setName(first.name.slice(0, -4).slice(0, 128))
  }
  async function ingest(sample?: string) {
    if (busy || !selected || !specId || (!sample && !file)) return
    if (!bench.trim() || !firmware.trim()) {
      setError('Bench ID and firmware version are required.')
      return
    }
    setError('')
    setBusy(true)
    const metadata = {
      uut_id: selected,
      bench_id: bench.trim(),
      firmware_version: firmware.trim(),
      spec_id: specId,
    }
    try {
      let result: Receipt
      if (sample) {
        setProgress(undefined)
        result = await post<Receipt>(`/runs/import-sample/${sample}`, metadata)
      } else if (file) {
        setProgress(0)
        const form = new FormData()
        for (const [key, value] of Object.entries(metadata)) form.set(key, value)
        form.set('name', name)
        if (offset !== '') form.set('t0_offset_ms', offset)
        form.set('file', file)
        result = await upload(form, setProgress)
      } else return
      if (active.current) void navigate(`/runs/${result.id}`)
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
      setProgress(undefined)
    }
  }
  const ready = !!selected && !!specId && !busy
  return (
    <section className="panel importer" id="import">
      <header className="panel-title">
        <span>
          <FolderUp size={17} />
          Offline CSV Import
        </span>
        <Link className="link" to="/runs">
          Archive <ArrowUpRight size={14} />
        </Link>
      </header>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          void ingest()
        }}
      >
        <label htmlFor="import-unit">
          Unit under test
          <Select
            id="import-unit"
            value={selected}
            onChange={(e) => select(e.target.value)}
            disabled={busy}
          >
            {units.map((a) => (
              <option key={a.id} value={a.id}>
                {a.serial_number} · {a.revision}
              </option>
            ))}
          </Select>
        </label>
        <div className="row">
          <label>
            Bench ID
            <input
              required
              maxLength={128}
              value={bench}
              disabled={busy}
              onChange={(e) => setBench(e.target.value)}
            />
          </label>
          <label>
            Firmware version
            <input
              required
              maxLength={128}
              value={firmware}
              disabled={busy}
              onChange={(e) => setFirmware(e.target.value)}
            />
          </label>
        </div>
        <label htmlFor="import-spec">
          Qualification specification
          <Select
            id="import-spec"
            value={specId ?? ''}
            onChange={(e) => setSpec(e.target.value)}
            disabled={busy}
          >
            {specs.data?.map((s) => (
              <option key={s.spec_id} value={s.spec_id}>
                {s.spec_id}.yaml · {s.spec_sha256.slice(0, 8)}
              </option>
            ))}
          </Select>
        </label>
        <input
          type="file"
          accept=".csv,text/csv"
          ref={input}
          hidden
          aria-label="CSV file"
          onChange={(e) => {
            accept(e.target.files)
            e.target.value = ''
          }}
        />
        <button
          type="button"
          className={`dropzone${dragging ? ' drag' : ''}`}
          disabled={busy}
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            drag(!busy)
          }}
          onDragLeave={() => drag(false)}
          onDrop={(e) => {
            e.preventDefault()
            accept(e.dataTransfer.files)
          }}
        >
          {file ? (
            <>
              <FileSpreadsheet size={22} />
              <strong>{file.name}</strong>
              <span>{file.size.toLocaleString('en-US')} bytes · Choose another file</span>
            </>
          ) : (
            <>
              <Upload size={23} />
              <strong>
                Drop a CSV file or <span>browse</span>
              </strong>
              <span>Streaming import · 256 MiB maximum</span>
            </>
          )}
        </button>
        {file && (
          <>
            <div className="row">
              <label>
                Test run name
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={128}
                  disabled={busy}
                />
              </label>
              <label>
                T-0 offset (ms)
                <input
                  type="number"
                  step={1}
                  min={0}
                  max={604800000}
                  value={offset}
                  onChange={(e) => setOffset(e.target.value)}
                  placeholder="Auto-detect"
                  disabled={busy}
                />
              </label>
            </div>
            <button className="btn primary" type="submit" disabled={!ready || !name.trim()}>
              <Upload size={15} />
              Import CSV
            </button>
          </>
        )}
        <details className="csv-schema">
          <summary>Expected column order</summary>
          <code>{CSV_COLUMNS.join(',')}</code>
        </details>
        {busy && (
          <div className="upload-progress" role="status">
            <progress value={progress} max={100} aria-label="Import progress" />
            <span>
              {progress === undefined
                ? 'Loading sample…'
                : progress === 100
                  ? 'Validating and committing frames…'
                  : `Uploading · ${progress}%`}
            </span>
          </div>
        )}
        {(error || specs.error) && (
          <p className="inline-error" role="alert">
            <TriangleAlert size={17} />
            {error || specs.error}
          </p>
        )}
        <div className="samples">
          <h3>Reference captures</h3>
          {samples.map(({ id, title, size, Icon }) => (
            <button
              type="button"
              className="sample"
              key={id}
              disabled={!ready}
              onClick={() => void ingest(id)}
              aria-label={`Load Sample: ${title} (${size})`}
            >
              <Icon size={20} />
              <span>
                <strong>{title}</strong>
                <small>Load Sample · {size}</small>
              </span>
              <ArrowUpRight size={15} />
            </button>
          ))}
        </div>
      </form>
    </section>
  )
}
