import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from './helpers'

// Tiny stand-in models (tests/fixtures/ai), served from this computer. The real model is never downloaded in tests.
const files: Record<string, Buffer> = {
  'vision.onnx': readFileSync(resolve('tests/fixtures/ai/vision.onnx')),
  'text.onnx': readFileSync(resolve('tests/fixtures/ai/text.onnx')),
  'detector.onnx': readFileSync(resolve('tests/fixtures/ai/detector.onnx')),
  'recognizer.onnx': readFileSync(resolve('tests/fixtures/ai/recognizer.onnx')),
  'textdet.onnx': readFileSync(resolve('tests/fixtures/ai/textdet.onnx')),
  'textrec.onnx': readFileSync(resolve('tests/fixtures/ai/textrec.onnx'))
}
let server: Server
let root: string
let app: ElectronApplication | undefined
let win: Page

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'mimo-e2e-ai-'))
  server = createServer((req, res) => {
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '')
    const start = m ? Number(m[1]) : 0
    const body = files[(req.url ?? '').slice(1)]
    if (!body) return void res.writeHead(404).end()
    res.writeHead(m ? 206 : 200, { 'content-length': body.length - start })
    res.end(body.subarray(start))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
})

// eslint-disable-next-line no-empty-pattern -- Playwright needs the fixtures pattern to pass testInfo
test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus && app) {
    // Show the app's own log, to see what the main process and the AI were doing.
    const logs = await app.evaluate(({ app: a }) => a.getPath('logs'))
    for (const f of ['main.log']) {
      try {
        console.log(`---- ${f}\n${readFileSync(join(logs, f), 'utf8').split('\n').slice(-80).join('\n')}`)
      } catch (e) {
        console.log(`no ${f} in ${logs}: ${e}`)
      }
    }
  }
  await app?.close()
  app = undefined
  await new Promise((r) => server.close(r))
  rmSync(root, { recursive: true, force: true })
})

/** A manifest for the stand-in models; damaged makes the vision file's checksum wrong. */
function manifest(damaged = false): string {
  const file = join(root, 'manifest.json')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const entries = Object.entries(files).filter(([name]) => name === 'vision.onnx' || name === 'text.onnx').map(([name, body]) => ({
    name, url: `${base}/${name}`, size: body.length,
    sha256: damaged && name === 'vision.onnx' ? '0'.repeat(64) : createHash('sha256').update(body).digest('hex')
  }))
  writeFileSync(file, JSON.stringify({ id: 'test-model', version: 1, credit: 'test', files: entries }))
  return file
}

/** A manifest for stand-in add-on models (faces, text). */
function addOnManifest(id: string, names: string[]): string {
  const file = join(root, `${id}-manifest.json`)
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const entries = names.map((name) => ({
    name, url: `${base}/${name}`, size: files[name].length, sha256: createHash('sha256').update(files[name]).digest('hex')
  }))
  writeFileSync(file, JSON.stringify({ id, version: 1, credit: 'test', files: entries }))
  return file
}
const faceManifest = () => addOnManifest('test-faces', ['detector.onnx', 'recognizer.onnx'])
const textManifest = () => addOnManifest('test-text', ['textdet.onnx', 'textrec.onnx'])

async function openSettings(env: Record<string, string>) {
  app = await launchApp(join(root, 'profile'), env)
  win = await app.firstWindow()
  await win.getByTestId('nav-settings').click()
}

test('with a graphics card, AI is on by default and the model downloads', async () => {
  const env = { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest() }
  await openSettings(env)
  await expect(win.getByTestId('ai-enabled')).toBeChecked()
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
  await expect(win.getByTestId('ai-reason')).toContainText('graphics card')
  // The AI process loaded the model (graphics card on Windows when it can, else the processor).
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-engine', /^(gpu|cpu)$/, { timeout: 30_000 })
  await expect(win.getByTestId('ai-model-status')).toContainText('AI is ready')

  // The user's choice wins over the graphics card check, after a restart too.
  await win.getByTestId('ai-enabled').uncheck()
  await expect(win.getByTestId('ai-model-status')).toHaveCount(0)
  await app!.close()
  await openSettings(env)
  await expect(win.getByTestId('ai-enabled')).not.toBeChecked()

  // Turning it back on finds the model already downloaded.
  await win.getByTestId('ai-enabled').check()
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'ready')
})

