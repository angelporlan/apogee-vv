import { EventEmitter } from 'node:events'
import {
  COMMANDS,
  DEMO_SEQUENCE,
  FAULTS,
  type AbortReason,
  type Command,
  type Fault,
  type Rate,
  type State,
  type Station,
} from '@apogee/protocol'
import type { Pool } from 'pg'
import { z } from 'zod'
import { Audit, type Trace } from './audit.js'
import type { Broadcast } from './broadcast.js'
import type { ControlLink } from './control-link.js'
import {
  ApiError,
  createRun,
  label,
  newCapture,
  runFields,
  type Capture,
  type Specification,
} from './db.js'
import { monotonicUs, type Observation, type TelemetryLink } from './receiver.js'
import { IgnitionToken, Protection, transition } from './safety.js'

const actor = z.object({
  operator_id: label.default('A. Porlán — Elche'),
  run_id: z.uuid().optional(),
})
const actionBody = actor.extend({ command: z.enum(COMMANDS), token: z.string().optional() })
const startBody = actor.extend({
  name: label.optional(),
  uut_id: z.uuid().optional(),
  bench_id: label.default('HIL-SIM-01'),
  firmware_version: label.default('ecu-v2.4.1'),
  spec_id: label.default('hotfire-nominal-v1'),
  sample_rate_hz: z
    .union([z.literal(100), z.literal(500)])
    .default(process.env.SAMPLE_RATE_HZ === '500' ? 500 : 100),
})
type Session = Capture & {
  demo: boolean
  operator: string
  revision: number
  busy: boolean
  rate: Rate
  ignition: number | null
  reason: AbortReason | null
  faults: Fault[]
}
type Intent =
  'START_RUN' | 'RUN_NOMINAL_DEMO' | 'COMMAND' | 'ARM_TOKEN' | 'INJECT_FAULT' | 'CLEAR_FAULTS'
const conflict = (reason: string) => new ApiError(409, reason)
const system = 'SAFETY_MONITOR'

export class Operations extends EventEmitter<{ finished: [string] }> {
  private readonly protection = new Protection()
  private readonly token = new IgnitionToken()
  private readonly audit: Audit
  private readonly watchdog: NodeJS.Timeout
  private timer: NodeJS.Timeout | undefined
  private current: State = 'IDLE'
  private session: Session | undefined
  private previous: Session | undefined
  private reservation: { cancelled: boolean } | undefined
  private stopping = false
  private pendingAbort: Promise<unknown> | undefined
  constructor(
    private db: Pool,
    private link: TelemetryLink,
    private hub: Broadcast,
    private simulator: ControlLink,
    private specs: Map<string, Specification>,
  ) {
    super()
    this.audit = new Audit(db, hub)
    this.watchdog = setInterval(() => {
      if (this.protection.watchdog(this.current, monotonicUs()))
        this.automatic('LOSS_OF_SIGNAL_WATCHDOG')
    }, 100)
  }

  get status(): Station {
    const s = this.session
    return {
      state: this.current,
      run_id: s?.id ?? this.link.runId,
      last_run_id: this.previous?.id ?? null,
      udp_connected: this.link.ageMs < 500,
      rate: s?.rate ?? (process.env.SAMPLE_RATE_HZ === '500' ? 500 : 100),
      demo: s?.demo ?? false,
      interlocks: this.protection.interlocks(this.current, monotonicUs()),
      faults: s?.faults ?? [],
      abort_reason: s?.reason ?? null,
      t0_offset_ms: s?.ignition ?? null,
      ...this.link.counters,
    }
  }

