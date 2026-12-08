import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LibraryDb } from '../../src/main/library/db'
import { extractMetadata } from '../../src/main/library/metadata'
import { findMediaFiles, scanFolder } from '../../src/main/library/scanner'
import { Thumbnailer, ffmpegPath } from '../../src/main/thumbs/thumbnailer'

/** Edge-case fixtures from scripts/generate_media_fixtures.py (see tests/fixtures/README.md). */
const EDGE = join(__dirname, '..', 'fixtures', 'edge')
const expected: Record<string, { width: number; height: number; orientation?: number; duplicateOf?: string | null }> = JSON.parse(
  readFileSync(join(EDGE, 'expected.json'), 'utf8')
)
const rel = (p: string) => relative(EDGE, p).split(sep).join('/')

describe('edge-case fixtures', () => {
  it('finds every media file (nested, Unicode, duplicates) and skips non-media', async () => {
    const found = (await findMediaFiles(EDGE)).map((f) => rel(f.path)).sort()
    expect(found).toEqual(Object.keys(expected).sort())
    expect(found).not.toContain('notes.txt')
  })

  for (const [name, exp] of Object.entries(expected)) {
    it(`reads ${name}`, async () => {
      const m = (await extractMetadata(join(EDGE, name)))!
      expect([m.width, m.height]).toEqual([exp.width, exp.height])
      if (exp.orientation) expect(m.orientation).toBe(exp.orientation)
    })
  }

  it('imports duplicates as separate items', async () => {
    const db = new LibraryDb(':memory:')
    const folder = db.addFolder(EDGE)
    await scanFolder(db, folder.id, EDGE)
    expect(db.stats().photos).toBe(Object.keys(expected).length)
    db.close()
  })
})

describe('EXIF orientations 1-8', () => {
  let cache: string
  let thumbs: Thumbnailer
  beforeAll(() => {
    cache = mkdtempSync(join(tmpdir(), 'mimo-orient-'))
    thumbs = new Thumbnailer(cache, { ffmpeg: ffmpegPath() })
  })
  afterAll(() => rmSync(cache, { recursive: true, force: true }))

  for (let o = 1; o <= 8; o++) {
    it(`orientation ${o}: thumbnail is upright and not mirrored`, async () => {
      const path = join(EDGE, 'orientation', `orient-${o}.jpg`)
      const m = (await extractMetadata(path))!
      const s = statSync(path)
      const file = (await thumbs.get({ id: o, path, kind: 'photo', size: s.size, mtimeMs: s.mtimeMs, orientation: m.orientation, durationSec: null }))!
      const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true })
      expect([info.width, info.height]).toEqual([64, 48])
      const px = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)]
      const [, , topLeftBlue] = px(4, 4)
      const [topRightRed, topRightGreen] = px(59, 4)
      expect(topLeftBlue).toBeLessThan(120) // yellow block top-left
      expect(topRightRed).toBeGreaterThan(150) // red block top-right
      expect(topRightGreen).toBeLessThan(120)
    })
  }
})
