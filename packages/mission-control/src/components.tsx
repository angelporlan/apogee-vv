import { AlertTriangle, Check, ChevronDown, LoaderCircle, X } from 'lucide-react'
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react'
import { pretty } from './api'

export const Operator = createContext('A. Porlán — Elche')
export const useOperator = () => useContext(Operator)
export const Notice = createContext<(text: string, kind?: 'error' | 'ok' | 'info') => void>(
  () => undefined,
)
export const useNotice = () => useContext(Notice)
export function Badge({ value }: { value: string }) {
  const tone = ['PASS', 'QUALIFIED', 'COMPLETED', 'ACKED', 'SAFE', 'CONNECTED'].includes(value)
    ? 'good'
    : ['FAIL', 'FAILED', 'QUARANTINED', 'ABORTED', 'TIMEOUT', 'REJECTED', 'ANOMALY'].includes(value)
      ? 'bad'
      : ['PASS_WITH_WARNINGS', 'PENDING', 'ACTION_ITEM', 'ARMED'].includes(value)
        ? 'warn'
        : 'accent'
  return <span className={`badge ${tone}`}>{pretty(value)}</span>
}

export function Select({
  children,
  className = '',
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`select ${className}`}>
      <select {...props}>{children}</select>
      <ChevronDown size={15} />
    </span>
  )
}
export function Blank({
  title,
  children,
  busy = false,
}: {
  title: string
  children?: ReactNode
  busy?: boolean
}) {
  return (
    <div className="blank">
      {busy && <LoaderCircle className="spin" size={20} />}
      <strong>{title}</strong>
      {children}
    </div>
  )
}
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    el?.showModal()
    return () => el?.close()
  }, [])
  return (
    <dialog aria-label={title} ref={ref} onCancel={onClose}>
      <header className="bar">
        <h2>{title}</h2>
        <button className="icon-btn" type="button" onClick={onClose} aria-label="Close dialog">
          <X size={18} />
        </button>
      </header>
      {children}
    </dialog>
  )
}

export function Feedback({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<{ text: string; kind: string }>()
  const timer = useRef<number>(0)
  const [notify] = useState(() => (text: string, kind = 'info') => {
    setNotice({ text, kind })
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNotice(undefined), kind === 'error' ? 7000 : 3600)
  })
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <Notice.Provider value={notify}>
      {children}
      {notice && (
        <div className={`toast ${notice.kind}`} role="status">
          {notice.kind === 'error' ? <AlertTriangle size={18} /> : <Check size={18} />}
          <span>{notice.text}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            className="icon-btn"
            onClick={() => setNotice(undefined)}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </Notice.Provider>
  )
}
