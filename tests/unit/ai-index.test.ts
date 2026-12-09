import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Indexer, type IndexerDeps } from '../../src/main/ai/indexer'
import { LibraryDb } from '../../src/main/library/db'
import type { ThumbSource } from '../../src/main/thumbs/thumbnailer'
import type { MediaMetadata } from '../../src/shared/media'
import { dequantize, dot, meanVector, quantize } from '../../src/shared/vectors'

const meta = (o: Partial<MediaMetadata> = {}): MediaMetadata => ({
  kind: 'photo', width: 10, height: 10, orientation: 1, capturedAt: '2020-01-01T00:00:00.000', capturedAtSource: 'exif',
  hasTimeZone: false, make: null, model: null, gps: null, durationSec: null, errors: [], ...o
})
const unit = (...xs: number[]) => {
  const v = Float32Array.from(xs)
  const len = Math.hypot(...v)
  return v.map((x) => x / len)
}
const M1 = 'clip@1'

describe('stored vectors', () => {
  it('quantize to 8 bits and back, keeping similarity order', () => {
    const a = unit(0.9, 0.1, -0.3, 0.05)
    const b = unit(0.8, 0.2, -0.2, 0.1)
    const c = unit(-0.5, 0.7, 0.1, 0.4)
    const [qa, qb, qc] = [a, b, c].map((v) => dequantize(quantize(v)))
    for (let i = 0; i < 4; i++) expect(qa[i]).toBeCloseTo(a[i], 2)
    expect(quantize(a)).toHaveLength(4 + 4)
    expect(dot(qa, qb)).toBeGreaterThan(dot(qa, qc))
  })

  it('averages several frames into one vector of length 1', () => {
    const m = meanVector([unit(1, 0), unit(0, 1)])
    expect(Math.hypot(...m)).toBeCloseTo(1, 6)
    expect(m[0]).toBeCloseTo(m[1], 6)
  })
})

