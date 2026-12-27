import { describe, expect, it } from 'vitest'
import {
  CHANNELS,
  CHANNEL_META,
  FSM,
  STATE_NAMES,
  VALVES,
  crc16,
  decodeFrame,
  encodeFrame,
  isOpen,
  readings,
  toMask,
  type TelemetryFrame,
} from '../src/index.js'

const frame: TelemetryFrame = {
  fsm_state: FSM.IGNITION,
  seq_num: 0x10203040,
  timestamp_us: 0xfedcba9876543210n,
  channels: [43.25, 30.125, 50, 54, 53, 191.5, 750, 1234, -181, 3.5, 28, 8],
  valve_bitmask: 0x801f,
}
// Produced independently with Python struct.pack(">HBBIQ12fH") and binascii.crc_hqx(..., 0xffff).
const reference = Buffer.from(
  'a55a010410203040fedcba9876543210422d000041f10000424800004258000042540000433f8000443b8000449a4000c33500004060000041e0000041000000801f84d5',
  'hex',
)
describe('68-byte bench protocol', () => {
  it('passes the standard CCITT-FALSE check', () => {
    expect(crc16(Buffer.from('123456789'))).toBe(0x29b1)
    expect(crc16(Buffer.alloc(0))).toBe(0xffff)
  })
  it('matches an independent binary fixture, including the high timestamp bits', () => {
    expect(encodeFrame(frame)).toEqual(reference)
    expect(decodeFrame(reference)).toEqual({ ok: true, frame })
  })
  it('detects all 544 possible single-bit mutations', () => {
    for (let bit = 0; bit < 544; bit++) {
      const bytes = Buffer.from(reference)
      const offset = bit >>> 3
      bytes.writeUInt8(bytes.readUInt8(offset) ^ (1 << (bit % 8)), offset)
      const error = bit < 16 ? 'INVALID_MAGIC' : bit < 24 ? 'UNSUPPORTED_VERSION' : 'CRC_MISMATCH'
      expect(decodeFrame(bytes), `bit ${bit}`).toEqual({ ok: false, error })
    }
  })
  it.each([0, 1, 16, 66, 67, 69, 136])('rejects %i bytes before reading any field', (size) => {
    expect(decodeFrame(Buffer.alloc(size))).toEqual({ ok: false, error: 'INVALID_LENGTH' })
  })
  it('covers unsigned boundary values and float32 rounding', () => {
    for (const max of [false, true]) {
      const f = {
        ...frame,
        seq_num: max ? 0xffffffff : 0,
        timestamp_us: max ? 0xffffffffffffffffn : 0n,
        channels: CHANNELS.map((_, i) => Math.sin(i) * 180),
        valve_bitmask: max ? 0xffff : 0,
      }
      expect(decodeFrame(encodeFrame(f))).toEqual({
        ok: true,
        frame: { ...f, channels: f.channels.map(Math.fround) },
      })
    }
  })
  it('refuses incomplete or unrepresentable payloads before transmission', () => {
    for (const change of [
      { channels: [] },
      { channels: Array(12).fill(NaN) },
      { channels: Array(12).fill(1e40) },
      { seq_num: -1 },
      { seq_num: 3.2 },
      { seq_num: 2 ** 32 },
      { timestamp_us: 2n ** 64n },
      { valve_bitmask: 65536 },
    ]) {
      expect(() => encodeFrame({ ...frame, ...change })).toThrow()
    }
  })
  it('keeps state codes, analog order and valve bits independent', () => {
    for (const [i, state] of STATE_NAMES.entries()) expect(FSM[state]).toBe(i)
    expect(Object.keys(CHANNEL_META)).toEqual([...CHANNELS])
    expect(readings(frame.channels)).toMatchObject({ t_lox: -181, p_chamber: 43.25, i_act: 8 })
    expect(() => readings([1])).toThrow()
    expect(toMask('V_LOX_MAIN', 'V_FUEL_MAIN', 'IGNITER')).toBe(19)
    expect(isOpen(VALVES.V_N2_PRESS, 'V_PURGE')).toBe(false)
    expect(isOpen(0xffff, 'IGNITER')).toBe(true)
  })
})