  observe(sample: Observation) {
    const reason = this.protection.observe(this.current, sample)
    if (reason) this.automatic(reason, sample)
    if (!this.session && this.current === 'ABORTED' && sample.frame.fsm_state === 0)
      this.change('COOLDOWN')
    if (
      !this.session &&
      this.current === 'COOLDOWN' &&
      this.protection.interlocks('COOLDOWN', sample.receivedUs).every((check) => check.ok)
    )
      this.change('SAFE')
  }
  private alert(message: string) {
    this.hub.publish({ type: 'ALERT', run_id: this.session?.id ?? null, message })
  }
  acquisitionFailure(error: Error) {
    this.alert(error.message)
    this.automatic('ACQUISITION_FAILURE')
  }
  private change(state: State) {
    this.current = state
    this.hub.publish({ type: 'FSM_CHANGE', ...this.status })
  }
  private checkGuards() {
    const failed = this.protection.interlocks(this.current, monotonicUs()).filter((i) => !i.ok)
    if (failed.length) throw conflict(`INTERLOCK_${failed.map((i) => i.key).join('_')}`)
  }
  private active(runId?: string) {
    const s = this.session
    if (!s) throw conflict('NO_ACTIVE_RUN')
    if (runId && runId !== s.id) throw conflict('RUN_MISMATCH')
    return s
  }

  /** Validate inside the audit boundary. Never store a token or a raw request body. */
  async dispatch(intent: Intent, input: unknown, automated = false) {
    const body = input ?? {}
    const parsed = actor.safeParse(body)
    const operator = parsed.success ? parsed.data.operator_id : 'UNATTRIBUTED'
    const command = intent === 'COMMAND' ? actionBody.safeParse(body).data?.command : intent
    const auditId =
      this.session?.id ?? (this.current === 'SAFE' ? (this.previous?.id ?? null) : null)
    const answer = await this.audit.attempt(
      auditId,
      operator,
      command ?? 'INVALID_COMMAND',
      async (trace) => {
        const { run_id } = actor.parse(body)
        const confirm = { ack: true, command_id: trace.id }
        if (intent === 'START_RUN' || intent === 'RUN_NOMINAL_DEMO' || command === 'PRE_CHECK') {
          const id = await this.start(trace, startBody.parse(body), intent === 'RUN_NOMINAL_DEMO')
          return { ...confirm, id }
        }
        if (intent === 'COMMAND') {
          const request = actionBody.parse(body)
          if (request.command === 'ABORT' && this.reservation && !this.session) {
            this.reservation.cancelled = true
            return confirm
          }
          if (request.command === 'RESET') {
            if (this.current !== 'SAFE' || this.session) throw conflict('ILLEGAL_TRANSITION')
            if (run_id && run_id !== this.previous?.id) throw conflict('RUN_MISMATCH')
            this.checkGuards()
            clearTimeout(this.timer)
            this.change('IDLE')
            return confirm
          }
          const s = this.active(run_id)
          if (request.command === 'ABORT') {
            await this.abort(s, trace, 'OPERATOR_ABORT')
          } else {
            await this.step(s, request.command, operator, request.token)
            if (s.demo && !automated && !s.reason) {
              clearTimeout(this.timer)
              if (request.command === 'CUTOFF') this.schedulePhase(s, 4)
              else if (request.command !== 'SAFE') s.demo = false
            }
          }
          return confirm
        }
        const s = this.active(run_id)
        if (s.reason || s.busy || this.current === 'SAFE') throw conflict('COMMAND_IN_PROGRESS')
        if (intent === 'ARM_TOKEN') {
          if (this.current !== 'ARMED') throw conflict('NOT_ARMED')
          this.checkGuards()
          const value = this.token.issue(operator, s.id, monotonicUs())
          return { ...confirm, token: value, expires_in_ms: 10000 }
        }
        const fault =
          intent === 'INJECT_FAULT' ? z.object({ fault: z.enum(FAULTS) }).parse(body).fault : null
        if (fault) trace.payload = { fault }
        const reply = await this.simulator.send(
          fault
            ? { type: 'INJECT_FAULT', run_id: s.id, fault }
            : { type: 'CLEAR_FAULTS', run_id: s.id },
        )
        s.faults = reply.faults
        if (fault) {
          this.alert(`HIL · ${fault}`)
          if (fault === 'LOSS_OF_SIGNAL' || fault === 'CHAMBER_SPIKE') {
            setTimeout(
              () => {
                if (this.session === s)
                  void this.simulator
                    .status()
                    .then((status) => {
                      s.faults = status.faults
                    })
                    .catch(() => this.alert('Simulator status unavailable'))
              },
              fault === 'LOSS_OF_SIGNAL' ? 3100 : 120,
            ).unref()
          }
        }
        return { ...confirm, faults: s.faults }
      },
    )
    if (command === 'SAFE' && this.current === 'SAFE' && this.session)
      await this.finish(this.session)
    return { ...answer, state: this.current }
  }

