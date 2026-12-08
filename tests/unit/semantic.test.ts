import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SemanticIndex } from '../../src/main/ai/semantic-index'
import { LibraryDb } from '../../src/main/library/db'
import { BEST_MATCHES, unpackTimeline } from '../../src/shared/library'
import type { MediaMetadata } from '../../src/shared/media'
import { MARGIN, MAX_SIMILAR, MIN_SCORE, MIN_SIMILAR, WORD_BONUS, rankResults, rankSimilar } from '../../src/shared/semantic'
import { cleanQuery } from '../../src/shared/query'
import { quantize } from '../../src/shared/vectors'

const meta = (o: Partial<MediaMetadata> = {}): MediaMetadata => ({
  kind: 'photo', width: 10, height: 10, orientation: 1, capturedAt: '2020-01-01T00:00:00.000', capturedAtSource: 'exif',
  hasTimeZone: false, make: null, model: null, gps: null, durationSec: null, errors: [], ...o
})
const unit = (...xs: number[]) => {
  const v = Float32Array.from(xs)
  const len = Math.hypot(...v)
  return v.map((x) => x / len)
}
/** A unit vector whose similarity to (1, 0) is s. */
const scored = (s: number) => Float32Array.of(s, Math.sqrt(1 - s * s))
const M = 'clip@1'

describe('ranking by meaning', () => {
  const scores = new Map([[1, 0.3], [2, 0.32], [3, 0.27], [4, 0.21], [5, 0.15]])
  const score = (id: number) => scores.get(id)

  it('puts the best match first and cuts off weak ones', () => {
    // 0.32 is best: keep down to 0.32 - MARGIN.
    expect(MARGIN).toBeCloseTo(0.06)
    expect(rankResults([1, 2, 3, 4, 5, 6], score, new Set())).toEqual([1, 0, 2])
  })

  it('never shows anything below the floor, even if it is the best there is', () => {
    expect(rankResults([4, 5], score, new Set())).toEqual([0])
    expect(rankResults([5], score, new Set())).toEqual([])
    expect(MIN_SCORE).toBe(0.2)
  })

  it('keeps word matches, ranked up by the bonus, and items not indexed yet if their words match', () => {
    // 6 isn't indexed but its place matches; 3 matches words: 0.27 + bonus beats 0.3.
    expect(WORD_BONUS).toBeGreaterThan(0.03)
    expect(rankResults([1, 2, 3, 4, 5, 6], score, new Set([3, 6, 5]))).toEqual([1, 2, 0, 4, 5])
  })

  it('keeps the original (newest first) order for ties', () => {
    expect(rankResults([7, 8, 9], () => 0.25, new Set())).toEqual([0, 1, 2])
  })
})

