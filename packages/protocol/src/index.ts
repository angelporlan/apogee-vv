import { Buffer } from 'node:buffer'
import { CHANNELS, type StateCode, type TelemetryFrame } from './model.js'

export * from './model.js'
export const FRAME_BYTES = 68
export const MAGIC = 0xa55a
export const VERSION = 1

export type DecodeError =
  'INVALID_LENGTH' | 'INVALID_MAGIC' | 'UNSUPPORTED_VERSION' | 'CRC_MISMATCH'
export type DecodeResult = { ok: true; frame: TelemetryFrame } | { ok: false; error: DecodeError }

/** CRC-16/CCITT-FALSE. Non-reflected, init 0xffff, polynomial 0x1021, no final XOR. */
export function crc16(bytes: Uint8Array): number {
  let crc = 0xffff
  for (const byte of bytes) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff
    }
  }
  return crc
}

export function encodeFrame(frame: TelemetryFrame): Buffer {
  if (frame.channels.length !== CHANNELS.length) throw new RangeError('Expected 12 analog channels')
  if (![frame.fsm_state, frame.seq_num, frame.valve_bitmask].every(Number.isInteger)) {
    throw new RangeError('State, sequence and valve mask must be integers')
  }
  const bytes = Buffer.allocUnsafe(FRAME_BYTES)
  bytes.writeUInt16BE(MAGIC, 0)
  bytes.writeUInt8(VERSION, 2)
  bytes.writeUInt8(frame.fsm_state, 3)
  bytes.writeUInt32BE(frame.seq_num, 4)
  bytes.writeBigUInt64BE(frame.timestamp_us, 8)
  for (const [i, value] of frame.channels.entries()) {
    if (!Number.isFinite(Math.fround(value)))
      throw new RangeError(`Invalid float32 at channel ${i}`)
    bytes.writeFloatBE(value, 16 + 4 * i)
  }
  bytes.writeUInt16BE(frame.valve_bitmask, 64)
  bytes.writeUInt16BE(crc16(bytes.subarray(0, 66)), 66)
  return bytes
}

export function decodeFrame(bytes: Buffer): DecodeResult {
  if (bytes.length !== FRAME_BYTES) return { ok: false, error: 'INVALID_LENGTH' }
  if (bytes.readUInt16BE(0) !== MAGIC) return { ok: false, error: 'INVALID_MAGIC' }
  if (bytes.readUInt8(2) !== VERSION) return { ok: false, error: 'UNSUPPORTED_VERSION' }
  if (crc16(bytes.subarray(0, 66)) !== bytes.readUInt16BE(66))
    return { ok: false, error: 'CRC_MISMATCH' }
  return {
    ok: true,
    frame: {
      fsm_state: bytes.readUInt8(3) as StateCode,
      seq_num: bytes.readUInt32BE(4),
      timestamp_us: bytes.readBigUInt64BE(8),
      channels: CHANNELS.map((_, i) => bytes.readFloatBE(16 + 4 * i)),
      valve_bitmask: bytes.readUInt16BE(64),
    },
  }
}