  private async start(trace: Trace, body: z.infer<typeof startBody>, demo: boolean) {
    if (this.current !== 'IDLE' || this.session || this.reservation || this.stopping)
      throw conflict('BENCH_OCCUPIED')
    this.checkGuards()
    const reservation = { cancelled: false }
    this.reservation = reservation
    try {
      const uut =
        body.uut_id ??
        (await this.db.query("SELECT id FROM hardware_assets WHERE serial_number='TEPREL-C-SN004'"))
          .rows[0]?.id
      const metadata = runFields.parse({
        ...body,
        uut_id: uut,
        name: body.name ?? (demo ? 'Nominal hot-fire' : 'Manual hot-fire'),
      })
      const s: Session = {
        ...newCapture(),
        demo,
        operator: body.operator_id,
        revision: 0,
        busy: true,
        rate: body.sample_rate_hz,
        ignition: null,
        reason: null,
        faults: [],
      }
      const serial = await createRun(this.db, this.specs, s, metadata, { rate: s.rate })
      trace.run = s.id
      trace.payload = { serial_number: serial, sample_rate_hz: s.rate }
      if (reservation.cancelled || this.stopping || this.link.ageMs >= 500) {
        await this.db.query(
          "UPDATE test_runs SET status='ABORTED',ended_at=now(),abort_reason='START_CANCELLED' WHERE id=$1",
          [s.id],
        )
        this.emit('finished', s.id)
        throw conflict('START_CANCELLED')
      }
      this.protection.resetRun()
      this.link.begin(s)
      this.session = s
      this.change('PRE_CHECK')
      try {
        const reply = await this.simulator.send({
          type: demo ? 'RUN_NOMINAL_DEMO' : 'START_RUN',
          run_id: s.id,
          uut_serial: serial,
          firmware_version: metadata.firmware_version,
          rate: s.rate,
        })
        if (s.revision !== 0) throw conflict('SUPERSEDED_BY_ABORT')
        if (reply.state !== 'PRE_CHECK' || reply.run_id !== s.id)
          throw new ApiError(502, 'INVALID_START_ACK')
        s.busy = false
        if (demo) {
          if (JSON.stringify(reply.sequence) !== JSON.stringify(DEMO_SEQUENCE))
            throw new ApiError(502, 'INVALID_SEQUENCE')
          this.schedulePhase(s, 0)
        }
        return s.id
      } catch (error) {
        if (!s.reason) this.automatic('CONTROL_LINK_FAILURE')
        throw error
      }
    } finally {
      this.reservation = undefined
    }
  }

  private async step(s: Session, command: Command, operator: string, token?: string) {
    const target = transition(this.current, command)
    if (!target) throw conflict('ILLEGAL_TRANSITION')
    if (s.busy) throw conflict('COMMAND_IN_PROGRESS')
    this.checkGuards()
    if (command === 'IGNITE' && !this.token.consume(token, operator, s.id, monotonicUs()))
      throw conflict('IGNITION_TOKEN_INVALID')
    const revision = ++s.revision
    s.busy = true
    try {
      await this.simulator.send({ type: 'SET_STATE', state: target, run_id: s.id, revision })
      if (revision !== s.revision || this.session !== s) throw conflict('SUPERSEDED_BY_ABORT')
      if (target === 'IGNITION') {
        const now = new Date()
        s.ignition = now.getTime() - s.start
        this.change(target)
        await this.db.query('UPDATE test_runs SET t0_ignition_at=$2 WHERE id=$1', [s.id, now])
      } else this.change(target)
    } catch (error) {
      if (!s.reason && revision === s.revision) this.automatic('CONTROL_LINK_FAILURE')
      throw error
    } finally {
      if (s.revision === revision) s.busy = false
    }
  }

