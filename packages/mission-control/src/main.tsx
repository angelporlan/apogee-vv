import { Activity, Box, ChartSpline, ChevronDown, Radio, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import 'uplot/dist/uPlot.min.css'
import './styles/base.css'
import './styles/live.css'
import './styles/history.css'
import './styles/assets.css'
import { Assets } from './assets/Assets'
import { Blank, Dialog, Feedback, Operator, useNotice, useOperator } from './components'
import { Runs } from './Runs'
import { PostMortem } from './analysis/PostMortem'
import { Live } from './telemetry/Live'
import { link, useBench } from './telemetry/link'
import { EmergencyAbort } from './telemetry/Commands'
import { pretty } from './api'

function Connectivity() {
  const { connected, station } = useBench()
  const { pathname } = useLocation()
  return (
    <>
      {pathname !== '/' && station?.run_id && (
        <div className="remote-abort">
          <Link to="/">Live · {pretty(station.state)}</Link>
          <EmergencyAbort />
        </div>
      )}
      <div className="connectivity" title="WebSocket and simulator telemetry">
        <span>
          <i className={`dot ${connected ? 'good' : 'bad'}`} />
          WS
        </span>
        <span>
          <i className={`dot ${connected && station?.udp_connected ? 'good' : 'bad'}`} />
          UDP
        </span>
      </div>
    </>
  )
}

function Header({ change }: { change: (op: string) => void }) {
  const operator = useOperator()
  const [editing, edit] = useState(false)
  const notice = useNotice()
  useEffect(
    () =>
      link.listen((e) => {
        if (e.type === 'ALERT')
          notice(pretty(e.message), e.message.startsWith('HIL') ? 'info' : 'error')
        if (e.type === 'AUTO_ABORT' || e.type === 'ABORT')
          notice(`${pretty(e.type)} · ${pretty(e.reason)}`, 'error')
        if (e.type === 'VV_COMPLETED')
          notice(
            `Qualification · ${pretty(e.overall_verdict)} · ${e.run_id.slice(0, 8)}`,
            e.overall_verdict === 'FAIL' ? 'error' : 'ok',
          )
      }),
    [notice],
  )
  return (
    <header className="top">
      <div className="top-inner">
        <Link to="/" className="brand" aria-label="Apogee-VV home">
          <img src="/icon.svg" width="36" height="36" alt="" />
          <span>
            Apogee<span>-VV</span>
          </span>
        </Link>
        <nav aria-label="Mission Control">
          <NavLink to="/" end aria-label="Live Operations">
            <Activity size={17} />
            <span>
              Live<span className="nav-long"> Operations</span>
            </span>
          </NavLink>
          <NavLink to="/runs" aria-label="Post-Mortem &amp; Replay">
            <ChartSpline size={17} />
            <span>
              Post-Mortem<span className="nav-long"> &amp; Replay</span>
            </span>
          </NavLink>
          <NavLink to="/uuts" aria-label="Hardware Assets (UUT)">
            <Box size={17} />
            <span>
              Hardware<span className="nav-long"> Assets (UUT)</span>
            </span>
          </NavLink>
        </nav>
        <div className="account">
          <Connectivity />
          <button
            type="button"
            className="operator"
            onClick={() => edit(true)}
            aria-label={`Operator: ${operator}`}
          >
            <span className="avatar">
              <UserRound size={16} />
            </span>
            <span className="operator-name">
              <small>Operator</small>
              <span>{operator}</span>
            </span>
            <ChevronDown size={14} />
          </button>
        </div>
        {editing && (
          <Dialog title="Station operator" onClose={() => edit(false)}>
            <form
              className="form"
              onSubmit={(event) => {
                event.preventDefault()
                const name = String(new FormData(event.currentTarget).get('operator') ?? '').trim()
                if (!name) return
                change(name)
                edit(false)
              }}
            >
              <label>
                Operator name and site
                <input
                  name="operator"
                  defaultValue={operator}
                  maxLength={128}
                  required
                  pattern=".*\S.*"
                />
              </label>
              <p className="subtle">
                New commands and annotations carry this name. This local station does not
                authenticate operators.
              </p>
              <button className="btn primary" type="submit">
                Save operator
              </button>
            </form>
          </Dialog>
        )}
      </div>
    </header>
  )
}

const operatorKey = 'apogee-vv.operator'
function App() {
  const [operator, setOperator] = useState(
    () => localStorage.getItem(operatorKey) || 'A. Porlán — Elche',
  )
  const { pathname } = useLocation()
  useEffect(() => {
    link.start()
    return () => link.stop()
  }, [])
  useEffect(() => {
    window.scrollTo(0, 0)
    const title = pathname.startsWith('/runs')
      ? 'Post-Mortem & Replay'
      : pathname.startsWith('/uuts')
        ? 'Hardware Assets'
        : 'Live Operations'
    document.title = `${title} · Apogee-VV`
  }, [pathname])
  return (
    <Operator.Provider value={operator}>
      <Feedback>
        <Header
          change={(name) => {
            localStorage.setItem(operatorKey, name)
            setOperator(name)
          }}
        />
        <Routes>
          <Route path="/" element={<Live />} />
          <Route path="/runs" element={<Runs />} />
          <Route path="/uuts" element={<Assets />} />
          <Route path="/runs/:runId" element={<PostMortem />} />
          <Route
            path="*"
            element={
              <Blank title="Page not found">
                <Link to="/">Return to Live Operations</Link>
              </Blank>
            }
          />
        </Routes>
        <footer className="footer">
          <span>
            <Radio size={13} />
            Simulated bench · No hardware connection
          </span>
          <span>Apogee-VV / Ground Segment</span>
        </footer>
      </Feedback>
    </Operator.Provider>
  )
}
const root = document.getElementById('root')
if (!root) throw Error('Missing application root')
createRoot(root).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
)
