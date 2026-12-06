import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/ipc'
import { SettingsPanel } from './SettingsPanel'

type View = 'library' | 'settings'

export function App() {
  const [view, setView] = useState<View>('library')
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    window.mimo.getAppInfo().then(setInfo)
  }, [])

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">MimoAlbum</div>
        <button className={view === 'library' ? 'active' : ''} onClick={() => setView('library')} data-testid="nav-library">
          Library
        </button>
        <button className={view === 'settings' ? 'active' : ''} onClick={() => setView('settings')} data-testid="nav-settings">
          Settings
        </button>
        <div className="version" data-testid="app-version">{info ? `v${info.version}` : ''}</div>
      </nav>
      <main className="content">
        {view === 'library' ? (
          <section className="empty" data-testid="library-empty">
            <h1>Your library is empty</h1>
            <p>Import a folder of photos and videos to get started.</p>
            <button disabled title="Coming in v0.1">Import folder…</button>
          </section>
        ) : (
          <SettingsPanel />
        )}
      </main>
    </div>
  )
}
