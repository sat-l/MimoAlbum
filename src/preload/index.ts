import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type MimoApi } from '@shared/ipc'

const api: MimoApi = {
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch),
  getAppInfo: () => ipcRenderer.invoke(IPC.getAppInfo),
  track: (name, props) => ipcRenderer.send(IPC.trackEvent, name, props)
}

contextBridge.exposeInMainWorld('mimo', api)
