import { cpSync, mkdtempSync, mkdirSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LibraryDb, captureSortKey } from '../../src/main/library/db'
import { findMediaFiles, planScan, scanFolder } from '../../src/main/library/scanner'
import { isInside } from '../../src/main/library/library'

const FIXTURES = join(__dirname, '..', 'fixtures', 'media')
const MEDIA_COUNT = 12 // fixture files with a photo/video extension

let dir: string
let db: LibraryDb
let folderId: number

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mimo-scan-'))
  cpSync(FIXTURES, join(dir, 'photos'), { recursive: true })
  db = new LibraryDb(':memory:')
  folderId = db.addFolder(join(dir, 'photos')).id
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('planScan', () => {
  const stamp = (id: number, path: string, size = 10, mtimeMs = 1000) => ({ id, path, size, mtimeMs })
  const file = (path: string, size = 10, mtimeMs = 1000) => ({ path, size, mtimeMs })

  it('splits files into added, changed, removed and unchanged', () => {
    const plan = planScan(
      [stamp(1, 'a.jpg'), stamp(2, 'b.jpg'), stamp(3, 'c.jpg', 99, 5)],
      [file('a.jpg'), file('b.jpg', 20), file('d.jpg', 7, 7)]
    )
    expect(plan.unchanged).toBe(1)
    expect(plan.changed.map((f) => f.path)).toEqual(['b.jpg'])
    expect(plan.added.map((f) => f.path)).toEqual(['d.jpg'])
    expect(plan.removed.map((f) => f.path)).toEqual(['c.jpg'])
    expect(plan.moved).toEqual([])
  })

  it('detects a rename when size and time match exactly one file', () => {
    const plan = planScan([stamp(1, 'old.jpg', 50, 123)], [file('new.jpg', 50, 123)])
    expect(plan.moved).toEqual([{ from: stamp(1, 'old.jpg', 50, 123), to: file('new.jpg', 50, 123) }])
    expect(plan.added).toEqual([])
    expect(plan.removed).toEqual([])
  })

  it('does not guess when several files share size and time', () => {
    const plan = planScan(
      [stamp(1, 'x.jpg', 50, 123), stamp(2, 'y.jpg', 50, 123)],
      [file('x2.jpg', 50, 123), file('y2.jpg', 50, 123)]
    )
    expect(plan.moved).toEqual([])
    expect(plan.added).toHaveLength(2)
    expect(plan.removed).toHaveLength(2)
  })
})

describe('findMediaFiles', () => {
  it('finds media recursively and skips hidden, system and non-media files', async () => {
    mkdirSync(join(dir, 'photos', 'Trip', 'Day 1 ✈'), { recursive: true })
    writeFileSync(join(dir, 'photos', 'Trip', 'Day 1 ✈', 'été.jpg'), 'x')
    mkdirSync(join(dir, 'photos', '.thumbnails'))
    writeFileSync(join(dir, 'photos', '.thumbnails', 'a.jpg'), 'x')
    mkdirSync(join(dir, 'photos', '$RECYCLE.BIN'))
    writeFileSync(join(dir, 'photos', '$RECYCLE.BIN', 'b.jpg'), 'x')
    writeFileSync(join(dir, 'photos', 'notes.txt'), 'x')
    const files = await findMediaFiles(join(dir, 'photos'))
    expect(files).toHaveLength(MEDIA_COUNT + 1)
    expect(files.some((f) => f.path.endsWith('été.jpg'))).toBe(true)
  })

  it('stops when cancelled', async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(findMediaFiles(join(dir, 'photos'), abort.signal)).rejects.toThrow()
  })
})

describe('scanFolder', () => {
  it('imports every fixture and reads each file only once', async () => {
    let reads = 0
    const first = await scanFolder(db, folderId, join(dir, 'photos'), {
      extract: async (p) => {
        reads++
        return (await import('../../src/main/library/metadata')).extractMetadata(p)
      }
    })
    expect(first).toMatchObject({ added: MEDIA_COUNT, removed: 0, unchanged: 0 })
    expect(db.stats()).toEqual({ photos: 9, videos: 3, folders: 1 })

    const second = await scanFolder(db, folderId, join(dir, 'photos'))
    expect(second).toMatchObject({ added: 0, updated: 0, removed: 0, moved: 0, unchanged: MEDIA_COUNT })
    expect(reads).toBe(MEDIA_COUNT)
  })

  it('picks up added, changed, renamed and deleted files', async () => {
    await scanFolder(db, folderId, join(dir, 'photos'))
    const p = (n: string) => join(dir, 'photos', n)
    const before = db.listMedia(0, 100).find((m) => m.path === p('photo-full.jpg'))!

    cpSync(p('photo-exif.png'), p('copy.png'))
    unlinkSync(p('corrupt.jpg'))
    renameSync(p('photo-full.jpg'), p('renamed.jpg'))
    utimesSync(p('photo-no-exif.jpg'), new Date(), new Date(2001, 0, 1))

    const s = await scanFolder(db, folderId, join(dir, 'photos'))
    expect(s).toMatchObject({ added: 1, updated: 1, removed: 1, moved: 1 })
    const after = db.listMedia(0, 100).find((m) => m.path === p('renamed.jpg'))
    expect(after?.id).toBe(before.id) // same row, so albums and tags survive a rename
    expect(db.stats().photos + db.stats().videos).toBe(MEDIA_COUNT)
  })

  it('keeps finished work when cancelled and resumes next time', async () => {
    const abort = new AbortController()
    let n = 0
    const { extractMetadata } = await import('../../src/main/library/metadata')
    const s = await scanFolder(db, folderId, join(dir, 'photos'), {
      signal: abort.signal,
      concurrency: 1,
      extract: async (p) => {
        if (++n === 4) abort.abort()
        return extractMetadata(p)
      }
    })
    expect(s.added).toBe(3)
    const resumed = await scanFolder(db, folderId, join(dir, 'photos'))
    expect(resumed.added).toBe(MEDIA_COUNT - 3)
  })

  it('keeps the library intact when the folder is unavailable (e.g. unplugged drive)', async () => {
    await scanFolder(db, folderId, join(dir, 'photos'))
    renameSync(join(dir, 'photos'), join(dir, 'unplugged'))
    await expect(scanFolder(db, folderId, join(dir, 'photos'))).rejects.toThrow(/Folder not found/)
    expect(db.stats().photos + db.stats().videos).toBe(MEDIA_COUNT)
    // Plugged back in: nothing to redo.
    renameSync(join(dir, 'unplugged'), join(dir, 'photos'))
    expect(await scanFolder(db, folderId, join(dir, 'photos'))).toMatchObject({ added: 0, removed: 0, unchanged: MEDIA_COUNT })
  })

  it('orders items newest first by capture time', async () => {
    await scanFolder(db, folderId, join(dir, 'photos'))
    const keys = db.listMedia(0, 100).map((m) => captureSortKey(m.capturedAt, /[Z+-]\d{0,2}:?\d{0,2}$/.test(m.capturedAt)))
    expect(keys).toEqual([...keys].sort((a, b) => b - a))
  })
})

describe('isInside', () => {
  it('matches the folder itself and sub-folders only', () => {
    expect(isInside('/a/b', '/a')).toBe(true)
    expect(isInside('/a', '/a')).toBe(true)
    expect(isInside('/ab', '/a')).toBe(false)
    expect(isInside('/a', '/a/b')).toBe(false)
  })
})
