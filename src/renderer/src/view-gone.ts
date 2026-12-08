import type { LibraryFilter } from '@shared/library'

type Ids = { albums: Set<number>; tags: Set<number> }

/**
 * True when the open album/tag view was deleted: it was in the previous list and is not in the current one.
 * A view that is not listed yet (album just created, list still reloading) is not "gone".
 */
export function viewGone(view: LibraryFilter | { type: 'settings' }, previous: Ids, current: Ids): boolean {
  if (view.type === 'album') return previous.albums.has(view.id) && !current.albums.has(view.id)
  if (view.type === 'tag') return previous.tags.has(view.id) && !current.tags.has(view.id)
  return false
}
