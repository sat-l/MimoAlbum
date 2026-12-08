/**
 * Grid selection rules (pure, unit-tested):
 * - Ctrl/Cmd+click toggles one item; Shift+click selects the range from the last clicked item.
 * - Plain click opens the item, unless a selection is in progress, then it toggles.
 */
export interface SelectionState {
  selected: Set<number>
  anchor: number | null
}

export const EMPTY_SELECTION: SelectionState = { selected: new Set(), anchor: null }

export type ClickResult = { open: number } | { selection: SelectionState }

export function clickTile(
  state: SelectionState,
  ids: number[],
  index: number,
  mods: { ctrl: boolean; shift: boolean; checkbox?: boolean }
): ClickResult {
  const id = ids[index]
  if (mods.shift && state.anchor !== null) {
    const a = ids.indexOf(state.anchor)
    if (a !== -1) {
      const [from, to] = a < index ? [a, index] : [index, a]
      const selected = new Set(state.selected)
      for (let i = from; i <= to; i++) selected.add(ids[i])
      return { selection: { selected, anchor: state.anchor } }
    }
  }
  if (mods.ctrl || mods.checkbox || state.selected.size > 0) {
    const selected = new Set(state.selected)
    if (selected.has(id)) selected.delete(id)
    else selected.add(id)
    return { selection: { selected, anchor: id } }
  }
  return { open: index }
}

/** Drops selected ids that are no longer in the grid (deleted files, removed from album). */
export function pruneSelection(state: SelectionState, ids: number[]): SelectionState {
  const present = new Set(ids)
  const selected = new Set([...state.selected].filter((id) => present.has(id)))
  return selected.size === state.selected.size ? state : { selected, anchor: state.anchor !== null && present.has(state.anchor) ? state.anchor : null }
}
