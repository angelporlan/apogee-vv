import PDFDocument from 'pdfkit'
import { CHANNEL_META } from '@apogee/protocol'
import { parseSpecification } from './specification.js'
import type {
  Asset,
  AuditEntry,
  QualificationReport,
  RequirementResult,
  Run,
} from '@apogee/protocol'

export interface ReportInput {
  run: Run
  asset: Pick<Asset, 'serial_number' | 'part_type' | 'revision'>
  report: QualificationReport
  audit: AuditEntry[]
}

const ink = '#102236',
  muted = '#50627a',
  line = '#d6e0ea',
  pale = '#f1f5f9',
  blue = '#11688b'
const colors = { PASS: '#0e7559', FAIL: '#b42332', PASS_WITH_WARNINGS: '#985206' } as const
const sans = 'Helvetica',
  bold = 'Helvetica-Bold',
  mono = 'Courier'
const utc = (date: string) => new Date(date).toISOString().replace('T', ' ').replace('Z', ' UTC')
const number = (n: number | null, digits = 2) =>
  n === null ? 'N/A' : Number(n.toFixed(digits)).toString()
const time = (n: number | null) => (n === null ? '-' : `${n >= 0 ? '+' : ''}${number(n)}`)
const measure = (value: number | null, row: RequirementResult) =>
  value === null
    ? 'N/A'
    : row.unit === 'ratio'
      ? `${number(value * 100, 4)}%`
      : `${number(value)} ${row.unit}`
const formatCount = (n: number) => n.toLocaleString('en-US')

