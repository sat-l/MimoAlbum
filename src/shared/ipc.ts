import type { Settings } from './settings'
import type { AiDiskUsage, AiStatus } from './ai'
import type { AddFoldersResult, Album, LibraryFilter, LibraryFolder, LibraryStats, MediaDetail, MediaSummary, PackedTimeline, Person, ScanProgress, Tag } from './library'
import type { Camera, LibraryQuery } from './query'

export const IPC = {
  getSettings: 'settings:get',
  updateSettings: 'settings:update',
  getAppInfo: 'app:info',
  copyText: 'app:copy-text',
  trackEvent: 'telemetry:track',
  libraryFolders: 'library:folders',
  libraryAddFolder: 'library:add-folder',
  libraryRemoveFolder: 'library:remove-folder',
  libraryStats: 'library:stats',
  libraryList: 'library:list',
  libraryTimeline: 'library:timeline',
  libraryCameras: 'library:cameras',
  libraryItem: 'library:item',
  albumsList: 'albums:list',
  albumsCreate: 'albums:create',
  albumsRename: 'albums:rename',
  albumsDelete: 'albums:delete',
  albumsAdd: 'albums:add',
  albumsRemove: 'albums:remove',
  tagsList: 'tags:list',
  tagsAdd: 'tags:add',
  tagsRemove: 'tags:remove',
  itemsFavorite: 'items:favorite',
  libraryShowInFolder: 'library:show-in-folder',
  libraryCancel: 'library:cancel',
  libraryRescan: 'library:rescan',
  aiStatus: 'ai:status',
  aiSetEnabled: 'ai:set-enabled',
  aiRetry: 'ai:retry',
  aiStatusChanged: 'ai:status-changed',
  aiSetIndexPaused: 'ai:set-index-paused',
  aiActivity: 'ai:activity',
  aiSetFaces: 'ai:set-faces',
  aiDiskUsage: 'ai:disk-usage',
  aiClearData: 'ai:clear-data',
  peopleList: 'people:list',
  peopleChanged: 'people:changed',
  peopleRename: 'people:rename',
  peopleMerge: 'people:merge',
  peopleRemove: 'people:remove',
  peopleMove: 'people:move',
  // Events from main to the UI
  libraryProgress: 'library:progress',
  libraryChanged: 'library:changed'
} as const

/** URL of an item's thumbnail, served by the main process. */
export const thumbUrl = (id: number) => `mimo-thumb://item/${id}`

/** URL of an item's full-size photo (or a large preview for HEIC/RAW/TIFF) or its video file. */
export const mediaUrl = (id: number) => `mimo-media://item/${id}`

/** URL of a face's picture (a square around the face). */
export const faceUrl = (faceId: number) => `mimo-thumb://face/${faceId}`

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
  /** Puts text on the clipboard (the sandboxed UI can't reach it directly). */
  copyText(text: string): Promise<void>
  track(name: string, props?: Record<string, string | number | boolean>): void
  library: {
    folders(): Promise<LibraryFolder[]>
    /** Opens the folder picker. Resolves to the folders list and any picks that failed, or null if cancelled. */
    addFolder(): Promise<AddFoldersResult | null>
    removeFolder(id: number): Promise<LibraryFolder[]>
    stats(): Promise<LibraryStats>
    list(offset: number, limit: number): Promise<MediaSummary[]>
    /** Item ids for a view, narrowed by search/filters. */
    timeline(filter?: LibraryFilter, query?: LibraryQuery): Promise<PackedTimeline>
    cameras(): Promise<Camera[]>
    item(id: number): Promise<MediaDetail | null>
    /** Opens the file's folder in Explorer with the file selected. */
    showInFolder(id: number): Promise<void>
    cancelScan(): Promise<void>
    rescan(): Promise<void>
    setFavorite(ids: number[], favorite: boolean): Promise<void>
    /** Subscribe to scan progress. Returns an unsubscribe function. */
    onProgress(cb: (p: ScanProgress) => void): () => void
    /** Fires when items or folders change. Returns an unsubscribe function. */
    onChanged(cb: () => void): () => void
  }
  albums: {
    list(): Promise<Album[]>
    /** Resolves to the album, or null if the name is invalid. An existing album with that name is reused. */
    create(name: string): Promise<Album | null>
    /** Resolves to false if the name is invalid or used by another album. */
    rename(id: number, name: string): Promise<boolean>
    delete(id: number): Promise<void>
    add(albumId: number, ids: number[]): Promise<void>
    remove(albumId: number, ids: number[]): Promise<void>
  }
  ai: {
    status(): Promise<AiStatus>
    /** Turns AI on (starting the model download if needed) or off. */
    setEnabled(on: boolean): Promise<AiStatus>
    /** Tries the model download again after an error. */
    retry(): Promise<void>
    /** Pauses or resumes background indexing (remembered across restarts). */
    setIndexPaused(paused: boolean): Promise<void>
    /** Turns face recognition on or off. */
    setFaces(on: boolean): Promise<AiStatus>
    /** Disk space used by the model and by what AI learned about the library. */
    diskUsage(): Promise<AiDiskUsage>
    /** Deletes what AI learned (search index, faces, text found); with the model too, AI turns off. */
    clearData(withModel: boolean): Promise<AiStatus>
    /** Tells AI the user is scrolling or viewing, so indexing holds off for a moment. */
    activity(): void
    /** Fires when the AI status or download progress changes. Returns an unsubscribe function. */
    onStatus(cb: (s: AiStatus) => void): () => void
  }
  people: {
    /** People worth showing, most photos first. */
    list(): Promise<Person[]>
    /** Names a person (null: no name). A name someone else has merges the two. Resolves to the person's id after. */
    rename(id: number, name: string | null): Promise<number | null>
    /** Puts people together into `into`. */
    merge(into: number, from: number[]): Promise<void>
    /** "Not this person": takes their faces in these photos away from them. */
    remove(personId: number, mediaIds: number[]): Promise<void>
    /** Moves their faces in these photos to the person with this name (new if nobody has it). Resolves to that person's id. */
    move(personId: number, mediaIds: number[], name: string): Promise<number | null>
    /** Fires when faces were grouped, or face data was deleted. Returns an unsubscribe function. */
    onChanged(cb: () => void): () => void
  }
  tags: {
    list(): Promise<Tag[]>
    add(ids: number[], name: string): Promise<Tag | null>
    remove(ids: number[], tagId: number): Promise<void>
  }
}
