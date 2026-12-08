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
  'text.onnx': readFileSync(resolve('tests/fixtures/ai/text.onnx'))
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
  const entries = Object.entries(files).map(([name, body]) => ({
    name, url: `${base}/${name}`, size: body.length,
    sha256: damaged && name === 'vision.onnx' ? '0'.repeat(64) : createHash('sha256').update(body).digest('hex')
  }))
  writeFileSync(file, JSON.stringify({ id: 'test-model', version: 1, credit: 'test', files: entries }))
  return file
}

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
