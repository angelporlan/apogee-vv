import {
  DEMO_SEQUENCE,
  FAULTS,
  STATE_NAMES,
  type SimulatorAck,
  type SimulatorCommand,
  type SimulatorStatus,
  type Rate,
  type RunIdentity,
} from '@apogee/protocol'
import Fastify from 'fastify'
import { z } from 'zod'
import { Plant } from './plant.js'

export { Plant } from './plant.js'

const rate = z.union([z.literal(100), z.literal(500)])
const runId = z.uuid()
const identity = {
  run_id: runId,
  uut_serial: z.string().min(1),
  firmware_version: z.string().min(1),
  rate,
}
const commandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('START_RUN'), ...identity }),
  z.strictObject({ type: z.literal('RUN_NOMINAL_DEMO'), ...identity }),
  z.strictObject({ type: z.literal('SET_RATE'), rate }),
  z.strictObject({
    type: z.literal('SET_STATE'),
    run_id: runId,
    state: z.enum(STATE_NAMES),
    revision: z.int().positive(),
  }),
  z.strictObject({ type: z.literal('STOP_RUN'), run_id: runId }),
  z.strictObject({ type: z.literal('INJECT_FAULT'), run_id: runId, fault: z.enum(FAULTS) }),
  z.strictObject({ type: z.literal('CLEAR_FAULTS'), run_id: runId }),
])

export class Bench {
  plant: Plant
  identity: RunIdentity | null = null
  revision = 0
  private nextDue = 0
  private timer: NodeJS.Timeout | undefined
  private sendTimes: (number | null)[] = []
  private timedRun: string | null = null

  constructor(readonly idleRate: Rate = 100) {
    this.plant = new Plant(idleRate)
  }
  get status(): SimulatorStatus {
    return {
      state: this.plant.state,
      rate: this.plant.rate,
      valves: this.plant.valves,
      faults: this.plant.activeFaults,
      run_id: this.identity?.run_id ?? null,
      sim_timestamp_us: String(this.plant.timeUs),
    }
  }
  get timings() {
    return { run_id: this.timedRun, send_us: this.sendTimes }
  }

  command(command: SimulatorCommand): SimulatorAck {
    if (command.type === 'START_RUN' || command.type === 'RUN_NOMINAL_DEMO') {
      if (this.identity) throw Error('BENCH_OCCUPIED')
      const { run_id, uut_serial, firmware_version, rate } = command
      this.identity = { run_id, uut_serial, firmware_version, rate }
      this.timedRun = run_id
      this.revision = 0
      this.sendTimes = []
      this.plant = new Plant(rate)
      this.plant.setState('PRE_CHECK')
      this.nextDue = performance.now()
    } else if (command.type === 'SET_RATE') {
      this.plant.rate = command.rate
      this.nextDue = performance.now()
    } else {
      if (command.run_id !== this.identity?.run_id) throw Error('RUN_MISMATCH')
      switch (command.type) {
        case 'STOP_RUN':
          this.identity = null
          this.plant = new Plant(this.idleRate)
          this.nextDue = performance.now()
          break
        case 'SET_STATE':
          if (command.revision <= this.revision) throw Error('STALE_STATE_COMMAND')
          this.revision = command.revision
          this.plant.setState(command.state)
          break
        case 'INJECT_FAULT':
          this.plant.inject(command.fault)
          break
        case 'CLEAR_FAULTS':
          this.plant.clearFaults()
          break
      }
    }
    // The core advances this plan only after checking each guard and obtaining an ACK.
    return {
      ack: true,
      ...this.status,
      ...(command.type === 'RUN_NOMINAL_DEMO' ? { sequence: DEMO_SEQUENCE } : {}),
    }
  }

  start(send: (bytes: Buffer) => void) {
    this.nextDue = performance.now()
    const tick = () => {
      const now = performance.now()
      // Bound catch-up work on a preempted process. Keep a fixed physical step.
      if (now - this.nextDue > 100) this.nextDue = now
      while (this.nextDue <= now) {
        const { frame, bytes } = this.plant.step()
        if (this.identity && frame.seq_num < 20000) {
          this.sendTimes.push(bytes ? Number(process.hrtime.bigint() / 1000n) : null)
        }
        if (bytes) send(bytes)
        this.nextDue += 1000 / this.plant.rate
      }
      this.timer = setTimeout(tick, Math.max(1, this.nextDue - performance.now()))
    }
    tick()
  }
  stop() {
    clearTimeout(this.timer)
  }
}

export function buildSimulator(bench: Bench) {
  const app = Fastify({ bodyLimit: 4096 })
  app.get('/sim/health', async () => ({
    ...bench.status,
    identity: bench.identity,
    revision: bench.revision,
  }))
  app.get('/sim/timing', async () => bench.timings)
  app.post('/sim/command', async (req, reply) => {
    const result = commandSchema.safeParse(req.body)
    if (!result.success) return reply.code(400).send({ error: 'Invalid simulator command' })
    try {
      return bench.command(result.data)
    } catch (error) {
      return reply
        .code(409)
        .send({ error: error instanceof Error ? error.message : 'Command rejected' })
    }
  })
  app.addHook('onClose', async () => bench.stop())
  return app
}
