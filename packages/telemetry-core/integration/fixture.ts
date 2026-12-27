import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { database } from '../src/db.js'

export const root = fileURLToPath(new URL('../../../', import.meta.url))
/** A unique test namespace keeps all generated runs and UUT decisions off the operator tables. */
export async function testDatabase() {
  const bootstrap = database()
  const schema = `test_apogee_${randomUUID().replaceAll('-', '')}`
  await bootstrap.query('CREATE EXTENSION IF NOT EXISTS timescaledb')
  await bootstrap.query('CREATE EXTENSION IF NOT EXISTS pgcrypto')
  await bootstrap.query(`CREATE SCHEMA ${schema}`)
  const db = database(`-c search_path=${schema},public`)
  const close = async () => {
    await db.end()
    if (!/^test_apogee_[0-9a-f]{32}$/.test(schema)) throw Error('Invalid test namespace')
    await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`)
    await bootstrap.end()
  }
  try {
    const migrations = path.join(root, 'db/migrations')
    for (const name of (await readdir(migrations)).filter((f) => f.endsWith('.sql')).sort()) {
      await db.query(await readFile(path.join(migrations, name), 'utf8'))
    }
    const uutId = (
      await db.query("SELECT id FROM hardware_assets WHERE serial_number='TEPREL-C-SN004'")
    ).rows[0].id as string
    const meta = {
      name: 'Engineering acceptance',
      uut_id: uutId,
      spec_id: 'hotfire-nominal-v1',
      bench_id: 'HIL-SIM-01',
      firmware_version: 'ecu-test-01',
    }
    return {
      db,
      meta,
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
