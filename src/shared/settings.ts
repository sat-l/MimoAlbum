export type UpdateChannel = 'stable' | 'beta'

export interface Settings {
  telemetry: {
    /** Anonymous feature-usage events. Off until the user opts in. */
    usage: boolean
    /** Crash and error reports. Off until the user opts in. */
    crashReports: boolean
  }
  updates: {
    channel: UpdateChannel
  }
  ai: {
    /** null until the first launch decides it from the graphics card; after that, the user's choice. */
    enabled: boolean | null
    /** Whether a usable graphics card was found when the default was decided. */
    gpuFound: boolean | null
    /** The user paused indexing (stays paused after a restart). */
    indexPaused: boolean
    /** Find and group faces (needs AI on). On by default. */
    faces: boolean
  }
}

export const DEFAULT_SETTINGS: Settings = {
  telemetry: { usage: false, crashReports: false },
  updates: { channel: 'stable' },
  ai: { enabled: null, gpuFound: null, indexPaused: false, faces: true }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Builds a valid Settings object from untrusted input (a settings file on disk
 * or a renderer request). Unknown keys are dropped; bad values fall back to defaults.
 */
export function normalizeSettings(raw: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const r = isRecord(raw) ? raw : {}
  const t = isRecord(r.telemetry) ? r.telemetry : {}
  const u = isRecord(r.updates) ? r.updates : {}
  const a = isRecord(r.ai) ? r.ai : {}
  const boolOrNull = (v: unknown, fallback: boolean | null) => (typeof v === 'boolean' || v === null ? v : fallback)
  return {
    telemetry: {
      usage: typeof t.usage === 'boolean' ? t.usage : base.telemetry.usage,
      crashReports: typeof t.crashReports === 'boolean' ? t.crashReports : base.telemetry.crashReports
    },
    updates: {
      channel: u.channel === 'beta' || u.channel === 'stable' ? u.channel : base.updates.channel
    },
    ai: {
      enabled: boolOrNull(a.enabled, base.ai.enabled),
      gpuFound: boolOrNull(a.gpuFound, base.ai.gpuFound),
      indexPaused: typeof a.indexPaused === 'boolean' ? a.indexPaused : base.ai.indexPaused,
      faces: typeof a.faces === 'boolean' ? a.faces : base.ai.faces
    }
  }
}

/** Applies a partial change on top of current settings, validating the result. */
export function applySettingsPatch(current: Settings, patch: unknown): Settings {
  const p = isRecord(patch) ? patch : {}
  const merged = {
    telemetry: { ...current.telemetry, ...(isRecord(p.telemetry) ? p.telemetry : {}) },
    updates: { ...current.updates, ...(isRecord(p.updates) ? p.updates : {}) },
    ai: { ...current.ai, ...(isRecord(p.ai) ? p.ai : {}) }
  }
  return normalizeSettings(merged, current)
}
