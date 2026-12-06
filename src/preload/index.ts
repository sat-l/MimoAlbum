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
  track: (name, props) => ipcRenderer.send(IPC.trackEvent, name, props),
  library: {
    folders: () => ipcRenderer.invoke(IPC.libraryFolders),
    addFolder: () => ipcRenderer.invoke(IPC.libraryAddFolder),
    removeFolder: (id) => ipcRenderer.invoke(IPC.libraryRemoveFolder, id),
    stats: () => ipcRenderer.invoke(IPC.libraryStats),
    list: (offset, limit) => ipcRenderer.invoke(IPC.libraryList, offset, limit),
    timeline: () => ipcRenderer.invoke(IPC.libraryTimeline),
    item: (id) => ipcRenderer.invoke(IPC.libraryItem, id),
    showInFolder: (id) => ipcRenderer.invoke(IPC.libraryShowInFolder, id),
    cancelScan: () => ipcRenderer.invoke(IPC.libraryCancel),
    rescan: () => ipcRenderer.invoke(IPC.libraryRescan),
    onProgress: (cb) => subscribe(IPC.libraryProgress, cb),
    onChanged: (cb) => subscribe(IPC.libraryChanged, cb)
  }
}

contextBridge.exposeInMainWorld('mimo', api)
