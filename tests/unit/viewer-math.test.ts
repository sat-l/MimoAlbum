import { describe, expect, it } from 'vitest'
import { FIT, MAX_SCALE, clampPan, formatBytes, formatCaptured, formatCoords, panBy, swipeDirection, zoomAt } from '../../src/renderer/src/viewer-math'

describe('zoom and pan', () => {
  it('zooms around the cursor and keeps that point still', () => {
    const z = zoomAt(FIT, 2, 100, 50, 1000, 800)
    expect(z.scale).toBe(2)
    // The image point under the cursor (100, 50) stays under it: x - (px - x) / scale stays put.
    expect(z.x).toBe(-100)
    expect(z.y).toBe(-50)
  })

  it('never zooms out past fit or in past the maximum', () => {
    expect(zoomAt(FIT, 0.5, 0, 0, 1000, 800)).toEqual(FIT)
    expect(zoomAt({ scale: 6, x: 0, y: 0 }, 4, 0, 0, 1000, 800).scale).toBe(MAX_SCALE)
  })

  it('keeps the image covering the screen while panning', () => {
    const z = panBy({ scale: 2, x: 0, y: 0 }, 5000, -5000, 1000, 800)
    expect(z).toEqual({ scale: 2, x: 500, y: -400 })
    expect(clampPan({ scale: 1, x: 30, y: 30 }, 1000, 800)).toEqual(FIT)
  })
})

describe('swipeDirection', () => {
  it('detects clear horizontal swipes only', () => {
    expect(swipeDirection(-120, 10)).toBe(1) // left = next
    expect(swipeDirection(120, 10)).toBe(-1)
    expect(swipeDirection(30, 0)).toBe(0)
    expect(swipeDirection(100, 90)).toBe(0) // mostly vertical
  })
})

describe('formatters', () => {
  it('formats file sizes', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB')
  })

  it('formats coordinates with hemispheres', () => {
    expect(formatCoords(48.8584, 2.2945)).toBe('48.8584° N, 2.2945° E')
    expect(formatCoords(-33.8568, -43.2)).toBe('33.8568° S, 43.2000° W')
  })

  it('shows the local clock time where the photo was taken, with its offset', () => {
    const withZone = formatCaptured('2023-07-14T18:32:05.000+02:00', true)
    expect(withZone).toMatch(/(18|0?6):32/) // 24 h or 12 h clock, depending on the user's locale
    expect(withZone).toMatch(/UTC\+02:00/)
    expect(formatCaptured('2021-01-02T03:04:05.000', false)).toMatch(/0?3:04/)
    expect(formatCaptured('2024-03-01T10:20:30.000Z', true)).toMatch(/10:20.*\(UTC\)/)
    expect(formatCaptured('garbage', false)).toBe('garbage')
  })
})
