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
