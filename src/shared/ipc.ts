import type { Settings } from './settings'
import type { LibraryFolder, LibraryStats, MediaSummary, ScanProgress } from './library'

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
  libraryCancel: 'library:cancel',
  libraryRescan: 'library:rescan',
  // Events from main to the UI
  libraryProgress: 'library:progress',
  libraryChanged: 'library:changed'
} as const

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
    cancelScan(): Promise<void>
    rescan(): Promise<void>
    /** Subscribe to scan progress. Returns an unsubscribe function. */
    onProgress(cb: (p: ScanProgress) => void): () => void
    /** Fires when items or folders change. Returns an unsubscribe function. */
    onChanged(cb: () => void): () => void
  }
}
