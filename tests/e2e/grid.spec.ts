import { test, expect, type ElectronApplication } from '@playwright/test'
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from './helpers'

const FIXTURES = resolve('tests/fixtures/media')

let app: ElectronApplication
let root: string

test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mimo-e2e-grid-'))
})

test.afterEach(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

test('shows imported photos and videos as thumbnails grouped by month', async () => {
  const photos = join(root, 'photos')
  cpSync(FIXTURES, photos, { recursive: true })
  app = await launchApp(join(root, 'profile'))
  const win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()

  const grid = win.getByTestId('photo-grid')
  await expect(grid).toHaveAttribute('data-items', '12')
  await expect(win.getByTestId('grid-month').first()).toBeVisible()

  // Scroll through the whole grid (it only renders tiles near the screen) and check every tile.
  const seen = new Map<string, { loaded: boolean; failed: boolean; video: boolean }>()
  for (let step = 0; step < 50; step++) {
    await expect
      .poll(() => win.locator('.tile img').evaluateAll((imgs) => imgs.every((i) => (i as unknown as { complete: boolean; naturalWidth: number }).complete)), { timeout: 20_000 })
      .toBe(true)
    const tiles = await win.getByTestId('grid-tile').evaluateAll((els) =>
      els.map((el) => ({
        id: el.getAttribute('data-id')!,
        loaded: ((el.querySelector('img') as unknown as { naturalWidth: number } | null)?.naturalWidth ?? 0) > 0,
        failed: el.classList.contains('tile-failed'),
        video: !!el.querySelector('.tile-duration')
      }))
    )
    for (const t of tiles) seen.set(t.id, { loaded: t.loaded || !!seen.get(t.id)?.loaded, failed: t.failed, video: t.video })
    // Stop once the tiles at the very bottom have been collected; otherwise scroll a screen
    // and wait for the grid to render the new rows before collecting again.
    const atEnd = await grid.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)
    if (atEnd) break
    await grid.evaluate((el) => el.scrollBy(0, el.clientHeight))
    await win.evaluate(() => new Promise((r) => (globalThis as unknown as { requestAnimationFrame: (cb: () => void) => void }).requestAnimationFrame(() => setTimeout(r, 50))))
  }
  const all = [...seen.values()]
  expect(all).toHaveLength(12)
  // Real thumbnails for readable files; the corrupt and empty files show a placeholder.
  expect(all.filter((t) => t.loaded)).toHaveLength(10)
  expect(all.filter((t) => t.failed)).toHaveLength(2)
  expect(all.filter((t) => t.video)).toHaveLength(3)
})

test('first screen of a 10,000 item library renders in under a second', async () => {
  test.setTimeout(180_000)
  // Build a real 10,000-photo folder from one tiny fixture, spread over months.
  const photos = join(root, 'big')
  for (let m = 0; m < 20; m++) {
    const dir = join(photos, `month-${m}`)
    mkdirSync(dir, { recursive: true })
    for (let i = 0; i < 500; i++) cpSync(join(FIXTURES, 'photo-no-exif.jpg'), join(dir, `${i}.jpg`))
  }
  const profile = join(root, 'profile')
  app = await launchApp(profile)
  let win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '10000', { timeout: 120_000 })
  await expect(win.getByTestId('scan-progress')).toBeHidden({ timeout: 60_000 })
  await app.close()

  // Cold start with the full library: time from page start to the first screen of tiles.
  app = await launchApp(profile)
  win = await app.firstWindow()
  const grid = win.getByTestId('photo-grid')
  await expect(grid).toHaveAttribute('data-first-render-ms', /\d+/)
  const ms = Number(await grid.getAttribute('data-first-render-ms'))
  console.log(`first screen of 10,000 items: ${ms} ms`)
  expect(ms).toBeLessThan(1000)
  // Virtualized: only a few screens of tiles exist in the page.
  expect(await win.getByTestId('grid-tile').count()).toBeLessThan(400)

  // Scrolling far down shows other tiles and the sticky month label.
  await grid.evaluate((el) => el.scrollTo(0, el.scrollHeight / 2))
  await expect(win.getByTestId('grid-sticky-month')).toBeVisible()
  await expect(win.getByTestId('grid-tile').first()).toBeVisible()
})