class Layout {
  readonly doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false, bufferPages: true })
  private bottom = 0
  constructor(private input: ReportInput) {
    this.doc.info.Title = 'Apogee-VV Qualification Report'
    this.doc.info.Author = 'Apogee-VV Test Engineering'
    this.doc.info.Subject = `${input.run.name} / ${input.asset.serial_number}`
  }
  private text(
    value: string,
    x: number,
    y: number,
    width: number,
    size = 10,
    font = sans,
    color = ink,
    align: 'left' | 'right' = 'left',
  ) {
    const d = this.doc.font(font).fontSize(size).fillColor(color)
    let str = value.replace(/[\r\n]/g, ' ')
    while (d.widthOfString(str) > width && size > 7.5) {
      size -= 0.25
      d.fontSize(size)
    }
    if (d.widthOfString(str) > width) {
      while (str.length && d.widthOfString(`${str}...`) > width) str = str.slice(0, -1)
      str = `${str}...`
    }
    d.text(str, align === 'right' ? x + width - d.widthOfString(str) : x, y, { lineBreak: false })
  }
  private rule(y: number) {
    this.doc.moveTo(36, y).lineTo(559, y).lineWidth(0.65).strokeColor(line).stroke()
  }
  private block(x: number, y: number, width: number, height: number, color: string) {
    this.doc.rect(x, y, width, height).fill(color)
  }
  private field(x: number, y: number, w: number, label: string, value: string) {
    this.text(label.toUpperCase(), x, y, w, 7.6, bold, muted)
    this.text(value, x, y + 14, w, 10.5, bold)
  }
  private page(heading: string) {
    const { run, report } = this.input
    this.doc.addPage()
    this.block(0, 0, 596, 90, ink)
    this.doc.polygon([36, 36], [44, 20], [52, 36], [48, 36], [44, 28], [40, 36]).fill('#57ccfb')
    this.text('APOGEE-VV', 59, 23, 130, 12, bold, '#ffffff')
    this.text('SIMULATED TEST   /   ENGINEERING RECORD', 270, 25, 289, 8, bold, '#a4d8ee', 'right')
    this.text(heading, 36, 51, 400, 21, bold, '#ffffff')
    this.text(report.spec_id, 395, 59, 164, 9, mono, '#cbd9ed', 'right')
    this.text(run.name, 36, 107, 338, 14, bold)
    this.text(utc(report.generated_at), 377, 110, 182, 8.5, mono, muted, 'right')
    this.text(`RUN   ${run.id}`, 36, 128, 337, 9, mono, muted)
    this.text(run.status, 385, 128, 174, 8.5, bold, muted, 'right')
    this.rule(148)
    this.bottom = 160
  }
  private section(y: number, title: string, detail: string) {
    this.text(title, 36, y, 290, 12, bold)
    this.text(detail, 310, y + 2, 249, 8, sans, muted, 'right')
  }
  private columns(y: number, headings: [string, number, number][]) {
    this.block(36, y, 523, 22, pale)
    for (const [label, x, width] of headings) this.text(label, x, y + 7, width, 7.2, bold, muted)
  }
  private requirementHeading(y: number) {
    this.section(
      y,
      'Requirements traceability',
      this.input.run.t0_offset_ms === null
        ? 'First excursion in milliseconds from run start'
        : 'First excursion in milliseconds from ignition',
    )
    this.columns(y + 22, [
      ['REQUIREMENT / SEVERITY', 43, 140],
      ['MEASURED', 195, 65],
      ['LIMIT', 266, 60],
      ['MARGIN', 333, 52],
      ['FIRST (ms)', 396, 60],
      ['STATUS', 492, 56],
    ])
    this.bottom = y + 44
  }
  private requirement(row: RequirementResult) {
    if (this.bottom + 38 > 772) {
      this.page('Requirements traceability')
      this.requirementHeading(164)
    }
    const y = this.bottom
    this.text(row.id, 43, y + 7, 93, 9, bold)
    this.text(row.severity, 134, y + 8, 54, 7, bold, muted, 'right')
    this.text(row.title, 43, y + 21, 146, 8.3, sans, muted)
    this.text(measure(row.measured_value, row), 195, y + 14, 67, 9, bold)
    this.text(measure(row.threshold, row), 266, y + 14, 64, 9)
    this.text(row.margin_pct === null ? 'N/A' : `${number(row.margin_pct, 1)}%`, 333, y + 14, 58, 9)
    this.text(time(row.first_violation_t_ms), 396, y + 14, 71, 9, mono)
    this.text(row.status, 492, y + 14, 58, 9, bold, colors[row.status])
    this.bottom += 38
    this.rule(this.bottom)
  }
  private integrity(y: number) {
    const { run, report, audit } = this.input
    this.section(
      y,
      'Telemetry integrity',
      `${run.sample_rate_hz} Hz   /   ${number(run.duration_ms / 1000, 3)} s recording`,
    )
    this.block(36, y + 23, 523, 49, pale)
    this.field(45, y + 32, 116, 'Valid frames', formatCount(run.total_frames))
    this.field(178, y + 32, 116, 'Missing', formatCount(run.packet_loss_count))
    this.field(303, y + 32, 106, 'Corrupted', formatCount(run.corrupted_packet_count))
    this.field(431, y + 32, 118, 'Commands', formatCount(audit.length))
    const fail = report.results.filter((r) => r.measured_value === null).map((r) => r.id)
    const rules = parseSpecification(report.spec_yaml).requirements
    const band = rules.find((rule) => rule.type === 'steady_state_band')
    const rise = rules.find((rule) => rule.type === 'rise_time')
    const limits = [
      rise ? `Rise target   ${rise.target_value} ${CHANNEL_META[rise.channel].unit}` : '',
      band
        ? `Steady band   ${band.min}-${band.max} ${CHANNEL_META[band.channel].unit}   /   ${band.window.from_ms}-${band.window.to_ms} ms   /   up to MECO minus ${band.before_meco_ms} ms`
        : '',
    ]
      .filter(Boolean)
      .join('     |     ')
    const suffix = fail.length ? `Insufficient evidence for ${fail.join(', ')}.` : limits
    this.text(suffix, 36, y + 87, 523, 9, sans, muted)
    const detail = run.abort_reason
      ? `Abort reason    ${run.abort_reason}`
      : audit.length
        ? 'Command acknowledgements and timing appear on the following pages.'
        : 'Command audit    No commands were recorded for this capture.'
    this.text(detail, 36, y + 106, 523, 9, bold, run.abort_reason ? colors.FAIL : muted)
    const excursion = report.results.find((r) => r.violation_windows.length > 0)
    const first = excursion?.violation_windows[0]
    const rule = rules.find((r) => r.id === excursion?.id)
    if (first && rule?.type === 'steady_state_band') {
      this.text(
        `${rule.id}    First excursion   ${time(first.from_t_ms)} to ${time(first.to_t_ms)} ms   /   Peak   ${number(first.peak_value)} ${CHANNEL_META[rule.channel].unit}`,
        36,
        y + 123,
        523,
        9,
        bold,
        blue,
      )
    }
  }
  private summary() {
    const { run, report, asset } = this.input
    this.page('Test Qualification Report')
    this.field(36, 163, 116, 'Test bench', run.bench_id)
    this.field(174, 163, 110, 'Firmware', run.firmware_version)
    this.field(296, 163, 102, 'Acquisition', run.ingestion_source)
    this.field(409, 163, 150, 'Started / UTC', utc(run.started_at).slice(0, 19))
    const color = colors[report.overall_verdict]
    this.block(36, 207, 523, 55, color)
    this.text(report.overall_verdict, 49, 222, 266, 19, bold, '#ffffff')
    const passing = report.results.filter((r) => r.status === 'PASS').length
    this.text(
      `${passing} / ${report.results.length} requirements passed`,
      334,
      220,
      210,
      11,
      bold,
      '#ffffff',
      'right',
    )
    this.text(
      `UUT   /   ${report.qualification_status}`,
      334,
      238,
      210,
      8.5,
      bold,
      '#ffffff',
      'right',
    )
    this.section(282, 'Unit under test', 'As-built configuration at acquisition')
    this.field(36, 306, 187, 'Serial number', asset.serial_number)
    this.field(235, 306, 145, 'Part type', asset.part_type)
    this.field(394, 306, 165, 'Revision', asset.revision)
    this.text('SPEC SHA-256', 36, 348, 86, 8, bold, muted)
    this.text(report.spec_sha256, 124, 347, 435, 9.3, mono, blue)
    this.rule(368)
    this.requirementHeading(387)
    for (const row of report.results) this.requirement(row)
    if (this.bottom + 157 > 784) this.page('Telemetry integrity')
    this.integrity(this.bottom + 19)
  }
  private auditHeader() {
    this.page('Command audit log')
    this.section(164, 'Command history', 'UTC issue time, final acknowledgement and latency')
    this.columns(188, [
      ['ISSUED / UTC', 43, 114],
      ['OPERATOR', 169, 96],
      ['COMMAND', 274, 124],
      ['OUTCOME', 406, 68],
      ['LATENCY', 486, 60],
    ])
    this.bottom = 210
  }
  private command(row: AuditEntry) {
    if (this.bottom + 48 > 778) this.auditHeader()
    const y = this.bottom
    this.text(utc(row.issued_at).slice(0, 23), 43, y + 8, 121, 8.4, mono)
    this.text(row.operator_id, 169, y + 8, 98, 8.5, bold)
    this.text(row.command_type, 274, y + 8, 125, 8.5, bold)
    this.text(
      row.ack_status,
      406,
      y + 8,
      68,
      8.5,
      bold,
      row.ack_status === 'ACKED' ? colors.PASS : colors.FAIL,
    )
    this.text(`${row.latency_ms} ms`, 486, y + 8, 59, 8.5, mono)
    this.text(row.command_id, 43, y + 24, 222, 8, mono, muted)
    const detail = row.rejection_reason ?? row.payload.reason ?? row.payload.fault
    if (detail) this.text(String(detail), 274, y + 24, 277, 8, sans, muted)
    this.bottom += 42
    this.rule(this.bottom)
  }
  render() {
    this.summary()
    if (this.input.audit.length) {
      this.auditHeader()
      for (const row of this.input.audit) this.command(row)
    }
    const { count } = this.doc.bufferedPageRange()
    for (let page = 0; page < count; page++) {
      this.doc.switchToPage(page)
      this.rule(793)
      this.text(`REPORT   ${this.input.report.id}`, 36, 806, 342, 8, mono, muted)
      this.text(`APOGEE-VV   /   ${page + 1} OF ${count}`, 397, 806, 162, 8, bold, muted, 'right')
    }
    this.doc.end()
  }
}

export function qualificationPdf(input: ReportInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const layout = new Layout(input)
    const chunks: Buffer[] = []
    layout.doc.on('data', (chunk) => chunks.push(chunk))
    layout.doc.once('error', reject)
    layout.doc.once('end', () => resolve(Buffer.concat(chunks)))
    layout.render()
  })
}
