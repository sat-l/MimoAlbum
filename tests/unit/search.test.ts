import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { deserialize, serialize } from 'node:v8'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LibraryDb, SCHEMA_V1, type Geocoder } from '../../src/main/library/db'
import { PlaceIndex } from '../../src/main/library/places'
import type { MediaMetadata } from '../../src/shared/media'
import { unpackTimeline, type PackedTimeline } from '../../src/shared/library'

const places = new PlaceIndex(
  ['48.8534\t2.3488\tParis\tÎle-de-France\tFrance', '47.3667\t8.5500\tZürich\tZurich\tSwitzerland', '-22.9064\t-43.1822\tRio de Janeiro\tRio de Janeiro\tBrazil'].join('\n')
)
const geocode: Geocoder = (lat, lon) => places.nearest(lat, lon)?.label ?? null
const PARIS = { lat: 48.8584, lon: 2.2945 }
const ZURICH = { lat: 47.37, lon: 8.54 }
const SEA = { lat: 0, lon: -30 }

function meta(capturedAt: string, o: Partial<MediaMetadata> = {}): MediaMetadata {
  return { kind: 'photo', width: 10, height: 10, orientation: 1, capturedAt, capturedAtSource: 'exif', hasTimeZone: false, make: null, model: null, gps: null, durationSec: null, errors: [], ...o }
}

let db: LibraryDb
const id: Record<string, number> = {}

beforeEach(() => {
  db = new LibraryDb(':memory:')
  db.setGeocoder(geocode)
  const f = db.addFolder('/p')
  const items: [string, MediaMetadata][] = [
    ['eiffel', meta('2023-07-14T18:32:05.000+02:00', { make: 'Canon', model: 'EOS R6', gps: PARIS, hasTimeZone: true })],
    ['lake', meta('2023-08-01T10:00:00.000', { make: 'Apple', model: 'iPhone 15', gps: ZURICH })],
    ['clip', meta('2023-08-02T10:00:00.000', { kind: 'video', durationSec: 5, make: 'Apple', model: 'iPhone 15', gps: ZURICH })],
    ['ocean', meta('2022-12-31T23:59:59.000', { gps: SEA })],
    ['plain', meta('2021-01-01T00:00:00.000')]
  ]
  for (const [name, m] of items) db.upsertMedia(f.id, `/p/${name}.jpg`, 1, 1, m)
  for (const r of db.listMedia(0, 100)) id[r.path.slice(3, -4)] = r.id
})
afterEach(() => db.close())

const names = (q: Parameters<LibraryDb['timeline']>[1], f: Parameters<LibraryDb['timeline']>[0] = { type: 'all' }) =>
  db.timeline(f, q).map((t) => Object.keys(id).find((k) => id[k] === t[0])).sort()

describe('search text', () => {
  it('matches place names, accent- and case-insensitively', () => {
    expect(names({ text: 'paris' })).toEqual(['eiffel'])
    expect(names({ text: 'ILE-DE-FRANCE' })).toEqual(['eiffel'])
    expect(names({ text: 'zurich' })).toEqual(['clip', 'lake'])
    expect(names({ text: 'Zürich' })).toEqual(['clip', 'lake'])
    expect(names({ text: 'switzerland' })).toEqual(['clip', 'lake'])
  })

  it('matches cameras, tags and album names', () => {
    expect(names({ text: 'iphone' })).toEqual(['clip', 'lake'])
    db.addTag([id.plain, id.ocean], 'Beach Day')
    db.addToAlbum(db.createAlbum('Summer in Zürich').id, [id.lake])
    expect(names({ text: 'beach' })).toEqual(['ocean', 'plain'])
    expect(names({ text: 'summer' })).toEqual(['lake'])
  })

  it('needs every word to match (anywhere)', () => {
    db.addTag([id.lake], 'swim')
    expect(names({ text: 'zurich swim' })).toEqual(['lake'])
    expect(names({ text: 'paris swim' })).toEqual([])
  })

  it('treats % and _ as plain characters', () => {
    expect(names({ text: '%' })).toEqual([])
    expect(names({ text: '_' })).toEqual([])
  })

  it('stores no place far from everything, and shows the place in item details', () => {
    expect(db.detail(id.ocean)!.place).toBeNull()
    expect(db.detail(id.eiffel)!.place).toBe('Paris, Île-de-France, France')
  })
})

