import { FSM, isOpen, readings, VALVES, type Sample, type Valve } from '@apogee/protocol/model'
import { CircuitBoard, Network } from 'lucide-react'
import { useId, useState } from 'react'
import { decimal } from '../api'

const descriptions: Record<Valve, string> = {
  V_LOX_MAIN: 'Main oxidizer valve',
  V_FUEL_MAIN: 'Main fuel valve',
  V_N2_PRESS: 'Tank pressurization valve',
  V_PURGE: 'Purge isolation valve',
  IGNITER: 'Ignition circuit',
}
export function Schematic({
  frame,
  historical = false,
}: {
  frame: Sample | undefined
  historical?: boolean
}) {
  const uid = useId().replaceAll(':', '')
  const [selected, select] = useState<Valve | null>(null)
  const m = frame?.valve_bitmask ?? 0
  const v = frame ? readings(frame.channels) : undefined
  const burning = frame?.fsm_state === FSM.IGNITION
  const gradient = (name: string) => `url(#${uid}${name})`
  const pipe = (d: string, on: boolean, color: string) => (
    <g>
      <path d={d} fill="none" stroke="#28364a" strokeWidth="5" strokeLinejoin="round" />
      <path
        d={d}
        fill="none"
        stroke={on ? color : '#687b91'}
        strokeWidth={on ? 2.8 : 1.55}
        strokeLinejoin="round"
      />
      {on && (
        <path
          className="flow"
          d={d}
          fill="none"
          stroke="#fff"
          strokeWidth="1.5"
          strokeDasharray="3 8"
        />
      )}
    </g>
  )
  const valve = (name: Valve, x: number, y: number, side: number, label: string) => {
    const open = isOpen(m, name)
    const status = !frame ? 'UNKNOWN' : open ? 'OPEN' : 'CLOSED'
    const color = open ? '#2ecc71' : selected === name ? '#38bdf8' : '#9eafbf'
    return (
      // biome-ignore lint/a11y/useSemanticElements: SVG controls use keyboard-enabled groups.
      <g
        transform={`translate(${x} ${y})`}
        className="valve"
        role="button"
        aria-pressed={selected === name}
        aria-label={`${descriptions[name]} · ${status}`}
        tabIndex={0}
        key={name}
        onClick={() => select(selected === name ? null : name)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            select(selected === name ? null : name)
          }
        }}
      >
        <title>
          {descriptions[name]} · {status}
        </title>
        <rect x="-18" y="-17" width="36" height="34" rx="4" fill="transparent" />
        <path
          d="M-9-10H9L-9 10H9Z"
          fill={open ? '#123e30' : '#162131'}
          stroke={color}
          strokeWidth="1.65"
        />
        <path d="M-4 0H4" className={open ? 'open' : ''} stroke={color} strokeWidth="2" />
        <circle cx={side * 15} cy="0" r="2.8" fill={color} />
        <text
          x={side * 22}
          y="3.5"
          textAnchor={side > 0 ? 'start' : 'end'}
          fill={color}
          className="svg-pin"
        >
          {label}
        </text>
      </g>
    )
  }
  const tank = (
    x: number,
    key: 'lox' | 'fuel',
    label: string,
    value: number | undefined,
    color: string,
  ) => (
    <g transform={`translate(${x} 149)`}>
      <rect
        x="-47"
        y="0"
        width="94"
        height="88"
        rx="22"
        fill={gradient(key)}
        stroke={color}
        strokeWidth="1.4"
      />
      <path d="M-47 20H47 M-47 68H47" stroke={color} strokeWidth=".8" opacity=".58" />
      <path d="M-33 0V-5M33 0V-5M-33 88v5M33 88v5" stroke="#7d94aa" strokeWidth="2.5" />
      <text textAnchor="middle" y="14" className="svg-label" fill={color}>
        {label}
      </text>
      <text y="44" textAnchor="middle" className="svg-number">
        {decimal(value, 1)}
      </text>
      <text y="60" textAnchor="middle" className="svg-unit">
        bar
      </text>
      <text y="82" textAnchor="middle" className="svg-pin" fill={color}>
        {key === 'lox' ? `${decimal(v?.t_lox, 1)} °C` : 'FUEL'}
      </text>
    </g>
  )
  return (
    <section className="panel schematic">
      <header className="panel-title">
        <span>
          <Network size={16} /> Propulsion P&amp;ID
        </span>
        <span className="micro">{historical ? 'REPLAY' : 'HIL-01'}</span>
      </header>
      <div className="diagram">
        {!frame && <span className="no-frame">Awaiting telemetry</span>}
        {/* biome-ignore lint/a11y/useSemanticElements: Group SVG controls without an HTML fieldset. */}
        <svg
          viewBox="0 0 360 450"
          role="group"
          aria-label="Liquid propulsion test stand piping and instrumentation"
        >
          <defs>
            {(
              [
                ['lox', '#399ae7'],
                ['fuel', '#e89542'],
                ['gas', '#788ba7'],
                ['engine', '#86a1bb'],
              ] as const
            ).map(([name, color]) => (
              <linearGradient key={name} id={uid + name} x2="1" y2="0">
                <stop stopColor={color} stopOpacity=".17" />
                <stop offset=".38" stopColor={color} stopOpacity=".36" />
                <stop offset="1" stopColor={color} stopOpacity=".10" />
              </linearGradient>
            ))}
            <linearGradient id={`${uid}fire`} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="#ecfaff" />
              <stop offset=".32" stopColor="#7dd3fc" />
              <stop offset=".67" stopColor="#4288ff" stopOpacity=".75" />
              <stop offset="1" stopColor="#a879f8" stopOpacity="0" />
            </linearGradient>
            <pattern id={`${uid}grid`} width="14" height="14" patternUnits="userSpaceOnUse">
              <circle cx="7" cy="7" r=".72" fill="#26364a" />
            </pattern>
          </defs>
          <rect width="360" height="450" fill={gradient('grid')} />
          <path d="M180 11V442" stroke="#334359" strokeDasharray="4 6" />
          {pipe('M180 69V128H79V149', isOpen(m, 'V_N2_PRESS'), '#8fc9fa')}
          {pipe('M180 128H281V149', isOpen(m, 'V_N2_PRESS'), '#8fc9fa')}
          {pipe('M247 43H337V296H207V313', isOpen(m, 'V_PURGE'), '#98bbd9')}
          <circle cx="180" cy="128" r="3" fill="#91a2b9" />
          <rect
            x="113"
            y="17"
            width="134"
            height="52"
            rx="26"
            fill={gradient('gas')}
            stroke="#92a9c1"
            strokeWidth="1.4"
          />
          <path d="M136 17V69M224 17V69" stroke="#92a9c1" opacity=".6" />
          <text x="180" textAnchor="middle" y="35" className="svg-label" fill="#b9c9de">
            N₂ SUPPLY
          </text>
          <text x="180" textAnchor="middle" y="56" className="svg-number">
            {decimal(v?.p_n2, 1)}
            <tspan className="svg-unit"> bar</tspan>
          </text>
          {valve('V_N2_PRESS', 180, 99, 1, 'PRESS')}
          {valve('V_PURGE', 337, 99, -1, 'PURGE')}
          {pipe('M79 237V291Q79 304 92 304H153V316', isOpen(m, 'V_LOX_MAIN'), '#38bdf8')}
          {pipe('M281 237V282Q281 289 274 289H192V316', isOpen(m, 'V_FUEL_MAIN'), '#f7ac52')}
          {tank(79, 'lox', 'LOX', v?.p_lox, '#54baff')}
          {tank(281, 'fuel', 'RP-1', v?.p_fuel, '#f3aa58')}
          {valve('V_LOX_MAIN', 79, 263, 1, 'LOX MAIN')}
          {valve('V_FUEL_MAIN', 281, 263, -1, 'FUEL MAIN')}
          <g fill="none" stroke="#7b90a9" strokeWidth="1">
            <path d="M141 337H105L89 321H16" strokeDasharray="3 3" />
            <path d="M216 334H250L264 320H336" />
            <path d="M201 380H248L262 366H336" />
            <path d="M158 381H108L94 367H16" />
          </g>
          <text
            x="17"
            y="315"
            className="svg-label"
            fill={isOpen(m, 'IGNITER') ? '#ffc061' : '#98acc4'}
          >
            IGNITER
          </text>
          <circle cx="17" cy="321" r="3" fill={isOpen(m, 'IGNITER') ? '#f39c12' : '#7187a0'} />
          <text
            x="17"
            y="339"
            className="svg-pin"
            fill={isOpen(m, 'IGNITER') ? '#ffc061' : '#98acc4'}
          >
            {isOpen(m, 'IGNITER') ? 'ENERGIZED' : 'OFF'}
          </text>
          <text x="337" y="313" textAnchor="end" className="svg-label" fill="#a4b9d1">
            CHAMBER
          </text>
          <text x="337" y="339" textAnchor="end" className="svg-reading">
            {decimal(v?.p_chamber, 1)}
            <tspan className="svg-unit"> bar</tspan>
          </text>
          <text x="337" y="360" textAnchor="end" className="svg-label" fill="#a4b9d1">
            NOZZLE
          </text>
          <text x="337" y="385" textAnchor="end" className="svg-reading">
            {decimal(v?.t_nozzle, 0)}
            <tspan className="svg-unit"> °C</tspan>
          </text>
          <text x="17" y="360" className="svg-label" fill="#a4b9d1">
            THRUST
          </text>
          <text x="17" y="385" className="svg-reading">
            {decimal(v?.thrust, 1)}
            <tspan className="svg-unit"> kN</tspan>
          </text>
          <path
            d="M146 316H214V343Q213 351 196 362Q205 384 226 396H134Q155 384 164 362Q147 351 146 343Z"
            stroke="#a1b3c9"
            strokeWidth="1.6"
            fill={gradient('engine')}
          />
          <path
            d="M152 322H208V343L189 360Q193 378 214 391H146Q167 378 171 360L152 343Z"
            fill={burning ? '#f1a466' : '#101b29'}
            stroke="#66819c"
          />
          <path
            d="M141 316H219M141 321H219M160 363H200M132 396H228"
            stroke="#9eb4cd"
            strokeWidth="2.2"
          />
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <path
              key={i}
              d={`M${155 + i * 8} 322v6`}
              stroke={burning ? '#fff5cf' : '#8298af'}
              strokeWidth="2"
            />
          ))}
          {burning && (
            <g className="plume">
              <path
                d="M154 331H206L189 361Q194 378 214 392L196 431L180 449L164 431L146 392Q166 378 171 361Z"
                fill={gradient('fire')}
              />
              <path
                d="M176 360H184L201 399L180 443L159 399Z"
                opacity=".88"
                fill={gradient('fire')}
              />
            </g>
          )}
          <text x="17" y="427" className="svg-pin" fill="#7f93a9">
            P&amp;ID / 01
          </text>
          <text x="338" y="427" textAnchor="end" className="svg-pin" fill="#7f93a9">
            REV B
          </text>
        </svg>
      </div>
      <div className="schematic-key">
        {selected ? (
          <button type="button" className="link" onClick={() => select(null)}>
            {descriptions[selected]} ·{' '}
            {!frame ? 'UNKNOWN' : isOpen(m, selected) ? 'OPEN' : 'CLOSED'} · 0x
            {VALVES[selected].toString(16).padStart(4, '0')}
          </button>
        ) : (
          <>
            <span>
              <i className="dot good" />
              Open
            </span>
            <span>
              <i className="dot muted" />
              Closed
            </span>
            <span className="mono">
              <CircuitBoard size={13} /> 0x{m.toString(16).toUpperCase().padStart(4, '0')}
            </span>
          </>
        )}
      </div>
    </section>
  )
}
