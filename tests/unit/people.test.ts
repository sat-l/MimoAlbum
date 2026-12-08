import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LibraryDb } from '../../src/main/library/db'
import { faceSquare } from '../../src/shared/faces'
import { JOIN_THRESHOLD, MIN_FACES_SHOWN, findPeople, groupFaces, packSum, sameFace, unpackSum } from '../../src/shared/people'
import { cleanQuery } from '../../src/shared/query'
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

  it("never puts a face back with someone the user said it isn't", () => {
    const people = [{ id: 7, sum: around(0), count: 1 }]
    expect(groupFaces(people, [{ id: 1, vec: around(2), not: 7 }]).created).toHaveLength(1)
    expect(groupFaces(people, [{ id: 1, vec: around(2), not: 8 }]).joined).toEqual([[1, 7]])
  })

  it('stores sums exactly', () => {
    const v = Float32Array.of(0.1, -2.5, 3e-8)
    expect(unpackSum(packSum(v))).toEqual(v)
  })
})

describe('names in search text', () => {
  const people = [{ id: 1, name: 'Mom' }, { id: 2, name: 'Dad' }, { id: 3, name: 'Anna' }, { id: 4, name: 'Anna Maria' }, { id: 5, name: 'Zoë' }, { id: 6, name: 'J.R.' }]
  it('takes names out, leaving the rest to search: "Mom at the beach"', () => {
    expect(findPeople('Mom at the beach', people)).toEqual({ ids: [1], rest: 'at the beach' })
    expect(findPeople("MOM's birthday", people)).toEqual({ ids: [1], rest: 'birthday' })
    expect(findPeople('zoe skiing', people)).toEqual({ ids: [5], rest: 'skiing' })
    expect(findPeople('j.r. fishing', people)).toEqual({ ids: [6], rest: 'fishing' })
  })
  it('leaves nothing when only joining words are left', () => {
    expect(findPeople('Mom and Dad', people)).toEqual({ ids: [1, 2], rest: '' })
    expect(findPeople('photos of mom', people)).toEqual({ ids: [1], rest: '' })
  })
  it('matches whole names only, the longest first', () => {
    expect(findPeople('momentum', people).ids).toEqual([])
    expect(findPeople('anna maria at home', people)).toEqual({ ids: [4], rest: 'at home' })
    expect(findPeople('beach', people)).toEqual({ ids: [], rest: 'beach' })
  })
  it('never takes the people list from the UI', () => {
    expect(cleanQuery({ text: 'x', personId: 3, personIds: [1, 2] })).toEqual({ text: 'x', personId: 3 })
    expect(cleanQuery({ personId: -1 })).toEqual({})
  })
})

