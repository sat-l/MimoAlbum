import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from './helpers'
import { copyTree } from '../copy-tree'

const FIXTURES = resolve('tests/fixtures/media')

let app: ElectronApplication
let win: Page
let root: string
let photos: string
let profile: string

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'mimo-e2e-folders-'))
  photos = join(root, 'photos')
  profile = join(root, 'profile')
  copyTree(FIXTURES, photos)
  app = await launchApp(profile)
  win = await app.firstWindow()
})

test.afterEach(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

test('explains why a folder couldn’t be imported, and still imports the others', async () => {
  const missing = join(root, 'unplugged-drive')
  await stubFolderPicker(app, [missing, photos])
  await win.getByTestId('import-folder').click()
  const error = win.getByTestId('import-error')
  await expect(error).toBeVisible()
  await expect(error).toContainText(missing)
  await expect(error).toContainText('Folder not found')
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12') // the good folder still imports
  await win.getByTestId('import-error-dismiss').click()
  await expect(error).toBeHidden()
})

test('a single failed import shows the message on the empty library screen', async () => {
  await stubFolderPicker(app, [join(photos, 'photo-full.jpg')])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('import-error')).toContainText('This is a file, not a folder')
  await expect(win.getByTestId('library-empty')).toBeVisible()
})

test('an imported folder that goes missing is flagged, keeps its items, and recovers', async () => {
  await stubFolderPicker(app, [photos])
  await win.getByTestId('import-folder').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12')
  await expect(win.getByTestId('scan-progress')).toBeHidden()
  await app.close()

  // The drive is "unplugged" while the app is closed.
  renameSync(photos, `${photos}-away`)
  app = await launchApp(profile)
  win = await app.firstWindow()
  const notice = win.getByTestId('folder-problems')
  await expect(notice).toContainText('Folder not found')
  await expect(notice).toContainText('12 items stay in your library')
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12')

  await win.getByTestId('nav-settings').click()
  await expect(win.getByTestId('folder-warning')).toBeVisible()
  await win.getByTestId('nav-library').click()

  // Plugged back in: "Try again" clears it.
  renameSync(`${photos}-away`, photos)
  await win.getByTestId('folder-retry').click()
  await expect(notice).toBeHidden()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12')
})
