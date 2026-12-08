import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from './helpers'

const FIXTURES = resolve('tests/fixtures/media')

let app: ElectronApplication
let win: Page
let root: string
let photos: string

const tiles = () => win.getByTestId('grid-tile')

async function prompt(value: string) {
  await expect(win.getByTestId('prompt')).toBeVisible()
  await win.getByTestId('prompt-input').fill(value)
  await win.getByTestId('prompt-confirm').click()
  await expect(win.getByTestId('prompt')).toBeHidden()
}

async function selectFirst(n: number) {
  await tiles().nth(0).getByTestId('tile-check').click()
  for (let i = 1; i < n; i++) await tiles().nth(i).click({ modifiers: ['Control'] })
  await expect(win.getByTestId('selection-count')).toHaveText(`${n} selected`)
}

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'mimo-e2e-organize-'))
  photos = join(root, 'photos')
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

test('creates an album, adds selected items, removes one, renames and deletes it', async () => {
  await win.getByTestId('new-album').click()
  await prompt('Trip to Paris')
  await expect(win.getByTestId('view-title')).toHaveText('Trip to Paris')
  await expect(win.getByTestId('view-empty')).toBeVisible()

  await win.getByTestId('nav-library').click()
  await selectFirst(3)
  await win.getByTestId('sel-add-to-album').click()
  await win.getByTestId('album-menu').getByText('Trip to Paris').click()
  await win.keyboard.press('Escape')
  await expect(win.getByTestId('selection-bar')).toBeHidden()

  const nav = win.getByTestId('album-list').getByRole('button', { name: /Trip to Paris/ })
  await expect(nav).toContainText('3')
  await nav.click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '3')

  await tiles().nth(0).getByTestId('tile-check').click()
  await win.getByTestId('sel-remove-from-album').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '2')

  await win.getByTestId('album-rename').click()
  await prompt('Paris 2023')
  await expect(win.getByTestId('view-title')).toHaveText('Paris 2023')

  await win.getByTestId('album-delete').click()
  await expect(win.getByTestId('view-title')).toHaveText('Library')
  await expect(win.getByTestId('album-list')).toContainText('No albums yet')
  // Deleting an album never deletes photos.
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '12')
  expect(existsSync(join(photos, 'photo-full.jpg'))).toBe(true)
})

test('favorites from the grid and the viewer, and they survive a restart', async () => {
  await selectFirst(2)
  await win.getByTestId('sel-favorite').click()
  await expect(win.getByTestId('sel-favorite')).toHaveText(/Unfavorite/)
  await win.keyboard.press('Escape')
  await expect(win.locator('.tile-fav')).toHaveCount(2)

  // Third item: favorite it from the viewer with F.
  await tiles().nth(2).click()
  await expect(win.getByTestId('viewer')).toBeVisible()
  await expect(win.getByTestId('viewer-favorite')).toBeEnabled()
  await expect(win.getByTestId('viewer-favorite')).toHaveAttribute('aria-pressed', 'false')
  await win.keyboard.press('f')
  await expect(win.getByTestId('viewer-favorite')).toHaveAttribute('aria-pressed', 'true')
  await win.keyboard.press('Escape')

  await win.getByTestId('nav-favorites').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '3')

  await app.close()
  app = await launchApp(join(root, 'profile'))
  win = await app.firstWindow()
  await win.getByTestId('nav-favorites').click()
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '3')
})

test('tags items, browses by tag, and edits tags in the info panel', async () => {
  await selectFirst(2)
  await win.getByTestId('sel-add-tag').click()
  await prompt('  beach   day ')
  await win.keyboard.press('Escape')

  const tagNav = win.getByTestId('tag-list').getByRole('button', { name: /beach day/ })
  await expect(tagNav).toContainText('2')
  await tagNav.click()
  await expect(win.getByTestId('view-title')).toHaveText('# beach day')
  await expect(win.getByTestId('photo-grid')).toHaveAttribute('data-items', '2')

  // Add and remove a tag from the info panel.
  await tiles().nth(0).click()
  await win.keyboard.press('i')
  await expect(win.getByTestId('info-tags')).toContainText('beach day')
  await win.getByTestId('info-tag-input').fill('sunset')
  await win.getByTestId('info-tag-input').press('Enter')
  await expect(win.getByTestId('info-tag')).toHaveCount(2)
  // Typing "f" in the tag box must not toggle favorite.
  await win.getByTestId('info-tag-input').fill('f')
  await expect(win.getByTestId('viewer-favorite')).toHaveAttribute('aria-pressed', 'false')
  await win.getByTestId('info-tag').filter({ hasText: 'sunset' }).getByRole('button').click()
  await expect(win.getByTestId('info-tag')).toHaveCount(1)
  await win.getByTestId('viewer').press('Escape')
  await win.keyboard.press('Escape')

  // Removing the tag from every item drops it from the sidebar.
  await win.keyboard.press('Control+a')
  await expect(win.getByTestId('selection-count')).toHaveText('2 selected')
  await win.getByTestId('sel-remove-tag').click()
  await expect(win.getByTestId('view-title')).toHaveText('Library')
  await expect(win.getByTestId('tag-list')).toBeHidden()
})
