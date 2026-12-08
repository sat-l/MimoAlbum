// Timing tests: run on their own after the other unit tests (see package.json), so the AI tests'
// busy CPU doesn't make them fail.
import { deserialize, serialize } from 'node:v8'
import { describe, expect, it } from 'vitest'
import { LibraryDb, type Geocoder } from '../../src/main/library/db'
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
