import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './helpers'

// A stand-in "model": 2 MB of bytes, served from this computer. The real model is never downloaded in tests.
const model = Buffer.alloc(2_000_000, 7)
let server: Server
let root: string
let app: ElectronApplication | undefined
let win: Page

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'mimo-e2e-ai-'))
  server = createServer((req, res) => {
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '')
    const start = m ? Number(m[1]) : 0
    res.writeHead(m ? 206 : 200, { 'content-length': model.length - start })
    res.end(model.subarray(start))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
})

test.afterEach(async () => {
  await app?.close()
  app = undefined
  await new Promise((r) => server.close(r))
  rmSync(root, { recursive: true, force: true })
})

function manifest(sha256 = createHash('sha256').update(model).digest('hex')): string {
  const file = join(root, 'manifest.json')
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model.onnx`
  writeFileSync(file, JSON.stringify({ id: 'test-model', version: 1, credit: 'test', files: [{ name: 'model.onnx', url, sha256, size: model.length }] }))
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
})

test('a damaged download shows a message and can be retried', async () => {
  await openSettings({ MIMO_TEST_GPU: '1', MIMO_TEST_AI_MANIFEST: manifest('0'.repeat(64)) })
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'error', { timeout: 30_000 })
  await expect(win.getByTestId('ai-model-status')).toContainText('damaged')
  await win.getByTestId('ai-retry').click()
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'error', { timeout: 30_000 })
})

test('this version has no model yet, and the app says so', async () => {
  await openSettings({ MIMO_TEST_GPU: '1' })
  await expect(win.getByTestId('ai-model-status')).toHaveAttribute('data-state', 'unavailable')
})
