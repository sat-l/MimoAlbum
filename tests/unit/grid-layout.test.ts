import { describe, expect, it } from 'vitest'
import type { TimelineEntry } from '@shared/library'
import { GAP, HEADER_HEIGHT, buildLayout, fitColumns, formatDuration, monthLabel, rowAt, visibleRows } from '../../src/renderer/src/grid-layout'

const items = (spec: [string, number][]): TimelineEntry[] => {
  let id = 1
  return spec.flatMap(([month, n]) => Array.from({ length: n }, () => [id++, 'p', month, null, 0] as TimelineEntry))
}

describe('fitColumns', () => {
  it('fills the width with tiles near the target size', () => {
    const { columns, tile } = fitColumns(1000, 180)
    expect(columns).toBe(5)
    expect(columns * tile + (columns - 1) * GAP).toBeCloseTo(1000)
  })
  it('never goes below two columns', () => {
    expect(fitColumns(100, 180).columns).toBe(2)
  })
})

describe('buildLayout', () => {
  it('groups by month with a header and rows per month', () => {
    const l = buildLayout(items([['2024-05', 7], ['2024-04', 2]]), 1000)
    expect(l.rows.map((r) => r.type)).toEqual(['header', 'items', 'items', 'header', 'items'])
    expect(l.rows[0]).toMatchObject({ month: '2024-05', count: 7, top: 0 })
    expect(l.rows[1]).toMatchObject({ start: 0, end: 5, top: HEADER_HEIGHT })
    expect(l.rows[2]).toMatchObject({ start: 5, end: 7 })
    expect(l.rows[4]).toMatchObject({ start: 7, end: 9 })
    const last = l.rows.at(-1)!
    expect(l.height).toBeCloseTo(last.top + last.height)
  })

  it('handles an empty library and 50,000 items quickly', () => {
    expect(buildLayout([], 1000).rows).toEqual([])
    const big = items(Array.from({ length: 120 }, (_, i) => [`20${String(10 + Math.floor(i / 12))}-${String((i % 12) + 1).padStart(2, '0')}`, 417] as [string, number]))
    const t = performance.now()
    const l = buildLayout(big, 1400)
    expect(performance.now() - t).toBeLessThan(100)
    expect(l.rows.filter((r) => r.type === 'header')).toHaveLength(120)
  })
})

describe('virtualization', () => {
  const l = buildLayout(items([['2024-05', 500], ['2024-04', 500]]), 1000)

  it('finds the row at a scroll position', () => {
    expect(rowAt(l.rows, 0)).toBe(0)
    const r = l.rows[30]
    expect(rowAt(l.rows, r.top + 1)).toBe(30)
  })

  it('renders only rows near the viewport', () => {
    const rows = visibleRows(l, 20_000, 800)
    expect(rows.length).toBeLessThan(25)
    expect(rows[0].top).toBeLessThanOrEqual(20_000 - 800)
    expect(rows.at(-1)!.top + rows.at(-1)!.height).toBeGreaterThanOrEqual(20_000 + 1600)
  })
})

describe('labels', () => {
  it('formats months and durations', () => {
    expect(monthLabel('2023-07')).toMatch(/2023/)
    expect(monthLabel('bad')).toBe('bad')
    expect(formatDuration(75.4)).toBe('1:15')
    expect(formatDuration(3725)).toBe('1:02:05')
    expect(formatDuration(null)).toBe('')
  })
})