  private schedulePhase(s: Session, index: number) {
    const phase = DEMO_SEQUENCE[index]
    if (!phase || this.session !== s || s.reason || this.stopping) return
    clearTimeout(this.timer)
    this.timer = setTimeout(async () => {
      if (this.session !== s || s.reason || this.stopping) return
      const identity = { operator_id: s.operator, run_id: s.id }
      try {
        const grant = phase.command === 'IGNITE' ? await this.dispatch('ARM_TOKEN', identity) : null
        const token = grant && 'token' in grant ? grant.token : undefined
        if (this.session !== s || s.reason) return
        await this.dispatch('COMMAND', { ...identity, command: phase.command, token }, true)
        this.schedulePhase(s, index + 1)
      } catch (error) {
        this.alert(error instanceof Error ? error.message : 'SEQUENCE_FAILURE')
        if (this.session === s && !s.reason) this.automatic('DEMO_INTERLOCK')
      }
    }, phase.after_ms)
  }

  private automatic(reason: AbortReason, sample?: Observation) {
    const s = this.session
    if (!s || s.reason || !transition(this.current, 'ABORT')) return
    this.pendingAbort = this.audit
      .attempt(s.id, system, 'AUTO_ABORT', (trace) => this.abort(s, trace, reason, sample))
      .catch((error) => this.alert(error instanceof Error ? error.message : 'AUTO_ABORT_FAILURE'))
  }

  private async abort(s: Session, trace: Trace, reason: AbortReason, sample?: Observation) {
    if (!transition(this.current, 'ABORT')) throw conflict('ILLEGAL_TRANSITION')
    clearTimeout(this.timer)
    this.token.clear()
    const revision = ++s.revision
    s.busy = true
    s.reason ??= reason
    this.current = 'ABORTED'
    const stateUs = monotonicUs()
    const request = this.simulator.send({
      type: 'SET_STATE',
      state: 'ABORTED',
      run_id: s.id,
      revision,
    })
    const dispatchUs = monotonicUs()
    trace.payload = {
      reason,
      trigger_seq: sample?.frame.seq_num ?? null,
      trigger_received_us: sample?.receivedUs ?? null,
      state_us: stateUs,
      dispatched_us: dispatchUs,
      dispatch_ms: sample ? (dispatchUs - sample.receivedUs) / 1000 : null,
    }
    this.hub.publish({
      type: reason === 'OPERATOR_ABORT' ? 'ABORT' : 'AUTO_ABORT',
      reason,
      run_id: s.id,
      ...trace.payload,
    })
    this.change('ABORTED')
    try {
      const [ack, write] = await Promise.allSettled([
        request.then(() => {
          trace.payload.sim_ack_us = monotonicUs()
        }),
        this.db
          .query("UPDATE test_runs SET status='ABORTED',abort_reason=$2 WHERE id=$1", [
            s.id,
            s.reason,
          ])
          .then(() => {
            trace.payload.db_confirmed_us = monotonicUs()
          }),
      ])
      if (ack.status === 'rejected') throw ack.reason
      if (write.status === 'rejected') throw write.reason
    } finally {
      if (this.session === s && s.revision === revision) {
        s.busy = false
        if (!this.stopping) this.timer = setTimeout(() => void this.coolAfterAbort(s), 350)
      }
    }
  }

