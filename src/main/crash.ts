import { app, crashReporter } from 'electron'
import log from 'electron-log/main'
import type { SettingsStore } from './settings-store'

/**
 * Native crash dumps are always kept locally (in the crashDumps folder) and never
 * uploaded in v0.x. JS errors are logged; once crashReports is opted in and a
 * backend exists, this is where they get sent.
 */
export function initCrashReporting(settings: SettingsStore) {
  crashReporter.start({ uploadToServer: false })
  const report = (kind: string, err: unknown) => {
    log.error(`[${kind}]`, err)
    if (settings.get().telemetry.crashReports) {
      // TODO(backend): send a scrubbed report (stack without user paths).
    }
  }
  process.on('uncaughtException', (err) => report('uncaughtException', err))
  process.on('unhandledRejection', (err) => report('unhandledRejection', err))
  app.on('render-process-gone', (_e, _wc, details) => report('render-process-gone', details))
}
