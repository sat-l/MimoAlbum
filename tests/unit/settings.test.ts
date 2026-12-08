import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, applySettingsPatch, normalizeSettings } from '@shared/settings'

describe('normalizeSettings', () => {
  it('returns defaults for garbage input', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings('nope')).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings([1, 2])).toEqual(DEFAULT_SETTINGS)
  })

  it('telemetry is off by default', () => {
    expect(DEFAULT_SETTINGS.telemetry).toEqual({ usage: false, crashReports: false })
  })

  it('keeps valid values and drops invalid or unknown ones', () => {
    const s = normalizeSettings({
      telemetry: { usage: true, crashReports: 'yes' },
      updates: { channel: 'nightly' },
      ai: { enabled: 'yes', gpuFound: true },
      extra: 1
    })
    expect(s).toEqual({
      telemetry: { usage: true, crashReports: false },
      updates: { channel: 'stable' },
      ai: { enabled: null, gpuFound: true, indexPaused: false, faces: true }
    })
  })

  it('starts with AI undecided, so the first launch can check for a graphics card', () => {
    expect(normalizeSettings({}).ai).toEqual({ enabled: null, gpuFound: null, indexPaused: false, faces: true })
    expect(normalizeSettings({ ai: { enabled: false, gpuFound: false } }).ai).toEqual({ enabled: false, gpuFound: false, indexPaused: false, faces: true })
  })
})

describe('applySettingsPatch', () => {
  it('changes only the patched field', () => {
    const s = applySettingsPatch(DEFAULT_SETTINGS, { updates: { channel: 'beta' } })
    expect(s.updates.channel).toBe('beta')
    expect(s.telemetry).toEqual(DEFAULT_SETTINGS.telemetry)
  })

  it('ignores invalid patches without losing current values', () => {
    const current = applySettingsPatch(DEFAULT_SETTINGS, { telemetry: { usage: true } })
    expect(applySettingsPatch(current, { telemetry: { usage: 42 } }).telemetry.usage).toBe(true)
    expect(applySettingsPatch(current, 'junk')).toEqual(current)
  })
})
