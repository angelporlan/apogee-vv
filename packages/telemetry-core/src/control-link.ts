import type { SimulatorAck, SimulatorCommand, SimulatorStatus } from '@apogee/protocol'
import { ApiError } from './db.js'

export class ControlLink {
  constructor(private base: string) {}

  private async request<T>(path: string, command?: SimulatorCommand): Promise<T> {
    let response: Response
    try {
      response = await fetch(`${this.base}/sim/${path}`, {
        ...(command
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(command),
            }
          : {}),
        signal: AbortSignal.timeout(1200),
      })
    } catch {
      throw new ApiError(504, 'SIMULATOR_TIMEOUT')
    }
    if (!response.ok) throw new ApiError(502, 'SIMULATOR_REJECTED')
    return (await response.json()) as T
  }

  async send(command: SimulatorCommand) {
    const reply = await this.request<SimulatorAck>('command', command)
    if (!reply.ack || (command.type === 'SET_STATE' && reply.state !== command.state))
      throw new ApiError(502, 'INVALID_ACK')
    return reply
  }
  status() {
    return this.request<SimulatorStatus>('health')
  }
  timing() {
    return this.request<{ run_id: string | null; send_us: (number | null)[] }>('timing')
  }
}
