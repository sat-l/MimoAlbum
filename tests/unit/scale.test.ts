import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JS helpers for the nightly workflow
import { compare, imageUrls, planLibrary, sizedUrl } from '../../scripts/scale/lib.mjs'

describe('nightly scale helpers', () => {
  it('reads image URLs from the Unsplash Lite TSV by column name', () => {
    const tsv = [
      'photo_id\tphoto_url\tphoto_image_url\tphoto_width',
      'a\thttps://unsplash.com/photos/a\thttps://images.unsplash.com/photo-1\t4000',
      'b\thttps://unsplash.com/photos/b\tnot-a-url\t4000',
      'c\thttps://unsplash.com/photos/c\thttps://images.unsplash.com/photo-3\t4000',
      'd\thttps://unsplash.com/photos/d\thttps://images.unsplash.com/photo-4\t4000'
    ].join('\r\n')
    expect(imageUrls(tsv, 2)).toEqual(['https://images.unsplash.com/photo-1', 'https://images.unsplash.com/photo-3'])
    expect(() => imageUrls('x\ty\n1\t2', 1)).toThrow(/photo_image_url/)
  })

  it('asks for a 2000 px JPEG', () => {
    expect(sizedUrl('https://images.unsplash.com/photo-1?ixid=abc')).toBe('https://images.unsplash.com/photo-1?ixid=abc&w=2000&q=80&fm=jpg')
  })

  it('spreads items over folders, reusing the sources', () => {
    const plan = planLibrary(3, 1001)
    expect(plan).toHaveLength(1001)
    expect(plan[0]).toEqual([0, 'set-000/img-000000.jpg'])
    expect(plan[4]).toEqual([1, 'set-000/img-000004.jpg'])
    expect(plan[1000]).toEqual([1, 'set-002/img-001000.jpg'])
    expect(new Set(plan.map((p: [number, string]) => p[1])).size).toBe(1001)
    expect(() => planLibrary(0, 5)).toThrow()
  })

  it('flags metrics over their limit or missing', () => {
    const thresholds = { a: { label: 'A', max: 10, unit: 'ms' }, b: { label: 'B', max: 5, unit: 'MB' }, c: { label: 'C', max: 1, unit: 'min' } }
    const { failures, table } = compare({ a: 9.94, b: 6 }, thresholds)
    expect(failures.map((f: { key: string }) => f.key)).toEqual(['b', 'c'])
    expect(table).toContain('| A | 9.9 ms | 10 ms | ✅ |')
    expect(table).toContain('| B | 6 MB | 5 MB | ❌ |')
    expect(table).toContain('| C | missing | 1 min | ❌ |')
  })
})
