import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type MimoApi } from '@shared/ipc'

function subscribe<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as T))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: MimoApi = {
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch),
  getAppInfo: () => ipcRenderer.invoke(IPC.getAppInfo),
  copyText: (text) => ipcRenderer.invoke(IPC.copyText, text),
  track: (name, props) => ipcRenderer.send(IPC.trackEvent, name, props),
  library: {
    folders: () => ipcRenderer.invoke(IPC.libraryFolders),
    addFolder: () => ipcRenderer.invoke(IPC.libraryAddFolder),
    removeFolder: (id) => ipcRenderer.invoke(IPC.libraryRemoveFolder, id),
    stats: () => ipcRenderer.invoke(IPC.libraryStats),
    list: (offset, limit) => ipcRenderer.invoke(IPC.libraryList, offset, limit),
    timeline: (filter, query) => ipcRenderer.invoke(IPC.libraryTimeline, filter, query),
    cameras: () => ipcRenderer.invoke(IPC.libraryCameras),
    setFavorite: (ids, favorite) => ipcRenderer.invoke(IPC.itemsFavorite, ids, favorite),
    item: (id) => ipcRenderer.invoke(IPC.libraryItem, id),
    showInFolder: (id) => ipcRenderer.invoke(IPC.libraryShowInFolder, id),
    cancelScan: () => ipcRenderer.invoke(IPC.libraryCancel),
    rescan: () => ipcRenderer.invoke(IPC.libraryRescan),
    onProgress: (cb) => subscribe(IPC.libraryProgress, cb),
    onChanged: (cb) => subscribe(IPC.libraryChanged, cb)
  },
  albums: {
    list: () => ipcRenderer.invoke(IPC.albumsList),
    create: (name) => ipcRenderer.invoke(IPC.albumsCreate, name),
    rename: (id, name) => ipcRenderer.invoke(IPC.albumsRename, id, name),
    delete: (id) => ipcRenderer.invoke(IPC.albumsDelete, id),
    add: (albumId, ids) => ipcRenderer.invoke(IPC.albumsAdd, albumId, ids),
    remove: (albumId, ids) => ipcRenderer.invoke(IPC.albumsRemove, albumId, ids)
  },
  people: {
    list: () => ipcRenderer.invoke(IPC.peopleList),
    rename: (id, name) => ipcRenderer.invoke(IPC.peopleRename, id, name),
    merge: (into, from) => ipcRenderer.invoke(IPC.peopleMerge, into, from),
    remove: (personId, mediaIds) => ipcRenderer.invoke(IPC.peopleRemove, personId, mediaIds),
    move: (personId, mediaIds, name) => ipcRenderer.invoke(IPC.peopleMove, personId, mediaIds, name),
    onChanged: (cb) => subscribe(IPC.peopleChanged, cb)
  },
  ai: {
    status: () => ipcRenderer.invoke(IPC.aiStatus),
    setEnabled: (on) => ipcRenderer.invoke(IPC.aiSetEnabled, on),
    retry: () => ipcRenderer.invoke(IPC.aiRetry),
    setIndexPaused: (paused) => ipcRenderer.invoke(IPC.aiSetIndexPaused, paused),
    setFaces: (on) => ipcRenderer.invoke(IPC.aiSetFaces, on),
    diskUsage: () => ipcRenderer.invoke(IPC.aiDiskUsage),
    clearData: (withModel) => ipcRenderer.invoke(IPC.aiClearData, withModel),
    activity: () => ipcRenderer.send(IPC.aiActivity),
    onStatus: (cb) => subscribe(IPC.aiStatusChanged, cb)
  },
  tags: {
    list: () => ipcRenderer.invoke(IPC.tagsList),
    add: (ids, name) => ipcRenderer.invoke(IPC.tagsAdd, ids, name),
    remove: (ids, tagId) => ipcRenderer.invoke(IPC.tagsRemove, ids, tagId)
  }
}

contextBridge.exposeInMainWorld('mimo', api)
