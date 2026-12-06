import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { extractMetadata } from '../../src/main/library/metadata'

/** Fixtures come from scripts/generate_media_fixtures.py; expected values are written alongside them. */
const DIR = join(__dirname, '..', 'fixtures', 'media')
type Expected = Record<string, string | number | boolean | null>
const expected: Record<string, Expected> = JSON.parse(readFileSync(join(DIR, 'expected.json'), 'utf8'))

describe('extractMetadata on fixture files', () => {
  for (const [name, exp] of Object.entries(expected)) {
    it(name, async () => {
      const m = await extractMetadata(join(DIR, name))
      expect(m).not.toBeNull()
      if (!m) return
      expect(m.kind).toBe(exp.kind)
      expect(m.capturedAtSource).toBe(exp.capturedAtSource)
      expect(Number.isNaN(Date.parse(m.capturedAt))).toBe(false)
      if ('capturedAt' in exp) expect(m.capturedAt).toBe(exp.capturedAt)
      if ('width' in exp) expect(m.width).toBe(exp.width)
      if ('height' in exp) expect(m.height).toBe(exp.height)
      if ('orientation' in exp) expect(m.orientation).toBe(exp.orientation)
      if ('make' in exp) expect(m.make).toBe(exp.make)
      if ('model' in exp) expect(m.model).toBe(exp.model)
      if ('durationSec' in exp) expect(m.durationSec).toBeCloseTo(exp.durationSec as number, 1)
      if (exp.lat === null) expect(m.gps).toBeNull()
      else if ('lat' in exp) {
        expect(m.gps?.lat).toBeCloseTo(exp.lat as number, 4)
        expect(m.gps?.lon).toBeCloseTo(exp.lon as number, 4)
      }
      if ('alt' in exp) expect(m.gps?.alt).toBeCloseTo(exp.alt as number, 0)
      if (exp.hasErrors) expect(m.errors.length).toBeGreaterThan(0)
      // Files with good metadata should parse cleanly.
      if (exp.capturedAtSource !== 'file') expect(m.errors).toEqual([])
    })
  }

  it('returns null for non-media files', async () => {
    expect(await extractMetadata(join(DIR, 'expected.json'))).toBeNull()
  })

  it('reports a missing file instead of throwing', async () => {
    const m = await extractMetadata(join(DIR, 'does-not-exist.jpg'))
    expect(m?.errors.length).toBeGreaterThan(0)
  })
})
