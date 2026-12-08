/**
 * Offline reverse geocoding: GPS coordinates -> "City, Region, Country".
 * Data: places.tsv, built from GeoNames (CC BY 4.0) by scripts/build-places.mjs.
 * Nothing is sent anywhere; lookups are a nearest-neighbour search over a 1° grid.
 */
export interface Place {
  name: string
  region: string
  country: string
  /** "Paris, Île-de-France, France" */
  label: string
}

const EARTH_KM = 6371
const toRad = (d: number) => (d * Math.PI) / 180

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a = Math.sin(toRad(lat2 - lat1) / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(toRad(lon2 - lon1) / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)))
}

const cellKey = (latCell: number, lonCell: number) => latCell * 1000 + (((lonCell % 360) + 360) % 360)

export class PlaceIndex {
  private lat: Float64Array
  private lon: Float64Array
  private rows: string[][]
  private cells = new Map<number, number[]>()

  /** `tsv`: lines of lat, lon, name, region, country. Blank lines and lines starting with # are ignored. */
  constructor(tsv: string) {
    this.rows = tsv
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => l.replace(/\r$/, '').split('\t'))
      .filter((r) => r.length >= 5 && Number.isFinite(Number(r[0])) && Number.isFinite(Number(r[1])))
    this.lat = Float64Array.from(this.rows, (r) => Number(r[0]))
    this.lon = Float64Array.from(this.rows, (r) => Number(r[1]))
    for (let i = 0; i < this.rows.length; i++) {
      const k = cellKey(Math.floor(this.lat[i]), Math.floor(this.lon[i]))
      let list = this.cells.get(k)
      if (!list) this.cells.set(k, (list = []))
      list.push(i)
    }
  }

  get size(): number {
    return this.rows.length
  }

  /** The nearest place within `maxKm`, or null (open sea, Antarctica, bad coordinates). */
  nearest(lat: number, lon: number, maxKm = 100): Place | null {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
    const latCells = Math.ceil(maxKm / 111) + 1
    const cos = Math.max(Math.cos(toRad(Math.min(89, Math.abs(lat) + latCells))), 0.01)
    const lonCells = Math.min(180, Math.ceil(maxKm / (111 * cos)) + 1)
    const cLat = Math.floor(lat)
    const cLon = Math.floor(lon)
    let best = -1
    let bestKm = maxKm
    for (let dy = -latCells; dy <= latCells; dy++) {
      for (let dx = -lonCells; dx <= lonCells; dx++) {
        const list = this.cells.get(cellKey(cLat + dy, cLon + dx))
        if (!list) continue
        for (const i of list) {
          const km = distanceKm(lat, lon, this.lat[i], this.lon[i])
          if (km <= bestKm) {
            bestKm = km
            best = i
          }
        }
      }
    }
    if (best < 0) return null
    const [, , name, region, country] = this.rows[best]
    return { name, region, country, label: [name, region, country].filter(Boolean).join(', ') }
  }
}

let shared: PlaceIndex | null = null

/** The app's place table, loaded on first use (about 50k places). */
export async function placeIndex(): Promise<PlaceIndex> {
  if (!shared) shared = new PlaceIndex((await import('./places.tsv?raw')).default)
  return shared
}
