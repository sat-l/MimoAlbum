import { useEffect, useRef, useState } from 'react'
import type { LibraryFilter } from '@shared/library'
import { thumbUrl } from '@shared/ipc'
import { isEmptyQuery, type LibraryQuery } from '@shared/query'
import type { LibraryState } from './useLibrary'

interface Props {
  lib: LibraryState
  filter: LibraryFilter
  query: LibraryQuery
  onQuery: (q: LibraryQuery) => void
  /** Leaves Find similar, back to the search the user had before. */
  onExitSimilar?: () => void
}

/** Search box + filters. Text is debounced; the other controls apply at once. Ctrl+F focuses the box. */
export function SearchBar({ lib, filter, query, onQuery, onExitSimilar }: Props) {
  const [text, setText] = useState(query.text ?? '')
  const input = useRef<HTMLInputElement>(null)
  const latest = useRef(query)
  latest.current = query

  // Keep the box in step when the query is cleared from outside (Clear button, changing view).
  useEffect(() => setText(query.text ?? ''), [query.text])

  useEffect(() => {
    if (text === (latest.current.text ?? '')) return
    const t = setTimeout(() => onQuery({ ...latest.current, text: text || undefined, similarTo: undefined }), 150)
    return () => clearTimeout(t)
  }, [text, onQuery])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'f' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const set = (patch: Partial<LibraryQuery>) => onQuery({ ...query, text: text || undefined, ...patch })
  const num = (v: string) => (v ? Number(v) : undefined)

  return (
    <div className="search-bar" role="search" data-testid="search-bar">
      {query.similarTo !== undefined && (
        <span className="chip similar-chip" data-testid="similar-chip" data-id={query.similarTo}>
          <img src={thumbUrl(query.similarTo)} alt="" />
          Photos like this one
          <button aria-label="Back" title="Back to where you were" onClick={onExitSimilar} data-testid="similar-clear">✕</button>
        </span>
      )}
      <input
        ref={input}
        type="search"
        className="search-input"
        placeholder="Search people, places, tags, albums, cameras…  (Ctrl+F)"
        aria-label="Search"
        value={text}
        maxLength={200}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            if (text) setText('')
            else e.currentTarget.blur()
          }
        }}
        data-testid="search-input"
      />
      <select aria-label="Type" value={query.kind ?? ''} onChange={(e) => set({ kind: (e.target.value || undefined) as LibraryQuery['kind'] })} data-testid="filter-kind">
        <option value="">Photos & videos</option>
        <option value="photo">Photos</option>
        <option value="video">Videos</option>
      </select>
      <label className="date-range">
        <span className="muted">From</span>
        <input type="date" value={query.from ?? ''} max={query.to} onChange={(e) => set({ from: e.target.value || undefined })} data-testid="filter-from" />
        <span className="muted">to</span>
        <input type="date" value={query.to ?? ''} min={query.from} onChange={(e) => set({ to: e.target.value || undefined })} data-testid="filter-to" />
      </label>
      {lib.cameras.length > 0 && (
        <select aria-label="Camera" value={query.camera ?? ''} onChange={(e) => set({ camera: e.target.value || undefined })} data-testid="filter-camera">
          <option value="">Any camera</option>
          {lib.cameras.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.count})</option>)}
        </select>
      )}
      {filter.type !== 'album' && lib.albums.length > 0 && (
        <select aria-label="Album" value={query.albumId ?? ''} onChange={(e) => set({ albumId: num(e.target.value) })} data-testid="filter-album">
          <option value="">Any album</option>
          {lib.albums.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      )}
      {filter.type !== 'tag' && lib.tags.length > 0 && (
        <select aria-label="Tag" value={query.tagId ?? ''} onChange={(e) => set({ tagId: num(e.target.value) })} data-testid="filter-tag">
          <option value="">Any tag</option>
          {lib.tags.map((t) => <option key={t.id} value={t.id}># {t.name}</option>)}
        </select>
      )}
      {filter.type !== 'person' && lib.people.length > 0 && (
        <select aria-label="Person" value={query.personId ?? ''} onChange={(e) => set({ personId: num(e.target.value) })} data-testid="filter-person">
          <option value="">Anyone</option>
          {[...lib.people].sort((a, b) => Number(!a.name) - Number(!b.name)).map((p) => (
            <option key={p.id} value={p.id}>{p.name ?? `Unnamed (${p.photos} photos)`}</option>
          ))}
        </select>
      )}
      {filter.type !== 'favorites' && (
        <label className="check">
          <input type="checkbox" checked={!!query.favorites} onChange={(e) => set({ favorites: e.target.checked || undefined })} data-testid="filter-favorites" />
          ♥ Favorites
        </label>
      )}
      {!isEmptyQuery({ ...query, text }) && (
        <button className="filter-clear" onClick={() => { setText(''); onQuery({}) }} data-testid="filter-clear">Clear</button>
      )}
    </div>
  )
}
