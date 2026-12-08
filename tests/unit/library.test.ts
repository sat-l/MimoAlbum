import { chmodSync, cpSync, existsSync, mkdirSync, renameSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LibraryDb } from '../../src/main/library/db'
import { Library } from '../../src/main/library/library'
import { copyTree } from '../copy-tree'
import type { ScanProgress } from '../../src/shared/library'

const FIXTURES = join(__dirname, '..', 'fixtures', 'media')

let dir: string
let lib: Library

const total = () => lib.db.stats().photos + lib.db.stats().videos
async function until(check: () => boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
  await lib.whenIdle()
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mimo-lib-'))
  mkdirSync(join(dir, 'a', 'sub'), { recursive: true })
  cpSync(FIXTURES, join(dir, 'a', 'sub'), { recursive: true })
  lib = new Library(new LibraryDb(':memory:'), { watchDelayMs: 100 })
})

afterEach(() => {
  lib.close()
  lib.db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('Library', () => {
  it('imports a folder and reports progress through to done', async () => {
    const events: ScanProgress[] = []
    lib.on('progress', (p) => events.push(p))
    await lib.addFolder(join(dir, 'a'))
    await lib.whenIdle()
    expect(total()).toBe(12)
    expect(events[0].phase).toBe('discovering')
    expect(events.find((e) => e.phase === 'done')).toMatchObject({ done: 12, total: 12, added: 12 })
  })

  it('does not rescan when files are only read (e.g. last-access time updates)', async () => {
    await lib.addFolder(join(dir, 'a'))
    await lib.whenIdle()
    const scans: ScanProgress[] = []
    lib.on('progress', (p) => p.phase === 'discovering' && scans.push(p))
    // Touch the access time only: size and modified time stay the same.
    const file = join(dir, 'a', 'sub', 'photo-full.jpg')
    const { mtime } = statSync(file)
    utimesSync(file, new Date(), mtime)
    await new Promise((r) => setTimeout(r, 400))
    await lib.whenIdle()
    expect(scans).toEqual([])
  })

  it('picks up a folder of photos copied in while running', async () => {
    await lib.addFolder(join(dir, 'a'))
    await lib.whenIdle()
    cpSync(FIXTURES, join(dir, 'a', 'copied'), { recursive: true })
    await until(() => total() === 24)
  })

  it('does not list files twice when a parent or sub-folder is added', async () => {
    await lib.addFolder(join(dir, 'a', 'sub'))
    await lib.addFolder(join(dir, 'a'))
    await lib.addFolder(join(dir, 'a', 'sub'))
    await lib.whenIdle()
    expect(lib.folders().map((f) => f.path)).toEqual([join(dir, 'a')])
    expect(total()).toBe(12)
  })

  it('watches folders for new and deleted files', async () => {
    await lib.addFolder(join(dir, 'a'))
    await lib.whenIdle()
    cpSync(join(FIXTURES, 'photo-full.jpg'), join(dir, 'a', 'new.jpg'))
    await until(() => total() === 13)
    unlinkSync(join(dir, 'a', 'new.jpg'))
    await until(() => total() === 12)
  })

  it('removing a folder removes its items but not the files', async () => {
    const f = await lib.addFolder(join(dir, 'a'))
    await lib.whenIdle()
    lib.removeFolder(f.id)
    expect(total()).toBe(0)
    expect(lib.folders()).toEqual([])
  })

  it('rejects paths that are not folders', async () => {
    await expect(lib.addFolder(join(dir, 'a', 'sub', 'photo-full.jpg'))).rejects.toThrow('not a folder')
    await expect(lib.addFolder(join(dir, 'missing'))).rejects.toThrow()
  })
})

describe('Unicode folder names', () => {
  it('imports the edge-case fixtures from a folder named with accents, CJK and emoji', async () => {
    const edge = join(__dirname, '..', 'fixtures', 'edge')
    const expected = Object.keys(JSON.parse(readFileSync(join(edge, 'expected.json'), 'utf8')))
    const photos = join(dir, 'Fotos ünïcode 写真 🎉')
    copyTree(edge, photos) // not cpSync: it mangles non-ASCII paths on Windows
    expect(existsSync(join(photos, 'Café – été 日本 🎉.jpg'))).toBe(true)
    const events: ScanProgress[] = []
    lib.on('progress', (p: ScanProgress) => events.push(p))
    await lib.addFolder(photos)
    await lib.whenIdle()
    expect(events.filter((e) => e.phase === 'error')).toEqual([])
    expect(lib.db.stats().photos).toBe(expected.length)
  })
})

describe('folders that can’t be read (#17)', () => {
  it('rejects a missing folder or a file with a clear reason', async () => {
    await expect(lib.addFolder(join(dir, 'nope'))).rejects.toMatchObject({ problem: 'missing' })
    await expect(lib.addFolder(join(dir, 'a', 'sub', 'photo-full.jpg'))).rejects.toMatchObject({ problem: 'not-a-folder' })
    expect(lib.folders()).toEqual([])
  })

  it('marks an imported folder unavailable, keeps its items, and clears it when it comes back', async () => {
    await lib.addFolder(join(dir, 'a'))
    await lib.whenIdle()
    lib.close() // stop watching, like the app being closed while the drive is unplugged
    const again = new Library(lib.db, { watchDelayMs: 100 })
    renameSync(join(dir, 'a'), join(dir, 'a-away'))
    again.rescan()
    await again.whenIdle()
    expect(again.folders()[0]).toMatchObject({ problem: 'missing', itemCount: 12 })
    expect(total()).toBe(12)

    renameSync(join(dir, 'a-away'), join(dir, 'a'))
    again.rescan()
    await again.whenIdle()
    expect(again.folders()[0].problem).toBeUndefined()
    again.close()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports a folder it has no permission to read', async () => {
    const locked = join(dir, 'locked')
    mkdirSync(locked)
    chmodSync(locked, 0o000)
    try {
      await lib.addFolder(locked)
      await lib.whenIdle()
      expect(lib.folders()[0].problem).toBe('no-permission')
    } finally {
      chmodSync(locked, 0o755)
    }
  })
})