describe('the same face, found again', () => {
  const before = [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2, person: 1 }, { x: 0.5, y: 0.1, w: 0.2, h: 0.2, person: 2 }]
  it('is the one whose box overlaps most, by at least half', () => {
    expect(sameFace({ x: 0.12, y: 0.11, w: 0.2, h: 0.19 }, before)?.person).toBe(1)
    expect(sameFace({ x: 0.52, y: 0.1, w: 0.2, h: 0.2 }, before)?.person).toBe(2)
    expect(sameFace({ x: 0.22, y: 0.1, w: 0.2, h: 0.2 }, before)).toBeNull() // overlaps less than half
    expect(sameFace({ x: 0.8, y: 0.8, w: 0.1, h: 0.1 }, before)).toBeNull()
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

  /** The person with this photo (the photo with one face). */
  const whoIn = (name: string) => db.people().find((p) => ids(p.id).includes(photo[name]))!.id
  const lookAgain = (name: string, deg: number[]) =>
    db.saveFaces(M, [{ src: db.thumbSource(photo[name])!, faces: deg.map((d, i) => ({ x: i * 0.5 + 0.01, y: 0.1, w: 0.2 + i * 0.01, h: 0.2, score: 0.9, vec: quantize(around(d)) })) }])

  it('names a person, and the name stays when their photos are looked at again', () => {
    db.groupFaces()
    const mom = whoIn('p2')
    expect(db.renamePerson(mom, '  Mom  ')).toBe(mom)
    expect(db.person(mom)).toMatchObject({ name: 'Mom', photos: 3 })
    lookAgain('p2', [3])
    lookAgain('p4', [180, 4])
    expect(db.groupFaces()).toBe(0) // the faces found again are already Mom's
    expect(db.person(mom)).toMatchObject({ name: 'Mom', photos: 3 })
    expect(db.renamePerson(mom, '')).toBe(mom)
    expect(db.person(mom)?.name).toBeNull()
    expect(db.renamePerson(9999, 'X')).toBeNull()
  })

  it('merges people, by hand or by giving them the same name', () => {
    db.groupFaces()
    const [a, b, c] = [whoIn('p2'), whoIn('p3'), whoIn('p5')]
    db.renamePerson(b, 'Bea')
    db.mergePeople(a, [b])
    expect(db.person(b)).toBeNull()
    expect(db.person(a)).toMatchObject({ name: 'Bea', photos: 4 }) // took the name it didn't have
    expect(db.renamePerson(c, 'bea')).toBe(a) // same name: same person
    expect(db.people()).toEqual([expect.objectContaining({ id: a, name: 'Bea', photos: 5 })])
    lookAgain('p5', [178])
    expect(db.groupFaces()).toBe(0)
    expect(db.person(a)?.photos).toBe(5)
  })

  it('"Not this person" takes a face away for good, even when the photo is looked at again', () => {
    db.groupFaces()
    const a = whoIn('p2')
    db.removeFromPerson(a, [photo.p4])
    expect(ids(a)).toEqual([photo.p1, photo.p2].sort())
    db.groupFaces()
    expect(ids(a)).not.toContain(photo.p4)
    lookAgain('p4', [180, 4])
    db.groupFaces()
    expect(ids(a)).not.toContain(photo.p4)
  })

  it('moves faces to someone else by name, splitting a person in two', () => {
    db.groupFaces()
    const a = whoIn('p2')
    const kid = db.moveToPerson(a, [photo.p2], 'Kid')!
    expect(kid).not.toBe(a)
    expect(db.person(kid)).toMatchObject({ name: 'Kid', photos: 1 }) // named: shown with one photo
    expect(ids(a)).toEqual([photo.p1, photo.p4].sort())
    // To someone who has that name already.
    expect(db.moveToPerson(a, [photo.p4], 'kid')).toBe(kid)
    expect(ids(kid)).toEqual([photo.p2, photo.p4].sort())
    // Photos without them: nothing moves, nobody new.
    const count = db.people().length
    expect(db.moveToPerson(a, [photo.p6], 'Nobody')).toBeNull()
    expect(db.people()).toHaveLength(count)
    // Kept when looked at again.
    lookAgain('p2', [2])
    db.groupFaces()
    expect(ids(kid)).toEqual([photo.p2, photo.p4].sort())
  })

  it('finds named people in a search: "Mom", "Mom and Dad", "Mom at the beach"', () => {
    db.groupFaces()
    const [mom, dad] = [whoIn('p2'), whoIn('p5')]
    db.renamePerson(mom, 'Mom')
    db.renamePerson(dad, 'Dad')
    const search = (text: string, score: ((id: number) => number | undefined) | null = null) =>
      [...db.searchPacked({ type: 'all' }, db.withPeople({ text }), score).ids].sort()
    expect(search('mom')).toEqual([photo.p1, photo.p2, photo.p4].sort())
    expect(search('Mom and Dad')).toEqual([photo.p4])
    expect(db.withPeople({ text: 'Mom at the beach' })).toEqual({ text: 'at the beach', personIds: [mom] })
    // Only Mom's photos, ranked by "at the beach": p6 looks most like a beach but isn't Mom's.
    const beach: Record<number, number> = { [photo.p2]: 0.31, [photo.p1]: 0.1, [photo.p4]: 0.1, [photo.p6]: 0.4 }
    expect(search('Mom at the beach', (id) => beach[id])).toEqual([photo.p2])
    // The person filter.
    expect([...db.searchPacked({ type: 'all' }, { personId: dad }, null).ids].sort()).toEqual([photo.p4, photo.p5].sort())
    expect(db.withPeople({ text: 'beach' })).toEqual({ text: 'beach' })
  })

  it('deletes people with the rest of the face data', () => {
    db.groupFaces()
    db.clearFaces()
    expect(db.people()).toEqual([])
    expect(db.timeline({ type: 'person', id: 1 })).toEqual([])
  })
})
