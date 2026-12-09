import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { MediaMetadata } from '@shared/media'
import type { Album, LibraryFilter, LibraryFolder, LibraryStats, MediaDetail, MediaSummary, PackedTimeline, Person, Tag, TimelineEntry } from '@shared/library'
import { packTimeline, pickTimeline, unpackTimeline } from '@shared/library'
import { rankResults, rankSimilar } from '@shared/semantic'
import { MIN_FACES_SHOWN, findPeople, groupFaces, packSum, sameFace, unpackSum } from '@shared/people'
import { dequantize } from '@shared/vectors'
import { basename, dirname as parentDir } from 'node:path'
import type { ThumbSource } from '../thumbs/thumbnailer'
import { cameraLabel, foldText, likePattern, searchWords, type Camera, type LibraryQuery } from '@shared/query'

const SCHEMA_VERSION = 8

/** Identifies the version of a file an embedding was made from (size and whole milliseconds). */
const sourceKey = (size: number, mtimeMs: number) => `${size}|${Math.round(mtimeMs)}`
const SOURCE_SQL = "(m.size || '|' || CAST(ROUND(m.mtime_ms) AS INTEGER))"

/** GPS -> place label ("Paris, Île-de-France, France"), or null when nowhere near a known place. */
/** A face as stored: box as fractions of the photo (0-1), detector score, quantized embedding. */
export interface StoredFace {
  x: number
  y: number
  w: number
  h: number
  score: number
  vec: Uint8Array
}

export type Geocoder = (lat: number, lon: number) => string | null

/** The first schema. Exported so tests can build a v1 library and check the upgrade. */
export const SCHEMA_V1 = `
        CREATE TABLE folders (
          id INTEGER PRIMARY KEY,
          path TEXT NOT NULL UNIQUE,
          added_at TEXT NOT NULL
        );
        CREATE TABLE media (
          id INTEGER PRIMARY KEY,
          folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
          path TEXT NOT NULL UNIQUE,
          size INTEGER NOT NULL,
          mtime_ms REAL NOT NULL,
          kind TEXT NOT NULL,
          width INTEGER,
          height INTEGER,
          orientation INTEGER NOT NULL DEFAULT 1,
          captured_at TEXT NOT NULL,
          captured_at_source TEXT NOT NULL,
          has_time_zone INTEGER NOT NULL,
          sort_key INTEGER NOT NULL,
          make TEXT,
          model TEXT,
          lat REAL,
          lon REAL,
          alt REAL,
          duration_sec REAL,
          errors TEXT,
          indexed_at TEXT NOT NULL
        );
        CREATE INDEX media_folder ON media(folder_id);
        CREATE INDEX media_sort ON media(sort_key DESC);
      `

/** What we remember about a file on disk, to detect changes without re-reading it. */
export interface FileStamp {
  id: number
  path: string
  size: number
  mtimeMs: number
}

/** Sort key in milliseconds. Times without a zone are treated as UTC, so they sort by wall-clock time. */
export function captureSortKey(capturedAt: string, hasTimeZone: boolean): number {
  const t = Date.parse(hasTimeZone ? capturedAt : `${capturedAt}Z`)
  return Number.isNaN(t) ? 0 : t
}

/**
 * The library database (SQLite, in the user data folder). It stores only metadata:
 * original files are never modified.
 */
