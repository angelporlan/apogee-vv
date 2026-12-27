/// <reference lib="dom" />
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { CSV_COLUMNS, type Run } from '@apogee/protocol/model'
import { expect, test, type Page } from '@playwright/test'

const suite = randomUUID().slice(0, 8).toUpperCase()
const operator = 'Console verification · Elche'
const station = (page: Page) => page.locator('.bench-identity .badge')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function register(page: Page, serial: string) {
  await page.goto('/uuts')
  await button(page, 'Register UUT').click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Serial number').fill(serial)
  await form.getByLabel('Revision').fill('Rev-Q1')
  await form.getByLabel('As-built notes').fill('Synthetic browser acceptance unit')
  await form.getByRole('button', { name: 'Register unit' }).click()
  await expect(page.locator('.asset-title h2')).toHaveText(serial)
  await expect(page.locator('.asset-detail .badge')).toHaveText('PENDING')
  await expect(
    page.getByRole('combobox', { name: 'Unit under test', exact: true }).locator('option:checked'),
  ).toContainText(serial)
  return page.locator('#import-unit').inputValue()
}

async function start(page: Page, serial: string) {
  const unit = await register(page, serial)
  await page.getByRole('link', { name: 'Live Operations' }).click()
  await expect(station(page)).toHaveText('IDLE')
  await page.getByLabel('Unit under test').selectOption(unit)
  await expect(page.locator('.connectivity .good')).toHaveCount(2)
  return unit
}

test('registers a UUT, rejects malformed drag-and-drop data and archives a multipart capture', async ({
  page,
}) => {
  const serial = `QA-CSV-${suite}`
  const unit = await register(page, serial)
  const csv = `${CSV_COLUMNS.join(',')}\n0,1,1,1,1,1,1,1,1,NaN,1,1,1,1,1\n`
  const transfer = await page.evaluateHandle((content) => {
    const files = new DataTransfer()
    files.items.add(new File([content], 'invalid.csv', { type: 'text/csv' }))
    return files
  }, csv)
  await page.locator('.dropzone').dispatchEvent('drop', { dataTransfer: transfer })
  await button(page, 'Import CSV').click()
  await expect(page.getByRole('alert')).toContainText('CSV line 2, column t_lox')
  expect(await (await page.request.get(`/api/runs?uut_id=${unit}`)).json()).toEqual([])
  await page.locator('input[type=file]').setInputFiles('scripts/samples/nominal-500hz-150k.csv')
  await page.getByLabel('Bench ID').fill('BENCH-QA')
  await page.getByLabel('Firmware version').fill('test-2.1')
  await page.getByLabel('T-0 offset (ms)').fill('140000')
  await button(page, 'Import CSV').click()
  await expect(page.getByRole('progressbar')).toBeAttached()
  await expect(page.locator('.report .badge').first()).toHaveText('PASS')
  await expect(page.locator('.run-line')).toContainText('BENCH-QA')
  await expect(page.locator('.run-line')).toContainText('test-2.1')
  await expect(page.locator('.evidence-stats')).toContainText('150,000')
  await expect(page.locator('.evidence-stats')).toContainText('02:20.000')
  await page.getByRole('link', { name: serial }).click()
  await expect(page.locator('.asset-detail .badge')).toHaveText('QUALIFIED')
  await expect(page.locator('.unit-history tbody tr')).toHaveCount(1)
  await expect(page.locator('.exposure')).toContainText('8.000 s')
  await page.locator('.unit-history a').first().click()
  await expect(page.locator('.report tbody tr')).toHaveCount(5)
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download Qualification Report (PDF)' }).click()
  const artifact = await download
  expect((await readFile(await artifact.path())).subarray(0, 5).toString()).toBe('%PDF-')
})

