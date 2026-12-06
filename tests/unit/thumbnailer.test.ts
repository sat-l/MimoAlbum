import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PREVIEW_SIZE, THUMB_SIZE, Thumbnailer, ffmpegPath, type ThumbSource } from '../../src/main/thumbs/thumbnailer'
import { extractMetadata } from '../../src/main/library/metadata'

const FIXTURES = join(__dirname, '..', 'fixtures', 'media')
let cache: string
let thumbs: Thumbnailer

async function source(name: string, id = 1): Promise<ThumbSource> {
  const path = join(FIXTURES, name)
  const m = (await extractMetadata(path))!
  const s = statSync(path)
  return { id, path, kind: m.kind, size: s.size, mtimeMs: s.mtimeMs, orientation: m.orientation, durationSec: m.durationSec }
}

beforeEach(() => {
  cache = mkdtempSync(join(tmpdir(), 'mimo-thumbs-'))
  thumbs = new Thumbnailer(cache, { ffmpeg: ffmpegPath() })
})
afterEach(() => rmSync(cache, { recursive: true, force: true }))

describe('Thumbnailer', () => {
  const cases: [string, number, number][] = [
    ['photo-full.jpg', 48, 64], // EXIF orientation 6: shown rotated
    ['photo-no-exif.jpg', 64, 48],
    ['photo-exif.png', 64, 48],
    ['photo-exif.webp', 64, 48],
    ['photo-phone.heic', 64, 48],
    ['broken-exif.jpg', 64, 48],
    ['video-rotated.mp4', 48, 64], // rotated 90 degrees
    ['video-phone.mov', 64, 48]
  ]
  for (const [name, w, h] of cases) {
    it(`makes an upright WebP thumbnail for ${name}`, async () => {
      const file = await thumbs.get(await source(name))
      expect(file).toMatch(/\.webp$/)
      const meta = await sharp(file!).metadata()
      expect(meta.format).toBe('webp')
      expect([meta.width, meta.height]).toEqual([w, h])
    })
  }

  it('keeps the top-left marker in the top-left after rotation', async () => {
    // The fixture has a yellow block in its top-left corner as stored. With orientation 6
    // (rotate 90 clockwise to display), it must end up in the top-right.
    const file = (await thumbs.get(await source('photo-full.jpg')))!
    const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true })
    const px = (x: number, y: number) => data[(y * info.width + x) * info.channels + 2] // blue channel
    expect(px(info.width - 6, 6)).toBeLessThan(120) // yellow: little blue
    expect(px(6, 6)).toBeGreaterThan(150) // background: blue
  })

  it('shrinks large images to the thumbnail size', async () => {
    const big = join(cache, 'big.jpg')
    await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#336699' } }).jpeg().toFile(big)
    const s = statSync(big)
    const file = await thumbs.get({ id: 9, path: big, kind: 'photo', size: s.size, mtimeMs: s.mtimeMs, orientation: 1, durationSec: null })
    const meta = await sharp(file!).metadata()
    expect(Math.max(meta.width!, meta.height!)).toBe(THUMB_SIZE)
  })

  it('keeps no files open after generating (Windows could not delete or rename them)', async () => {
    await thumbs.get(await source('photo-no-exif.jpg'))
    await thumbs.get(await source('video-phone.mov', 2))
    expect(sharp.cache().files.current).toBe(0)
  })

  it('makes a separate, larger preview for the viewer', async () => {
    const big = join(cache, 'big.tif')
    await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#336699' } }).tiff().toFile(big)
    const s = statSync(big)
    const src: ThumbSource = { id: 7, path: big, kind: 'photo', size: s.size, mtimeMs: s.mtimeMs, orientation: 1, durationSec: null }
    const thumb = await thumbs.get(src)
    const preview = await thumbs.get(src, 'preview')
    expect(preview).not.toBe(thumb)
    expect((await sharp(preview!).metadata()).width).toBe(PREVIEW_SIZE)
    expect((await sharp(thumb!).metadata()).width).toBe(THUMB_SIZE)
  })

  it('returns null for unreadable files and does not retry them', async () => {
    const src = await source('corrupt.jpg')
    expect(await thumbs.get(src)).toBeNull()
    expect(await thumbs.get(await source('empty.jpg', 2))).toBeNull()
    expect(await thumbs.get(src)).toBeNull()
    expect(thumbs.generated).toBe(0)
  })

  it('generates once, then serves from cache; a changed file gets a new thumbnail', async () => {
    const src = await source('photo-no-exif.jpg')
    const [a, b] = await Promise.all([thumbs.get(src), thumbs.get(src)])
    expect(a).toBe(b)
    expect(await thumbs.get(src)).toBe(a)
    expect(thumbs.generated).toBe(1)
    const changed = await thumbs.get({ ...src, mtimeMs: src.mtimeMs + 1000 })
    expect(changed).not.toBe(a)
    expect(thumbs.generated).toBe(2)
  })
})
