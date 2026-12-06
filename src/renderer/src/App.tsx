import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/ipc'
import type { LibraryFilter } from '@shared/library'
import { SettingsPanel } from './SettingsPanel'
import { LibraryView } from './LibraryView'
import { Prompt, type PromptRequest } from './Prompt'
import { useLibrary } from './useLibrary'

export type View = LibraryFilter | { type: 'settings' }

export function App() {
  const [view, setView] = useState<View>({ type: 'all' })
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [prompt, setPrompt] = useState<PromptRequest | null>(null)
  const filter: LibraryFilter = view.type === 'settings' ? { type: 'all' } : view
  const lib = useLibrary(filter)

  useEffect(() => {
    window.mimo.getAppInfo().then(setInfo)
  }, [])

  // Leave an album or tag view that no longer exists (deleted album, last use of a tag removed).
  useEffect(() => {
    if (!lib.loaded) return
    if (view.type === 'album' && !lib.albums.some((a) => a.id === view.id)) setView({ type: 'all' })
    if (view.type === 'tag' && !lib.tags.some((t) => t.id === view.id)) setView({ type: 'all' })
  }, [lib.loaded, lib.albums, lib.tags, view])

  const is = (v: View) => JSON.stringify(v) === JSON.stringify(view)
  const nav = (v: View, label: React.ReactNode, testId: string, extra?: string) => (
    <button key={testId} className={`${is(v) ? 'active' : ''} ${extra ?? ''}`} onClick={() => setView(v)} data-testid={testId}>
      {label}
    </button>
  )

  const newAlbum = () =>
    setPrompt({
      title: 'New album',
      label: 'Album name',
      confirm: 'Create',
      onSubmit: async (name) => {
        const album = await window.mimo.albums.create(name)
        if (!album) return 'Enter a name (up to 100 characters).'
        setView({ type: 'album', id: album.id })
        return null
      }
    })

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">MimoAlbum</div>
        {nav({ type: 'all' }, 'Library', 'nav-library')}
        {nav({ type: 'favorites' }, '♥ Favorites', 'nav-favorites')}
        <div className="nav-section">
          <span>Albums</span>
          <button className="nav-add" onClick={newAlbum} aria-label="New album" title="New album" data-testid="new-album">＋</button>
        </div>
        <div className="nav-list" data-testid="album-list">
          {lib.albums.map((a) =>
            nav({ type: 'album', id: a.id }, <><span className="nav-name">{a.name}</span><span className="muted">{a.count}</span></>, `nav-album-${a.id}`, 'nav-item')
          )}
          {lib.albums.length === 0 && <span className="nav-empty muted">No albums yet</span>}
        </div>
        {lib.tags.length > 0 && (
          <>
            <div className="nav-section"><span>Tags</span></div>
            <div className="nav-list" data-testid="tag-list">
              {lib.tags.map((t) =>
                nav({ type: 'tag', id: t.id }, <><span className="nav-name"># {t.name}</span><span className="muted">{t.count}</span></>, `nav-tag-${t.id}`, 'nav-item')
              )}
            </div>
          </>
        )}
        <div className="nav-bottom">
          {nav({ type: 'settings' }, 'Settings', 'nav-settings')}
          <div className="version" data-testid="app-version">{info ? `v${info.version}` : ''}</div>
        </div>
      </nav>
      <main className="content">
        {view.type === 'settings' ? (
          <SettingsPanel lib={lib} />
        ) : (
          <LibraryView key={JSON.stringify(view)} lib={lib} filter={view} onPrompt={setPrompt} onNavigate={setView} />
        )}
      </main>
      {prompt && <Prompt request={prompt} onClose={() => setPrompt(null)} />}
    </div>
  )
}
