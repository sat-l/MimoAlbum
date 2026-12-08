import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from './helpers'

const FIXTURES = resolve('tests/fixtures/media')

let app: ElectronApplication
let win: Page
let root: string

type Media = { naturalWidth: number; naturalHeight: number; videoWidth: number; videoHeight: number; duration: number; currentTime: number; readyState: number; paused: boolean }

async function openItem(name: string) {
  // Find the tile's id from the library, then click it in the grid.
  const id = await win.evaluate(async (n) => {
    const all = await (globalThis as unknown as { mimo: { library: { list: (o: number, l: number) => Promise<{ id: number; path: string }[]> } } }).mimo.library.list(0, 100)
    return all.find((m) => m.path.endsWith(n))!.id
  }, name)
  const tile = win.locator(`[data-testid="grid-tile"][data-id="${id}"]`)
  await tile.scrollIntoViewIfNeeded()
  await tile.click()
  await expect(win.getByTestId('viewer')).toHaveAttribute('data-id', String(id))
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'mimo-e2e-viewer-'))
  const photos = join(root, 'photos')
  cpSync(FIXTURES, photos, { recursive: true })
  app = await launchApp(join(root, 'profile'))
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12')
})

test.afterEach(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

test('opens a photo upright with its info, moves with arrow keys, closes with Esc', async () => {
  await openItem('photo-full.jpg')
  const img = win.getByTestId('viewer-image')
  // Stored 64x48 with EXIF orientation 6: shown upright as 48x64.
  await expect.poll(() => img.evaluate((el) => [(el as unknown as Media).naturalWidth, (el as unknown as Media).naturalHeight])).toEqual([48, 64])

  await expect(win.getByTestId('viewer-find-similar')).toHaveCount(0) // AI is off in these tests
  await win.keyboard.press('i')
  await expect(win.getByTestId('viewer-info')).toBeVisible()
  await expect(win.getByTestId('info-camera')).toHaveText('Canon EOS R6')
  await expect(win.getByTestId('info-place')).toHaveText('48.8584° N, 2.2945° E')
  await expect(win.getByTestId('info-date')).toContainText('2023')
  await expect(win.getByTestId('info-date')).toContainText('UTC+02:00')
  await expect(win.getByTestId('info-size')).toContainText('48 × 64')
  await expect(win.getByTestId('info-file')).toHaveText('photo-full.jpg')

  const position = win.getByTestId('viewer-position')
  const start = await position.textContent()
  await win.keyboard.press('ArrowRight')
  await expect(position).not.toHaveText(start!)
  await win.keyboard.press('ArrowLeft')
  await expect(position).toHaveText(start!)

  await win.keyboard.press('Escape')
  await expect(win.getByTestId('viewer')).toBeHidden()
  await expect(win.getByTestId('photo-grid')).toBeVisible()
})

test('zooms with the wheel and double-click, and resets with 0', async () => {
  await openItem('photo-no-exif.jpg')
  const stage = win.getByTestId('viewer-stage')
  await expect(stage).toHaveAttribute('data-scale', '1.00')
  const box = (await stage.boundingBox())!
  await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await win.mouse.wheel(0, -100)
  await expect(stage).toHaveAttribute('data-scale', '1.20')
  await win.keyboard.press('0')
  await expect(stage).toHaveAttribute('data-scale', '1.00')
  await stage.dblclick({ position: { x: box.width / 2, y: box.height / 2 } })
  await expect(stage).toHaveAttribute('data-scale', '2.50')
  // While zoomed, dragging pans instead of switching photos.
  const position = await win.getByTestId('viewer-position').textContent()
  await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await win.mouse.down()
  await win.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2, { steps: 5 })
  await win.mouse.up()
  await expect(win.getByTestId('viewer-position')).toHaveText(position!)
})

test('shows HEIC photos through a generated preview', async () => {
  await openItem('photo-phone.heic')
  await expect
    .poll(() => win.getByTestId('viewer-image').evaluate((el) => (el as unknown as Media).naturalWidth), { timeout: 15_000 })
    .toBe(64)
})

test('plays and seeks a rotated video', async () => {
  await openItem('video-rotated.mp4')
  const video = win.getByTestId('viewer-video')
  await expect.poll(() => video.evaluate((el) => (el as unknown as Media).readyState), { timeout: 15_000 }).toBeGreaterThan(0)
  const v = await video.evaluate((el) => {
    const m = el as unknown as Media
    return { w: m.videoWidth, h: m.videoHeight, d: m.duration }
  })
  expect(v.d).toBeCloseTo(1, 0)
  expect([v.w, v.h]).toEqual([48, 64]) // phone rotation applied
  await video.evaluate((el) => ((el as unknown as Media).currentTime = 0.5))
  await expect.poll(() => video.evaluate((el) => (el as unknown as Media).currentTime)).toBeGreaterThan(0.4)
  await win.keyboard.press('Escape')
  await expect(win.getByTestId('viewer')).toBeHidden()
})

test('broken files show a message instead of a blank screen', async () => {
  await openItem('corrupt.jpg')
  await expect(win.getByTestId('viewer-error')).toBeVisible()
})
