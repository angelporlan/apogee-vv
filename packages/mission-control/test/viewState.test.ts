import { expect, it } from 'vitest'
import { encodeView, nearest, readView, realign } from '../src/analysis/viewState'
const run = { duration_ms: 18000, t0_offset_ms: 6500 }
const id = 'c91350c7-bff1-487f-9492-fff460e994bb'
it('restores a deep link including comparison, channels, ignition alignment and active note', () => {
  const search = `?from=4100&to=4850&ch=p_chamber,p_lox,vib_z&compare=${id}&align=t0&ann=${id}`
  const view = readView(search, run)
  expect(view).toEqual({
    from: 4100,
    to: 4850,
    ch: ['p_chamber', 'p_lox', 'vib_z'],
    compare: id,
    align: 't0',
    ann: id,
  })
  expect(encodeView(view)).toBe(search)
})
it('keeps the identical measured interval across alignment changes', () => {
  const initial = readView('?from=6000&to=8000', run)
  const shifted = realign(initial, run, 't0')
  expect(shifted).toMatchObject({ from: -500, to: 1500 })
  expect(realign(shifted, run, 'start')).toEqual(initial)
})
it('handles missing epochs, invalid zoom ranges, unknown channels and repeated names', () => {
  expect(readView('?align=t0&from=45&to=3&ch=bad,thrust,thrust&ann=bad', run)).toMatchObject({
    from: -6500,
    to: 11500,
    ch: ['thrust'],
    ann: '',
  })
  expect(
    readView('?align=t0&from=-400&to=99999', { duration_ms: 500, t0_offset_ms: null }),
  ).toMatchObject({ from: 0, to: 500 })
  expect(nearest([2, 4, 8], 6)).toBe(1)
  expect(nearest([2, 4, 8], 7)).toBe(2)
  expect(nearest([], 0)).toBe(-1)
})
