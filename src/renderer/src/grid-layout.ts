import type { TimelineEntry } from '@shared/library'
import { BEST_MATCHES } from '@shared/library'

export const HEADER_HEIGHT = 52
export const GAP = 4

export type GridRow =
  | { type: 'header'; month: string; top: number; height: number; count: number }
  | { type: 'items'; month: string; top: number; height: number; start: number; end: number }

export interface GridLayout {
  rows: GridRow[]
  columns: number
  tile: number
  height: number
}

/** Columns and tile size that fill `width` with tiles close to `target` px. */
export function fitColumns(width: number, target: number): { columns: number; tile: number } {
  const columns = Math.max(2, Math.floor((width + GAP) / (target + GAP)))
  return { columns, tile: Math.max(1, (width - GAP * (columns - 1)) / columns) }
}

/** Splits the timeline into month headers and rows of tiles, with pixel positions. Pure and O(n). */
export function buildLayout(items: TimelineEntry[], width: number, target = 180): GridLayout {
  const { columns, tile } = fitColumns(width, target)
  const rows: GridRow[] = []
  let top = 0
  let i = 0
  while (i < items.length) {
    const month = items[i][2]
    let end = i
    while (end < items.length && items[end][2] === month) end++
    rows.push({ type: 'header', month, top, height: HEADER_HEIGHT, count: end - i })
    top += HEADER_HEIGHT
    for (let s = i; s < end; s += columns) {
      rows.push({ type: 'items', month, top, height: tile + GAP, start: s, end: Math.min(s + columns, end) })
      top += tile + GAP
    }
    i = end
  }
  return { rows, columns, tile, height: top }
}

/** Index of the first row whose bottom is below `y` (binary search). */
export function rowAt(rows: GridRow[], y: number): number {
  let lo = 0
  let hi = rows.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].top + rows[mid].height <= y) lo = mid + 1
    else hi = mid
  }
  return Math.max(0, lo)
}

/** Rows to render for a scroll position, plus `overscan` screens above and below. */
export function visibleRows(layout: GridLayout, scrollTop: number, viewport: number, overscan = 1): GridRow[] {
  if (!layout.rows.length) return []
  const from = rowAt(layout.rows, Math.max(0, scrollTop - viewport * overscan))
  const to = rowAt(layout.rows, scrollTop + viewport * (1 + overscan))
  return layout.rows.slice(from, to + 1)
}

const monthNames = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** "2023-07" -> "July 2023" (in the user's language). */
export function monthLabel(month: string): string {
  if (month === BEST_MATCHES) return 'Best matches'
  const [y, m] = month.split('-').map(Number)
  if (!y || !m) return month
  return monthNames.format(new Date(Date.UTC(y, m - 1, 1)))
}

/** 75.4 -> "1:15", 3725 -> "1:02:05". */
export function formatDuration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return ''
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
