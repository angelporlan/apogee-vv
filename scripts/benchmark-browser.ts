import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type Page } from '@playwright/test'

async function observe(page: Page) {
  const phase = page.locator('.bench-identity .badge')
  await phase.filter({ hasText: 'IGNITION' }).waitFor({ timeout: 30000 })
  const readings = []
  for (let i = 0; i < 5; i++) {
    await sleep(1100)
    assert.equal(await phase.textContent(), 'IGNITION')
    assert.equal(await page.locator('.scope canvas').count(), 4)
    const [fps, hz, roundTripMs] = await page.locator('.station-metrics b').allTextContents()
    const sample = {
      fps: Number.parseFloat(fps ?? ''),
      hz: Number.parseFloat(hz ?? ''),
      roundTripMs: Number.parseFloat(roundTripMs ?? ''),
    }
    assert(
      Object.values(sample).every(Number.isFinite) && sample.fps > 0 && sample.hz > 0,
      'Missing console measurements',
    )
    readings.push(sample)
  }
  return readings
}

/** Observe the production dashboard while a second WebSocket records individual frames. */
export async function withConsole<T>(run: () => Promise<T>) {
  const browser = await chromium.launch()
  const viewport = { width: 1440, height: 940 }
  try {
    const page = await browser.newPage({ viewport })
    await page.goto(`http://127.0.0.1:${process.env.UI_PORT ?? 8080}`)
    await page
      .locator('.bench-identity .badge')
      .filter({ hasText: 'IDLE' })
      .waitFor({ timeout: 10000 })
    const [udp, readings] = await Promise.allSettled([run(), observe(page)])
    if (udp.status === 'rejected') throw udp.reason
    if (readings.status === 'rejected') throw readings.reason
    return {
      udp: udp.value,
      ui: { chromium: browser.version(), viewport, readings: readings.value },
    }
  } finally {
    await browser.close()
  }
}