test('loads both samples, zooms the 68.4 bar peak, restores an annotated T-0 diff in a new browser and replays it', async ({
  page,
  browser,
}) => {
  const serial = `QA-DIFF-${suite}`
  const id = await register(page, serial)
  await page.getByRole('button', { name: /Load Sample: 5-min Nominal/ }).click()
  await expect(page.locator('.report .badge').first()).toHaveText('PASS')
  const base = new URL(page.url()).pathname.split('/').at(-1)
  expect(base).toBeTruthy()
  await page.goto(`/uuts?unit=${id}`)
  await page.getByRole('button', { name: /Load Sample: 5-min Run with Hidden/ }).click()
  await expect(page.getByTestId('mode')).toHaveText('ENVELOPE 1200 buckets')
  await expect(page.locator('.report tbody')).toContainText('Within allowance')
  await expect(page.locator('.peak')).toContainText('68.4 bar')
  const history = await page.evaluate(() => window.history.length)
  const chart = page.locator('.history-area .u-over')
  const box = await chart.boundingBox()
  if (!box) throw Error('Missing axes')
  await page.mouse.move(box.x + box.width * 0.468, box.y + 77)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.48, box.y + 88, { steps: 10 })
  await page.mouse.up()
  await expect(page.getByTestId('mode')).toHaveText('RAW 500 Hz')
  await button(page, 'Reset Zoom').click()
  await expect(page.getByTestId('mode')).toHaveText('ENVELOPE 1200 buckets')
  await button(page, 'Inspect REQ-PROP-02').click()
  await expect(page.locator('.frame-state')).toContainText('71,175')
  await page.getByRole('combobox', { name: 'Compare with Run' }).selectOption(String(base))
  await expect(page.getByTestId('delta-p_chamber')).toContainText('+25.')
  await page
    .locator('.review-tools')
    .getByRole('button', { name: /Channels/ })
    .click()
  const vibration = page.getByRole('checkbox', { name: /Axial vibration/ })
  await vibration.click()
  await expect(vibration).toBeChecked()
  await expect(page).toHaveURL(/ch=p_chamber,p_lox,vib_z&/)
  await button(page, 'Done').click()
  await expect(page.getByTestId('delta-vib_z')).toContainText('0.00')
  await page.locator('.operator').click()
  await page.getByLabel('Operator name and site').fill(operator)
  await button(page, 'Save operator').click()
  await chart.click({ modifiers: ['Shift'], position: { x: 335, y: 72 } })
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Start (ms)')).toHaveValue(/^142\d{3}$/)
  await dialog.getByLabel('Start (ms)').fill('142350')
  await dialog.getByLabel('Category').selectOption('ANOMALY')
  await dialog.getByLabel('Channel').selectOption('p_chamber')
  await dialog.getByLabel('Note').fill('Inspect the eight high-pressure samples.')
  await button(page, 'Save annotation').click()
  await expect(page.locator('.plot-note.selected')).toHaveCount(1)
  await expect(page.locator('.notes')).toContainText(operator)
  await button(page, 'Copy Deep Link').click()
  await expect(button(page, 'Link copied')).toBeVisible()
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toBe(page.url())
  expect(url).toContain(`?from=1836&to=2636&ch=p_chamber,p_lox,vib_z&compare=${base}&align=t0&ann=`)
  expect(await page.evaluate(() => window.history.length)).toBe(history)
  const fresh = await browser.newPage({ viewport: { width: 1366, height: 850 } })
  try {
    await fresh.goto(url)
    await expect(fresh.locator('.notes article[aria-current=true]')).toHaveCount(1)
    await expect(fresh.locator('.plot-note.selected')).toHaveCount(1)
    await expect(fresh.getByTestId('delta-p_chamber')).toContainText('+25.')
    await expect(fresh.locator('.frame-state')).toContainText('71,175')
    await expect(fresh.locator('.segmented [aria-pressed=true]')).toHaveText('T-0')
    await expect(fresh.getByLabel('Compare with Run')).toHaveValue(String(base))
    await expect(fresh.locator('.history-traces')).toContainText('68.40 bar')
    await expect(fresh.locator('.plume')).toBeVisible()
    await fresh.getByLabel('Replay speed').selectOption('0.25')
    await button(fresh, 'Play').click()
    await expect(fresh.getByLabel('Replay scrubber')).not.toHaveValue('142350')
    await button(fresh, 'Pause').click()
    await fresh.locator('.plot-note').click()
    await expect(fresh.getByLabel('Replay scrubber')).toHaveValue('142350')
    await fresh.getByLabel('Replay speed').selectOption('4')
    await button(fresh, 'Play').click()
    await expect(fresh.getByLabel('Replay scrubber')).toHaveValue('142750')
    for (const width of [1440, 1024, 390, 320]) {
      await fresh.setViewportSize({ width, height: 820 })
      expect(await fresh.evaluate(() => document.body.scrollWidth)).toBe(width)
    }
  } finally {
    await fresh.close()
  }
  await button(page, 'Edit annotation').click()
  await dialog.getByLabel('Note').fill('Escalated for review')
  await button(page, 'Save annotation').click()
  await expect(page.locator('.notes')).toContainText('Escalated for review')
  await button(page, 'Delete annotation').click()
  await button(page, 'Delete permanently').click()
  await expect(page.locator('.plot-note')).toHaveCount(0)
  await expect(page).not.toHaveURL(/ann=/)
})

