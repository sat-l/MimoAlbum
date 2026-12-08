import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { userActive } from './ai-activity'
import { thumbUrl } from '@shared/ipc'
import type { TimelineEntry } from '@shared/library'
import { GAP, buildLayout, formatDuration, monthLabel, rowAt, visibleRows } from './grid-layout'

/**
 * Virtualized grid grouped by month: only rows near the viewport exist in the DOM,
 * so it stays smooth with 50,000+ items.
 */
type TileClick = (index: number, mods: { ctrl: boolean; shift: boolean; checkbox?: boolean }) => void

type TileMenu = (id: number, x: number, y: number) => void

interface GridProps {
  items: TimelineEntry[]
  selected: Set<number>
  onTile: TileClick
  ranked?: boolean
  /** Right-click on a tile. */
  onTileMenu?: TileMenu
  /** Scroll so this item is in view, once it's in the list (going back to where the user was). */
  scrollToId?: number | null
}

export function PhotoGrid({ items, selected, onTile, ranked = false, onTileMenu, scrollToId = null }: GridProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [scrollTop, setScrollTop] = useState(0)
  const rendered = useRef(false)

  useLayoutEffect(() => {
    const el = scroller.current!
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const layout = useMemo(() => buildLayout(items, Math.max(0, size.width)), [items, size.width])
  const rows = visibleRows(layout, scrollTop, size.height || 800)
  const current = layout.rows[rowAt(layout.rows, scrollTop)]

  useLayoutEffect(() => {
    if (scrollToId === null || !size.width) return
    const i = items.findIndex((it) => it[0] === scrollToId)
    const row = i < 0 ? undefined : layout.rows.find((r) => r.type === 'items' && r.start <= i && i < r.end)
    if (row && scroller.current) scroller.current.scrollTop = Math.max(0, row.top - (size.height - layout.tile) / 2)
  }, [scrollToId, layout])

  // Record how long the first screen took (checked by the performance test).
  useEffect(() => {
    if (!rendered.current && rows.length && size.width) {
      rendered.current = true
      requestAnimationFrame(() => {
        scroller.current?.setAttribute('data-first-render-ms', String(Math.round(performance.now())))
      })
    }
  }, [rows.length, size.width])

  return (
    <div className={`grid-wrap ${selected.size ? 'selecting' : ''}`}>
      {current && scrollTop > 0 && (
        <div className="grid-sticky" data-testid="grid-sticky-month">{monthLabel(current.month)}</div>
      )}
      <div
        className="grid-scroller"
        ref={scroller}
        data-testid="photo-grid"
        data-ranked={ranked}
        data-items={items.length}
        onScroll={(e) => {
          setScrollTop(e.currentTarget.scrollTop)
          userActive()
        }}
      >
        <div className="grid-canvas" style={{ height: layout.height }}>
          {rows.map((row) =>
            row.type === 'header' ? (
              <h2 key={`h${row.month}`} className="grid-month" style={{ top: row.top, height: row.height }} data-testid="grid-month">
                {monthLabel(row.month)} <span className="muted">{row.count.toLocaleString()}</span>
              </h2>
            ) : (
              <div key={`r${row.start}`} className="grid-row" style={{ top: row.top, height: layout.tile, gap: GAP }}>
                {items.slice(row.start, row.end).map((it, i) => (
                  <Tile key={it[0]} item={it} size={layout.tile} index={row.start + i} selected={selected.has(it[0])} onTile={onTile} onMenu={onTileMenu} />
                ))}
              </div>
            )
          )}
        </div>
      </div>
    </div>
  )
}

interface TileProps {
  item: TimelineEntry
  size: number
  index: number
  selected: boolean
  onTile: TileClick
  onMenu?: TileMenu
}

const Tile = memo(function Tile({ item, size, index, selected, onTile, onMenu }: TileProps) {
  const [id, kind, , duration, favorite] = item
  const [failed, setFailed] = useState(false)
  return (
    <button
      className={`tile ${failed ? 'tile-failed' : ''} ${selected ? 'selected' : ''}`}
      style={{ width: size, height: size }}
      onClick={(e) => onTile(index, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })}
      onContextMenu={(e) => {
        if (!onMenu) return
        e.preventDefault()
        onMenu(id, e.clientX, e.clientY)
      }}
      aria-pressed={selected}
      aria-label={kind === 'v' ? 'Open video' : 'Open photo'}
      data-testid="grid-tile"
      data-id={id}
    >
      {!failed && <img src={thumbUrl(id)} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />}
      {kind === 'v' && <span className="tile-duration">▶ {formatDuration(duration)}</span>}
      {favorite === 1 && <span className="tile-fav" aria-label="Favorite">♥</span>}
      <span
        className="tile-check"
        role="checkbox"
        aria-checked={selected}
        aria-label="Select"
        onClick={(e) => {
          e.stopPropagation()
          onTile(index, { ctrl: false, shift: e.shiftKey, checkbox: true })
        }}
        data-testid="tile-check"
      >
        {selected ? '✓' : ''}
      </span>
    </button>
  )
})
