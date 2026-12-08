import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from './helpers'
import { copyTree } from '../copy-tree'

/** Edge-case fixtures: orientations 1-8, nested folders, duplicates, Unicode names. */
const EDGE = resolve('tests/fixtures/edge')
const COUNT = Object.keys(JSON.parse(readFileSync(join(EDGE, 'expected.json'), 'utf8'))).length

let app: ElectronApplication
let win: Page
let root: string

type Img = { naturalWidth: number; naturalHeight: number; complete: boolean }
type Api = { mimo: { library: { list: (o: number, l: number) => Promise<{ id: number; path: string }[]> } } }

async function open(name: string) {
  const id = await win.evaluate(async (n) => {
    const all = await (globalThis as unknown as Api).mimo.library.list(0, 100)
    return all.find((m) => m.path.replace(/\\/g, '/').endsWith(n))!.id
  }, name)
  // The grid only renders tiles near the screen, so open the first tile and step with → to the target.
  const viewer = win.getByTestId('viewer')
  if (!(await viewer.isVisible())) await win.getByTestId('grid-tile').first().click()
  await expect(viewer).toBeVisible()
  let key = 'ArrowRight'
  for (let i = 0; i <= 2 * COUNT && (await viewer.getAttribute('data-id')) !== String(id); i++) {
    const before = await viewer.getAttribute('data-id')
    await win.keyboard.press(key)
    await win.waitForTimeout(30)
    if ((await viewer.getAttribute('data-id')) === before) key = 'ArrowLeft' // reached the end: search backwards
  }
  await expect(viewer).toHaveAttribute('data-id', String(id))
}

/** Imports a copy of the edge fixtures from a folder with this name. On failure, prints what the app saw. */
async function importAs(folderName: string) {
  root = mkdtempSync(join(tmpdir(), 'mimo-e2e-edge-'))
  const photos = join(root, folderName)
  copyTree(EDGE, photos)
  expect(existsSync(join(photos, 'Café – été 日本 🎉.jpg'))).toBe(true)
  app = await launchApp(join(root, 'profile'))
  win = await app.firstWindow()
  await win.evaluate(() => {
    const g = globalThis as unknown as { mimo: { library: { onProgress: (cb: (p: unknown) => void) => void } }; __progress: unknown[] }
    g.__progress = []
    g.mimo.library.onProgress((p) => g.__progress.push(p))
  })
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  try {
    await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', String(COUNT))
  } catch (e) {
    const state = await win.evaluate(async () => {
      const g = globalThis as unknown as { mimo: { library: { folders: () => Promise<unknown>; stats: () => Promise<unknown> } }; __progress: unknown[] }
      return { folders: await g.mimo.library.folders(), stats: await g.mimo.library.stats(), progress: g.__progress.slice(-5) }
    })
    console.log(`Import from "${folderName}" failed. App state:\n${JSON.stringify(state, null, 2)}`)
    const log = join(root, 'profile', 'logs', 'main.log')
    if (existsSync(log)) console.log(`main.log:\n${readFileSync(log, 'utf8').slice(-4000)}`)
    throw e
  }
}


test.afterEach(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

test.describe('from a Unicode-named folder', () => {
  test.beforeEach(() => importAs('Fotos ünïcode 写真'))

  test('imports nested, duplicate and Unicode-named files, with thumbnails', async () => {
    // Scroll through the grid (it only renders tiles near the screen) and collect loaded thumbnails.
    const grid = win.getByTestId('photo-grid')
    const loaded = new Set<string>()
    for (let step = 0; step < 50; step++) {
      await expect
        .poll(() => win.locator('.tile img').evaluateAll((imgs) => imgs.every((i) => (i as unknown as Img).complete)), { timeout: 20_000 })
        .toBe(true)
      const ids = await win.getByTestId('grid-tile').evaluateAll((els) =>
        els.filter((el) => ((el.querySelector('img') as unknown as Img | null)?.naturalWidth ?? 0) > 0).map((el) => el.getAttribute('data-id')!)
      )
      ids.forEach((id) => loaded.add(id))
      if (await grid.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)) break
      await grid.evaluate((el) => el.scrollBy(0, el.clientHeight))
      await win.evaluate(() => new Promise((r) => (globalThis as unknown as { requestAnimationFrame: (cb: () => void) => void }).requestAnimationFrame(() => setTimeout(r, 50))))
    }
    expect(loaded.size).toBe(COUNT)
  })

  test('opens Unicode-named files in the viewer', async () => {
    for (const name of ['Café – été 日本 🎉.jpg', 'Ünïcödé földer/naïve photo.png', 'Ünïcödé földer/v1.2 final (copy).webp']) {
      await open(name)
      const img = win.getByTestId('viewer-image')
      await expect.poll(() => img.evaluate((el) => (el as unknown as Img).naturalWidth)).toBe(64)
    }
  })

  test('shows every EXIF orientation upright in the viewer', async () => {
    for (let o = 1; o <= 8; o++) {
      await open(`orientation/orient-${o}.jpg`)
      const img = win.getByTestId('viewer-image')
      await expect.poll(() => img.evaluate((el) => [(el as unknown as Img).naturalWidth, (el as unknown as Img).naturalHeight])).toEqual([64, 48])
    }
  })
})

test('imports the same files from a plain folder name', async () => {
  await importAs('plain-photos')
})
