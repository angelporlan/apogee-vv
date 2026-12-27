import { createHash } from 'node:crypto'
import { CSV_COLUMNS } from '@apogee/protocol'
import { expect, it } from 'vitest'
import { capture } from './generate-samples.js'

function digest(spike: boolean) {
  const hash = createHash('sha256')
  let rows = 0
  const high: number[] = []
  for (const block of capture(spike)) {
    if (block.startsWith('t_ms')) {
      expect(block.trim()).toBe(CSV_COLUMNS.join(','))
      continue
    }
    for (const row of block.trimEnd().split('\n')) {
      const [t, p, ...fields] = row.split(',')
      if (Number(t) !== 2 * rows || fields.length !== 13)
        throw Error(`Unexpected sample at row ${rows}`)
      if (Number(p) > 62) {
        high.push(Number(t))
        expect(Number(p)).toBe(68.4)
      }
      if (Number(t) >= 142350 && Number(t) < 142365) hash.update(fields.join(','))
      else hash.update(row)
      rows++
    }
  }
  expect(rows).toBe(150000)
  expect(high).toEqual(
    spike ? [142350, 142352, 142354, 142356, 142358, 142360, 142362, 142364] : [],
  )
  return hash.digest('hex')
}

it('reproduces both 500 Hz captures with only the intended chamber excursion', () => {
  expect(digest(false)).toEqual(digest(true))
}, 15000)
