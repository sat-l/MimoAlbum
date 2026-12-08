import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from './helpers'
import { LibraryDb } from '../../src/main/library/db'
import type { MediaMetadata } from '../../src/shared/media'

const FIXTURES = resolve('tests/fixtures/media')

let app: ElectronApplication
let win: Page
let root: string

const items = () => win.getByTestId('photo-grid')
const count = () => win.getByTestId('library-count')

test.afterEach(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

test.describe('with the test photos', () => {
  test.beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'mimo-e2e-search-'))
    const photos = join(root, 'photos')
    cpSync(FIXTURES, photos, { recursive: true })
    app = await launchApp(join(root, 'profile'))
    win = await app.firstWindow()
    await stubFolderPicker(app, [photos])
    await win.getByTestId('import-folder').click()
    await expect(items()).toHaveAttribute('data-items', '12')
  })

  test('searches place names from GPS, offline', async () => {
    const box = win.getByTestId('search-input')
    await box.fill('france') // photo-full.jpg and video-rotated.mp4 were taken in Paris
    await expect(items()).toHaveAttribute('data-items', '2')
    await expect(count()).toHaveText('2 results')
    await box.fill('australia') // photo-phone.heic and video-phone.mov, Sydney
    await expect(items()).toHaveAttribute('data-items', '2')
    await box.fill('brazil') // photo-exif.webp, Rio
    await expect(items()).toHaveAttribute('data-items', '1')

    // The viewer shows the place name too.
    await win.getByTestId('grid-tile').first().click()
    await win.keyboard.press('i')
    await expect(win.getByTestId('info-place-name')).toContainText('Brazil')
    await win.keyboard.press('Escape')

    await box.fill('atlantis')
    await expect(win.getByTestId('view-empty')).toContainText('No matches')
    await win.getByTestId('filter-clear').click()
    await expect(items()).toHaveAttribute('data-items', '12')
    await expect(box).toHaveValue('')
  })

  test('filters by type, camera, date, favorites and tags, and combines them', async () => {
    await win.getByTestId('filter-kind').selectOption('video')
    await expect(items()).toHaveAttribute('data-items', '3')
    await win.getByTestId('filter-kind').selectOption('')

    await win.getByTestId('filter-camera').selectOption('Canon EOS R6')
    await expect(items()).toHaveAttribute('data-items', '1')
    await win.getByTestId('filter-camera').selectOption('')

    // Capture dates: photo-full 2023-07-14, video-phone 2022-08-09, video-rotated 2024-03-01, photo-phone 2024-02-29.
    await win.getByTestId('filter-from').fill('2024-01-01')
    await win.getByTestId('filter-to').fill('2024-12-31')
    await expect(items()).toHaveAttribute('data-items', '2')
    await win.getByTestId('search-input').fill('australia')
    await expect(items()).toHaveAttribute('data-items', '1') // only the 2024 Sydney photo
    await win.getByTestId('filter-clear').click()
    await expect(items()).toHaveAttribute('data-items', '12')

    // Tag two items, then search the tag and filter on it; favorite one of them.
    await win.getByTestId('grid-tile').nth(0).getByTestId('tile-check').click()
    await win.getByTestId('grid-tile').nth(1).click({ modifiers: ['Control'] })
    await win.getByTestId('sel-add-tag').click()
    await win.getByTestId('prompt-input').fill('Sunset')
    await win.getByTestId('prompt-confirm').click()
    await win.keyboard.press('Escape')
    await win.getByTestId('search-input').fill('sunset')
    await expect(items()).toHaveAttribute('data-items', '2')
    await win.getByTestId('filter-clear').click()
    await win.getByTestId('filter-tag').selectOption({ label: '# Sunset' })
    await expect(items()).toHaveAttribute('data-items', '2')
    await win.getByTestId('grid-tile').nth(0).getByTestId('tile-check').click()
    await win.getByTestId('sel-favorite').click()
    await win.keyboard.press('Escape')
    await win.getByTestId('filter-favorites').check()
    await expect(items()).toHaveAttribute('data-items', '1')

    // Switching views starts with no filters.
    await win.getByTestId('nav-favorites').click()
    await win.getByTestId('nav-library').click()
    await expect(items()).toHaveAttribute('data-items', '12')
    await expect(win.getByTestId('search-input')).toHaveValue('')
  })

  test('Ctrl+F focuses search and Esc clears it', async () => {
    await win.keyboard.press('Control+f')
    await expect(win.getByTestId('search-input')).toBeFocused()
    await win.keyboard.type('france')
    await expect(items()).toHaveAttribute('data-items', '2')
    await win.keyboard.press('Escape')
    await expect(win.getByTestId('search-input')).toHaveValue('')
    await expect(items()).toHaveAttribute('data-items', '12')
  })
})

test('search results update in under 200 ms on a 50,000 item library', async () => {
  test.setTimeout(180_000)
  root = mkdtempSync(join(tmpdir(), 'mimo-e2e-search-big-'))
  const profile = join(root, 'profile')
  // Build the library database directly (importing 50,000 files would take minutes).
  // Its folder doesn't exist, so the app keeps the items as they are and doesn't rescan them away.
  const db = new LibraryDb(join(profile, 'library.db'))
  const f = db.addFolder(join(root, 'missing-drive'))
  const spots = [{ lat: 48.8584, lon: 2.2945 }, { lat: -33.8568, lon: 151.2153 }, { lat: -22.9519, lon: -43.2105 }, undefined]
  db.transaction(() => {
    for (let i = 0; i < 50_000; i++) {
      const m: MediaMetadata = {
        kind: i % 10 ? 'photo' : 'video', width: 10, height: 10, orientation: 1,
        capturedAt: new Date(Date.UTC(2015, 0, 1) + i * 7_200_000).toISOString().slice(0, 23), capturedAtSource: 'exif',
        hasTimeZone: false, make: 'Canon', model: i % 2 ? 'EOS R6' : 'EOS R5', gps: spots[i % 4] ?? null, durationSec: i % 10 ? null : 3, errors: []
      }
      db.upsertMedia(f.id, join(root, 'missing-drive', `${i}.jpg`), 1, 1, m)
    }
  })
  db.close()

  app = await launchApp(profile)
  win = await app.firstWindow()
  await expect(items()).toHaveAttribute('data-items', '50000', { timeout: 60_000 })
  // Wait until place names are filled in (done in the background on first start).
  const box = win.getByTestId('search-input')
  await box.fill('france')
  await expect(items()).toHaveAttribute('data-items', '12500', { timeout: 60_000 })

  const timings: number[] = []
  for (const [text, n] of [['australia', '12500'], ['brazil eos r5', '12500'], ['nowhere', '0'], ['france', '12500']] as const) {
    await box.fill(text)
    await expect(count()).toHaveAttribute('data-total', n)
    timings.push(Number(await count().getAttribute('data-query-ms')))
  }
  await win.getByTestId('filter-kind').selectOption('video')
  await expect(count()).toHaveAttribute('data-total', '2500')
  timings.push(Number(await count().getAttribute('data-query-ms')))
  // Filters that match almost everything were the slow case (#22).
  await box.fill('')
  await win.getByTestId('filter-kind').selectOption('photo')
  await expect(count()).toHaveAttribute('data-total', '45000')
  timings.push(Number(await count().getAttribute('data-query-ms')))
  console.log(`search on 50,000 items (ms, end to end incl. IPC): ${timings.join(', ')}`)
  for (const ms of timings) expect(ms).toBeLessThan(200)
})
