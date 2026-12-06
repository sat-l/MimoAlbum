import type { Settings } from './settings'

export const IPC = {
  getSettings: 'settings:get',
  updateSettings: 'settings:update',
  getAppInfo: 'app:info',
  trackEvent: 'telemetry:track'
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
}
