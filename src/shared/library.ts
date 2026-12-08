import type { MediaKind } from './media'

export interface LibraryFolder {
  id: number
  path: string
  addedAt: string
  itemCount: number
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

/** Which part of the library the grid shows. */
export type LibraryFilter =
  | { type: 'all' }
  | { type: 'favorites' }
  | { type: 'album'; id: number }
  | { type: 'tag'; id: number }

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
}
