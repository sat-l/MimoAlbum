import { app } from 'electron'
import log from 'electron-log/main'
import { autoUpdater } from 'electron-updater'
import type { SettingsStore } from './settings-store'

/** Checks GitHub Releases for updates. Beta channel users also get pre-releases. */
export function initAutoUpdates(settings: SettingsStore) {
  if (!app.isPackaged || process.env.MIMO_DISABLE_UPDATES === '1') return
  autoUpdater.logger = log
  autoUpdater.allowPrerelease = settings.get().updates.channel === 'beta'
  autoUpdater.checkForUpdatesAndNotify().catch((err) => log.warn('update check failed', err))
}
