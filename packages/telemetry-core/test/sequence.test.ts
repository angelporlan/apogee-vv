import { encodeFrame, FSM } from '@apogee/protocol'
import { expect, it } from 'vitest'
import { SequenceTracker } from '../src/receiver.js'

function packet(seq_num: number, us = seq_num * 10000) {
  return encodeFrame({
    channels: Array(12).fill(1),
    fsm_state: FSM.PRE_CHECK,
    valve_bitmask: 0,
    seq_num,
    timestamp_us: BigInt(us),
  })
}
it('charges a bad packet once and detects other missing frames', () => {
  const tracker = new SequenceTracker()
  tracker.consume(packet(0), true)
  const bad = packet(1)
  bad.writeUInt8(bad.readUInt8(17) ^ 1, 17)
  expect(tracker.consume(bad, true)).toBeUndefined()
  expect(tracker.consume(packet(4), true)).toMatchObject({ gap: 3, lost: 2 })
  expect(tracker.counters).toEqual({
    total_frames: 2,
    packet_loss_count: 2,
    corrupted_packet_count: 1,
  })
  expect(tracker.consume(packet(3), true)).toBeUndefined()
  expect(tracker.consume(packet(4), true)).toBeUndefined()
  expect(tracker.consume(packet(5), true)?.gap).toBe(0)
})
it('counts leading gaps and refuses late, regressing and repeated observations', () => {
  const tracker = new SequenceTracker()
  expect(tracker.consume(packet(4), true)?.lost).toBe(4)
  expect(tracker.consume(packet(5, 30000), true)).toBeUndefined()
  expect(tracker.consume(packet(3, 70000), true)).toBeUndefined()
  expect(tracker.consume(packet(4, 70000), true)).toBeUndefined()
  expect(tracker.consume(packet(5), true)?.gap).toBe(0)
  expect(tracker.counters.total_frames).toBe(2)
})
