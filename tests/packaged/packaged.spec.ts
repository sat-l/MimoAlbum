import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/**
 * Runs the PACKAGED app (electron-builder output), not the `out/` build the e2e suite uses (#47).
 * Workers that run from app.asar.unpacked (AI, HEIC) only fail here when a package they need isn't
 * unpacked. Run: MIMO_PACKAGED_APP=<path to the app's executable> npx playwright test -c playwright.packaged.config.ts
 * Stand-in models only (tests/fixtures/ai), served from this computer.
 */
const exe = process.env.MIMO_PACKAGED_APP ?? ''
const fixture = (name: string) => readFileSync(resolve('tests/fixtures/ai', name))

let server: Server
let root: string
let app: ElectronApplication | undefined

test.beforeAll(() => {
  if (!existsSync(exe)) throw new Error(`MIMO_PACKAGED_APP must point to the packaged app's executable (got "${exe}")`)
})

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'mimo-packaged-'))
  server = createServer((req, res) => {
    const name = (req.url ?? '').slice(1)
    if (!/^[a-z]+\.onnx$/.test(name)) return void res.writeHead(404).end()
    const body = fixture(name)
    res.writeHead(200, { 'content-length': body.length }).end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
})

// eslint-disable-next-line no-empty-pattern -- Playwright needs the fixtures pattern to pass testInfo
test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus && app) {
    const logs = await app.evaluate(({ app: a }) => a.getPath('logs'))
    try {
      console.log(`---- main.log\n${readFileSync(join(logs, 'main.log'), 'utf8').split('\n').slice(-60).join('\n')}`)
    } catch (e) {
      console.log(`no main.log in ${logs}: ${e}`)
    }
  }
  await app?.close()
  app = undefined
  await new Promise((r) => server.close(r))
  rmSync(root, { recursive: true, force: true })
})

function manifest(id: string, names: string[]): string {
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const files = names.map((name) => {
    const body = fixture(name)
    return { name, url: `${base}/${name}`, size: body.length, sha256: createHash('sha256').update(body).digest('hex') }
  })
  const file = join(root, `${id}.json`)
  writeFileSync(file, JSON.stringify({ id, version: 1, credit: 'test', files }))
  return file
}

test('the packaged app starts the AI (search, faces, text) and reads HEIC photos', async () => {
  test.setTimeout(180_000)
  const photos = join(root, 'photos')
  cpSync(resolve('tests/fixtures/faces'), join(photos, 'faces'), { recursive: true })
  cpSync(resolve('tests/fixtures/text'), join(photos, 'text'), { recursive: true })
  cpSync(resolve('tests/fixtures/media/photo-phone.heic'), join(photos, 'photo-phone.heic'))

  app = await electron.launch({
    executablePath: exe,
    args: process.platform === 'linux' ? ['--no-sandbox'] : [],
    env: {
      ...process.env,
      MIMO_USER_DATA_DIR: join(root, 'profile'),
      MIMO_DISABLE_UPDATES: '1',
      MIMO_TEST_GPU: '1',
      NODE_OPTIONS: '',
      MIMO_TEST_AI_MANIFEST: manifest('test-model', ['vision.onnx', 'text.onnx']),
      MIMO_TEST_FACE_MANIFEST: manifest('test-faces', ['detector.onnx', 'recognizer.onnx']),
      MIMO_TEST_TEXT_MANIFEST: manifest('test-text', ['textdet.onnx', 'textrec.onnx'])
    }
  })
  const win = await app.firstWindow()
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as typeof dialog.showOpenDialog
  }, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '11')

  // HEIC thumbnails come from a worker that runs from app.asar.unpacked.
  const heic = await win.evaluate(async () => {
    const all = await (globalThis as unknown as { mimo: { library: { list: (o: number, l: number) => Promise<{ id: number; path: string }[]> } } }).mimo.library.list(0, 100)
    return all.find((m) => m.path.endsWith('photo-phone.heic'))!.id
  })
  const tile = win.locator(`[data-testid="grid-tile"][data-id="${heic}"] img`)
  await tile.scrollIntoViewIfNeeded()
  await expect.poll(() => tile.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0)

  // The AI process (app.asar.unpacked/out/main/ai-worker.js + onnxruntime) starts and indexes everything.
  await win.getByTestId('nav-settings').click()
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-engine', /^(gpu|cpu)$/, { timeout: 60_000 })
  if (!(await win.getByTestId('ai-faces').isChecked())) await win.getByTestId('ai-faces').check()
  await expect(win.getByTestId('ai-index')).toHaveAttribute('data-done', '11', { timeout: 60_000 })
  const faces = win.getByTestId('ai-faces-status')
  await expect(faces).toHaveAttribute('data-loaded', '1', { timeout: 60_000 })
  await expect(faces).toHaveAttribute('data-done', '11', { timeout: 60_000 })
  const text = win.getByTestId('ai-text-status')
  await expect(text).toHaveAttribute('data-loaded', '1', { timeout: 60_000 })
  await expect(text).toHaveAttribute('data-done', '11', { timeout: 60_000 })
})
