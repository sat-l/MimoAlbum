import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchApp, stubFolderPicker } from '../e2e/helpers'
import { aiProgress } from '../../scripts/scale/lib.mjs'

/**
 * Nightly scale test (#9). Imports SCALE_LIBRARY (built by scripts/scale/build-library.mjs),
 * then measures import time, peak memory, first screen after restart, and search latency.
 * Writes SCALE_RESULTS (JSON) for scripts/scale/check.mjs, which applies the thresholds.
 *
 * AI (#31): with AI on, on the processor only (CI has no graphics card), imports SCALE_AI_LIBRARY
 * (unique photos), using the real models from SCALE_MODELS (scripts/scale/fetch-models.mjs), and
 * measures indexing time (search, faces, text), peak memory, description search and find similar.
 * Writes SCALE_AI_RESULTS.
 */
const LIBRARY = process.env.SCALE_LIBRARY
const RESULTS = resolve(process.env.SCALE_RESULTS ?? 'scale-results.json')
const AI_LIBRARY = process.env.SCALE_AI_LIBRARY
const MODELS = process.env.SCALE_MODELS
const AI_RESULTS = resolve(process.env.SCALE_AI_RESULTS ?? 'scale-ai-results.json')
/** Give up on indexing after this long: the job has a time limit too. */
const AI_MAX_MINUTES = Number(process.env.SCALE_AI_MAX_MINUTES) || 75

type G = {
  mimo: {
    ai: { status: () => Promise<unknown> }
    library: {
      onProgress: (cb: (p: { phase: string }) => void) => void
      stats: () => Promise<{ photos: number; videos: number }>
    }
  }
  __phases: string[]
}

async function memoryMB(app: ElectronApplication): Promise<number> {
  const kb = await app.evaluate(({ app }) => app.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize, 0))
  return kb / 1024
}

const countFiles = (dir: string): number =>
  readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(join(dir, e.name)) : 1), 0)