describe('AI index in the library database', () => {
  let db: LibraryDb
  let folder: number
  beforeEach(() => {
    db = new LibraryDb(':memory:')
    folder = db.addFolder('/p').id
    for (const n of ['a', 'b', 'c']) db.upsertMedia(folder, `/p/${n}.jpg`, 100, 1000.4, meta())
  })
  afterEach(() => db.close())

  const vec = quantize(unit(1, 2, 3))

  it('says how much space the index takes, and frees it when cleared', () => {
    expect(db.aiDataBytes()).toBe(0)
    db.saveEmbeddings(M1, db.embeddingQueue(M1, 10).map((src) => ({ src, vec })))
    expect(db.aiDataBytes()).toBeGreaterThanOrEqual(3 * vec.length)
    db.clearEmbeddings()
    expect(db.aiDataBytes()).toBe(0)
    expect(db.embeddingCounts(M1)).toEqual({ done: 0, total: 3 })
  })

  it('queues items without an embedding, and counts what is done', () => {
    expect(db.embeddingCounts(M1)).toEqual({ done: 0, total: 3 })
    const queue = db.embeddingQueue(M1, 2)
    expect(queue).toHaveLength(2)
    db.saveEmbeddings(M1, queue.map((src) => ({ src, vec })))
    expect(db.embeddingCounts(M1)).toEqual({ done: 2, total: 3 })
    expect(db.embeddingQueue(M1, 10)).toHaveLength(1)
    expect(db.embeddings(M1)).toHaveLength(2)
  })

  it('counts unreadable items as done, but returns no vector for them', () => {
    db.saveEmbeddings(M1, db.embeddingQueue(M1, 10).map((src) => ({ src, vec: null })))
    expect(db.embeddingCounts(M1)).toEqual({ done: 3, total: 3 })
    expect(db.embeddings(M1)).toHaveLength(0)
  })

  it('indexes a changed file again, and forgets removed files', () => {
    db.saveEmbeddings(M1, db.embeddingQueue(M1, 10).map((src) => ({ src, vec })))
    db.upsertMedia(folder, '/p/a.jpg', 200, 5000, meta()) // edited
    expect(db.embeddingQueue(M1, 10).map((s) => s.path)).toEqual(['/p/a.jpg'])
    const [b] = db.embeddingQueue(M1, 10)
    db.saveEmbeddings(M1, [{ src: b, vec }])
    const id = db.timeline().map((t) => t[0])[0]
    db.removeMedia([id])
    expect(db.embeddingCounts(M1)).toEqual({ done: 2, total: 2 })
  })

  it('indexes everything again for a new model version', () => {
    db.saveEmbeddings(M1, db.embeddingQueue(M1, 10).map((src) => ({ src, vec })))
    expect(db.embeddingCounts('clip@2')).toEqual({ done: 0, total: 3 })
    expect(db.embeddingQueue('clip@2', 10)).toHaveLength(3)
  })

  it('upgrades a v3 library without losing anything', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimo-v4-'))
    const file = join(dir, 'library.db')
    const first = new LibraryDb(file)
    first.upsertMedia(first.addFolder('/q').id, '/q/x.jpg', 1, 1, meta())
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE photo_text; DROP TABLE embeddings; DROP TABLE faces; DROP TABLE face_scans; DROP TABLE people; PRAGMA user_version = 3;')
    raw.close()
    const upgraded = new LibraryDb(file)
    expect(upgraded.embeddingCounts(M1)).toEqual({ done: 0, total: 1 })
    upgraded.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('upgrades a v4 library: keeps the search index, adds faces', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimo-v5-'))
    const file = join(dir, 'library.db')
    const first = new LibraryDb(file)
    first.upsertMedia(first.addFolder('/q').id, '/q/x.jpg', 1, 1, meta())
    first.saveEmbeddings(M1, first.embeddingQueue(M1, 1).map((src) => ({ src, vec })))
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE photo_text; DROP TABLE faces; DROP TABLE face_scans; DROP TABLE people; PRAGMA user_version = 4;')
    raw.close()
    const upgraded = new LibraryDb(file)
    expect(upgraded.embeddingCounts(M1)).toEqual({ done: 1, total: 1 })
    expect(upgraded.faceCounts('faces@1')).toEqual({ done: 0, total: 1, faces: 0 })
    upgraded.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('upgrade to schema v6', () => {
  it('adds people to a v5 library, keeping its faces', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimo-v6-'))
    const file = join(dir, 'library.db')
    const first = new LibraryDb(file)
    first.upsertMedia(first.addFolder('/q').id, '/q/x.jpg', 1, 1, meta())
    const src = first.faceQueue('faces@1', 1)[0]
    first.saveFaces('faces@1', [{ src, faces: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2, score: 0.9, vec: quantize(unit(1, 2, 3)) }] }])
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE photo_text; ALTER TABLE faces DROP COLUMN not_person; DROP INDEX faces_person; ALTER TABLE faces DROP COLUMN person_id; DROP TABLE people; PRAGMA user_version = 5;')
    raw.close()
    const upgraded = new LibraryDb(file)
    expect(upgraded.faceCounts('faces@1')).toEqual({ done: 1, total: 1, faces: 1 })
    expect(upgraded.groupFaces()).toBe(1)
    upgraded.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('upgrade to schema v7', () => {
  it('lets a v6 library say a face is not someone, keeping people and names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimo-v7-'))
    const file = join(dir, 'library.db')
    const first = new LibraryDb(file)
    const folder = first.addFolder('/q').id
    first.upsertMedia(folder, '/q/x.jpg', 1, 1, meta())
    first.upsertMedia(folder, '/q/y.jpg', 1, 1, meta())
    const face = { x: 0.1, y: 0.1, w: 0.2, h: 0.2, score: 0.9, vec: quantize(unit(1, 2, 3)) }
    first.saveFaces('faces@1', first.faceQueue('faces@1', 2).map((src) => ({ src, faces: [face] })))
    first.groupFaces()
    const id = first.people()[0].id
    first.renamePerson(id, 'Ana')
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE photo_text; ALTER TABLE faces DROP COLUMN not_person; PRAGMA user_version = 6;')
    raw.close()
    const upgraded = new LibraryDb(file)
    expect(upgraded.people()).toEqual([expect.objectContaining({ id, name: 'Ana', photos: 2 })])
    const [x] = upgraded.timeline({ type: 'person', id }).map((t) => t[0])
    upgraded.removeFromPerson(id, [x])
    expect(upgraded.people()[0].photos).toBe(1)
    upgraded.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('upgrade to schema v8', () => {
  it('adds text in photos to a v7 library, keeping everything else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimo-v8-'))
    const file = join(dir, 'library.db')
    const first = new LibraryDb(file)
    first.upsertMedia(first.addFolder('/q').id, '/q/x.jpg', 1, 1, meta())
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE photo_text; PRAGMA user_version = 7;')
    raw.close()
    const upgraded = new LibraryDb(file)
    expect(upgraded.textCounts('text@1')).toEqual({ done: 0, total: 1, withText: 0 })
    const src = upgraded.textQueue('text@1', 1)[0]
    upgraded.saveText('text@1', [{ src, text: 'Exit' }])
    expect([...upgraded.timelinePacked({ type: 'all' }, { text: 'exit' }).ids]).toEqual([src.id])
    upgraded.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('background indexer', () => {
  let db: LibraryDb
  let folder: number
  /** Paths the fake AI was asked to embed, in order. */
  let embedded: (string | Uint8Array)[]
  let aiUp: boolean

  beforeEach(() => {
    db = new LibraryDb(':memory:')
    folder = db.addFolder('/p').id
    for (let i = 0; i < 20; i++) db.upsertMedia(folder, `/p/${i}.jpg`, 1, 1, meta({ capturedAt: `2020-01-${String(i + 1).padStart(2, '0')}T00:00:00.000` }))
    db.upsertMedia(folder, '/p/clip.mp4', 1, 1, meta({ kind: 'video', durationSec: 9 }))
    db.upsertMedia(folder, '/p/broken.jpg', 1, 1, meta())
    embedded = []
    aiUp = true
  })
  afterEach(() => db.close())

  const deps = (over: Partial<IndexerDeps> = {}): IndexerDeps => ({
    db,
    model: M1,
    idleMs: 0,
    batchSize: 4,
    thumbnail: async (src: ThumbSource) => (src.path.includes('broken') ? null : `${src.path}.webp`),
    videoFrames: async (_src, n) => Array.from({ length: n }, (_, i) => new Uint8Array([i + 1])),
    embed: async (inputs) => {
      if (!aiUp) throw new Error('the AI is not running')
      embedded.push(...inputs)
      return inputs.map((_, i) => unit(1, i + 1, 2))
    },
    ready: () => aiUp,
    ...over
  })

  const until = async (check: () => boolean) => {
    for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
    expect(check()).toBe(true)
  }

  it('indexes every item: photos from thumbnails, videos from 3 frames, unreadable ones marked', async () => {
    const ix = new Indexer(deps())
    ix.start()
    await until(() => ix.status().done === 22)
    ix.stop()
    expect(ix.status()).toMatchObject({ done: 22, total: 22 })
    expect(embedded.filter((e) => e instanceof Uint8Array)).toHaveLength(3) // the video's frames
    expect(embedded).not.toContain('/p/broken.jpg.webp')
    expect(db.embeddings(M1)).toHaveLength(21) // all but the broken one
    expect(embedded[0]).toBe('/p/19.jpg.webp') // newest first
  })

  it('pauses, resumes, and continues after a restart where it stopped', async () => {
    const first = new Indexer(deps({ batchSize: 2 }))
    first.start()
    await until(() => first.status().done >= 4)
    first.setPaused(true)
    await new Promise((r) => setTimeout(r, 30))
    const atPause = first.status().done
    await new Promise((r) => setTimeout(r, 50))
    expect(first.status()).toMatchObject({ done: atPause, paused: true, running: false })
    first.stop()

    const second = new Indexer(deps()) // like the next launch
    second.start()
    await until(() => second.status().done === 22)
    second.stop()
    // Nothing was embedded twice: the second run only did what was left.
    const paths = embedded.filter((e) => typeof e === 'string')
    expect(new Set(paths).size).toBe(paths.length)
    expect(paths).toHaveLength(20)
  })

  it('holds off while the user is busy', async () => {
    const ix = new Indexer(deps({ idleMs: 200 }))
    ix.activity()
    ix.start()
    await new Promise((r) => setTimeout(r, 80))
    expect(ix.status().done).toBe(0)
    await until(() => ix.status().done === 22)
    ix.stop()
  })

  it('does not mark files unreadable when the AI stops, and picks up new files when woken', async () => {
    aiUp = false
    const ix = new Indexer(deps())
    ix.start()
    await new Promise((r) => setTimeout(r, 50))
    expect(db.embeddingCounts(M1).done).toBe(0)
    aiUp = true
    ix.wake()
    await until(() => ix.status().done === 22)
    db.upsertMedia(folder, '/p/new.jpg', 1, 1, meta())
    ix.wake()
    await until(() => ix.status().done === 23 && ix.status().total === 23)
    ix.stop()
  })
})

describe('background indexer wake-ups', () => {
  it('never misses new files that arrive while it is going idle', async () => {
    const db = new LibraryDb(':memory:')
    const folder = db.addFolder('/p').id
    let ix: Indexer | null = null
    const ix2 = new Indexer({
      db: {
        embeddingCounts: (m) => db.embeddingCounts(m),
        saveEmbeddings: (m, r) => db.saveEmbeddings(m, r),
        // The file arrives (and wake() is called) right after the indexer finds the queue empty.
        embeddingQueue: (m, n) => {
          const q = db.embeddingQueue(m, n)
          if (q.length === 0 && db.embeddingCounts(m).total === 0) {
            db.upsertMedia(folder, '/p/late.jpg', 1, 1, meta())
            ix?.wake()
          }
          return q
        }
      },
      model: M1, idleMs: 0,
      thumbnail: async (src) => `${src.path}.webp`,
      videoFrames: async () => [],
      embed: async (inputs) => inputs.map(() => unit(1, 2)),
      ready: () => true
    })
    ix = ix2
    ix2.start()
    for (let i = 0; i < 100 && ix2.status().done < 1; i++) await new Promise((r) => setTimeout(r, 5))
    expect(ix2.status()).toMatchObject({ done: 1, total: 1 })
    ix2.stop()
    db.close()
  })
})
