import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from './helpers'

const FIXTURES = resolve('tests/fixtures/media')
const MEDIA_COUNT = 12

let app: ElectronApplication
let userData: string
let photos: string

const launch = () => launchApp(userData, { MIMO_WATCH_DELAY_MS: '200' })
const count = (win: Page) => win.getByTestId('library-count')

test.beforeEach(async () => {
  const root = mkdtempSync(join(tmpdir(), 'mimo-e2e-lib-'))
  userData = join(root, 'profile')
  photos = join(root, 'My Photos')
  cpSync(FIXTURES, photos, { recursive: true })
  app = await launch()
})

test.afterEach(async () => {
  await app?.close()
  rmSync(join(userData, '..'), { recursive: true, force: true })
})

test('imports a folder, follows changes on disk, and remembers it after a restart', async () => {
  let win = await app.firstWindow()
  await expect(win.getByTestId('library-empty')).toBeVisible()

  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(count(win)).toHaveAttribute('data-total', String(MEDIA_COUNT))
  await expect(count(win)).toHaveText('9 photos · 3 videos')
  await expect(win.getByTestId('scan-progress')).toBeHidden()

  // A file added while the app runs shows up without any action.
  cpSync(join(FIXTURES, 'photo-full.jpg'), join(photos, 'added.jpg'))
  await expect(count(win)).toHaveAttribute('data-total', String(MEDIA_COUNT + 1))

  // A file deleted while the app runs disappears.
  unlinkSync(join(photos, 'corrupt.jpg'))
  await expect(count(win)).toHaveAttribute('data-total', String(MEDIA_COUNT))

  // Changes made while the app is closed are picked up at the next start.
  await app.close()
  cpSync(join(FIXTURES, 'video-phone.mov'), join(photos, 'while-closed.mov'))
  app = await launch()
  win = await app.firstWindow()
  await expect(count(win)).toHaveAttribute('data-total', String(MEDIA_COUNT + 1))
  await expect(count(win)).toHaveText('9 photos · 4 videos')

  // The folder is listed in Settings, and removing it empties the library but keeps the files.
  await win.getByTestId('nav-settings').click()
  await expect(win.getByTestId('folder-item')).toHaveCount(1)
  await expect(win.getByTestId('folder-item')).toContainText('My Photos')
  await win.getByTestId('folder-remove').click()
  await expect(win.getByTestId('folder-item')).toHaveCount(0)
  await win.getByTestId('nav-library').click()
  await expect(win.getByTestId('library-empty')).toBeVisible()
  expect(() => cpSync(join(photos, 'photo-full.jpg'), join(photos, 'still-here.jpg'))).not.toThrow()
})

test('cancelling the folder picker changes nothing', async () => {
  const win = await app.firstWindow()
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = (async () => ({ canceled: true, filePaths: [] })) as typeof dialog.showOpenDialog
  })
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('library-empty')).toBeVisible()
})
