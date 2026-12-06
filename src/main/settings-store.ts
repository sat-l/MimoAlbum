import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DEFAULT_SETTINGS, applySettingsPatch, normalizeSettings, type Settings } from '@shared/settings'

export class SettingsStore {
  private current: Settings
  private readonly file: string

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'settings.json')
    this.current = this.load()
  }

  get(): Settings {
    return this.current
  }

  update(patch: unknown): Settings {
    this.current = applySettingsPatch(this.current, patch)
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.current, null, 2))
    renameSync(tmp, this.file)
    return this.current
  }

  private load(): Settings {
    try {
      return normalizeSettings(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch {
      return DEFAULT_SETTINGS
    }
  }
}
