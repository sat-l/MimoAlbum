import { useCallback, useEffect, useState } from 'react'
import type { LibraryFilter } from '@shared/library'
import type { LibraryState } from './useLibrary'
import { PhotoGrid } from './PhotoGrid'
import { Viewer } from './Viewer'
import { SelectionBar } from './SelectionBar'
import { SearchBar } from './SearchBar'
import { useAiStatus } from './useAiStatus'
import { FolderNotices } from './FolderNotices'
import { isEmptyQuery, type LibraryQuery } from '@shared/query'
import type { PromptRequest } from './Prompt'
import type { View } from './App'
import { faceUrl } from '@shared/ipc'
import { EMPTY_SELECTION, clickTile, pruneSelection, type SelectionState } from './selection'

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

interface Props {
  lib: LibraryState
  filter: LibraryFilter
  query: LibraryQuery
  onQuery: (q: LibraryQuery) => void
  onPrompt: (p: PromptRequest) => void
  onNavigate: (v: View) => void
}

export function LibraryView({ lib, filter, query, onQuery, onPrompt, onNavigate }: Props) {
  const { stats, progress, loaded, timeline, ranked } = lib
  const [ai] = useAiStatus()
  const total = stats.photos + stats.videos
  const [open, setOpen] = useState<number | null>(null)
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION)
  /** Where the user was before Find similar, to go back to. */
  const [back, setBack] = useState<{ query: LibraryQuery; id: number } | null>(null)
  const [scrollTo, setScrollTo] = useState<number | null>(null)
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null)
  const canFindSimilar = !!ai?.enabled && ai.state === 'ready'
  const findSimilar = (id: number) => {
    setBack((b) => (query.similarTo !== undefined && b ? { ...b } : { query, id }))
    setOpen(null)
    setMenu(null)
    setScrollTo(null)
    setSelection(EMPTY_SELECTION)
    onQuery({ similarTo: id })
  }
  const exitSimilar = () => {
    onQuery(back?.query ?? {})
    setScrollTo(back?.id ?? null)
    setBack(null)
  }
  // Left Find similar some other way (typing, Clear): nothing to go back to.
  useEffect(() => {
    if (query.similarTo === undefined) setBack(null)
  }, [query.similarTo])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  const ids = timeline.map((t) => t[0])
  const searching = !isEmptyQuery(query)
  const album = filter.type === 'album' ? lib.albums.find((a) => a.id === filter.id) : undefined
  const tag = filter.type === 'tag' ? lib.tags.find((t) => t.id === filter.id) : undefined

  // Keep the selection in step with what is on screen.
  useEffect(() => setSelection((s) => pruneSelection(s, ids)), [timeline])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (open !== null || document.querySelector('[data-testid="prompt"]')) return
      if (e.key === 'Escape') setSelection(EMPTY_SELECTION)
      if (e.key === 'a' && (e.ctrlKey || e.metaKey) && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault()
        setSelection({ selected: new Set(ids), anchor: ids[0] ?? null })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const onTile = useCallback(
    (index: number, mods: { ctrl: boolean; shift: boolean; checkbox?: boolean }) => {
      const r = clickTile(selection, ids, index, mods)
      if ('open' in r) setOpen(r.open)
      else setSelection(r.selection)
    },
    [selection, ids]
  )

  const person = filter.type === 'person' ? lib.people.find((p) => p.id === filter.id) : undefined
  const title = filter.type === 'person' ? person?.name ?? 'Unnamed person' : filter.type === 'favorites' ? 'Favorites' : filter.type === 'album' ? album?.name ?? 'Album' : filter.type === 'tag' ? `# ${tag?.name ?? ''}` : 'Library'

  const renameAlbum = () =>
    album &&
    onPrompt({
      title: 'Rename album',
      label: 'Album name',
      initial: album.name,
      confirm: 'Rename',
      onSubmit: async (name) => ((await window.mimo.albums.rename(album.id, name)) ? null : 'That name is empty or already used by another album.')
    })
  const [mergeMenu, setMergeMenu] = useState(false)
  useEffect(() => setMergeMenu(false), [filter])
  const namePerson = () =>
    person &&
    onPrompt({
      title: person.name ? 'Rename person' : 'Name this person',
      label: 'Name',
      initial: person.name ?? '',
      confirm: 'Save',
      onSubmit: async (name) => {
        // A name someone else already has means they're the same person: they're merged.
        const id = await window.mimo.people.rename(person.id, name.trim() || null)
        if (id === null) return 'This person is no longer here.'
        if (id !== person.id) onNavigate({ type: 'person', id })
        return null
      }
    })
  const mergeWith = async (other: number) => {
    if (!person) return
    setMergeMenu(false)
    await window.mimo.people.merge(person.id, [other])
  }
  const deleteAlbum = async () => {
    if (!album) return
    // Albums only hold references: deleting one never deletes photos.
    await window.mimo.albums.delete(album.id)
    onNavigate({ type: 'all' })
  }

  if (!loaded) return null
  if (filter.type === 'all' && total === 0 && !progress) {
    return (
      <section className="library">
        <FolderNotices lib={lib} />
        <div className="empty" data-testid="library-empty">
          <h1>Your library is empty</h1>
          <p>Import a folder of photos and videos to get started. Your files stay where they are.</p>
          <button className="primary" onClick={lib.addFolder} data-testid="import-folder">Import folder…</button>
        </div>
      </section>
    )
  }

  return (
    <section className="library">
      {progress && <ScanBar lib={lib} />}
      <FolderNotices lib={lib} />
      <header className="library-header">
        <h1 data-testid="view-title">{title}</h1>
        <span
          className="muted"
          data-testid="library-count"
          data-total={filter.type === 'all' && !searching ? total : timeline.length}
          data-query-ms={lib.queryMs?.ms}
          data-query-seq={lib.queryMs?.seq}
        >
          {searching ? plural(timeline.length, 'result')
            : filter.type === 'all' ? `${plural(stats.photos, 'photo')} · ${plural(stats.videos, 'video')}`
            : plural(timeline.length, 'item')}
        </span>
        <div className="header-actions">
          {filter.type === 'person' && <button onClick={() => onNavigate({ type: 'people' })} data-testid="back-to-people">← People</button>}
          {person && (
            <>
              <button onClick={namePerson} data-testid="person-rename">{person.name ? 'Rename…' : 'Name…'}</button>
              {lib.people.length > 1 && (
                <div className="menu-wrap">
                  <button onClick={() => setMergeMenu((m) => !m)} aria-expanded={mergeMenu} title="Same person as someone else? Put them together" data-testid="person-merge">Merge with ▾</button>
                  {mergeMenu && (
                    <div className="menu" role="menu" data-testid="person-merge-menu">
                      {lib.people.filter((p) => p.id !== person.id).map((p) => (
                        <button key={p.id} role="menuitem" className="person-menu-item" onClick={() => mergeWith(p.id)} data-testid={`person-merge-${p.id}`}>
                          <img src={faceUrl(p.faceId)} alt="" />
                          {p.name ?? 'Unnamed'} <span className="muted">({p.photos})</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
          {album && (
            <>
              <button onClick={renameAlbum} data-testid="album-rename">Rename</button>
              <button onClick={deleteAlbum} title="Removes the album only; photos stay in your library" data-testid="album-delete">Delete album</button>
            </>
          )}
          {filter.type === 'all' && <button onClick={lib.addFolder} data-testid="import-folder">Import folder…</button>}
        </div>
      </header>
      <SearchBar lib={lib} filter={filter} query={query} onQuery={onQuery} onExitSimilar={exitSimilar} />
      {query.similarTo !== undefined && timeline.length === 1 && (
        <p className="muted search-note" data-testid="similar-none">
          {ai?.enabled ? 'No other photos look like this one yet.' : 'Find similar needs AI. Turn it on in Settings.'}
        </p>
      )}
      {ranked && ai?.index && ai.index.done < ai.index.total && (
        <p className="muted search-note" data-testid="search-index-note">
          Still getting to know your photos ({ai.index.done.toLocaleString()} of {ai.index.total.toLocaleString()}). Results will get better.
        </p>
      )}
      {selection.selected.size > 0 && (
        <SelectionBar lib={lib} filter={filter} ids={[...selection.selected]} onPrompt={onPrompt} onClear={() => setSelection(EMPTY_SELECTION)} />
      )}
      {timeline.length === 0 ? (
        <div className="empty" data-testid="view-empty">
          <p>
            {searching ? 'No matches. Try other words or clear the filters.'
              : filter.type === 'favorites' ? 'No favorites yet. Select photos and press ♥, or press F in the viewer.'
              : filter.type === 'album' ? 'This album is empty. Select photos in your library and choose “Add to album”.'
              : 'Nothing here.'}
          </p>
        </div>
      ) : (
        <PhotoGrid ranked={ranked} scrollToId={scrollTo} onTileMenu={canFindSimilar ? (id, x, y) => setMenu({ id, x, y }) : undefined} items={timeline} selected={selection.selected} onTile={onTile} />
      )}
      {menu && (
        <div className="tile-menu" role="menu" style={{ left: menu.x, top: menu.y }} data-testid="tile-menu" onPointerDown={(e) => e.stopPropagation()}>
          <button role="menuitem" onClick={() => findSimilar(menu.id)} data-testid="tile-find-similar">Find similar</button>
        </div>
      )}
      {open !== null && timeline[open] && (
        <Viewer items={timeline} index={open} onIndex={setOpen} onClose={() => setOpen(null)} onFindSimilar={canFindSimilar ? findSimilar : undefined} />
      )}
    </section>
  )
}

function ScanBar({ lib }: { lib: LibraryState }) {
  const p = lib.progress!
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0
  return (
    <div className="scanbar" role="status" data-testid="scan-progress">
      <span>{p.phase === 'discovering' ? 'Looking for photos and videos…' : `Reading ${p.done.toLocaleString()} of ${p.total.toLocaleString()}`}</span>
      <progress max={100} value={p.phase === 'discovering' ? undefined : pct} />
      <button onClick={() => lib.cancel()} data-testid="scan-cancel">Cancel</button>
    </div>
  )
}
