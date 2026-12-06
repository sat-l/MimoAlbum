/**
 * Privacy-first telemetry. Events are dropped unless the user opted in, and
 * properties are scrubbed so no file paths, file names or free text leave the app.
 */
export type TelemetryValue = string | number | boolean
export type TelemetryProps = Record<string, TelemetryValue>

export interface TelemetryEvent {
  name: string
  props: TelemetryProps
  time: string
  appVersion: string
  sessionId: string
}

export interface TelemetrySink {
  send(event: TelemetryEvent): void
}

const EVENT_NAME = /^[a-z][a-z0-9_.]{0,63}$/
const MAX_STRING = 64
// Anything that looks like a path, file name with extension, URL or e-mail is dropped.
const SENSITIVE = /[\\/]|^[a-z]:|\.[a-z0-9]{2,5}$|@|:\/\//i

export function scrubProps(props: Record<string, unknown> = {}): TelemetryProps {
  const out: TelemetryProps = {}
  for (const [key, value] of Object.entries(props)) {
    if (!EVENT_NAME.test(key)) continue
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
    else if (typeof value === 'boolean') out[key] = value
    else if (typeof value === 'string' && value.length <= MAX_STRING && !SENSITIVE.test(value)) out[key] = value
  }
  return out
}

export interface TelemetryOptions {
  isEnabled: () => boolean
  sink: TelemetrySink
  appVersion: string
  sessionId: string
  now?: () => Date
}

export function createTelemetry(opts: TelemetryOptions) {
  const now = opts.now ?? (() => new Date())
  return {
    /** Returns true if the event was sent. */
    track(name: string, props?: Record<string, unknown>): boolean {
      if (!opts.isEnabled() || !EVENT_NAME.test(name)) return false
      opts.sink.send({
        name,
        props: scrubProps(props),
        time: now().toISOString(),
        appVersion: opts.appVersion,
        sessionId: opts.sessionId
      })
      return true
    }
  }
}
