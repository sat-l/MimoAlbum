import { useEffect, useState } from 'react'
import { applySettingsPatch, type Settings } from '@shared/settings'
import { isPrerelease } from '@shared/updates'
import { AiSettings } from './AiSettings'
import { FoldersSettings } from './FoldersSettings'
import type { LibraryState } from './useLibrary'

export function SettingsPanel({ lib }: { lib: LibraryState }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [version, setVersion] = useState<string | null>(null)

  useEffect(() => {
    window.mimo.getSettings().then(setSettings)
    window.mimo.getAppInfo().then((i) => setVersion(i.version))
  }, [])

  if (!settings) return null
  // Update the UI right away, then adopt whatever the main process actually saved.
  const update = async (patch: unknown) => {
    setSettings((s) => (s ? applySettingsPatch(s, patch) : s))
    setSettings(await window.mimo.updateSettings(patch))
  }

  return (
    <section className="settings" data-testid="settings">
      <h1>Settings</h1>
      <FoldersSettings lib={lib} />
      <h2>Privacy</h2>
      <p className="hint">Your photos never leave this computer. These reports contain no file names, paths or images.</p>
      <label>
        <input
          type="checkbox"
          data-testid="opt-usage"
          checked={settings.telemetry.usage}
          onChange={(e) => update({ telemetry: { usage: e.target.checked } })}
        />
        Share anonymous usage statistics
      </label>
      <label>
        <input
          type="checkbox"
          data-testid="opt-crash"
          checked={settings.telemetry.crashReports}
          onChange={(e) => update({ telemetry: { crashReports: e.target.checked } })}
        />
        Send crash reports
      </label>
      <AiSettings />
      <h2>Updates</h2>
      <label>
        Update channel{' '}
        <select
          data-testid="update-channel"
          value={settings.updates.channel}
          onChange={(e) => update({ updates: { channel: e.target.value } })}
        >
          <option value="stable">Stable</option>
          <option value="beta">Beta (early features)</option>
        </select>
      </label>
      {version && isPrerelease(version) && (
        <p className="muted" data-testid="update-channel-note">
          This is a beta version, so it gets beta updates whatever you pick here. It moves to a stable version once a newer one is out.
        </p>
      )}
      <h2>About</h2>
      <p className="muted" data-testid="credits">
        Place names come from GeoNames (geonames.org), licensed CC BY 4.0, and are looked up on this computer.
        <br />
        Photo search uses CLIP ViT-B/32 by OpenAI (MIT licence), converted to ONNX by Xenova, and runs on this computer.
        <br />
        Face recognition uses YuNet (MIT licence) and SFace (Apache 2.0 licence) from the OpenCV Zoo, and runs on this computer.
        <br />
        Text in photos is read with PP-OCRv5 models from PaddleOCR (Apache 2.0 licence), on this computer.
      </p>
    </section>
  )
}
