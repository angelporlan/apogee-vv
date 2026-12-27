import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { Evaluation, parseSpecification, qualificationPdf, type ReportInput } from '../src/index.js'

const spec = parseSpecification(
  readFileSync(new URL('../../../specs/hotfire-nominal-v1.yaml', import.meta.url), 'utf8'),
)
function example(commands: number): ReportInput {
  const context = {
    t0_offset_ms: 0,
    meco_offset_ms: 8000,
    total_frames: 800,
    sample_rate_hz: 100,
    packet_loss_count: 0,
    corrupted_packet_count: 0,
  }
  const engine = new Evaluation(spec, context)
  for (let i = 0; i < 800; i++)
    engine.push({
      seq_num: i,
      elapsed_ms: i * 10,
      values: { p_chamber: i > 600 ? 38 : Math.min(43, 1 + i), t_nozzle: 900 },
    })
  const result = engine.finish()
  const stamp = '2026-12-27T12:15:00.000Z'
  const run_id = randomUUID(),
    uut_id = randomUUID()
  const serial_number = 'ASSEMBLY-SN092'
  const asset = { serial_number, part_type: 'ENGINE', revision: 'Rev-D2' } as const
  const reference = {
    uut_id,
    spec_id: spec.id,
    spec_sha256: spec.sha256,
    overall_verdict: result.overall_verdict,
  }
  return {
    asset,
    run: {
      ...reference,
      ...context,
      id: run_id,
      name: 'Stand acceptance run',
      serial_number,
      bench_id: 'HIL-SIM-01',
      firmware_version: 'ecu-v2.4.1',
      ingestion_source: 'LIVE_UDP',
      source_filename: null,
      status: 'COMPLETED',
      t0_ignition_at: stamp,
      started_at: stamp,
      ended_at: '2026-12-27T12:15:08.000Z',
      duration_ms: 8000,
      abort_reason: null,
    },
    report: {
      ...reference,
      id: randomUUID(),
      run_id,
      results: result.results,
      spec_yaml: spec.yaml,
      generated_at: stamp,
      qualification_status: 'QUARANTINED',
    },
    audit: Array.from({ length: commands }, (_, i) => ({
      id: String(i),
      run_id,
      command_id: randomUUID(),
      operator_id: 'A. Porlán — Elche',
      command_type: i === commands - 1 ? 'CUTOFF' : 'ARM',
      payload: {},
      ack_status: i === commands - 1 ? 'ACKED' : 'REJECTED',
      rejection_reason: i === commands - 1 ? null : 'INTERLOCK_DWELL',
      issued_at: stamp,
      acked_at: stamp,
      latency_ms: 2,
    })),
  }
}

it.each([0, 8, 36])(
  'writes readable engineering evidence across pages with %i commands',
  async (commands) => {
    const data = example(commands)
    const pdf = await qualificationPdf(data)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdf.subarray(-20).toString()).toContain('%%EOF')
    const text = execFileSync('pdftotext', ['-layout', '-', '-'], { input: pdf, encoding: 'utf8' })
    expect(text).toContain('Test Qualification Report')
    expect(text).toContain(data.run.id)
    expect(text).toContain(data.asset.serial_number)
    expect(text).toContain(spec.sha256)
    expect(text).toContain('QUARANTINED')
    expect(text).toContain('FAIL')
    for (const rule of spec.requirements) expect(text).toContain(rule.id)
    for (const entry of data.audit) expect(text).toContain(entry.command_id)
    if (commands) {
      expect(text).toContain('A. Porlán')
      expect(text).toContain('CUTOFF')
      expect(text).toContain('INTERLOCK_DWELL')
    }
    if (process.env.PDF_PROOF_DIR)
      writeFileSync(`${process.env.PDF_PROOF_DIR}/validation-${commands}.pdf`, pdf)
  },
)
