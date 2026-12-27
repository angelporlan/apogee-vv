import {
  CHANNELS,
  FSM,
  VALVES,
  encodeFrame,
  toMask,
  type Fault,
  type Rate,
  type Readings,
  type State,
  type TelemetryFrame,
} from '@apogee/protocol'

/** Seeded uniform source and a paired Box–Muller transform for repeatable sensor noise. */
class Noise {
  private spare: number | undefined
  constructor(private seed: number) {}
  uniform() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0
    return (this.seed + 0.5) / 4294967296
  }
  normal(sigma: number) {
    if (this.spare !== undefined) {
      const next = this.spare
      this.spare = undefined
      return next * sigma
    }
    const radius = Math.sqrt(-2 * Math.log(this.uniform()))
    const theta = 2 * Math.PI * this.uniform()
    this.spare = radius * Math.sin(theta)
    return radius * Math.cos(theta) * sigma
  }
}

const flow = toMask('V_LOX_MAIN', 'V_FUEL_MAIN', 'V_N2_PRESS')
const lag = (value: number, target: number, dt: number, tau: number) =>
  target + (value - target) * Math.exp(-dt / tau)

export class Plant {
  state: State = 'IDLE'
  timeUs = 0
  private enteredUs = 0
  private seq = 0
  private throttle = 0
  private chamber = 1
  private lox = 1.2
  private fuel = 1.2
  private nitrogen = 198
  private nozzle = 22
  private wall = 22
  private readonly noise: Noise
  private readonly faults = new Map<Fault, number>()

  constructor(
    public rate: Rate = 100,
    seed = 0x5ca1ab1e,
  ) {
    this.noise = new Noise(seed)
  }

  get activeFaults() {
    return [...this.faults.keys()]
  }
  get valves(): number {
    switch (this.state) {
      case 'PRE_CHECK':
      case 'ABORTED':
      case 'COOLDOWN':
        return VALVES.V_PURGE
      case 'PRESSURIZING':
        return VALVES.V_N2_PRESS
      case 'IGNITION':
        return flow | (this.timeUs - this.enteredUs < 250000 ? VALVES.IGNITER : 0)
      default:
        return 0
    }
  }
  setState(state: State) {
    this.state = state
    this.enteredUs = this.timeUs
  }
  inject(fault: Fault) {
    this.faults.set(fault, this.timeUs)
  }
  clearFaults() {
    this.faults.clear()
  }

  private evolve(): Readings {
    const dt = 1 / this.rate
    const fire = this.state === 'IGNITION'
    const charge = fire || this.state === 'ARMED' || this.state === 'PRESSURIZING'
    const n = this.noise
    const leakStart = this.faults.get('LOX_LEAK')
    const leak = leakStart === undefined || !charge ? 0 : ((this.timeUs - leakStart) * 2.5) / 1e6
    this.lox = lag(this.lox, charge ? (fire ? 53.95 : 54.5) : 1.2, dt, 0.32)
    this.fuel = lag(this.fuel, charge ? (fire ? 53.45 : 54) : 1.2, dt, 0.32)
    this.nitrogen = Math.max(
      175,
      this.nitrogen - dt * (this.valves & VALVES.V_PURGE ? 1.05 : charge ? 0.7 : 0),
    )
    // Two first-order stages bound the nominal start gradient while reproducing a smooth rise.
    this.throttle = lag(this.throttle, fire ? 1 : 0, dt, fire ? 0.13 : 0.055)
    this.chamber = lag(this.chamber, 1 + 42 * this.throttle, dt, fire ? 0.13 : 0.065)
    this.nozzle = lag(this.nozzle, fire ? 930 : 22, dt, fire ? 1.82 : 1.04)
    this.wall = lag(this.wall, fire ? 1260 : 22, dt, fire ? 0.88 : 1.19)
    const vibration = Math.sin((2 * Math.PI * 17 * this.timeUs) / 1e6)
    const p = this.faults.has('CHAMBER_SPIKE')
      ? 67.5 + 0.7 * vibration
      : Math.max(1, this.chamber - 0.92 * leak * this.throttle) + 0.035 * vibration * this.throttle
    const igniter = (this.valves & VALVES.IGNITER) !== 0
    const solenoids = (this.valves & 15).toString(2).split('1').length - 1
    return {
      p_chamber: p + n.normal(0.002),
      thrust: Math.max(0, (p - 1) * 0.715) + vibration * 0.09 * this.throttle + n.normal(0.025),
      p_inj: p * 1.18 + n.normal(0.04),
      p_lox: Math.max(1, this.lox - leak) + n.normal(0.035),
      p_fuel: this.fuel + n.normal(0.035),
      p_n2: this.nitrogen + n.normal(0.075),
      t_nozzle: this.nozzle + n.normal(0.45),
      t_chamber: this.wall + n.normal(0.7),
      t_lox: -182 + 0.15 * Math.sin(this.timeUs / 3e6) + n.normal(0.04),
      vib_z: Math.abs(0.05 + this.throttle * (3 + 0.36 * leak + n.normal(0.5)) + n.normal(0.012)),
      v_bus: 28 - solenoids * 0.063 - (igniter ? 0.09 : 0) + n.normal(0.02),
      i_act: 0.035 + 2.17 * solenoids + (igniter ? 2.45 : 0) + n.normal(0.01),
    }
  }

  step() {
    for (const [fault, start] of this.faults) {
      if (
        (fault === 'LOSS_OF_SIGNAL' && this.timeUs - start >= 3000000) ||
        (fault === 'CHAMBER_SPIKE' && this.timeUs - start >= 80000)
      )
        this.faults.delete(fault)
    }
    const values = this.evolve()
    const frame: TelemetryFrame = {
      fsm_state: FSM[this.state],
      seq_num: this.seq,
      timestamp_us: BigInt(this.timeUs),
      channels: CHANNELS.map((name) => values[name]),
      valve_bitmask: this.valves,
    }
    this.timeUs += 1e6 / this.rate
    this.seq = (this.seq + 1) >>> 0
    const degraded = this.faults.has('UDP_DROP_15')
    if (this.faults.has('LOSS_OF_SIGNAL') || (degraded && this.noise.uniform() < 0.15))
      return { frame, bytes: null }
    const bytes = encodeFrame(frame)
    if (degraded && this.noise.uniform() < 0.02) {
      const byte = 16 + Math.floor(this.noise.uniform() * 48)
      bytes.writeUInt8(bytes.readUInt8(byte) ^ (1 << Math.floor(this.noise.uniform() * 8)), byte)
    }
    return { frame, bytes }
  }
}
