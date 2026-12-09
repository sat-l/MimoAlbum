import type { MediaKind } from './media'

export interface LibraryFolder {
  id: number
  path: string
  addedAt: string
  itemCount: number
  /** Set when the last scan couldn't read the folder. Its items stay in the library meanwhile. */
  problem?: FolderProblem
}

/** Why a folder can't be read. */
export type FolderProblem = 'missing' | 'no-permission' | 'not-a-folder' | 'unreadable'

/** Thrown when a folder can't be imported or scanned. */
export class FolderError extends Error {
  constructor(readonly problem: FolderProblem, readonly path: string) {
    super(`${folderProblemText(problem)}: ${path}`)
  }
}

/** Maps a file-system error (ENOENT, EACCES, ...) to a FolderProblem. */
export function folderProblem(err: unknown): FolderProblem {
  if (err instanceof FolderError) return err.problem
  const code = (err as { code?: unknown } | null)?.code
  if (code === 'ENOENT' || code === 'ENODEV' || code === 'ENXIO' || code === 'EHOSTDOWN' || code === 'ENETUNREACH') return 'missing'
  if (code === 'EACCES' || code === 'EPERM') return 'no-permission'
  if (code === 'ENOTDIR') return 'not-a-folder'
  return 'unreadable'
}

export function folderProblemText(p: FolderProblem): string {
  switch (p) {
    case 'missing': return 'Folder not found. The drive may be unplugged, or the folder was moved or renamed'
    case 'no-permission': return 'MimoAlbum doesn’t have permission to read this folder'
    case 'not-a-folder': return 'This is a file, not a folder'
    default: return 'This folder couldn’t be read'
  }
}

/** Result of "Import folder…": the folders now in the library, and any picks that failed. */
export interface AddFoldersResult {
  folders: LibraryFolder[]
  failed: { path: string; problem: FolderProblem }[]
}

export interface LibraryStats {
  photos: number
  videos: number
  folders: number
}

export interface MediaSummary {
  id: number
  path: string
  kind: MediaKind
  capturedAt: string
  width: number | null
  height: number | null
}

export type ScanPhase = 'discovering' | 'reading' | 'done' | 'cancelled' | 'error'

export interface ScanProgress {
  folderId: number
  folderPath: string
  phase: ScanPhase
  /** Files whose metadata has been read so far, out of `total` that need reading. */
  done: number
  total: number
  added: number
  updated: number
  removed: number
  moved: number
  error?: string
}

export interface ScanSummary {
  added: number
  updated: number
  removed: number
  moved: number
  unchanged: number
}

/**
 * Compact list of every item for the grid, newest first: [id, kind, month, durationSec].
 * kind is 'p' (photo) or 'v' (video); month is "YYYY-MM" in the photo's own local time.
 */
export type TimelineEntry = [id: number, kind: 'p' | 'v', month: string, durationSec: number | null, favorite: 0 | 1]

/**
 * The timeline in columns of typed arrays, for sending between processes. Copying typed arrays is
 * about 40x faster than copying 50,000 small arrays. Build with packTimeline, read with unpackTimeline.
 */
export interface PackedTimeline {
  ids: Int32Array
  /** Bit 0: video. Bit 1: favorite. */
  flags: Uint8Array
  /** Index into months. */
  month: Uint16Array
  months: string[]
  /** NaN when there is no duration. */
  duration: Float64Array
  /** Best match first (a search by meaning) rather than newest first. */
  ranked?: boolean
}

/** The month of every item in ranked results: they show under one heading, not by date. */
export const BEST_MATCHES = 'best'

/** The rows at these positions, in this order. */
export function pickTimeline(p: PackedTimeline, rows: number[], ranked: boolean): PackedTimeline {
  const n = rows.length
  const out: PackedTimeline = {
    ids: new Int32Array(n), flags: new Uint8Array(n), month: new Uint16Array(n), months: p.months, duration: new Float64Array(n), ranked
  }
  rows.forEach((r, i) => {
    out.ids[i] = p.ids[r]
    out.flags[i] = p.flags[r]
    out.month[i] = p.month[r]
    out.duration[i] = p.duration[r]
  })
  return out
}

/** Packs rows of [id, isVideo, month, durationSec, favorite], as they come from the database. */
export function packTimeline(rows: readonly (readonly unknown[])[]): PackedTimeline {
  const n = rows.length
  const out: PackedTimeline = {
    ids: new Int32Array(n), flags: new Uint8Array(n), month: new Uint16Array(n), months: [], duration: new Float64Array(n)
  }
  const monthIndex = new Map<string, number>()
  for (let i = 0; i < n; i++) {
    const [id, video, month, duration, favorite] = rows[i]
    out.ids[i] = id as number
    out.flags[i] = (video ? 1 : 0) | (favorite ? 2 : 0)
    const m = String(month ?? '')
    let mi = monthIndex.get(m)
    if (mi === undefined) {
      mi = out.months.length
      monthIndex.set(m, mi)
      out.months.push(m)
    }
    out.month[i] = mi
    out.duration[i] = typeof duration === 'number' ? duration : NaN
  }
  return out
}

export function unpackTimeline(p: PackedTimeline): TimelineEntry[] {
  const n = p.ids.length
  const out = new Array<TimelineEntry>(n)
  for (let i = 0; i < n; i++) {
    const d = p.duration[i]
    const month = p.ranked ? BEST_MATCHES : p.months[p.month[i]]
    out[i] = [p.ids[i], p.flags[i] & 1 ? 'v' : 'p', month, Number.isNaN(d) ? null : d, p.flags[i] & 2 ? 1 : 0]
  }
  return out
}

/** A person: faces grouped by who they are. */
export interface Person {
  id: number
  /** null until the user names them. */
  name: string | null
  /** Photos they are in. */
  photos: number
  /** Their clearest face, for their picture (faceUrl). */
  faceId: number
}

/** Which part of the library the grid shows. */
export type LibraryFilter =
  | { type: 'all' }
  | { type: 'favorites' }
  | { type: 'album'; id: number }
  | { type: 'tag'; id: number }
  /** Photos of one person (faces, #28). */
  | { type: 'person'; id: number }

export interface Album {
  id: number
  name: string
  count: number
  /** Item shown as the album's cover (most recent), or null when empty. */
  coverId: number | null
}

export interface Tag {
  id: number
  name: string
  count: number
}

/** Album and tag names: trimmed, 1-100 characters. Returns the clean name or null if invalid. */
export function cleanName(name: unknown, max = 100): string | null {
  if (typeof name !== 'string') return null
  const n = name.replace(/\s+/g, ' ').trim()
  return n.length >= 1 && n.length <= max ? n : null
}

/** Everything the viewer's info panel shows about one item. */
export interface MediaDetail {
  id: number
  name: string
  folder: string
  kind: MediaKind
  width: number | null
  height: number | null
  capturedAt: string
  capturedAtSource: 'exif' | 'video' | 'file'
  hasTimeZone: boolean
  make: string | null
  model: string | null
  gps: { lat: number; lon: number; alt: number | null } | null
  /** Nearest known place to the GPS position ("Paris, Île-de-France, France"), if any. */
  place: string | null
  durationSec: number | null
  size: number
  favorite: boolean
  tags: Tag[]
  albums: { id: number; name: string }[]
  /** Text read in the photo by AI (#29), one line per row; null if none or not read yet. */
  text: string | null
}
