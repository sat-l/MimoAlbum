import type { Settings } from './settings'
import type { LibraryFolder, LibraryStats, MediaSummary, ScanProgress, TimelineEntry } from './library'

export const IPC = {
  getSettings: 'settings:get',
  updateSettings: 'settings:update',
  getAppInfo: 'app:info',
  trackEvent: 'telemetry:track',
  libraryFolders: 'library:folders',
  libraryAddFolder: 'library:add-folder',
  libraryRemoveFolder: 'library:remove-folder',
  libraryStats: 'library:stats',
  libraryList: 'library:list',
  libraryTimeline: 'library:timeline',
  libraryCancel: 'library:cancel',
  libraryRescan: 'library:rescan',
  // Events from main to the UI
  libraryProgress: 'library:progress',
  libraryChanged: 'library:changed'
} as const

/** URL of an item's thumbnail, served by the main process. */
export const thumbUrl = (id: number) => `mimo-thumb://item/${id}`

export interface AppInfo {
  name: string
  version: string
  platform: string
}

/** The API the preload script exposes to the renderer as window.mimo. */
export interface MimoApi {
  getSettings(): Promise<Settings>
  updateSettings(patch: unknown): Promise<Settings>
  getAppInfo(): Promise<AppInfo>
  track(name: string, props?: Record<string, string | number | boolean>): void
  library: {
    folders(): Promise<LibraryFolder[]>
    /** Opens the folder picker. Resolves to the folders list, or null if the user cancelled. */
    addFolder(): Promise<LibraryFolder[] | null>
    removeFolder(id: number): Promise<LibraryFolder[]>
    stats(): Promise<LibraryStats>
    list(offset: number, limit: number): Promise<MediaSummary[]>
    timeline(): Promise<TimelineEntry[]>
    cancelScan(): Promise<void>
    rescan(): Promise<void>
    /** Subscribe to scan progress. Returns an unsubscribe function. */
    onProgress(cb: (p: ScanProgress) => void): () => void
    /** Fires when items or folders change. Returns an unsubscribe function. */
    onChanged(cb: () => void): () => void
  }
}
