import { randomUUID } from 'node:crypto'
import log from 'electron-log/main'
import { createTelemetry, type TelemetrySink } from '@shared/telemetry'
import type { SettingsStore } from './settings-store'

/**
 * v0.x has no backend, so opted-in events are written to a local log file only.
 * Swap this sink for Application Insights (or similar) once a backend is chosen.
 */
const localSink: TelemetrySink = {
  send(event) {
    log.info('[telemetry]', JSON.stringify(event))
  }
}

export function initTelemetry(settings: SettingsStore, appVersion: string) {
  return createTelemetry({
    isEnabled: () => settings.get().telemetry.usage,
    sink: localSink,
    appVersion,
    sessionId: randomUUID()
  })
}
