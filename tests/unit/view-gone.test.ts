import { describe, expect, it } from 'vitest'
import { viewGone } from '../../src/renderer/src/view-gone'

const ids = (albums: number[], tags: number[] = []) => ({ albums: new Set(albums), tags: new Set(tags) })

describe('viewGone', () => {
  it('keeps a just-created album open while the album list is still reloading', () => {
    // Regression: Windows CI bounced back to Library right after "New album".
    expect(viewGone({ type: 'album', id: 7 }, ids([1]), ids([1]))).toBe(false)
  })
  it('leaves an album that was deleted', () => {
    expect(viewGone({ type: 'album', id: 7 }, ids([1, 7]), ids([1]))).toBe(true)
  })
  it('leaves a tag that is no longer used', () => {
    expect(viewGone({ type: 'tag', id: 3 }, ids([], [3]), ids([], []))).toBe(true)
    expect(viewGone({ type: 'tag', id: 3 }, ids([], [3]), ids([], [3]))).toBe(false)
  })
  it('never leaves other views', () => {
    expect(viewGone({ type: 'favorites' }, ids([1]), ids([]))).toBe(false)
  })
})
