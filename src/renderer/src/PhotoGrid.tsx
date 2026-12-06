import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { thumbUrl } from '@shared/ipc'
import type { TimelineEntry } from '@shared/library'
import { GAP, buildLayout, formatDuration, monthLabel, rowAt, visibleRows } from './grid-layout'

/**
 * Virtualized grid grouped by month: only rows near the viewport exist in the DOM,
 * so it stays smooth with 50,000+ items.
 */
export function PhotoGrid({ items, onOpen }: { items: TimelineEntry[]; onOpen: (index: number) => void }) {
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
    <div className="grid-wrap">
      {current && scrollTop > 0 && (
        <div className="grid-sticky" data-testid="grid-sticky-month">{monthLabel(current.month)}</div>
      )}
      <div
        className="grid-scroller"
        ref={scroller}
        data-testid="photo-grid"
        data-items={items.length}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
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
                  <Tile key={it[0]} item={it} size={layout.tile} index={row.start + i} onOpen={onOpen} />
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
  onOpen: (index: number) => void
}

const Tile = memo(function Tile({ item, size, index, onOpen }: TileProps) {
  const [id, kind, , duration] = item
  const [failed, setFailed] = useState(false)
  return (
    <button
      className={`tile ${failed ? 'tile-failed' : ''}`}
      style={{ width: size, height: size }}
      onClick={() => onOpen(index)}
      aria-label={kind === 'v' ? 'Open video' : 'Open photo'}
      data-testid="grid-tile"
      data-id={id}
    >
      {!failed && <img src={thumbUrl(id)} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />}
      {kind === 'v' && <span className="tile-duration">▶ {formatDuration(duration)}</span>}
    </button>
  )
})