  private async coolAfterAbort(s: Session) {
    if (this.session !== s || this.stopping) return
    const identity = { operator_id: system, run_id: s.id }
    try {
      if (this.current === 'ABORTED')
        await this.dispatch('COMMAND', { ...identity, command: 'COOLDOWN' }, true)
      if (this.session !== s || this.stopping) return
      const revision = s.revision
      this.timer = setTimeout(async () => {
        if (this.session !== s || this.stopping || s.revision !== revision) return
        try {
          await this.dispatch('COMMAND', { ...identity, command: 'SAFE' }, true)
        } catch (error) {
          this.alert(error instanceof Error ? error.message : 'COOLDOWN_FAILURE')
          // Lost telemetry cannot certify SAFE. Close the record as ABORTED and retain that state.
          if (this.session === s && s.revision === revision) await this.closeAborted(s)
        }
      }, 3500)
    } catch (error) {
      this.alert(error instanceof Error ? error.message : 'PURGE_FAILURE')
      if (this.session === s) await this.closeAborted(s)
    }
  }

  private async closeAborted(s: Session) {
    this.current = 'ABORTED'
    try {
      await this.finish(s)
    } catch (error) {
      this.alert(error instanceof Error ? error.message : 'RUN_CLOSE_FAILED')
    }
  }

  private async finish(s: Session) {
    if (this.session !== s || s.busy) return
    clearTimeout(this.timer)
    s.busy = true
    this.token.clear()
    try {
      await this.simulator.send({ type: 'STOP_RUN', run_id: s.id })
    } catch {
      s.reason ??= 'CONTROL_LINK_FAILURE'
      this.current = 'ABORTED'
      this.alert('STOP_RUN was not acknowledged')
    }
    this.hub.flush()
    try {
      await this.link.finish()
    } catch {
      s.reason ??= 'ACQUISITION_FAILURE'
      this.current = 'ABORTED'
      this.alert('Live evidence incomplete')
    }
    await this.db.query(
      `UPDATE test_runs SET ended_at=now(),status=$2,abort_reason=$3 WHERE id=$1`,
      [s.id, s.reason ? 'ABORTED' : 'COMPLETED', s.reason],
    )
    this.previous = s
    this.session = undefined
    this.hub.publish({ type: 'RUN_FINISHED', run_id: s.id, abort_reason: s.reason })
    this.emit('finished', s.id)
    if (this.current === 'SAFE' && (s.demo || s.reason) && !this.stopping) {
      this.timer = setTimeout(() => {
        if (this.previous === s && !this.session && this.current === 'SAFE') {
          void this.dispatch(
            'COMMAND',
            { command: 'RESET', operator_id: system, run_id: s.id },
            true,
          ).catch(() => this.alert('Reset requires a fresh idle link'))
        }
      }, 750)
    }
  }

  /** Reconcile an interrupted capture. Never replay a previous command sequence. */
  async recover() {
    const open = await this.db.query<{ id: string }>(`SELECT id FROM test_runs
     WHERE ingestion_source='LIVE_UDP' AND ended_at IS NULL`)
    for (const { id } of open.rows) {
      await this.audit.attempt(id, system, 'AUTO_ABORT', async (trace) => {
        trace.payload = { reason: 'CORE_RESTART' }
        const bench = await this.simulator.status()
        if (bench.run_id === id) {
          await this.simulator.send({
            type: 'SET_STATE',
            run_id: id,
            state: 'ABORTED',
            revision: 2147483647,
          })
          await this.simulator.send({ type: 'STOP_RUN', run_id: id })
        }
      })
      await this.db.query(
        `UPDATE test_runs SET status='ABORTED',ended_at=now(),
       abort_reason=COALESCE(abort_reason,'CORE_RESTART') WHERE id=$1`,
        [id],
      )
      this.emit('finished', id)
    }
  }

  async shutdown() {
    this.stopping = true
    clearInterval(this.watchdog)
    clearTimeout(this.timer)
    if (this.reservation) this.reservation.cancelled = true
    this.automatic('CORE_SHUTDOWN')
    await this.pendingAbort
    if (this.session) await this.finish(this.session)
  }
}
