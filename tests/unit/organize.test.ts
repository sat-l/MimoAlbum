import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LibraryDb, SCHEMA_V1 } from '../../src/main/library/db'
import { cleanName } from '../../src/shared/library'
import type { MediaMetadata } from '../../src/shared/media'

const meta = (capturedAt: string): MediaMetadata => ({
  kind: 'photo', width: 10, height: 10, orientation: 1, capturedAt, capturedAtSource: 'exif', hasTimeZone: false,
  make: null, model: null, gps: null, durationSec: null, errors: []
})

let db: LibraryDb
let ids: number[]

beforeEach(() => {
  db = new LibraryDb(':memory:')
  const f = db.addFolder('/photos')
  ;['2024-01-01', '2024-02-01', '2024-03-01'].forEach((d, i) => db.upsertMedia(f.id, `/photos/${i}.jpg`, 1, 1, meta(`${d}T00:00:00.000`)))
  ids = db.timeline().map((t) => t[0])
})
afterEach(() => db.close())

describe('favorites', () => {
  it('marks and unmarks items and filters the grid', () => {
    db.setFavorite([ids[0], ids[2]], true)
    expect(db.timeline({ type: 'favorites' }).map((t) => t[0])).toEqual([ids[0], ids[2]])
    expect(db.timeline().find((t) => t[0] === ids[0])![4]).toBe(1)
    db.setFavorite([ids[0]], false)
    expect(db.timeline({ type: 'favorites' }).map((t) => t[0])).toEqual([ids[2]])
    expect(db.detail(ids[2])!.favorite).toBe(true)
  })
})

describe('albums', () => {
  it('creates, fills, renames and deletes albums', () => {
    const trip = db.createAlbum('Trip')
    expect(db.createAlbum('trip').id).toBe(trip.id) // same name, any case = same album
    db.addToAlbum(trip.id, [ids[1], ids[2], ids[2], 999_999]) // duplicates and unknown ids ignored
    expect(db.albums()).toEqual([{ id: trip.id, name: 'Trip', count: 2, coverId: ids[1] }]) // cover = newest
    expect(db.timeline({ type: 'album', id: trip.id }).map((t) => t[0])).toEqual([ids[1], ids[2]])
    expect(db.detail(ids[1])!.albums).toEqual([{ id: trip.id, name: 'Trip' }])

    db.removeFromAlbum(trip.id, [ids[1]])
    expect(db.albums()[0].count).toBe(1)

    const other = db.createAlbum('Other')
    expect(db.renameAlbum(other.id, 'TRIP')).toBe(false) // name taken
    expect(db.renameAlbum(trip.id, 'Paris 2024')).toBe(true)
    expect(db.albums().map((a) => a.name)).toEqual(['Other', 'Paris 2024'])

    db.deleteAlbum(trip.id)
    expect(db.albums().map((a) => a.name)).toEqual(['Other'])
    expect(db.timeline()).toHaveLength(3) // photos themselves are untouched
  })

  it('drops album membership when the file is removed from the library', () => {
    const a = db.createAlbum('A')
    db.addToAlbum(a.id, ids)
    db.removeMedia([ids[0]])
    expect(db.albums()[0].count).toBe(2)
  })

  it('keeps album membership when a file is renamed', () => {
    const a = db.createAlbum('A')
    db.addToAlbum(a.id, [ids[0]])
    db.moveMedia(ids[0], '/photos/renamed.jpg', 1)
    expect(db.timeline({ type: 'album', id: a.id }).map((t) => t[0])).toEqual([ids[0]])
  })
})

describe('tags', () => {
  it('adds tags to many items, lists counts, and removes unused tags', () => {
    const beach = db.addTag([ids[0], ids[1]], 'beach')
    expect(db.addTag([ids[2]], 'Beach').id).toBe(beach.id) // case-insensitive
    db.addTag([ids[0]], 'sunset')
    expect(db.tags()).toEqual([{ id: beach.id, name: 'beach', count: 3 }, expect.objectContaining({ name: 'sunset', count: 1 })])
    expect(db.timeline({ type: 'tag', id: beach.id })).toHaveLength(3)
    expect(db.detail(ids[0])!.tags.map((t) => t.name)).toEqual(['beach', 'sunset'])

    const sunset = db.tags().find((t) => t.name === 'sunset')!
    db.removeTag([ids[0]], sunset.id)
    expect(db.tags().map((t) => t.name)).toEqual(['beach'])
  })
})

describe('cleanName', () => {
  it('trims and validates names', () => {
    expect(cleanName('  Summer   trip ')).toBe('Summer trip')
    expect(cleanName('')).toBeNull()
    expect(cleanName('   ')).toBeNull()
    expect(cleanName('x'.repeat(101))).toBeNull()
    expect(cleanName(42)).toBeNull()
  })
})

describe('upgrading an existing library', () => {
  it('migrates a v1 database without losing items', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimo-mig-'))
    const file = join(dir, 'library.db')
    const old = new DatabaseSync(file)
    old.exec(SCHEMA_V1)
    old.exec(`INSERT INTO folders (id, path, added_at) VALUES (1, '/p', 'x');
      INSERT INTO media (folder_id, path, size, mtime_ms, kind, captured_at, captured_at_source, has_time_zone, sort_key, indexed_at)
      VALUES (1, '/p/a.jpg', 1, 1, 'photo', '2020-01-01T00:00:00.000', 'exif', 0, 1, 'x');
      PRAGMA user_version = 1;`)
    old.close()
    const upgraded = new LibraryDb(file)
    expect(upgraded.timeline()).toHaveLength(1)
    expect(upgraded.timeline()[0][4]).toBe(0)
    expect(upgraded.createAlbum('Works').count).toBe(0)
    upgraded.close()
    rmSync(dir, { recursive: true, force: true })
  })
})
