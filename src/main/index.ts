import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import log from 'electron-log/main'
import { IPC, type AppInfo } from '@shared/ipc'
import { SettingsStore } from './settings-store'
import { initTelemetry } from './telemetry'
import { initCrashReporting } from './crash'
import { initAutoUpdates } from './updater'

// Tests point the app at a throwaway profile.
if (process.env.MIMO_USER_DATA_DIR) app.setPath('userData', process.env.MIMO_USER_DATA_DIR)

log.initialize()
const settings = new SettingsStore(app.getPath('userData'))
initCrashReporting(settings)
const telemetry = initTelemetry(settings, app.getVersion())

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 560,
    title: 'MimoAlbum',
    show: false,
    backgroundColor: '#111317',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win.show())
  // Open external links in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

ipcMain.handle(IPC.getSettings, () => settings.get())
ipcMain.handle(IPC.updateSettings, (_e, patch: unknown) => settings.update(patch))
ipcMain.handle(IPC.getAppInfo, (): AppInfo => ({
  name: app.getName(),
  version: app.getVersion(),
  platform: process.platform
}))
ipcMain.on(IPC.trackEvent, (_e, name: unknown, props: unknown) => {
  if (typeof name === 'string') telemetry.track(name, typeof props === 'object' && props ? (props as Record<string, unknown>) : {})
})

app.whenReady().then(() => {
  createWindow()
  telemetry.track('app.started')
  initAutoUpdates(settings)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
