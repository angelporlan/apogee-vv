/** Order is the wire contract. The first channel starts at byte 16. */
export const CHANNELS = [
  'p_chamber',
  'thrust',
  'p_inj',
  'p_lox',
  'p_fuel',
  'p_n2',
  't_nozzle',
  't_chamber',
  't_lox',
  'vib_z',
  'v_bus',
  'i_act',
] as const
export type Channel = (typeof CHANNELS)[number]
export type Readings = Record<Channel, number>

export const CHANNEL_META = {
  p_chamber: { label: 'Chamber pressure', unit: 'bar', color: '#38bdf8' },
  thrust: { label: 'Thrust', unit: 'kN', color: '#2dd4bf' },
  p_inj: { label: 'Injector pressure', unit: 'bar', color: '#b28cff' },
  p_lox: { label: 'LOX tank', unit: 'bar', color: '#60a5fa' },
  p_fuel: { label: 'RP-1 tank', unit: 'bar', color: '#f6ac50' },
  p_n2: { label: 'N₂ supply', unit: 'bar', color: '#96a8c3' },
  t_nozzle: { label: 'Nozzle', unit: '°C', color: '#ff9861' },
  t_chamber: { label: 'Chamber wall', unit: '°C', color: '#f472b6' },
  t_lox: { label: 'LOX temperature', unit: '°C', color: '#67e8f9' },
  vib_z: { label: 'Axial vibration', unit: 'g', color: '#facc65' },
  v_bus: { label: 'DC bus', unit: 'V', color: '#c4b5fd' },
  i_act: { label: 'Actuator current', unit: 'A', color: '#86efac' },
} as const satisfies Record<Channel, { label: string; unit: string; color: string }>

export const STATE_NAMES = [
  'IDLE',
  'PRE_CHECK',
  'PRESSURIZING',
  'ARMED',
  'IGNITION',
  'COOLDOWN',
  'SAFE',
  'ABORTED',
] as const
export type State = (typeof STATE_NAMES)[number]
export const FSM = {
  IDLE: 0,
  PRE_CHECK: 1,
  PRESSURIZING: 2,
  ARMED: 3,
  IGNITION: 4,
  COOLDOWN: 5,
  SAFE: 6,
  ABORTED: 7,
} as const satisfies Record<State, number>
export type StateCode = (typeof FSM)[State]

export const VALVES = {
  V_LOX_MAIN: 1,
  V_FUEL_MAIN: 2,
  V_N2_PRESS: 4,
  V_PURGE: 8,
  IGNITER: 16,
} as const
export type Valve = keyof typeof VALVES
export const isOpen = (mask: number, valve: Valve) => (mask & VALVES[valve]) !== 0
export const toMask = (...valves: Valve[]) =>
  valves.reduce((mask, valve) => mask | VALVES[valve], 0)
export const FAULTS = ['LOX_LEAK', 'CHAMBER_SPIKE', 'UDP_DROP_15', 'LOSS_OF_SIGNAL'] as const
export type Fault = (typeof FAULTS)[number]
export const CSV_COLUMNS = ['t_ms', ...CHANNELS, 'valve_bitmask', 'fsm_state'] as const
export const isChannel = (name: string): name is Channel => CHANNELS.some((key) => key === name)
export function readings(channels: readonly number[]): Readings {
  if (channels.length !== CHANNELS.length) throw new RangeError('Expected 12 analog channels')
  return Object.fromEntries(CHANNELS.map((name, i) => [name, channels[i]])) as Readings
}

export interface TelemetryFrame {
  fsm_state: StateCode
  seq_num: number
  timestamp_us: bigint
  channels: readonly number[]
  valve_bitmask: number
}

/** JSON transport keeps the full 64-bit timestamp as a decimal string. */
export interface Sample extends Omit<TelemetryFrame, 'timestamp_us'> {
  timestamp_us: string
}
export interface Integrity {
  total_frames: number
  packet_loss_count: number
  corrupted_packet_count: number
}
export interface Violation {
  from_t_ms: number
  to_t_ms: number
  peak_value: number
}
export interface RequirementResult {
  id: string
  title: string
  severity: 'CRITICAL' | 'WARNING'
  status: 'PASS' | 'FAIL'
  measured_value: number | null
  threshold: number
  unit: string
  margin_pct: number | null
  first_violation_t_ms: number | null
  violation_windows: Violation[]
}
export type Verdict = 'PASS' | 'PASS_WITH_WARNINGS' | 'FAIL'
export type Qualification = 'PENDING' | 'QUALIFIED' | 'FAILED' | 'QUARANTINED'
export const ASSET_TYPES = ['ENGINE', 'TURBOPUMP', 'CHAMBER', 'AVIONICS_BOX'] as const
export type AssetType = (typeof ASSET_TYPES)[number]
export const ANNOTATION_TYPES = ['OBSERVATION', 'ANOMALY', 'ACTION_ITEM'] as const
export type AnnotationType = (typeof ANNOTATION_TYPES)[number]
export type Alignment = 'start' | 't0'
interface TimeAxis {
  timestampsMs: number[]
  sampleCount: number
  t0OffsetMs: number | null
}
export type Envelope = { min: number[]; avg: number[]; max: number[] }
export type TelemetryQuery = TimeAxis &
  (
    | { mode: 'raw'; series: Partial<Record<Channel, number[]>> }
    | { mode: 'envelope'; bucketMs: number; series: Partial<Record<Channel, Envelope>> }
  )
