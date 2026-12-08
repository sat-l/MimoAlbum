import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LibraryDb } from '../../src/main/library/db'
import { faceSquare } from '../../src/shared/faces'
import { JOIN_THRESHOLD, MIN_FACES_SHOWN, groupFaces, packSum, unpackSum } from '../../src/shared/people'
import type { MediaMetadata } from '../../src/shared/media'
import { quantize } from '../../src/shared/vectors'

const unit = (...xs: number[]) => {
  const v = Float32Array.from(xs)
  const len = Math.hypot(...v)
  return v.map((x) => x / len)
}
/** A unit vector at `deg` degrees from (1, 0, 0) towards (0, 1, 0), plus a little of z. */
const around = (deg: number, z = 0) => unit(Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), z)

describe('grouping faces into people', () => {
  it('puts alike faces together and starts a new person for a face like nobody', () => {
    const g = groupFaces([], [
      { id: 1, vec: around(0) }, { id: 2, vec: around(10) }, { id: 3, vec: around(90) }, { id: 4, vec: around(5, 0.1) }, { id: 5, vec: around(95) }
    ])
    expect(g.joined).toEqual([])
    expect(g.created.map((p) => p.faces)).toEqual([[1, 2, 4], [3, 5]])
  })

  it('adds to existing people, and keeps their running sums', () => {
    const people = [{ id: 7, sum: around(0).map((x) => x * 3), count: 3 }, { id: 8, sum: around(90), count: 1 }]
    const g = groupFaces(people, [{ id: 1, vec: around(8) }, { id: 2, vec: around(170) }])
    expect(g.joined).toEqual([[1, 7]])
    expect(g.updated).toEqual([{ id: 7, sum: expect.any(Float32Array), count: 4 }])
    expect(g.updated[0].sum[0]).toBeCloseTo(3 + Math.cos((8 * Math.PI) / 180), 5)
    expect(g.created).toEqual([{ faces: [2], sum: expect.any(Float32Array) }])
    expect(people[0].count).toBe(3) // input untouched
  })

  it('joins the most alike person, and only above the threshold', () => {
    const people = [{ id: 1, sum: around(0), count: 1 }, { id: 2, sum: around(40), count: 1 }]
    expect(groupFaces(people, [{ id: 9, vec: around(25) }]).joined).toEqual([[9, 2]])
    const justOut = (Math.acos(JOIN_THRESHOLD) * 180) / Math.PI + 1
    expect(groupFaces([people[0]], [{ id: 9, vec: around(justOut) }]).created).toHaveLength(1)
    expect(JOIN_THRESHOLD).toBeGreaterThan(0.363) // stricter than SFace's face-to-face cut-off
  })

  it('stores sums exactly', () => {
    const v = Float32Array.of(0.1, -2.5, 3e-8)
    expect(unpackSum(packSum(v))).toEqual(v)
  })
})

describe("a face's picture", () => {
  it('is a square around the face, with room, kept inside the image', () => {
    expect(faceSquare({ x: 0.4, y: 0.4, w: 0.1, h: 0.1 }, 400, 300)).toEqual({ left: 144, top: 99, width: 72, height: 72 })
    // At the corner: moved in, not cut.
    expect(faceSquare({ x: 0, y: 0, w: 0.1, h: 0.1 }, 400, 300)).toEqual({ left: 0, top: 0, width: 72, height: 72 })
    expect(faceSquare({ x: 0.95, y: 0.9, w: 0.05, h: 0.1 }, 400, 300)).toMatchObject({ left: 400 - 54, top: 300 - 54 })
    // A face as big as the photo: the whole short side.
    expect(faceSquare({ x: 0, y: 0, w: 1, h: 1 }, 400, 300)).toEqual({ left: 50, top: 0, width: 300, height: 300 })
  })
})

const meta = (o: Partial<MediaMetadata> = {}): MediaMetadata => ({
  kind: 'photo', width: 10, height: 10, orientation: 1, capturedAt: '2020-01-01T00:00:00.000', capturedAtSource: 'exif',
  hasTimeZone: false, make: null, model: null, gps: null, durationSec: null, errors: [], ...o
})

describe('people in the library', () => {
  let db: LibraryDb
  const M = 'faces@1'
  const photo: Record<string, number> = {}
  // Who is in which photo (like tests/fixtures/faces), and one stranger in the background.
  const shots: Record<string, number[]> = { p1: [0, 90], p2: [2], p3: [92], p4: [180, 4], p5: [178], p6: [270] }
  beforeEach(() => {
    db = new LibraryDb(':memory:')
    const f = db.addFolder('/p').id
    Object.keys(shots).forEach((n, i) => db.upsertMedia(f, `/p/${n}.jpg`, 1, 1, meta({ capturedAt: `2020-01-0${i + 1}T00:00:00.000` })))
    for (const src of db.faceQueue(M, 10)) {
      const name = src.path.slice(3, -4)
      photo[name] = src.id
      db.saveFaces(M, [{ src, faces: shots[name].map((deg, i) => ({ x: i * 0.5, y: 0.1, w: 0.2 + i * 0.01, h: 0.2, score: 0.9, vec: quantize(around(deg)) })) }])
    }
  })
  afterEach(() => db.close())
  const ids = (personId: number) => db.timeline({ type: 'person', id: personId }).map((t) => t[0]).sort()

  it('groups faces into people, shows those in two or more photos, most photos first', () => {
    expect(db.groupFaces()).toBe(8)
    const people = db.people()
    expect(MIN_FACES_SHOWN).toBe(2)
    expect(people.map((p) => p.photos)).toEqual([3, 2, 2]) // the stranger (one face) isn't shown
    expect(people.every((p) => p.name === null)).toBe(true)
    const sets = people.map((p) => ids(p.id))
    expect(sets[0]).toEqual([photo.p1, photo.p2, photo.p4].sort())
    expect(sets.slice(1)).toEqual(expect.arrayContaining([[photo.p1, photo.p3].sort(), [photo.p4, photo.p5].sort()]))
    expect(db.groupFaces()).toBe(0) // nothing left to group
  })

  it("picks each person's clearest face for their picture, and finds where it is", () => {
    db.groupFaces()
    const p = db.people().find((x) => ids(x.id).includes(photo.p2))!
    const box = db.faceBox(p.faceId)!
    // Same score everywhere, so the biggest face wins: the second face in p4.
    expect(box.w).toBeCloseTo(0.21, 5)
    expect(box.src.id).toBe(photo.p4)
    expect(db.faceBox(99999)).toBeNull()
  })

  it('keeps people when photos are looked at again, and drops people left with no faces', () => {
    db.groupFaces()
    const before = db.people().length
    const src = db.thumbSource(photo.p6)!
    db.saveFaces(M, [{ src, faces: [] }]) // the stranger's photo, looked at again: nobody there now
    db.groupFaces()
    expect(db.people()).toHaveLength(before)
    // Faces looked at again join the same people as before.
    const p3 = db.thumbSource(photo.p3)!
    db.saveFaces(M, [{ src: p3, faces: [{ x: 0, y: 0, w: 0.2, h: 0.2, score: 0.9, vec: quantize(around(91)) }] }])
    expect(db.groupFaces()).toBe(1)
    expect(db.people().map((p) => p.photos)).toEqual([3, 2, 2])
  })

  it('deletes people with the rest of the face data', () => {
    db.groupFaces()
    db.clearFaces()
    expect(db.people()).toEqual([])
    expect(db.timeline({ type: 'person', id: 1 })).toEqual([])
  })
})
