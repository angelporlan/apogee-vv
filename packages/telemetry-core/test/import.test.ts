import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { CSV_COLUMNS } from '@apogee/protocol'
import { parse } from 'csv-parse'
import { describe, expect, it } from 'vitest'
import { CsvTransform } from '../src/import.js'

const header = CSV_COLUMNS.join(',')
const row = '0,1.1,0,1.1,54,54,195,22,22,-181,0.05,28,2.4,65535,1'

async function stream(csv: string) {
  const transform = new CsvTransform({ id: 'cbcb8574-f5b4-4361-8042-982f33fba375', start: 1000000 })
  let output = ''
  transform.on('data', (data) => {
    output += data
  })
  await pipeline(
    Readable.from([csv.slice(0, 51), csv.slice(51)]),
    parse({ relax_column_count: true }),
    transform,
  )
  return { transform, output }
}
describe('streaming capture normalization', () => {
  it('preserves uint16 masks in a signed column and locates the first sample above 10 bar', async () => {
    const lines = [header, row, row.replace('0,1.1', '2,10'), row.replace('0,1.1', '4,10.01')]
    const { transform, output } = await stream(lines.join('\r\n'))
    expect(transform.count).toBe(3)
    expect(transform.rate).toBe(500)
    expect(transform.t0).toBe(4)
    expect(output).toContain('1970-01-01T00:16:40.004Z')
    expect(output.trimEnd()).toMatch(/,-1$/)
  })
  it.each([
    [row.replace('28', 'NaN'), 'v_bus'],
    [row.replace('195', 'Infinity'), 'p_n2'],
    [row.replace('22,22', '22,'), 't_chamber'],
    [row.replace('65535', '65536'), 'valve_bitmask'],
    [row.replace(/1$/, '8'), 'fsm_state'],
    [row.slice(0, -2), 'fsm_state'],
    [row.replace('0,1.1', '-1,1.1'), 't_ms'],
    [row.replace('54', '1e60'), 'p_lox'],
  ])('identifies bad fields in %s', async (bad, column) => {
    await expect(stream([header, bad].join('\n'))).rejects.toMatchObject({
      statusCode: 400,
      details: { column, line: 2 },
    })
  })
  it('rejects repeated times, an absent first record and unordered columns', async () => {
    await expect(stream([header, row, row].join('\n'))).rejects.toMatchObject({
      details: { line: 3, column: 't_ms' },
    })
    await expect(stream(header)).rejects.toThrow('No telemetry records')
    await expect(stream(header.replace('thrust', 'p_lox'))).rejects.toMatchObject({
      details: { line: 1, column: 'thrust' },
    })
  })
})
