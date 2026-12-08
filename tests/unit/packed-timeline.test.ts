import { describe, expect, it } from 'vitest'
import { packTimeline, unpackTimeline, type TimelineEntry } from '../../src/shared/library'

describe('packed timeline', () => {
  it('round-trips rows exactly, sharing month strings', () => {
    const rows = [
      [9, 0, '2024-05', null, 0],
      [7, 1, '2024-05', 12.5, 1],
      [3, 0, '2019-12', null, 1],
      [1, 1, '2019-12', 0, 0]
    ]
    const packed = packTimeline(rows)
    expect(packed.months).toEqual(['2024-05', '2019-12'])
    expect(unpackTimeline(packed)).toEqual<TimelineEntry[]>([
      [9, 'p', '2024-05', null, 0],
      [7, 'v', '2024-05', 12.5, 1],
      [3, 'p', '2019-12', null, 1],
      [1, 'v', '2019-12', 0, 0]
    ])
  })

  it('handles an empty timeline', () => {
    expect(unpackTimeline(packTimeline([]))).toEqual([])
  })
})