describe('filters', () => {
  it('filters by type, favorites, camera and date range (inclusive, on the photo clock)', () => {
    expect(names({ kind: 'video' })).toEqual(['clip'])
    db.setFavorite([id.eiffel, id.plain], true)
    expect(names({ favorites: true })).toEqual(['eiffel', 'plain'])
    expect(names({ camera: 'Apple iPhone 15' })).toEqual(['clip', 'lake'])
    expect(names({ from: '2023-07-14', to: '2023-08-01' })).toEqual(['eiffel', 'lake'])
    expect(names({ to: '2022-12-31' })).toEqual(['ocean', 'plain'])
  })

  it('filters by album and tag, and combines with the current view and text', () => {
    const a = db.createAlbum('Trip')
    db.addToAlbum(a.id, [id.eiffel, id.lake, id.clip])
    const t = db.addTag([id.lake, id.plain], 'best')
    expect(names({ albumId: a.id })).toEqual(['clip', 'eiffel', 'lake'])
    expect(names({ tagId: t.id })).toEqual(['lake', 'plain'])
    expect(names({ albumId: a.id, tagId: t.id })).toEqual(['lake'])
    expect(names({ kind: 'photo' }, { type: 'album', id: a.id })).toEqual(['eiffel', 'lake'])
    expect(names({ text: 'zurich', kind: 'photo' }, { type: 'album', id: a.id })).toEqual(['lake'])
  })

  it('lists cameras, most used first', () => {
    expect(db.cameras()).toEqual([{ name: 'Apple iPhone 15', count: 2 }, { name: 'Canon EOS R6', count: 1 }])
  })
})

