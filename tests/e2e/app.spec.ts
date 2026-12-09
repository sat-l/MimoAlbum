import { test, expect, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import pkg from '../../package.json'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchApp } from './helpers'
import { isPrerelease } from '../../src/shared/updates'

let app: ElectronApplication
let userData: string

const launch = () => launchApp(userData)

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
  // The app's own version, not Electron's.
  await expect(win.getByTestId('app-version')).toHaveText(`v${pkg.version}`)
})

test('privacy settings default to off and persist across restarts', async () => {
  let win = await app.firstWindow()
  await win.getByTestId('nav-settings').click()
  await expect(win.getByTestId('opt-usage')).not.toBeChecked()
  await expect(win.getByTestId('opt-crash')).not.toBeChecked()

  await win.getByTestId('opt-usage').check()
  // Beta builds always look for betas and say so; on a stable version the setting decides. CI runs both.
  await expect(win.getByTestId('update-channel-note')).toHaveCount(isPrerelease(pkg.version) ? 1 : 0)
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
