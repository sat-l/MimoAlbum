import { useState } from 'react'
import type { LibraryFilter } from '@shared/library'
import type { LibraryState } from './useLibrary'
import type { PromptRequest } from './Prompt'

interface Props {
  lib: LibraryState
  filter: LibraryFilter
  ids: number[]
  onPrompt: (p: PromptRequest) => void
  onClear: () => void
}

/** Actions for the selected items. Nothing here changes files on disk. */
export function SelectionBar({ lib, filter, ids, onPrompt, onClear }: Props) {
  const [menu, setMenu] = useState(false)
  const selected = new Set(ids)
  const allFavorite = lib.timeline.filter((t) => selected.has(t[0])).every((t) => t[4] === 1)

  const addTag = () =>
    onPrompt({
      title: `Add a tag to ${ids.length} item${ids.length === 1 ? '' : 's'}`,
      label: 'Tag',
      confirm: 'Add tag',
      onSubmit: async (name) => ((await window.mimo.tags.add(ids, name)) ? null : 'Enter a tag (up to 50 characters).')
    })
  const newAlbumWith = () => {
    setMenu(false)
    onPrompt({
      title: 'New album',
      label: 'Album name',
      confirm: 'Create and add',
      onSubmit: async (name) => {
        const album = await window.mimo.albums.create(name)
        if (!album) return 'Enter a name (up to 100 characters).'
        await window.mimo.albums.add(album.id, ids)
        return null
      }
    })
  }

  return (
    <div className="selection-bar" role="toolbar" aria-label="Selected items" data-testid="selection-bar">
      <strong data-testid="selection-count">{ids.length} selected</strong>
      <button onClick={() => window.mimo.library.setFavorite(ids, !allFavorite)} data-testid="sel-favorite">
        {allFavorite ? '♡ Unfavorite' : '♥ Favorite'}
      </button>
      <div className="menu-wrap">
        <button onClick={() => setMenu((m) => !m)} aria-expanded={menu} data-testid="sel-add-to-album">Add to album ▾</button>
        {menu && (
          <div className="menu" role="menu" data-testid="album-menu">
            {lib.albums
              .filter((a) => !(filter.type === 'album' && filter.id === a.id))
              .map((a) => (
                <button key={a.id} role="menuitem" onClick={() => { setMenu(false); window.mimo.albums.add(a.id, ids) }} data-testid={`album-menu-${a.id}`}>
                  {a.name}
                </button>
              ))}
            <button role="menuitem" onClick={newAlbumWith} data-testid="album-menu-new">＋ New album…</button>
          </div>
        )}
      </div>
      <button onClick={addTag} data-testid="sel-add-tag">Add tag…</button>
      {filter.type === 'album' && (
        <button onClick={() => window.mimo.albums.remove(filter.id, ids)} data-testid="sel-remove-from-album">Remove from album</button>
      )}
      {filter.type === 'tag' && (
        <button onClick={() => window.mimo.tags.remove(ids, filter.id)} data-testid="sel-remove-tag">Remove tag</button>
      )}
      <button className="sel-clear" onClick={onClear} title="Clear selection (Esc)" data-testid="sel-clear">✕</button>
    </div>
  )
}