describe('upgrade to schema v3', () => {
  it('fills cameras on upgrade and places once the geocoder is ready', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimo-v3-'))
    const file = join(dir, 'library.db')
    const old = new DatabaseSync(file)
    old.exec(SCHEMA_V1)
    old.exec(`INSERT INTO folders (id, path, added_at) VALUES (1, '/p', 'x');
      INSERT INTO media (folder_id, path, size, mtime_ms, kind, captured_at, captured_at_source, has_time_zone, sort_key, indexed_at, make, model, lat, lon)
      VALUES (1, '/p/a.jpg', 1, 1, 'photo', '2020-01-01T00:00:00.000', 'exif', 0, 1, 'x', 'NIKON CORPORATION', 'NIKON D750', 48.8584, 2.2945);
      PRAGMA user_version = 1;`)
    old.close()
    const upgraded = new LibraryDb(file)
    expect(upgraded.cameras()).toEqual([{ name: 'NIKON D750', count: 1 }])
    expect(upgraded.timeline({ type: 'all' }, { text: 'paris' })).toHaveLength(0) // no place names yet
    expect(upgraded.setGeocoder(geocode)).toBe(1)
    expect(upgraded.timeline({ type: 'all' }, { text: 'paris' })).toHaveLength(1)
    expect(upgraded.setGeocoder(geocode)).toBe(0) // done once
    upgraded.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('speed', () => {
  it('answers searches and filters on 50,000 items in under 200 ms', () => {
    const big = new LibraryDb(':memory:')
    big.setGeocoder(geocode)
    const f = big.addFolder('/big')
    const spots = [PARIS, ZURICH, SEA, null]
    const cams: [string, string][] = [['Canon', 'EOS R6'], ['Apple', 'iPhone 15'], ['Sony', 'A7 IV']]
    big.transaction(() => {
      for (let i = 0; i < 50_000; i++) {
        const day = new Date(Date.UTC(2015, 0, 1) + i * 3_600_000 * 2).toISOString().slice(0, 19)
        const [make, model] = cams[i % 3]
        big.upsertMedia(f.id, `/big/${i}.jpg`, 1, 1, meta(`${day}.000`, { kind: i % 10 ? 'photo' : 'video', make, model, gps: spots[i % 4] }))
      }
    })
    const all = big.timeline().map((t) => t[0])
    big.setFavorite(all.filter((_, i) => i % 7 === 0), true)
    const album = big.createAlbum('Holiday in Zürich')
    big.addToAlbum(album.id, all.slice(0, 5000))
    big.addTag(all.slice(1000, 9000), 'family')

    const queries = [
      { text: 'paris' },
      { text: 'zurich holiday family' },
      { text: 'nothing matches this' },
      { kind: 'video' as const, camera: 'Sony A7 IV' },
      { from: '2017-01-01', to: '2018-06-30', favorites: true },
      { text: 'iphone', albumId: album.id }
    ]
    for (const q of queries) {
      big.timeline({ type: 'all' }, q) // warm up
      big.setFavorite([all[1]], queries.indexOf(q) % 2 === 0) // a change, so the timeline isn't reused
      const t0 = performance.now()
      const n = big.timeline({ type: 'all' }, q).length
      const ms = performance.now() - t0
      console.log(`${JSON.stringify(q)}: ${n} results in ${ms.toFixed(1)} ms`)
      expect(ms).toBeLessThan(200)
    }
    expect(big.timeline({ type: 'all' }, { text: 'paris' })).toHaveLength(12_500)

    // Filters that match (almost) everything: the slow case in the nightly run (#22). Time the whole
    // trip to the UI: query, pack, copy between processes (the same V8 serializer as Electron IPC), unpack.
    const broad = [{}, { kind: 'photo' as const }, { from: '2015-01-01' }]
    for (const q of broad) {
      const trip = () => unpackTimeline(deserialize(serialize(big.timelinePacked({ type: 'all' }, q))) as PackedTimeline)
      trip() // warm up
      // The median of 5 (each after a change, so the timeline isn't reused): one sample is at the
      // mercy of the other test files sharing the machine.
      const times: number[] = []
      let n = 0
      for (let i = 0; i < 5; i++) {
        big.setFavorite([all[0]], i % 2 === 0)
        const t0 = performance.now()
        n = trip().length
        times.push(performance.now() - t0)
      }
      const ms = times.sort((a, b) => a - b)[2]
      console.log(`${JSON.stringify(q)}: ${n} results to the UI in ${ms.toFixed(1)} ms (median of ${times.map((t) => t.toFixed(0)).join(', ')})`)
      expect(n).toBeGreaterThan(40_000)
      expect(ms).toBeLessThan(100)
    }
    big.close()
  }, 120_000)
})

describe('timeline reuse', () => {
  it('reuses an unchanged timeline, and never a stale one', () => {
    const db = new LibraryDb(':memory:')
    const f = db.addFolder('/p')
    db.upsertMedia(f.id, '/p/a.jpg', 1, 1, meta('2020-01-01T00:00:00.000'))
    const first = db.timelinePacked()
    expect(db.timelinePacked()).toBe(first) // same object: nothing changed
    db.upsertMedia(f.id, '/p/b.jpg', 1, 1, meta('2021-01-01T00:00:00.000'))
    expect(db.timelinePacked().ids).toHaveLength(2)
    const [id] = db.timelinePacked().ids
    db.setFavorite([id], true)
    expect(db.timeline()[0][4]).toBe(1)
    db.addTag([id], 'trip')
    expect(db.timeline({ type: 'all' }, { text: 'trip' })).toHaveLength(1)
    db.removeFolder(f.id)
    expect(db.timeline()).toHaveLength(0)
    db.close()
  })
})
