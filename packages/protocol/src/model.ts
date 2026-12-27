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

export const DEMO_SEQUENCE = [
  { command: 'PRESSURIZE', after_ms: 2000 },
  { command: 'ARM', after_ms: 3000 },
  { command: 'IGNITE', after_ms: 1500 },
  { command: 'CUTOFF', after_ms: 8000 },
  { command: 'SAFE', after_ms: 3500 },
] as const
export type Rate = 100 | 500
export interface RunIdentity {
  run_id: string
  uut_serial: string
  firmware_version: string
  rate: Rate
}
export type SimulatorCommand =
  | ({ type: 'START_RUN' | 'RUN_NOMINAL_DEMO' } & RunIdentity)
  | { type: 'SET_RATE'; rate: Rate }
  | { type: 'SET_STATE'; state: State; run_id: string; revision: number }
  | { type: 'STOP_RUN' | 'CLEAR_FAULTS'; run_id: string }
  | { type: 'INJECT_FAULT'; fault: Fault; run_id: string }

export interface SimulatorStatus {
  state: State
  valves: number
  sim_timestamp_us: string
  rate: Rate
  faults: Fault[]
  run_id: string | null
}
export interface SimulatorAck extends SimulatorStatus {
  ack: true
  sequence?: typeof DEMO_SEQUENCE
}

export const COMMANDS = [
  'PRE_CHECK',
  'PRESSURIZE',
  'ARM',
  'IGNITE',
  'CUTOFF',
  'SAFE',
  'RESET',
  'ABORT',
  'COOLDOWN',
] as const
export type Command = (typeof COMMANDS)[number]
export const NEXT_COMMAND: Record<State, Command> = {
  IDLE: 'PRE_CHECK',
  PRE_CHECK: 'PRESSURIZE',
  PRESSURIZING: 'ARM',
  ARMED: 'IGNITE',
  IGNITION: 'CUTOFF',
  COOLDOWN: 'SAFE',
  SAFE: 'RESET',
  ABORTED: 'COOLDOWN',
}
export type AbortReason =
  | 'REDLINE_P_CHAMBER_OVERPRESSURE'
  | 'REDLINE_T_NOZZLE_OVERTEMP'
  | 'LOSS_OF_SIGNAL_WATCHDOG'
  | 'OPERATOR_ABORT'
  | 'CONTROL_LINK_FAILURE'
  | 'ACQUISITION_FAILURE'
  | 'DEMO_INTERLOCK'
  | 'CORE_RESTART'
  | 'CORE_SHUTDOWN'
export interface Interlock {
  key: string
  label: string
  ok: boolean
}
export interface Station extends Integrity {
  state: State
  run_id: string | null
  last_run_id: string | null
  udp_connected: boolean
  rate: Rate
  demo: boolean
  interlocks: Interlock[]
  faults: Fault[]
  abort_reason: AbortReason | null
  t0_offset_ms: number | null
}
export interface AuditEntry {
  id: string
  run_id: string | null
  command_id: string
  operator_id: string
  command_type: string
  payload: Record<string, unknown>
  ack_status: 'SENT' | 'ACKED' | 'REJECTED' | 'TIMEOUT'
  rejection_reason: string | null
  issued_at: string
  acked_at: string | null
  latency_ms: number
}
export interface Asset {
  id: string
  serial_number: string
  part_type: AssetType
  revision: string
  qualification_status: Qualification
  metadata: Record<string, unknown>
  created_at: string
  total_runs: number
  ignition_seconds: number
}
export interface Run extends Integrity {
  id: string
  name: string
  uut_id: string
  serial_number: string
  bench_id: string
  firmware_version: string
  ingestion_source: 'LIVE_UDP' | 'OFFLINE_CSV'
  source_filename: string | null
  spec_id: string
  spec_sha256: string
  status: 'INGESTING' | 'RUNNING' | 'COMPLETED' | 'ABORTED'
  t0_ignition_at: string | null
  started_at: string
  ended_at: string | null
  duration_ms: number
  t0_offset_ms: number | null
  sample_rate_hz: number
  abort_reason: string | null
  overall_verdict: Verdict | null
}
export interface Annotation {
  id: string
  run_id: string
  author_name: string
  category: AnnotationType
  channel: Channel | null
  t_start_ms: number
  t_end_ms: number | null
  body: string
  created_at: string
}
export interface QualificationReport {
  id: string
  run_id: string
  uut_id: string
  overall_verdict: Verdict
  qualification_status: Qualification
  spec_id: string
  spec_sha256: string
  spec_yaml: string
  results: RequirementResult[]
  generated_at: string
}
export interface SpecificationSummary {
  spec_id: string
  spec_sha256: string
}
