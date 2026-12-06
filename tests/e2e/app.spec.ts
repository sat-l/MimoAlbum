import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

let app: ElectronApplication
let userData: string

async function launch() {
  return electron.launch({
    args: [resolve('out/main/index.js'), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, MIMO_USER_DATA_DIR: userData, MIMO_DISABLE_UPDATES: '1', NODE_OPTIONS: '' }
  })
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'mimo-e2e-'))
  app = await launch()
})

test.afterEach(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true })
})

test('opens the main window with an empty library', async () => {
  const win = await app.firstWindow()
  await expect(win).toHaveTitle('MimoAlbum')
  await expect(win.getByTestId('library-empty')).toBeVisible()
  await expect(win.getByTestId('app-version')).toHaveText(/^v\d+\.\d+\.\d+/)
})

test('privacy settings default to off and persist across restarts', async () => {
  let win = await app.firstWindow()
  await win.getByTestId('nav-settings').click()
  await expect(win.getByTestId('opt-usage')).not.toBeChecked()
  await expect(win.getByTestId('opt-crash')).not.toBeChecked()

  await win.getByTestId('opt-usage').check()
  await win.getByTestId('update-channel').selectOption('beta')
  await expect(win.getByTestId('update-channel')).toHaveValue('beta')

  await expect(win.getByTestId('opt-usage')).toBeChecked()
  await expect.poll(() => readFileSync(join(userData, 'settings.json'), 'utf8')).toContain('"beta"')
  const saved = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
  expect(saved.telemetry.usage).toBe(true)
  expect(saved.updates.channel).toBe('beta')

  await app.close()
  app = await launch()
  win = await app.firstWindow()
  await win.getByTestId('nav-settings').click()
  await expect(win.getByTestId('opt-usage')).toBeChecked()
  await expect(win.getByTestId('update-channel')).toHaveValue('beta')
})