test('without a graphics card, AI is off and says why; the user can still turn it on', async () => {
  await openSettings({ MIMO_TEST_GPU: '0', MIMO_TEST_AI_MANIFEST: manifest() })
  await expect(win.getByTestId('ai-enabled')).not.toBeChecked()
  await expect(win.getByTestId('ai-reason')).toContainText('no graphics card')
  await win.getByTestId('ai-enabled').check()
  await expect(win.getByTestId('ai-reason')).toContainText('processor')
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-engine', 'cpu', { timeout: 30_000 })
})

test('if the graphics card crashes the AI while loading, it runs on the processor and says why (#52)', async () => {
  await openSettings({ MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest(), MIMO_TEST_AI_CRASH_ON_GPU: '1' })
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-engine', 'cpu', { timeout: 30_000 })
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'ready')
  await expect(win.getByTestId('ai-reason')).toContainText("graphics card couldn't run the AI")
})

test('a damaged download shows a message and can be retried', async () => {
  await openSettings({ MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest(true) })
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'error', { timeout: 30_000 })
  await expect(win.getByTestId('ai-model-status')).toContainText('damaged')
  await win.getByTestId('ai-retry').click()
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'error', { timeout: 30_000 })
})

test('indexes every item in the background, can pause, and stays paused after a restart', async () => {
  test.setTimeout(120_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/media'), photos, { recursive: true })
  const env = { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest() }
  app = await launchApp(join(root, 'profile'), env)
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12')

  // Photos, videos (from frames), and unreadable files all end up done.
  await win.getByTestId('nav-settings').click()
  let index = win.getByTestId('ai-index')
  await expect(index).toHaveAttribute('data-total', '12', { timeout: 30_000 })
  await expect(index).toHaveAttribute('data-done', '12', { timeout: 60_000 })
  await expect(index).toContainText('All 12 photos and videos are indexed')

  // Pause, then add more photos: they wait.
  await win.getByTestId('ai-index-pause').click()
  await expect(index).toHaveAttribute('data-paused', '1')
  const more = join(root, 'more')
  cpSync(resolve('tests/fixtures/edge'), more, { recursive: true })
  await win.getByTestId('nav-library').click()
  await stubFolderPicker(app, [more])
  await win.getByTestId('import-folder').click()
  await win.getByTestId('nav-settings').click()
  await expect(index).not.toHaveAttribute('data-total', '12', { timeout: 30_000 })
  await expect(index).toHaveAttribute('data-done', '12')
  await expect(index).toContainText('Indexing paused')

  // Searching while some items aren't indexed yet says results will get better.
  await win.getByTestId('nav-library').click()
  await win.getByTestId('search-input').fill('france')
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-ranked', 'true')
  await expect(win.getByTestId('search-index-note')).toContainText('Still getting to know your photos')
  await win.getByTestId('nav-settings').click()

  // Still paused after a restart; Resume finishes the job.
  await app.close()
  app = await launchApp(join(root, 'profile'), env)
  win = await app.firstWindow()
  await win.getByTestId('nav-settings').click()
  index = win.getByTestId('ai-index') // the new window
  await expect(index).toHaveAttribute('data-paused', '1', { timeout: 30_000 })
  await expect(index).toHaveAttribute('data-done', '12')
  await win.getByTestId('ai-index-pause').click()
  const total = await index.getAttribute('data-total')
  await expect(index).toHaveAttribute('data-done', total!, { timeout: 60_000 })
})

test('searches by meaning once AI is on: best matches first, word matches still found', async () => {
  test.setTimeout(120_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/media'), photos, { recursive: true })
  app = await launchApp(join(root, 'profile'), { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest() })
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  const grid = win.getByTestId('photo-grid')
  await expect(grid).toHaveAttribute('data-items', '12')
  await win.getByTestId('nav-settings').click()
  await expect(win.getByTestId('ai-index')).toHaveAttribute('data-done', '12', { timeout: 60_000 })
  await win.getByTestId('nav-library').click()

  // "france" is a place (2 items, taken in Paris): those stay in, ranked with anything that looks alike.
  await win.getByTestId('search-input').fill('france')
  await expect(grid).toHaveAttribute('data-ranked', 'true')
  await expect(win.getByTestId('grid-month').first()).toContainText('Best matches')
  expect(Number(await grid.getAttribute('data-items'))).toBeGreaterThanOrEqual(2)
  await expect(win.getByTestId('search-index-note')).toHaveCount(0) // everything is indexed

  // Filters still apply, and clearing the search goes back to the timeline by month.
  await win.getByTestId('filter-kind').selectOption('video')
  await expect(grid).toHaveAttribute('data-ranked', 'true')
  expect(Number(await grid.getAttribute('data-items'))).toBeGreaterThanOrEqual(1)
  await win.getByTestId('filter-clear').click()
  await expect(grid).toHaveAttribute('data-ranked', 'false')
  await expect(grid).toHaveAttribute('data-items', '12')
})

test('finds similar photos from the viewer and the tile menu, and goes back to where the user was', async () => {
  test.setTimeout(120_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/media'), photos, { recursive: true })
  app = await launchApp(join(root, 'profile'), { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest() })
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  const grid = win.getByTestId('photo-grid')
  await expect(grid).toHaveAttribute('data-items', '12')
  await win.getByTestId('nav-settings').click()
  await expect(win.getByTestId('ai-index')).toHaveAttribute('data-done', '12', { timeout: 60_000 })
  await win.getByTestId('nav-library').click()

  // From the viewer: the photo itself comes first, then the ones that look like it.
  const tile = win.getByTestId('grid-tile').nth(2)
  const id = await tile.getAttribute('data-id')
  await tile.click()
  await win.getByTestId('viewer-find-similar').click()
  await expect(win.getByTestId('viewer')).toHaveCount(0)
  await expect(win.getByTestId('similar-chip')).toHaveAttribute('data-id', id!)
  await expect(grid).toHaveAttribute('data-ranked', 'true')
  await expect(win.getByTestId('grid-tile').first()).toHaveAttribute('data-id', id!)
  await win.getByTestId('similar-clear').click()
  await expect(grid).toHaveAttribute('data-ranked', 'false')
  await expect(grid).toHaveAttribute('data-items', '12')
  await expect(win.getByTestId('similar-chip')).toHaveCount(0)

  // From the tile menu, during a search: back returns to that search.
  await win.getByTestId('search-input').fill('france')
  await expect(grid).toHaveAttribute('data-ranked', 'true')
  const before = await grid.getAttribute('data-items')
  const first = win.getByTestId('grid-tile').first()
  const firstId = await first.getAttribute('data-id')
  await first.click({ button: 'right' })
  await win.getByTestId('tile-find-similar').click()
  await expect(win.getByTestId('tile-menu')).toHaveCount(0)
  await expect(win.getByTestId('similar-chip')).toHaveAttribute('data-id', firstId!)
  await expect(win.getByTestId('search-input')).toHaveValue('')
  await win.getByTestId('similar-clear').click()
  await expect(win.getByTestId('search-input')).toHaveValue('france')
  await expect(grid).toHaveAttribute('data-items', before!)

  // Esc closes the tile menu without doing anything.
  await first.click({ button: 'right' })
  await expect(win.getByTestId('tile-menu')).toBeVisible()
  await win.keyboard.press('Escape')
  await expect(win.getByTestId('tile-menu')).toHaveCount(0)
  await expect(win.getByTestId('search-input')).toHaveValue('france')
})

test('face recognition has its own switch, remembered after a restart, and needs AI on', async () => {
  const env = { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest() }
  await openSettings(env)
  const faces = win.getByTestId('ai-faces')
  await expect(faces).toBeChecked()
  await expect(faces).toBeEnabled()
  await faces.uncheck()
  await expect(faces).not.toBeChecked()
  await app!.close()
  await openSettings(env)
  await expect(win.getByTestId('ai-faces')).not.toBeChecked()
  await win.getByTestId('ai-enabled').uncheck()
  await expect(win.getByTestId('ai-faces')).toBeDisabled()
  await expect(win.getByTestId('ai-faces-note')).toContainText('Needs AI')
})

test('shows disk used and clears AI data: the index starts over; with the model, AI turns off', async () => {
  test.setTimeout(120_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/media'), photos, { recursive: true })
  app = await launchApp(join(root, 'profile'), { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest() })
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12')
  await win.getByTestId('nav-settings').click()
  const index = win.getByTestId('ai-index')
  await expect(index).toHaveAttribute('data-done', '12', { timeout: 60_000 })

  // Disk used: the model, plus what AI learned.
  const disk = win.getByTestId('ai-disk')
  const modelBytes = files['vision.onnx'].length + files['text.onnx'].length
  await expect(disk).not.toHaveAttribute('data-model', '0')
  expect(Number(await disk.getAttribute('data-model'))).toBeGreaterThanOrEqual(modelBytes)
  await expect(disk).not.toHaveAttribute('data-data', '0')
  await expect(disk).toContainText('AI uses')

  // Cancel changes nothing.
  await win.getByTestId('ai-clear').click()
  await win.getByTestId('ai-clear-cancel').click()
  await expect(win.getByTestId('ai-clear-confirm-box')).toHaveCount(0)
  await expect(index).toHaveAttribute('data-done', '12')

  // Clear (paused, to see it): the index is empty; resuming builds it again. The model stays.
  await win.getByTestId('ai-index-pause').click()
  await win.getByTestId('ai-clear').click()
  await win.getByTestId('ai-clear-confirm').click()
  await expect(index).toHaveAttribute('data-done', '0')
  await expect(disk).toHaveAttribute('data-data', '0')
  await win.getByTestId('ai-index-pause').click()
  await expect(index).toHaveAttribute('data-done', '12', { timeout: 60_000 })
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'ready')
  await expect(win.getByTestId('ai-enabled')).toBeChecked()

  // Clear with the model: AI turns off, nothing left on disk.
  await win.getByTestId('ai-clear').click()
  await win.getByTestId('ai-clear-model').check()
  await win.getByTestId('ai-clear-confirm').click()
  await expect(win.getByTestId('ai-enabled')).not.toBeChecked()
  await expect(disk).toHaveAttribute('data-model', '0')
  await expect(disk).toHaveAttribute('data-data', '0')
  await expect(disk).toContainText('no disk space')
})

test('finds faces in the background; turning faces off deletes them, on finds them again', async () => {
  test.setTimeout(120_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/faces'), photos, { recursive: true })
  app = await launchApp(join(root, 'profile'), { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest(), MIMO_TEST_FACE_MANIFEST: faceManifest() })
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '6')
  await win.getByTestId('nav-settings').click()

  // 6 generated photos, 7 made-up faces (see tests/fixtures/faces/expected.json).
  const status = win.getByTestId('ai-faces-status')
  await expect(status).toHaveAttribute('data-loaded', '1', { timeout: 60_000 })
  await expect(status).toHaveAttribute('data-done', '6', { timeout: 60_000 })
  await expect(status).toHaveAttribute('data-found', '7')
  await expect(status).toContainText('All 6 photos looked at for faces: 7 faces found')
  const disk = win.getByTestId('ai-disk')
  const withFaces = Number(await disk.getAttribute('data-data'))

  // Off: face data is deleted (less on disk), the status goes away.
  await win.getByTestId('ai-faces').uncheck()
  await expect(status).toHaveCount(0)
  await expect.poll(async () => Number(await disk.getAttribute('data-data'))).toBeLessThan(withFaces)

  // On again: found again, without downloading anything.
  await win.getByTestId('ai-faces').check()
  await expect(status).toHaveAttribute('data-found', '7', { timeout: 60_000 })
  await expect(status).toHaveAttribute('data-done', '6')
})


test('groups faces into people; a person shows their photos; faces off empties People', async () => {
  test.setTimeout(120_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/faces'), photos, { recursive: true })
  app = await launchApp(join(root, 'profile'), { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest(), MIMO_TEST_FACE_MANIFEST: faceManifest() })
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '6')

  // People A (3 photos), B (2) and C (2): see tests/fixtures/faces/expected.json.
  await win.getByTestId('nav-people').click()
  await expect(win.getByTestId('view-title')).toHaveText('People')
  const cards = win.getByTestId('person-card')
  await expect(cards).toHaveCount(3, { timeout: 60_000 })
  await expect(win.getByTestId('people-count')).toHaveAttribute('data-total', '3')
  expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-photos')))).toEqual(['3', '2', '2'])
  await expect(cards.first()).toContainText('Unnamed')
  // Each card shows the person's face.
  await expect.poll(() => cards.first().locator('img').evaluate((img) => (img as unknown as { complete: boolean; naturalWidth: number }).naturalWidth)).toBeGreaterThan(0)

  // A person: their photos only, and back to People.
  await cards.first().click()
  await expect(win.getByTestId('view-title')).toHaveText('Unnamed person')
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '3')
  await expect(win.getByTestId('nav-people')).toHaveClass(/active/)
  await win.getByTestId('back-to-people').click()
  await expect(cards).toHaveCount(3)

  // Faces off: people are deleted, and People says how to turn them on.
  await win.getByTestId('nav-settings').click()
  await win.getByTestId('ai-faces').uncheck()
  await win.getByTestId('nav-people').click()
  await expect(win.getByTestId('people-empty')).toContainText('Turn on face recognition')
  await expect(cards).toHaveCount(0)
  await win.getByTestId('people-settings').click()
  await expect(win.getByTestId('ai-faces')).toBeVisible()
})

test('names, merges, splits and fixes people, and finds them in search', async () => {
  test.setTimeout(120_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/faces'), photos, { recursive: true })
  app = await launchApp(join(root, 'profile'), { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest(), MIMO_TEST_FACE_MANIFEST: faceManifest() })
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '6')
  await win.getByTestId('nav-people').click()
  const cards = win.getByTestId('person-card')
  await expect(cards).toHaveCount(3, { timeout: 60_000 })
  const grid = win.getByTestId('photo-grid')
  const title = win.getByTestId('view-title')
  const name = async (value: string) => {
    await win.getByTestId('person-rename').click()
    await win.getByTestId('prompt-input').fill(value)
    await win.getByTestId('prompt-confirm').click()
    await expect(win.getByTestId('prompt')).toHaveCount(0)
  }

  // Name A (3 photos) "Mom".
  const a = await cards.nth(0).getAttribute('data-id')
  await cards.nth(0).click()
  await name('Mom')
  await expect(title).toHaveText('Mom')
  await win.getByTestId('back-to-people').click()
  await expect(cards.nth(0)).toContainText('Mom')

  // Merge B (2 photos) with Mom: B takes her name, and her photos (B and Mom share one photo).
  await cards.nth(1).click()
  await expect(grid).toHaveAttribute('data-items', '2')
  await win.getByTestId('person-merge').click()
  await win.getByTestId(`person-merge-${a}`).click()
  await expect(title).toHaveText('Mom')
  await expect(grid).toHaveAttribute('data-items', '4')
  await win.getByTestId('back-to-people').click()
  await expect(cards).toHaveCount(2)

  // Split: move one photo to someone new.
  await cards.filter({ hasText: 'Mom' }).click()
  await win.getByTestId('grid-tile').nth(0).getByTestId('tile-check').click()
  await win.getByTestId('sel-move-person').click()
  await win.getByTestId('prompt-input').fill('Bob')
  await win.getByTestId('prompt-confirm').click()
  await expect(grid).toHaveAttribute('data-items', '3')
  await win.getByTestId('back-to-people').click()
  await expect(cards).toHaveCount(3)
  // Giving Bob Mom's name puts them back together.
  await cards.filter({ hasText: 'Bob' }).click()
  await name('mom')
  await expect(title).toHaveText('Mom')
  await expect(grid).toHaveAttribute('data-items', '4')

  // A wrong face: "Not Mom".
  await win.getByTestId('grid-tile').nth(0).getByTestId('tile-check').click()
  await win.getByTestId('sel-not-person').click()
  await expect(grid).toHaveAttribute('data-items', '3')
  await expect(win.getByTestId('selection-bar')).toHaveCount(0)

  // Search: by name, and with the person filter.
  await win.getByTestId('nav-library').click()
  await win.getByTestId('search-input').fill('mom')
  await expect(win.getByTestId('library-count')).toHaveAttribute('data-total', '3')
  await win.getByTestId('filter-clear').click()
  await expect(win.getByTestId('library-count')).toHaveAttribute('data-total', '6')
  const c = win.getByTestId('filter-person').locator('option', { hasText: 'Unnamed' })
  await win.getByTestId('filter-person').selectOption((await c.first().getAttribute('value'))!)
  await expect(win.getByTestId('library-count')).toHaveAttribute('data-total', '2')

  // Names stay after a restart.
  await app.close()
  app = await launchApp(join(root, 'profile'), { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest(), MIMO_TEST_FACE_MANIFEST: faceManifest() })
  win = await app.firstWindow()
  await win.getByTestId('nav-people').click()
  await expect(win.getByTestId('person-card').filter({ hasText: 'Mom' })).toHaveAttribute('data-photos', '3')
})

test('reads text in photos: search finds it, Info shows it and copies it', async () => {
  test.setTimeout(120_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/text'), photos, { recursive: true })
  app = await launchApp(join(root, 'profile'), { MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest(), MIMO_TEST_TEXT_MANIFEST: textManifest() })
  win = await app.firstWindow()
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '4')

  // 4 generated photos, 3 with "text" (see tests/fixtures/text/expected.json).
  await win.getByTestId('nav-settings').click()
  const status = win.getByTestId('ai-text-status')
  await expect(status).toHaveAttribute('data-done', '4', { timeout: 60_000 })
  await expect(status).toHaveAttribute('data-found', '3')
  await expect(status).toContainText('All 4 photos read for text: text in 3')

  // Search: by the text in a photo, with the usual search.
  await win.getByTestId('nav-library').click()
  await win.getByTestId('search-input').fill('canoes')
  await expect(win.getByTestId('library-count')).toHaveAttribute('data-total', '1')
  await win.getByTestId('search-input').fill('sea')
  await expect(win.getByTestId('library-count')).toHaveAttribute('data-total', '2')

  // Info shows the text, one line per row, and copies it.
  await win.getByTestId('search-input').fill('canoes')
  await expect(win.getByTestId('library-count')).toHaveAttribute('data-total', '1')
  await win.getByTestId('grid-tile').first().click()
  await win.getByTestId('viewer-info-toggle').click()
  await expect(win.getByTestId('info-text')).toHaveText('canoes\nsea', { useInnerText: true })
  await win.getByTestId('info-text-copy').click()
  await expect(win.getByTestId('info-text-copy')).toHaveText('Copied')
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('canoes\nsea')
})

for (const how of ['closing the window', 'quitting'] as const) {
  test(`${how} while AI is running leaves no error in the log (#58)`, async () => {
    const photos = join(root, 'photos')
    cpSync(resolve('tests/fixtures/media'), photos, { recursive: true })
    await openSettings({
      MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest(),
      MIMO_TEST_FACE_MANIFEST: faceManifest(), MIMO_TEST_TEXT_MANIFEST: textManifest()
    })
    await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-engine', /^(gpu|cpu)$/, { timeout: 30_000 })
    await stubFolderPicker(app!, [photos])
    await win.getByTestId('nav-library').click()
    await win.getByTestId('import-folder').click()
    await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12')

    const log = join(await app!.evaluate(({ app: a }) => a.getPath('logs')), 'main.log')
    const proc = app!.process()
    const exited = new Promise<number | null>((r) => proc.once('exit', r))
    // A moment later, so this call can answer before the app is gone.
    if (how === 'quitting') await app!.evaluate(({ app: a }) => void setTimeout(() => a.quit(), 50))
    else await app!.evaluate(({ BrowserWindow }) => void setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 50))
    expect(await exited).toBe(0)
    app = undefined

    const text = readFileSync(log, 'utf8')
    expect(text).toContain('AI running on the') // the right log
    expect(text).not.toMatch(/uncaughtException|unhandledRejection|AI process stopped|could not start/)
  })
}
