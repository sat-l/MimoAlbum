import { describe, expect, it } from 'vitest'
import { PlaceIndex, distanceKm, placeIndex } from '../../src/main/library/places'

const TABLE = [
  '# comment line',
  '48.8534\t2.3488\tParis\tÎle-de-France\tFrance',
  '48.8000\t2.1300\tVersailles\tÎle-de-France\tFrance',
  '-18.1416\t178.4419\tSuva\tCentral\tFiji',
  '-16.4500\t-179.9000\tWest of the line\t\tSomewhere',
  '51.5085\t-0.1257\tLondon\tEngland\tUnited Kingdom',
  'bad\tline',
  ''
].join('\n')

describe('PlaceIndex', () => {
  const places = new PlaceIndex(TABLE)

  it('parses the table and skips comments and bad lines', () => {
    expect(places.size).toBe(5)
  })

  it('finds the nearest place and builds a label', () => {
    expect(places.nearest(48.8584, 2.2945)).toEqual({ name: 'Paris', region: 'Île-de-France', country: 'France', label: 'Paris, Île-de-France, France' })
    expect(places.nearest(48.805, 2.12)?.name).toBe('Versailles')
    expect(places.nearest(51.5, 0)?.label).toBe('London, England, United Kingdom')
  })

  it('leaves out an empty region', () => {
    expect(places.nearest(-16.45, -179.95)?.label).toBe('West of the line, Somewhere')
  })

  it('searches across the 180° meridian', () => {
    expect(places.nearest(-16.45, 179.95)?.name).toBe('West of the line')
  })

  it('returns null far from any place and for bad coordinates', () => {
    expect(places.nearest(0, -30)).toBeNull() // mid-Atlantic
    expect(places.nearest(48.8584, 2.2945, 1)).toBeNull() // Paris is ~4 km away
    expect(places.nearest(NaN, 2)).toBeNull()
    expect(places.nearest(91, 0)).toBeNull()
  })

  it('measures distance on the globe', () => {
    expect(distanceKm(48.8534, 2.3488, 51.5085, -0.1257)).toBeCloseTo(343.5, 0)
  })
})

describe('bundled place table', () => {
  it('loads and names the countries of the test photos', async () => {
    const places = await placeIndex()
    expect(places.size).toBeGreaterThan(40_000) // the full GeoNames table, not a placeholder
    expect(places.nearest(48.8584, 2.2945)?.country).toBe('France')
    expect(places.nearest(-22.9519, -43.2105)?.country).toBe('Brazil')
    expect(places.nearest(-33.8568, 151.2153)?.country).toBe('Australia')
  })

  it('names well-known spots after the right town', async () => {
    const places = await placeIndex()
    expect(places.nearest(48.8606, 2.3376)?.label).toBe('Paris, Île-de-France, France') // the Louvre
    expect(places.nearest(37.8199, -122.4783)?.label).toMatch(/^(San Francisco|Sausalito), California, United States$/) // Golden Gate Bridge
    expect(places.nearest(35.6586, 139.7454)?.country).toBe('Japan') // Tokyo Tower
    expect(places.nearest(27.1751, 78.0421)?.label).toBe('Agra, Uttar Pradesh, India') // Taj Mahal
    expect(places.nearest(-13.1631, -72.545)?.country).toBe('Peru') // Machu Picchu: remote, nearest town ~10 km
    expect(places.nearest(0, -30)).toBeNull() // mid-Atlantic
  })
})