describe('search by meaning in the library', () => {
  let db: LibraryDb
  const id: Record<string, number> = {}
  beforeEach(() => {
    db = new LibraryDb(':memory:')
    const folder = db.addFolder('/p').id
    const items: [string, Partial<MediaMetadata>][] = [
      ['dog', {}], ['beach', { capturedAt: '2021-05-01T00:00:00.000' }], ['cat', {}], ['canon', { make: 'Canon', model: 'Canon EOS R6' }],
      ['clip', { kind: 'video', durationSec: 5 }]
    ]
    for (const [n, m] of items) db.upsertMedia(folder, `/p/${n}.jpg`, 100, 1000, meta(m))
    for (const r of db.timeline()) id[db.thumbSource(r[0])!.path.slice(3, -4)] = r[0]
    const sim: Record<string, number> = { dog: 0.31, beach: 0.29, cat: 0.18, canon: 0.12, clip: 0.3 }
    db.saveEmbeddings(M, Object.entries(sim).map(([n, s]) => ({ src: db.thumbSource(id[n])!, vec: quantize(scored(s)) })))
  })
  afterEach(() => db.close())

  const names = (p: ReturnType<LibraryDb['searchPacked']>) => [...p.ids].map((i) => db.thumbSource(i)!.path.slice(3, -4))
  const index = () => new SemanticIndex(db, M, async () => Float32Array.of(1, 0))

  it('ranks by meaning, best first, with words still counting', async () => {
    const s = await index().scorer('Dog ')
    const r = db.searchPacked({ type: 'all' }, { text: 'canon' }, s)
    expect(r.ranked).toBe(true)
    expect(names(r)).toEqual(['dog', 'clip', 'beach', 'canon'])
    expect(unpackTimeline(r).every((e) => e[2] === BEST_MATCHES)).toBe(true)
  })

  it('applies the filters too', async () => {
    const s = await index().scorer('dog')
    expect(names(db.searchPacked({ type: 'all' }, { text: 'dog', kind: 'photo' }, s))).toEqual(['dog', 'beach'])
    expect(names(db.searchPacked({ type: 'all' }, { text: 'dog', from: '2021-01-01' }, s))).toEqual(['beach'])
  })

  it('falls back to the word search without AI, or without search text', async () => {
    expect(names(db.searchPacked({ type: 'all' }, { text: 'canon' }, null))).toEqual(['canon'])
    expect(db.searchPacked({ type: 'all' }, { text: 'canon' }, null).ranked).toBeFalsy()
    const s = await index().scorer('dog')
    expect(db.searchPacked({ type: 'all' }, { kind: 'video' }, s).ranked).toBeFalsy()
  })

  it('finds photos that look like one of them, with filters, and just that photo without AI', () => {
    // All five are close in angle here; the nearer to dog (0.31), the higher: clip 0.30, beach 0.29, cat, canon.
    const idx = index()
    const s = idx.similarTo(id.dog)!
    const r = db.searchPacked({ type: 'all' }, { similarTo: id.dog }, s)
    expect(r.ranked).toBe(true)
    expect(names(r)).toEqual(['dog', 'clip', 'beach', 'cat', 'canon'])
    expect(names(db.searchPacked({ type: 'all' }, { similarTo: id.dog, kind: 'video' }, s))).toEqual(['clip'])
    expect(names(db.searchPacked({ type: 'all' }, { similarTo: id.dog }, null))).toEqual(['dog'])
    expect(idx.similarTo(9999)).toBeNull()
  })

  it('embeds each search text once, and takes in new embeddings as they are saved', async () => {
    let calls = 0
    const idx = new SemanticIndex(db, M, async () => (calls++, Float32Array.of(1, 0)))
    await idx.scorer('dog')
    const s = await idx.scorer(' DOG')
    expect(calls).toBe(1)
    expect(s(id.cat)).toBeCloseTo(0.18, 2)
    idx.add([{ id: id.cat, vec: quantize(unit(1, 0)) }, { id: id.dog, vec: null }])
    expect(s(id.cat)).toBeCloseTo(1, 2)
    expect(s(id.dog)).toBeUndefined()
    expect(idx.size).toBe(4)
  })
})

describe('find similar', () => {
  it('puts the photo itself first, then near-duplicates, and leaves out what does not look alike', () => {
    const scores = new Map([[2, 0.97], [3, 0.8], [4, 0.6], [5, 0.99]])
    // ids newest first; 1 is the source photo, 6 isn't indexed.
    expect(rankSimilar([5, 4, 3, 2, 1, 6], (id) => scores.get(id), 1)).toEqual([4, 0, 3, 2])
    expect(MIN_SIMILAR).toBe(0.75)
  })

  it('shows at most MAX_SIMILAR', () => {
    const ids = Array.from({ length: MAX_SIMILAR + 50 }, (_, i) => i + 1)
    expect(rankSimilar(ids, () => 0.9, 1)).toHaveLength(MAX_SIMILAR)
  })

  it('checks the photo id, and ignores search text while finding similar', () => {
    expect(cleanQuery({ similarTo: 7, text: 'dog', kind: 'photo' })).toEqual({ similarTo: 7, kind: 'photo' })
    for (const bad of [0, -1, 1.5, '7', null]) expect(cleanQuery({ similarTo: bad })).toEqual({})
  })
})