export class LibraryDb {
  readonly db: DatabaseSync
  private stmts: Record<string, StatementSync> = {}
  /** Recent timelines (about 17 bytes per item), see timelinePacked. */
  private timelineCache = new Map<string, { changes: number; packed: PackedTimeline }>()

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    this.migrate()
  }

  private migrate() {
    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (version < 1) {
      this.db.exec(SCHEMA_V1)
    }
    if (version < 2) {
      // Albums, tags and favorites live only in the database; files on disk are never touched.
      this.db.exec(`
        ALTER TABLE media ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE albums (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE,
          created_at TEXT NOT NULL
        );
        CREATE TABLE album_items (
          album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
          media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
          added_at TEXT NOT NULL,
          PRIMARY KEY (album_id, media_id)
        );
        CREATE INDEX album_items_media ON album_items(media_id);
        CREATE TABLE tags (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE
        );
        CREATE TABLE media_tags (
          media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
          tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          PRIMARY KEY (media_id, tag_id)
        );
        CREATE INDEX media_tags_tag ON media_tags(tag_id);
      `)
    }
    if (version < 3) {
      // Search and filters (#6): a readable camera name, and the place name from GPS ('' = no place nearby).
      this.db.exec(`
        ALTER TABLE media ADD COLUMN camera TEXT;
        ALTER TABLE media ADD COLUMN place TEXT;
        ALTER TABLE media ADD COLUMN place_key TEXT;
        CREATE INDEX media_camera ON media(camera);
      `)
      const rows = this.db.prepare('SELECT id, make, model FROM media WHERE make IS NOT NULL OR model IS NOT NULL').all() as {
        id: number; make: string | null; model: string | null
      }[]
      const upd = this.db.prepare('UPDATE media SET camera = ? WHERE id = ?')
      this.transaction(() => rows.forEach((r) => upd.run(cameraLabel(r.make, r.model), r.id)))
    }
    if (version < 4) {
      // AI index (#25): one embedding per item. model = which model made it; source = the file's
      // size and time when it was read, so a changed file is indexed again. vec NULL = unreadable.
      this.db.exec(`
        CREATE TABLE embeddings (
          media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          source TEXT NOT NULL,
          vec BLOB
        );
      `)
    }
    if (version < 5) {
      // Faces (#28). face_scans: photos looked at (with or without faces), like embeddings' model and
      // source. faces: each face found, its box as fractions of the photo, and its embedding.
      this.db.exec(`
        CREATE TABLE face_scans (
          media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          source TEXT NOT NULL
        );
        CREATE TABLE faces (
          id INTEGER PRIMARY KEY,
          media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
          x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
          score REAL NOT NULL,
          vec BLOB NOT NULL
        );
        CREATE INDEX faces_media ON faces(media_id);
      `)
    }
    if (version < 6) {
      // People (#28): faces grouped by who they are. sum = the sum of the person's face embeddings
      // (float32), count = how many; their average is what new faces are compared with.
      this.db.exec(`
        CREATE TABLE people (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT,
          sum BLOB NOT NULL,
          count INTEGER NOT NULL
        );
        ALTER TABLE faces ADD COLUMN person_id INTEGER REFERENCES people(id) ON DELETE SET NULL;
        CREATE INDEX faces_person ON faces(person_id);
      `)
    }
    if (version < 7) {
      // A person the user said a face isn't ("Not this person"): grouping never puts it back with them.
      this.db.exec('ALTER TABLE faces ADD COLUMN not_person INTEGER')
    }
    if (version < 8) {
      // Text in photos (#29): one row per photo read, like face_scans ('' when there is none).
      // text_key: folded (lower case, no accents) for search.
      this.db.exec(`
        CREATE TABLE photo_text (
          media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
          model TEXT NOT NULL,
          source TEXT NOT NULL,
          text TEXT NOT NULL,
          text_key TEXT NOT NULL
        );
      `)
    }
    this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }

  private geocode: Geocoder | null = null

  /** Turns on place names. Fills in items that have GPS but no place yet (older libraries, or imported before this). */
  setGeocoder(geocode: Geocoder) {
    this.geocode = geocode
    const rows = this.stmt('SELECT id, lat, lon FROM media WHERE lat IS NOT NULL AND lon IS NOT NULL AND place IS NULL').all() as {
      id: number; lat: number; lon: number
    }[]
    const upd = this.stmt('UPDATE media SET place = ?, place_key = ? WHERE id = ?')
    this.transaction(() => rows.forEach((r) => {
      const place = geocode(r.lat, r.lon) ?? ''
      upd.run(place, foldText(place), r.id)
    }))
    return rows.length
  }

  private stmt(sql: string): StatementSync {
    return (this.stmts[sql] ??= this.db.prepare(sql))
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  addFolder(path: string): LibraryFolder {
    this.stmt('INSERT OR IGNORE INTO folders (path, added_at) VALUES (?, ?)').run(path, new Date().toISOString())
    return this.listFolders().find((f) => f.path === path)!
  }

  removeFolder(id: number) {
    this.stmt('DELETE FROM folders WHERE id = ?').run(id)
  }

  listFolders(): LibraryFolder[] {
    const rows = this.stmt(
      `SELECT f.id, f.path, f.added_at, COUNT(m.id) AS n
       FROM folders f LEFT JOIN media m ON m.folder_id = f.id
       GROUP BY f.id ORDER BY f.path`
    ).all() as { id: number; path: string; added_at: string; n: number }[]
    return rows.map((r) => ({ id: r.id, path: r.path, addedAt: r.added_at, itemCount: r.n }))
  }

  stamps(folderId: number): FileStamp[] {
    return (this.stmt('SELECT id, path, size, mtime_ms FROM media WHERE folder_id = ?').all(folderId) as {
      id: number
      path: string
      size: number
      mtime_ms: number
    }[]).map((r) => ({ id: r.id, path: r.path, size: r.size, mtimeMs: r.mtime_ms }))
  }

  stampByPath(path: string): FileStamp | null {
    const r = this.stmt('SELECT id, path, size, mtime_ms FROM media WHERE path = ?').get(path) as
      | { id: number; path: string; size: number; mtime_ms: number }
      | undefined
    return r ? { id: r.id, path: r.path, size: r.size, mtimeMs: r.mtime_ms } : null
  }

  upsertMedia(folderId: number, path: string, size: number, mtimeMs: number, m: MediaMetadata) {
    this.stmt(
      `INSERT INTO media (folder_id, path, size, mtime_ms, kind, width, height, orientation, captured_at,
         captured_at_source, has_time_zone, sort_key, make, model, lat, lon, alt, duration_sec, errors, indexed_at,
         camera, place, place_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         folder_id = excluded.folder_id, size = excluded.size, mtime_ms = excluded.mtime_ms, kind = excluded.kind,
         width = excluded.width, height = excluded.height, orientation = excluded.orientation,
         captured_at = excluded.captured_at, captured_at_source = excluded.captured_at_source,
         has_time_zone = excluded.has_time_zone, sort_key = excluded.sort_key, make = excluded.make,
         model = excluded.model, lat = excluded.lat, lon = excluded.lon, alt = excluded.alt,
         duration_sec = excluded.duration_sec, errors = excluded.errors, indexed_at = excluded.indexed_at,
         camera = excluded.camera, place = excluded.place, place_key = excluded.place_key`
    ).run(
      folderId, path, size, mtimeMs, m.kind, m.width, m.height, m.orientation, m.capturedAt, m.capturedAtSource,
      m.hasTimeZone ? 1 : 0, captureSortKey(m.capturedAt, m.hasTimeZone), m.make, m.model,
      m.gps?.lat ?? null, m.gps?.lon ?? null, m.gps?.alt ?? null, m.durationSec,
      m.errors.length ? JSON.stringify(m.errors) : null, new Date().toISOString(),
      cameraLabel(m.make, m.model), ...this.placeFor(m)
    )
  }

  /** [place, place_key]; null place means "not looked up yet" (no geocoder), '' means "nowhere known". */
  private placeFor(m: MediaMetadata): [string | null, string | null] {
    if (!m.gps || !this.geocode) return [null, null]
    const place = this.geocode(m.gps.lat, m.gps.lon) ?? ''
    return [place, foldText(place)]
  }

  /** A file was moved or renamed: keep its row (and later its albums/tags), just update the path. */
  moveMedia(id: number, newPath: string, mtimeMs: number) {
    this.stmt('UPDATE media SET path = ?, mtime_ms = ? WHERE id = ?').run(newPath, mtimeMs, id)
  }

  removeMedia(ids: number[]) {
    const del = this.stmt('DELETE FROM media WHERE id = ?')
    for (const id of ids) del.run(id)
  }

  stats(): LibraryStats {
    const r = this.stmt(
      `SELECT SUM(kind = 'photo') AS photos, SUM(kind = 'video') AS videos, (SELECT COUNT(*) FROM folders) AS folders FROM media`
    ).get() as { photos: number | null; videos: number | null; folders: number }
    return { photos: r.photos ?? 0, videos: r.videos ?? 0, folders: r.folders }
  }

  listMedia(offset = 0, limit = 200): MediaSummary[] {
    return (this.stmt(
      `SELECT id, path, kind, captured_at, width, height FROM media ORDER BY sort_key DESC, id DESC LIMIT ? OFFSET ?`
    ).all(limit, offset) as { id: number; path: string; kind: 'photo' | 'video'; captured_at: string; width: number | null; height: number | null }[]).map(
      (r) => ({ id: r.id, path: r.path, kind: r.kind, capturedAt: r.captured_at, width: r.width, height: r.height })
    )
  }

  /** What the grid needs for a view, narrowed by search and filters, newest first. */
  timeline(filter: LibraryFilter = { type: 'all' }, query: LibraryQuery = {}): TimelineEntry[] {
    return unpackTimeline(this.timelinePacked(filter, query))
  }

  /**
   * Search with meaning as well as words: score gives each indexed item's similarity to the search
   * text (null when AI isn't available: then this is the classic word search). Filters still apply.
   */
  searchPacked(filter: LibraryFilter, query: LibraryQuery, score: ((id: number) => number | undefined) | null): PackedTimeline {
    if (query.similarTo !== undefined) {
      const { similarTo, ...rest } = query
      const candidates = this.timelinePacked(filter, rest)
      // Without AI (or before this photo is indexed) there's nothing to compare: just the photo itself.
      const rows = score ? rankSimilar(candidates.ids, score, similarTo) : [...candidates.ids].flatMap((id, i) => (id === similarTo ? [i] : []))
      return pickTimeline(candidates, rows, true)
    }
    if (!score || !searchWords(query.text).length) return this.timelinePacked(filter, query)
    const candidates = this.timelinePacked(filter, { ...query, text: undefined })
    const words = new Set(this.timelinePacked(filter, query).ids)
    return pickTimeline(candidates, rankResults(candidates.ids, score, words), true)
  }

  /** The same as timeline, packed for sending to the UI (see PackedTimeline). */
  timelinePacked(filter: LibraryFilter = { type: 'all' }, query: LibraryQuery = {}): PackedTimeline {
    const where: string[] = []
    const args: (string | number)[] = []
    if (filter.type === 'favorites' || query.favorites) where.push('favorite = 1')
    for (const albumId of [filter.type === 'album' ? filter.id : null, query.albumId]) {
      if (albumId) {
        where.push('id IN (SELECT media_id FROM album_items WHERE album_id = ?)')
        args.push(albumId)
      }
    }
    for (const personId of new Set([filter.type === 'person' ? filter.id : null, query.personId, ...(query.personIds ?? [])])) {
      if (personId) {
        where.push('id IN (SELECT media_id FROM faces WHERE person_id = ?)')
        args.push(personId)
      }
    }
    for (const tagId of [filter.type === 'tag' ? filter.id : null, query.tagId]) {
      if (tagId) {
        where.push('id IN (SELECT media_id FROM media_tags WHERE tag_id = ?)')
        args.push(tagId)
      }
    }
    if (query.kind) {
      where.push('kind = ?')
      args.push(query.kind)
    }
    if (query.camera) {
      where.push('camera = ?')
      args.push(query.camera)
    }
    // Dates compare as text on the photo's own clock ('2023-07-14T18:32...' starts with the date).
    if (query.from) {
      where.push('substr(captured_at, 1, 10) >= ?')
      args.push(query.from)
    }
    if (query.to) {
      where.push('substr(captured_at, 1, 10) <= ?')
      args.push(query.to)
    }
    const words = searchWords(query.text)
    if (words.length) {
      // Tags and albums are small tables: match them here (accent-insensitive), then filter media by id.
      const tags = this.stmt('SELECT id, name FROM tags').all() as { id: number; name: string }[]
      const albums = this.stmt('SELECT id, name FROM albums').all() as { id: number; name: string }[]
      for (const w of words) {
        const tagIds = tags.filter((t) => foldText(t.name).includes(w)).map((t) => t.id)
        const albumIds = albums.filter((a) => foldText(a.name).includes(w)).map((a) => a.id)
        const any = [
          `place_key LIKE ? ESCAPE '\\'`,
          `camera LIKE ? ESCAPE '\\'`,
          `id IN (SELECT media_id FROM photo_text WHERE text_key LIKE ? ESCAPE '\\')`
        ]
        args.push(likePattern(w), likePattern(w), likePattern(w))
        if (tagIds.length) any.push(`id IN (SELECT media_id FROM media_tags WHERE tag_id IN (${tagIds.join(',')}))`)
        if (albumIds.length) any.push(`id IN (SELECT media_id FROM album_items WHERE album_id IN (${albumIds.join(',')}))`)
        where.push(`(${any.join(' OR ')})`)
      }
    }
    const sql = `SELECT id, kind = 'video', substr(captured_at, 1, 7), duration_sec, favorite FROM media
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY sort_key DESC, id DESC`
    // Search SQL varies with the words, so don't cache those statements.
    // Clearing a search or going back to a view asks for the same list again: reuse it while the
    // library is unchanged. total_changes() goes up with every insert, update and delete.
    const changes = (this.stmt('SELECT total_changes() AS n').get() as { n: number }).n
    const key = JSON.stringify([sql, args])
    const hit = this.timelineCache.get(key)
    if (hit && hit.changes === changes) {
      this.timelineCache.delete(key)
      this.timelineCache.set(key, hit) // most recently used last
      return hit.packed
    }
    const st = words.length ? this.db.prepare(sql) : this.stmt(sql)
    st.setReturnArrays(true) // plain arrays: no object per row
    const packed = packTimeline(st.all(...args) as unknown as unknown[][])
    this.timelineCache.set(key, { changes, packed })
    if (this.timelineCache.size > 4) this.timelineCache.delete(this.timelineCache.keys().next().value!)
    return packed
  }

  /** Cameras in the library, most used first. */
  cameras(): Camera[] {
    return (this.stmt('SELECT camera, COUNT(*) AS n FROM media WHERE camera IS NOT NULL GROUP BY camera ORDER BY n DESC, camera').all() as {
      camera: string; n: number
    }[]).map((r) => ({ name: r.camera, count: r.n }))
  }

  // ---- Favorites, albums, tags ------------------------------------------------------------

  /** Keeps only ids of items that exist, so bad input from the UI can't create dangling rows. */
  private existing(ids: number[]): number[] {
    const has = this.stmt('SELECT 1 FROM media WHERE id = ?')
    return [...new Set(ids)].filter((id) => has.get(id))
  }

  setFavorite(ids: number[], favorite: boolean) {
    const upd = this.stmt('UPDATE media SET favorite = ? WHERE id = ?')
    this.transaction(() => ids.forEach((id) => upd.run(favorite ? 1 : 0, id)))
  }

  albums(): Album[] {
    return (this.stmt(
      `SELECT a.id, a.name, COUNT(m.id) AS count,
         (SELECT m2.id FROM album_items ai2 JOIN media m2 ON m2.id = ai2.media_id
          WHERE ai2.album_id = a.id ORDER BY m2.sort_key DESC LIMIT 1) AS cover_id
       FROM albums a LEFT JOIN album_items ai ON ai.album_id = a.id LEFT JOIN media m ON m.id = ai.media_id
       GROUP BY a.id ORDER BY a.name COLLATE NOCASE`
    ).all() as { id: number; name: string; count: number; cover_id: number | null }[]).map((r) => ({
      id: r.id, name: r.name, count: r.count, coverId: r.cover_id
    }))
  }

  /** Creates an album, or returns the existing one with the same name (case-insensitive). */
  createAlbum(name: string): Album {
    this.stmt('INSERT OR IGNORE INTO albums (name, created_at) VALUES (?, ?)').run(name, new Date().toISOString())
    return this.albums().find((a) => a.name.toLowerCase() === name.toLowerCase())!
  }

  /** Returns false if another album already has that name. */
  renameAlbum(id: number, name: string): boolean {
    const clash = this.stmt('SELECT id FROM albums WHERE name = ? AND id != ?').get(name, id)
    if (clash) return false
    this.stmt('UPDATE albums SET name = ? WHERE id = ?').run(name, id)
    return true
  }

  deleteAlbum(id: number) {
    this.stmt('DELETE FROM albums WHERE id = ?').run(id)
  }

  addToAlbum(albumId: number, ids: number[]) {
    if (!this.stmt('SELECT 1 FROM albums WHERE id = ?').get(albumId)) return
    const ins = this.stmt('INSERT OR IGNORE INTO album_items (album_id, media_id, added_at) VALUES (?, ?, ?)')
    const now = new Date().toISOString()
    this.transaction(() => this.existing(ids).forEach((id) => ins.run(albumId, id, now)))
  }

  removeFromAlbum(albumId: number, ids: number[]) {
    const del = this.stmt('DELETE FROM album_items WHERE album_id = ? AND media_id = ?')
    this.transaction(() => ids.forEach((id) => del.run(albumId, id)))
  }

  tags(): Tag[] {
    return this.stmt(
      `SELECT t.id, t.name, COUNT(mt.media_id) AS count FROM tags t JOIN media_tags mt ON mt.tag_id = t.id
       GROUP BY t.id ORDER BY t.name COLLATE NOCASE`
    ).all() as unknown as Tag[]
  }

  addTag(ids: number[], name: string): Tag {
    this.stmt('INSERT OR IGNORE INTO tags (name) VALUES (?)').run(name)
    const tag = this.stmt('SELECT id, name FROM tags WHERE name = ?').get(name) as { id: number; name: string }
    const ins = this.stmt('INSERT OR IGNORE INTO media_tags (media_id, tag_id) VALUES (?, ?)')
    this.transaction(() => this.existing(ids).forEach((id) => ins.run(id, tag.id)))
    return { ...tag, count: (this.stmt('SELECT COUNT(*) AS n FROM media_tags WHERE tag_id = ?').get(tag.id) as { n: number }).n }
  }

  /** Removes a tag from items; a tag no item uses any more is deleted. */
  removeTag(ids: number[], tagId: number) {
    const del = this.stmt('DELETE FROM media_tags WHERE media_id = ? AND tag_id = ?')
    this.transaction(() => {
      ids.forEach((id) => del.run(id, tagId))
      this.stmt('DELETE FROM tags WHERE id = ? AND NOT EXISTS (SELECT 1 FROM media_tags WHERE tag_id = ?)').run(tagId, tagId)
    })
  }

  detail(id: number): MediaDetail | null {
    const r = this.stmt(
      `SELECT id, path, kind, width, height, captured_at, captured_at_source, has_time_zone, make, model,
              lat, lon, alt, duration_sec, size, place FROM media WHERE id = ?`
    ).get(id) as
      | {
          id: number; path: string; kind: 'photo' | 'video'; width: number | null; height: number | null
          captured_at: string; captured_at_source: 'exif' | 'video' | 'file'; has_time_zone: number
          make: string | null; model: string | null; lat: number | null; lon: number | null; alt: number | null
          duration_sec: number | null; size: number; place: string | null
        }
      | undefined
    if (!r) return null
    const favorite = !!(this.stmt('SELECT favorite FROM media WHERE id = ?').get(id) as { favorite: number }).favorite
    const tags = this.stmt(
      `SELECT t.id, t.name, (SELECT COUNT(*) FROM media_tags x WHERE x.tag_id = t.id) AS count
       FROM media_tags mt JOIN tags t ON t.id = mt.tag_id WHERE mt.media_id = ? ORDER BY t.name COLLATE NOCASE`
    ).all(id) as unknown as Tag[]
    const albums = this.stmt(
      'SELECT a.id, a.name FROM album_items ai JOIN albums a ON a.id = ai.album_id WHERE ai.media_id = ? ORDER BY a.name COLLATE NOCASE'
    ).all(id) as { id: number; name: string }[]
    return {
      favorite, tags, albums,
      id: r.id, name: basename(r.path), folder: parentDir(r.path), kind: r.kind, width: r.width, height: r.height,
      capturedAt: r.captured_at, capturedAtSource: r.captured_at_source, hasTimeZone: !!r.has_time_zone,
      make: r.make, model: r.model, gps: r.lat !== null && r.lon !== null ? { lat: r.lat, lon: r.lon, alt: r.alt } : null,
      durationSec: r.duration_sec, size: r.size, place: r.place || null,
      text: (this.stmt('SELECT text FROM photo_text WHERE media_id = ?').get(id) as { text: string } | undefined)?.text || null
    }
  }

  // ---- AI index ------------------------------------------------------------------------------

  /** Items with no up-to-date embedding from this model, newest first. */
  embeddingQueue(model: string, limit: number): ThumbSource[] {
    return (this.stmt(
      `SELECT m.id, m.path, m.kind, m.size, m.mtime_ms, m.orientation, m.duration_sec FROM media m
       LEFT JOIN embeddings e ON e.media_id = m.id
       WHERE e.media_id IS NULL OR e.model != ? OR e.source != ${SOURCE_SQL}
       ORDER BY m.sort_key DESC, m.id DESC LIMIT ?`
    ).all(model, limit) as { id: number; path: string; kind: 'photo' | 'video'; size: number; mtime_ms: number; orientation: number; duration_sec: number | null }[])
      .map((r) => ({ id: r.id, path: r.path, kind: r.kind, size: r.size, mtimeMs: r.mtime_ms, orientation: r.orientation, durationSec: r.duration_sec }))
  }

  /** Stores embeddings (quantized, see shared/vectors.ts); null marks an item that couldn't be read. */
  saveEmbeddings(model: string, rows: { src: ThumbSource; vec: Uint8Array | null }[]) {
    const put = this.stmt('INSERT OR REPLACE INTO embeddings (media_id, model, source, vec) SELECT id, ?, ?, ? FROM media WHERE id = ?')
    this.transaction(() => rows.forEach(({ src, vec }) => put.run(model, sourceKey(src.size, src.mtimeMs), vec, src.id)))
  }

  /** How many items have an up-to-date embedding from this model, out of all items. */
  embeddingCounts(model: string): { done: number; total: number } {
    const r = this.stmt(
      `SELECT COUNT(*) AS total, COUNT(e.media_id) AS done FROM media m
       LEFT JOIN embeddings e ON e.media_id = m.id AND e.model = ? AND e.source = ${SOURCE_SQL}`
    ).get(model) as { total: number; done: number }
    return { done: r.done, total: r.total }
  }

  /** Every readable embedding from this model (for search). */
  embeddings(model: string): { id: number; vec: Uint8Array }[] {
    return (this.stmt('SELECT media_id AS id, vec FROM embeddings WHERE model = ? AND vec IS NOT NULL').all(model) as { id: number; vec: Uint8Array }[])
  }

  /** Bytes used by what AI stored about the library. */
  aiDataBytes(): number {
    const r = this.stmt(
      `SELECT (SELECT COALESCE(SUM(LENGTH(vec)), 0) + COUNT(*) * 40 FROM embeddings)
            + (SELECT COALESCE(SUM(LENGTH(vec)), 0) + COUNT(*) * 50 FROM faces)
            + (SELECT COUNT(*) * 40 FROM face_scans)
            + (SELECT COALESCE(SUM(LENGTH(text) * 2), 0) + COUNT(*) * 40 FROM photo_text) AS n`
    ).get() as { n: number }
    return r.n
  }

  // ---- Text in photos ------------------------------------------------------------------------

  /** Photos (not videos) not read for text by this model since they last changed, newest first. */
  textQueue(model: string, limit: number): ThumbSource[] {
    return (this.stmt(
      `SELECT m.id, m.path, m.kind, m.size, m.mtime_ms, m.orientation, m.duration_sec FROM media m
       LEFT JOIN photo_text t ON t.media_id = m.id
       WHERE m.kind = 'photo' AND (t.media_id IS NULL OR t.model != ? OR t.source != ${SOURCE_SQL})
       ORDER BY m.sort_key DESC, m.id DESC LIMIT ?`
    ).all(model, limit) as { id: number; path: string; kind: 'photo' | 'video'; size: number; mtime_ms: number; orientation: number; duration_sec: number | null }[])
      .map((r) => ({ id: r.id, path: r.path, kind: r.kind, size: r.size, mtimeMs: r.mtime_ms, orientation: r.orientation, durationSec: r.duration_sec }))
  }

  /** Records the text read in each photo ('' for none, or unreadable), replacing earlier results. */
  saveText(model: string, rows: { src: ThumbSource; text: string }[]) {
    const put = this.stmt(
      'INSERT OR REPLACE INTO photo_text (media_id, model, source, text, text_key) SELECT id, ?, ?, ?, ? FROM media WHERE id = ?'
    )
    this.transaction(() => {
      for (const { src, text } of rows) put.run(model, sourceKey(src.size, src.mtimeMs), text, foldText(text), src.id)
    })
  }

  /** Photos read for text by this model, out of all photos, and how many had text. */
  textCounts(model: string): { done: number; total: number; withText: number } {
    const r = this.stmt(
      `SELECT COUNT(*) AS total, COUNT(t.media_id) AS done, COUNT(CASE WHEN t.text != '' THEN 1 END) AS withText FROM media m
       LEFT JOIN photo_text t ON t.media_id = m.id AND t.model = ? AND t.source = ${SOURCE_SQL}
       WHERE m.kind = 'photo'`
    ).get(model) as { total: number; done: number; withText: number }
    return { done: r.done, total: r.total, withText: r.withText }
  }

  /** Deletes all text read in photos (Clear AI data). */
  clearText() {
    this.db.exec('DELETE FROM photo_text')
  }

  // ---- Faces ---------------------------------------------------------------------------------

  /** Photos (not videos) not looked at for faces by this model since they last changed, newest first. */
  faceQueue(model: string, limit: number): ThumbSource[] {
    return (this.stmt(
      `SELECT m.id, m.path, m.kind, m.size, m.mtime_ms, m.orientation, m.duration_sec FROM media m
       LEFT JOIN face_scans s ON s.media_id = m.id
       WHERE m.kind = 'photo' AND (s.media_id IS NULL OR s.model != ? OR s.source != ${SOURCE_SQL})
       ORDER BY m.sort_key DESC, m.id DESC LIMIT ?`
    ).all(model, limit) as { id: number; path: string; kind: 'photo' | 'video'; size: number; mtime_ms: number; orientation: number; duration_sec: number | null }[])
      .map((r) => ({ id: r.id, path: r.path, kind: r.kind, size: r.size, mtimeMs: r.mtime_ms, orientation: r.orientation, durationSec: r.duration_sec }))
  }

  /**
   * Records what was found in each photo (an empty list: no faces, or unreadable), replacing earlier results.
   * A face found where one was before keeps who it is (and who it isn't), so names, merges and fixes
   * stay when a photo is looked at again.
   */
  saveFaces(model: string, rows: { src: ThumbSource; faces: StoredFace[] }[]) {
    const scan = this.stmt('INSERT OR REPLACE INTO face_scans (media_id, model, source) SELECT id, ?, ? FROM media WHERE id = ?')
    const before = this.stmt('SELECT x, y, w, h, person_id, not_person FROM faces WHERE media_id = ?')
    const drop = this.stmt('DELETE FROM faces WHERE media_id = ?')
    const put = this.stmt(
      `INSERT INTO faces (media_id, x, y, w, h, score, vec, person_id, not_person)
       SELECT id, ?, ?, ?, ?, ?, ?, (SELECT id FROM people WHERE id = ?), ? FROM media WHERE id = ?`
    )
    this.transaction(() => {
      for (const { src, faces } of rows) {
        scan.run(model, sourceKey(src.size, src.mtimeMs), src.id)
        const old = before.all(src.id) as { x: number; y: number; w: number; h: number; person_id: number | null; not_person: number | null }[]
        drop.run(src.id)
        for (const f of faces) {
          const same = sameFace(f, old)
          put.run(f.x, f.y, f.w, f.h, f.score, f.vec, same?.person_id ?? null, same?.not_person ?? null, src.id)
        }
      }
    })
  }

  /** Photos looked at for faces by this model, out of all photos, and faces found. */
  faceCounts(model: string): { done: number; total: number; faces: number } {
    const r = this.stmt(
      `SELECT COUNT(*) AS total, COUNT(s.media_id) AS done, (SELECT COUNT(*) FROM faces) AS faces FROM media m
       LEFT JOIN face_scans s ON s.media_id = m.id AND s.model = ? AND s.source = ${SOURCE_SQL}
       WHERE m.kind = 'photo'`
    ).get(model) as { total: number; done: number; faces: number }
    return { done: r.done, total: r.total, faces: r.faces }
  }

  /** The faces found in a photo, biggest first. */
  facesIn(mediaId: number): (StoredFace & { id: number })[] {
    return this.stmt('SELECT id, x, y, w, h, score, vec FROM faces WHERE media_id = ? ORDER BY w * h DESC').all(mediaId) as unknown as (StoredFace & { id: number })[]
  }

  /** Deletes everything about faces, people included (faces turned off, or Clear AI data). */
  clearFaces() {
    this.db.exec('DELETE FROM faces; DELETE FROM face_scans; DELETE FROM people;')
  }

  // ---- People --------------------------------------------------------------------------------

  /**
   * Puts faces not yet with anyone with a person (see shared/people.ts), newest photos first.
   * People left without faces (their photos changed or went) and without a name are removed.
   * Returns how many faces were grouped.
   */
  groupFaces(limit = 2000): number {
    const faces = (this.stmt(
      `SELECT f.id, f.vec, f.not_person FROM faces f JOIN media m ON m.id = f.media_id
       WHERE f.person_id IS NULL ORDER BY m.sort_key DESC, m.id DESC, f.id LIMIT ?`
    ).all(limit) as { id: number; vec: Uint8Array; not_person: number | null }[]).map((f) => ({ id: f.id, vec: dequantize(f.vec), not: f.not_person }))
    this.transaction(() => {
      this.db.exec(
        `DELETE FROM people WHERE name IS NULL AND NOT EXISTS (SELECT 1 FROM faces WHERE person_id = people.id)`
      )
      if (!faces.length) return
      const people = (this.stmt('SELECT id, sum, count FROM people').all() as { id: number; sum: Uint8Array; count: number }[])
        .map((p) => ({ id: p.id, sum: unpackSum(p.sum), count: p.count }))
      const g = groupFaces(people, faces)
      const setPerson = this.stmt('UPDATE faces SET person_id = ? WHERE id = ?')
      const update = this.stmt('UPDATE people SET sum = ?, count = ? WHERE id = ?')
      const create = this.stmt('INSERT INTO people (sum, count) VALUES (?, ?)')
      for (const [face, person] of g.joined) setPerson.run(person, face)
      for (const p of g.updated) update.run(packSum(p.sum), p.count, p.id)
      for (const p of g.created) {
        const id = Number(create.run(packSum(p.sum), p.faces.length).lastInsertRowid)
        for (const face of p.faces) setPerson.run(id, face)
      }
    })
    return faces.length
  }

  /** People worth showing (MIN_FACES_SHOWN faces, or named), most photos first. */
  people(): Person[] {
    return this.stmt(
      `SELECT p.id, p.name, COUNT(DISTINCT f.media_id) AS photos,
         (SELECT c.id FROM faces c WHERE c.person_id = p.id ORDER BY c.score * c.w * c.h DESC, c.id LIMIT 1) AS faceId
       FROM people p JOIN faces f ON f.person_id = p.id
       GROUP BY p.id
       HAVING p.name IS NOT NULL OR COUNT(f.id) >= ?
       ORDER BY photos DESC, p.id`
    ).all(MIN_FACES_SHOWN) as unknown as Person[]
  }

  person(id: number): Person | null {
    return this.people().find((p) => p.id === id) ?? null
  }

  /** Named people, for finding names in search text. */
  private namedPeople(): { id: number; name: string }[] {
    return this.stmt('SELECT id, name FROM people WHERE name IS NOT NULL').all() as { id: number; name: string }[]
  }

  /** The person with this name (any case or accents), if any. */
  private personNamed(name: string): number | null {
    const key = foldText(name.trim())
    return this.namedPeople().find((p) => foldText(p.name) === key)?.id ?? null
  }

  /**
   * Names a person (null or empty: no name). A name another person already has means they are the
   * same person: they are merged. Returns the person's id afterwards, or null if there's no such person.
   */
  renamePerson(id: number, name: string | null): number | null {
    if (!this.stmt('SELECT 1 FROM people WHERE id = ?').get(id)) return null
    const clean = name?.replace(/\s+/g, ' ').trim().slice(0, 100) || null
    const other = clean ? this.personNamed(clean) : null
    if (other !== null && other !== id) {
      this.mergePeople(other, [id])
      return other
    }
    this.stmt('UPDATE people SET name = ? WHERE id = ?').run(clean, id)
    return id
  }

  /** Puts people together: their faces go to `into`, which keeps its name (or takes theirs). */
  mergePeople(into: number, from: number[]) {
    const others = from.filter((id) => id !== into)
    if (!others.length || !this.stmt('SELECT 1 FROM people WHERE id = ?').get(into)) return
    this.transaction(() => {
      for (const id of others) {
        const p = this.stmt('SELECT name FROM people WHERE id = ?').get(id) as { name: string | null } | undefined
        if (!p) continue
        this.stmt('UPDATE faces SET person_id = ? WHERE person_id = ?').run(into, id)
        this.stmt('UPDATE faces SET not_person = ? WHERE not_person = ?').run(into, id)
        this.stmt('UPDATE people SET name = COALESCE(name, ?) WHERE id = ?').run(p.name, into)
        this.stmt('DELETE FROM people WHERE id = ?').run(id)
      }
      // Faces once taken from one of them are theirs again if the user says they're all one person.
      this.stmt('UPDATE faces SET not_person = NULL WHERE person_id = ? AND not_person = ?').run(into, into)
      this.resum(into)
    })
  }

  /** "Not this person": takes the person's faces in these photos away from them, for good. */
  removeFromPerson(personId: number, mediaIds: number[]) {
    this.transaction(() => {
      const take = this.stmt('UPDATE faces SET person_id = NULL, not_person = ? WHERE person_id = ? AND media_id = ?')
      for (const id of mediaIds) take.run(personId, personId, id)
      this.resum(personId)
    })
  }

  /**
   * Moves the person's faces in these photos to the person with this name, or to a new person
   * with it (splitting a person in two). Returns the person they went to, or null if nothing moved.
   */
  moveToPerson(personId: number, mediaIds: number[], name: string): number | null {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 100)
    if (!clean || !this.stmt('SELECT 1 FROM people WHERE id = ?').get(personId)) return null
    const existing = this.personNamed(clean)
    if (existing === personId) return personId
    let to: number | null = existing
    this.transaction(() => {
      const target = existing ?? Number(this.stmt('INSERT INTO people (name, sum, count) VALUES (?, ?, 0)').run(clean, new Uint8Array(0)).lastInsertRowid)
      const move = this.stmt('UPDATE faces SET person_id = ?, not_person = ? WHERE person_id = ? AND media_id = ?')
      let moved = 0
      for (const id of mediaIds) moved += Number(move.run(target, personId, personId, id).changes)
      if (!moved) {
        if (existing === null) this.stmt('DELETE FROM people WHERE id = ?').run(target)
        to = null
        return
      }
      to = target
      this.resum(personId)
      this.resum(target)
    })
    return to
  }

  /** Works a person's average face out again from the faces they have now (kept as it was if none). */
  private resum(personId: number) {
    const vecs = this.stmt('SELECT vec FROM faces WHERE person_id = ?').all(personId) as { vec: Uint8Array }[]
    if (!vecs.length) return
    let sum: Float32Array | null = null
    for (const { vec } of vecs) {
      const v = dequantize(vec)
      sum ??= new Float32Array(v.length)
      for (let i = 0; i < v.length; i++) sum[i] += v[i]
    }
    this.stmt('UPDATE people SET sum = ?, count = ? WHERE id = ?').run(packSum(sum!), vecs.length, personId)
  }

  /** Takes named people out of the search text and filters by them instead: "Mom at the beach". */
  withPeople(query: LibraryQuery): LibraryQuery {
    if (!query.text) return query
    const found = findPeople(query.text, this.namedPeople())
    if (!found.ids.length) return query
    return { ...query, text: found.rest || undefined, personIds: found.ids }
  }

  /** Where a face is, for its picture: the photo and the box (fractions of the photo). */
  faceBox(faceId: number): { src: ThumbSource; x: number; y: number; w: number; h: number } | null {
    const r = this.stmt('SELECT media_id, x, y, w, h FROM faces WHERE id = ?').get(faceId) as
      | { media_id: number; x: number; y: number; w: number; h: number }
      | undefined
    const src = r ? this.thumbSource(r.media_id) : null
    return r && src ? { src, x: r.x, y: r.y, w: r.w, h: r.h } : null
  }

  /** Deletes the AI index (Settings → Clear AI data). */
  clearEmbeddings() {
    this.db.exec('DELETE FROM embeddings')
  }

  thumbSource(id: number): ThumbSource | null {
    const r = this.stmt('SELECT id, path, kind, size, mtime_ms, orientation, duration_sec FROM media WHERE id = ?').get(id) as
      | { id: number; path: string; kind: 'photo' | 'video'; size: number; mtime_ms: number; orientation: number; duration_sec: number | null }
      | undefined
    return r
      ? { id: r.id, path: r.path, kind: r.kind, size: r.size, mtimeMs: r.mtime_ms, orientation: r.orientation, durationSec: r.duration_sec }
      : null
  }

  close() {
    this.db.close()
  }
}
