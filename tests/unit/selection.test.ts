import { describe, expect, it } from 'vitest'
import { EMPTY_SELECTION, clickTile, pruneSelection } from '../../src/renderer/src/selection'

const ids = [10, 11, 12, 13, 14]
const none = { ctrl: false, shift: false }

describe('clickTile', () => {
  it('opens the item on a plain click when nothing is selected', () => {
    expect(clickTile(EMPTY_SELECTION, ids, 2, none)).toEqual({ open: 2 })
  })

  it('toggles with Ctrl-click or the checkbox', () => {
    const r = clickTile(EMPTY_SELECTION, ids, 1, { ctrl: true, shift: false })
    expect('selection' in r && [...r.selection.selected]).toEqual([11])
    const r2 = 'selection' in r ? clickTile(r.selection, ids, 1, { ctrl: false, shift: false, checkbox: true }) : r
    expect('selection' in r2 && r2.selection.selected.size).toBe(0)
  })

  it('a plain click toggles while a selection is in progress', () => {
    const start = { selected: new Set([10]), anchor: 10 }
    const r = clickTile(start, ids, 3, none)
    expect('selection' in r && [...r.selection.selected].sort()).toEqual([10, 13])
  })

  it('Shift-click selects the range from the anchor, in either direction', () => {
    const start = { selected: new Set([13]), anchor: 13 }
    const r = clickTile(start, ids, 1, { ctrl: false, shift: true })
    expect('selection' in r && [...r.selection.selected].sort()).toEqual([11, 12, 13])
    expect('selection' in r && r.selection.anchor).toBe(13)
  })

  it('Shift-click without an anchor acts like a toggle', () => {
    const r = clickTile(EMPTY_SELECTION, ids, 4, { ctrl: false, shift: true })
    expect(r).toEqual({ open: 4 })
  })
})

describe('pruneSelection', () => {
  it('drops ids that left the grid and keeps the same object when nothing changed', () => {
    const s = { selected: new Set([10, 99]), anchor: 99 }
    const p = pruneSelection(s, ids)
    expect([...p.selected]).toEqual([10])
    expect(p.anchor).toBeNull()
    const same = { selected: new Set([10]), anchor: 10 }
    expect(pruneSelection(same, ids)).toBe(same)
  })
})