test('scale: import, memory, first screen and search on a large library', async () => {
  test.skip(!LIBRARY, 'set SCALE_LIBRARY to a folder built by scripts/scale/build-library.mjs')
  const items = countFiles(LIBRARY!)
  const root = mkdtempSync(join(tmpdir(), 'mimo-scale-'))
  const profile = join(root, 'profile')
  let app: ElectronApplication | undefined
  try {
    // 1. Import, sampling memory every 2 s.
    app = await launchApp(profile)
    let win: Page = await app.firstWindow()
    await win.evaluate(() => {
      const g = globalThis as unknown as G
      g.__phases = []
      g.mimo.library.onProgress((p) => g.__phases.push(p.phase))
    })
    await stubFolderPicker(app, [LIBRARY!])
    let peakMemoryMB = await memoryMB(app)
    const t0 = Date.now()
    await win.getByTestId('import-folder').click()
    for (;;) {
      const phases = await win.evaluate(() => (globalThis as unknown as G).__phases)
      if (phases.includes('error') || phases.includes('cancelled')) throw new Error(`import ended with ${phases.at(-1)}`)
      peakMemoryMB = Math.max(peakMemoryMB, await memoryMB(app))
      if (phases.includes('done')) break
      await new Promise((r) => setTimeout(r, 2000))
    }
    const importMinutes = (Date.now() - t0) / 60_000
    const stats = await win.evaluate(() => (globalThis as unknown as G).mimo.library.stats())
    expect(stats.photos + stats.videos).toBe(items)
    await app.close()

    // 2. Cold start with the full library.
    app = await launchApp(profile)
    win = await app.firstWindow()
    const grid = win.getByTestId('photo-grid')
    await expect(grid).toHaveAttribute('data-first-render-ms', /\d+/, { timeout: 60_000 })
    const firstRenderMs = Number(await grid.getAttribute('data-first-render-ms'))

    // 3. Search and filters, end to end (UI -> main -> SQLite -> UI).
    const count = win.getByTestId('library-count')
    const searchMs: number[] = []
    /** Runs a search/filter change and records how long its query took, end to end. */
    const timed = async (action: () => Promise<unknown>) => {
      const seq = await count.getAttribute('data-query-seq')
      await action()
      await expect(count).not.toHaveAttribute('data-query-seq', seq ?? '', { timeout: 10_000 })
      await win.waitForTimeout(300) // let a debounced search settle on its final query
      searchMs.push(Number(await count.getAttribute('data-query-ms')))
    }
    for (const text of ['beach', 'paris france', 'canon eos', 'zzz-no-match']) {
      await timed(() => win.getByTestId('search-input').fill(text))
    }
    await timed(() => win.getByTestId('filter-clear').click())
    await timed(() => win.getByTestId('filter-kind').selectOption('photo'))
    await timed(() => win.getByTestId('filter-from').fill('2020-01-01'))

    const results = {
      items,
      sourceImages: Number(process.env.SCALE_SOURCE_IMAGES) || null,
      platform: `${process.platform}-${process.arch}`,
      importMinutes,
      peakMemoryMB,
      firstRenderMs,
      searchMs,
      searchMsMax: Math.max(...searchMs),
      at: new Date().toISOString()
    }
    writeFileSync(RESULTS, JSON.stringify(results, null, 2) + '\n')
    console.log(JSON.stringify(results, null, 2))
  } finally {
    await app?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('scale: AI indexing, description search and find similar, on the processor', async () => {
  test.skip(!AI_LIBRARY || !MODELS, 'set SCALE_AI_LIBRARY and SCALE_MODELS (see scripts/scale/fetch-models.mjs)')
  test.setTimeout((AI_MAX_MINUTES + 15) * 60_000)
  const items = countFiles(AI_LIBRARY!)
  const root = mkdtempSync(join(tmpdir(), 'mimo-scale-ai-'))
  const profile = join(root, 'profile')
  // The real models, as if downloaded before: the app checks them and doesn't download.
  for (const store of readdirSync(MODELS!)) cpSync(join(MODELS!, store), join(profile, store), { recursive: true })
  let app: ElectronApplication | undefined
  try {
    // MIMO_TEST_GPU=0 (launchApp): no graphics card, so AI starts off and runs on the processor.
    app = await launchApp(profile)
    const win = await app.firstWindow()
    const status = () => win.evaluate(() => (globalThis as unknown as G).mimo.ai.status()) as Promise<Record<string, unknown>>
    await win.getByTestId('nav-settings').click()
    await win.getByTestId('ai-enabled').check()
    await expect.poll(async () => (await status()).engine, { timeout: 120_000 }).toBe('cpu')

    // Import with AI on: indexing (search, faces, text) runs alongside, as for a new user.
    await win.getByTestId('nav-library').click()
    await stubFolderPicker(app, [AI_LIBRARY!])
    let peakMemoryMB = await memoryMB(app)
    const t0 = Date.now()
    const minutes = () => (Date.now() - t0) / 60_000
    const finished: Record<string, number> = {}
    await win.getByTestId('import-folder').click()
    let progress = aiProgress(await status())
    for (;;) {
      peakMemoryMB = Math.max(peakMemoryMB, await memoryMB(app))
      progress = aiProgress(await status())
      for (const [part, p] of Object.entries(progress.parts)) {
        if (p && p.total >= items && p.done >= p.total && finished[part] === undefined) finished[part] = minutes()
      }
      if (progress.done && Object.values(progress.parts).every((p) => !p || p.total >= items)) break
      if (minutes() > AI_MAX_MINUTES) throw new Error(`indexing not done after ${AI_MAX_MINUTES} min: ${JSON.stringify(progress.parts)}`)
      await new Promise((r) => setTimeout(r, 5000))
    }
    const aiIndexMinutes = minutes()
    const final = await status() as { faceStatus?: { index?: { found?: number } }; textStatus?: { index?: { found?: number } } }

    // Description search and find similar, end to end, with every photo indexed.
    const count = win.getByTestId('library-count')
    const grid = win.getByTestId('photo-grid')
    const timed = async (action: () => Promise<unknown>) => {
      const seq = await count.getAttribute('data-query-seq')
      await action()
      await expect(count).not.toHaveAttribute('data-query-seq', seq ?? '', { timeout: 10_000 })
      await win.waitForTimeout(300) // let a debounced search settle on its final query
      return Number(await count.getAttribute('data-query-ms'))
    }
    const descSearchMs: number[] = []
    for (const text of ['a dog on the beach', 'snowy mountains at sunset', 'city street at night', 'a plate of food', 'people laughing']) {
      descSearchMs.push(await timed(() => win.getByTestId('search-input').fill(text)))
      await expect(grid).toHaveAttribute('data-ranked', 'true') // searched by meaning, not by words
    }
    await timed(() => win.getByTestId('filter-clear').click())
    const similarMs: number[] = []
    for (const i of [0, 5, 11]) { // on the first screen (the grid only draws what is visible)
      await win.getByTestId('grid-tile').nth(i).click({ button: 'right' })
      similarMs.push(await timed(() => win.getByTestId('tile-find-similar').click()))
      await expect(win.getByTestId('similar-chip')).toBeVisible()
      await timed(() => win.getByTestId('similar-clear').click())
    }

    const results = {
      aiItems: items,
      aiPlatform: `${process.platform}-${process.arch}`,
      aiIndexMinutes,
      aiSearchIndexMinutes: finished.search ?? null,
      aiFacesMinutes: finished.faces ?? null,
      aiTextMinutes: finished.text ?? null,
      aiItemsPerMinute: items / aiIndexMinutes,
      aiPeakMemoryMB: peakMemoryMB,
      facesFound: final.faceStatus?.index?.found ?? null,
      photosWithText: final.textStatus?.index?.found ?? null,
      descSearchMs,
      descSearchMsMax: Math.max(...descSearchMs),
      similarMs,
      similarMsMax: Math.max(...similarMs),
      at: new Date().toISOString()
    }
    writeFileSync(AI_RESULTS, JSON.stringify(results, null, 2) + '\n')
    console.log(JSON.stringify(results, null, 2))
  } finally {
    await app?.close()
    rmSync(root, { recursive: true, force: true })
  }
})