test('runs the complete 500 Hz demo through WebSocket, inspects live instruments and scrubs command history', async ({
  page,
}) => {
  const unit = await start(page, `QA-LIVE-${suite}`)
  await page.getByLabel('Sample rate').selectOption('500')
  await button(page, 'Run Nominal Demo (18s)').click()
  await expect(station(page)).toHaveText('IGNITION', { timeout: 14000 })
  await expect(page.locator('.scope canvas')).toHaveCount(4)
  await expect(page.locator('.plume')).toBeVisible()
  await page.getByRole('button', { name: 'Main oxidizer valve · OPEN' }).click()
  await expect(page.locator('.schematic-key')).toContainText('0x0001')
  await expect(page.locator('.station-metrics')).toContainText(/(4\d\d|5\d\d) Hz/)
  const metrics = []
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(1000)
    metrics.push((await page.locator('.station-metrics b').allTextContents()).slice(0, 3))
  }
  console.log('Chromium during 500 Hz ignition · render, acquisition, WebSocket RTT', metrics)
  expect(metrics.every((m) => Number.parseInt(m[0] ?? '', 10) > 0)).toBe(true)
  expect(
    await page
      .locator('canvas')
      .evaluateAll((nodes) =>
        nodes.every((c) => c instanceof HTMLCanvasElement && c.width > 160 && c.height > 40),
      ),
  ).toBe(true)
  await expect(page.locator('.audit-meta .badge')).toHaveText('PASS', { timeout: 16000 })
  await expect(station(page)).toHaveText('IDLE')
  await page.getByRole('link', { name: 'Review run' }).click()
  await expect(page.locator('.report .badge').first()).toHaveText('PASS')
  const [run] = (await (await page.request.get(`/api/runs?uut_id=${unit}`)).json()) as Run[]
  expect(run?.sample_rate_hz).toBe(500)
  expect(run?.total_frames).toBeGreaterThan(8500)
  expect(run?.packet_loss_count).toBe(0)
  const slider = page.getByLabel('Replay scrubber')
  await slider.press('Home')
  await expect(page.locator('.audit')).not.toContainText('CUTOFF')
  await slider.press('End')
  await expect(page.locator('.audit')).toContainText('CUTOFF')
  await expect(page.locator('.audit')).toContainText('RESET')
})

test('enforces manual ignition, records a pressure abort and keeps Escape independent of interlocks', async ({
  page,
}) => {
  const serial = `QA-FAULT-${suite}`
  await start(page, serial)
  await page.locator('.operator').click()
  await page.getByLabel('Operator name and site').fill(operator)
  await button(page, 'Save operator').click()
  await button(page, 'Start Manual Run').click()
  await button(page, 'PRESSURIZE').click()
  await button(page, 'ARM').click()
  await button(page, 'Arm Ignition Token').click()
  await page.getByRole('button', { name: /CONFIRM IGNITION/ }).click()
  await expect(station(page)).toHaveText('IGNITION')
  await expect(page.locator('.audit tbody tr').filter({ hasText: 'IGNITE' })).toContainText('ACKED')
  await button(page, 'Chamber Spike → Auto-Abort').click()
  await expect(page.locator('.audit')).toContainText('AUTO_ABORT')
  await expect(page.locator('.audit')).toContainText('REDLINE P CHAMBER OVERPRESSURE')
  await expect(page.locator('.audit')).toContainText(operator)
  await expect(page.locator('.audit-meta .badge')).toHaveText('FAIL')
  await expect(station(page)).toHaveText('IDLE')
  await button(page, 'Start Manual Run').click()
  await button(page, 'PRESSURIZE').click()
  await expect(page.locator('.control')).toContainText('HOLD')
  await page.keyboard.press('Escape')
  await expect(page.locator('.audit')).toContainText('OPERATOR ABORT')
  await expect(station(page)).toHaveText('IDLE')
  await page.getByRole('link', { name: 'Review run' }).click()
  await page.getByRole('link', { name: serial }).click()
  await expect(page.locator('.asset-detail .badge')).toHaveText('QUARANTINED')
  await expect(page.locator('.unit-history tbody tr')).toHaveCount(2)
})
