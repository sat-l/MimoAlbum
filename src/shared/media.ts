/** Media types and pure metadata parsing. No file or process access here, so it is unit-testable. */
export type MediaKind = 'photo' | 'video'
export type CaptureSource = 'exif' | 'video' | 'file'

export interface GeoPoint {
  lat: number
  lon: number
  alt?: number
}

export interface MediaMetadata {
  kind: MediaKind
  /** Display size, after applying EXIF orientation or video rotation. Null if unreadable. */
  width: number | null
  height: number | null
  /** EXIF orientation 1-8 (1 = upright). Videos are always 1; their rotation is applied to width/height. */
  orientation: number
  /**
   * When the photo/video was taken, ISO 8601. With a time zone offset when known
   * (e.g. 2023-07-14T18:32:05.000+02:00), otherwise a local "wall clock" time without one.
   * Falls back to the file's timestamps (then always UTC with Z).
   */
  capturedAt: string
  capturedAtSource: CaptureSource
  hasTimeZone: boolean
  make: string | null
  model: string | null
  gps: GeoPoint | null
  durationSec: number | null
  /** Non-fatal problems while reading this file. The rest of the fields are still usable. */
  errors: string[]
}

export const PHOTO_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'jpe', 'png', 'webp', 'heic', 'heif', 'avif', 'gif', 'bmp', 'tif', 'tiff',
  // RAW formats: we use their embedded previews.
  'dng', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'orf', 'rw2', 'raf', 'pef', 'srw'
])
export const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'avi', 'mkv', 'webm', 'mts', 'm2ts', '3gp', 'wmv'])

export function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function mediaKindFromPath(path: string): MediaKind | null {
  const ext = extensionOf(path)
  if (PHOTO_EXTENSIONS.has(ext)) return 'photo'
  if (VIDEO_EXTENSIONS.has(ext)) return 'video'
  return null
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')
const OFFSET = /^([+-])(\d{2}):?(\d{2})$/

/** Parses an EXIF date ("2023:07:14 18:32:05") plus optional offset ("+02:00"). Rejects zero/invalid dates. */
export function parseExifDateTime(value: unknown, offset?: unknown): { iso: string; hasTimeZone: boolean } | null {
  if (typeof value !== 'string') return null
  const m = value.trim().match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/)
  if (!m) return null
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number)
  const ms = m[7] ? Number(m[7].padEnd(3, '0')) : 0
  if (y < 1800 || y > 2200 || mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null
  if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null
  const local = `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}.${pad(ms, 3)}`
  const off = typeof offset === 'string' ? offset.trim().match(OFFSET) : null
  if (off && Number(off[2]) <= 14 && Number(off[3]) < 60) {
    return { iso: `${local}${off[1]}${off[2]}:${off[3]}`, hasTimeZone: true }
  }
  return { iso: local, hasTimeZone: false }
}

/** Parses a video creation_time tag (ISO 8601 in UTC). Ignores the 1904/1970 "zero" dates cameras write. */
export function parseVideoCreationTime(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const t = Date.parse(value)
  if (Number.isNaN(t)) return null
  const year = new Date(t).getUTCFullYear()
  if (year <= 1970 || year > 2200) return null
  return new Date(t).toISOString()
}

/** Validates coordinates; rejects out-of-range values and the 0,0 "null island" many devices write. */
export function normalizeGps(lat: unknown, lon: unknown, alt?: unknown): GeoPoint | null {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null
  const round = (n: number) => Math.round(n * 1e6) / 1e6
  const point: GeoPoint = { lat: round(lat), lon: round(lon) }
  if (typeof alt === 'number' && Number.isFinite(alt)) point.alt = Math.round(alt * 10) / 10
  return point
}

/** Parses ISO 6709 location strings used by phones in videos, e.g. "+48.8584+002.2945+035.000/". */
export function parseIso6709(value: unknown): GeoPoint | null {
  if (typeof value !== 'string') return null
  const m = value.trim().match(/^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?/)
  if (!m) return null
  return normalizeGps(Number(m[1]), Number(m[2]), m[3] !== undefined ? Number(m[3]) : undefined)
}

/** EXIF orientations 5-8 are rotated by 90 degrees, so width and height swap on screen. */
export const orientationSwapsAxes = (orientation: number) => orientation >= 5 && orientation <= 8

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.replace(/\0/g, '').trim() : null)

export interface ExifFields {
  orientation: number
  capturedAt: { iso: string; hasTimeZone: boolean } | null
  make: string | null
  model: string | null
  gps: GeoPoint | null
}

/** Maps raw exifr output (reviveValues: false) to our fields, using the first valid capture date. */
export function fromExifTags(tags: Record<string, unknown> | undefined | null): ExifFields {
  const t = tags ?? {}
  const o = Number(t.Orientation)
  const capturedAt =
    parseExifDateTime(t.DateTimeOriginal, t.OffsetTimeOriginal) ??
    parseExifDateTime(t.CreateDate, t.OffsetTimeDigitized) ??
    parseExifDateTime(t.ModifyDate, t.OffsetTime)
  let alt = typeof t.GPSAltitude === 'number' ? t.GPSAltitude : undefined
  const altRef = t.GPSAltitudeRef
  const belowSea = altRef === 1 || (typeof altRef === 'object' && altRef !== null && Object.values(altRef)[0] === 1)
  if (alt !== undefined && belowSea) alt = -alt
  return {
    orientation: Number.isInteger(o) && o >= 1 && o <= 8 ? o : 1,
    capturedAt,
    make: text(t.Make),
    model: text(t.Model),
    gps: normalizeGps(t.latitude, t.longitude, alt)
  }
}

export interface VideoFields {
  width: number | null
  height: number | null
  durationSec: number | null
  capturedAt: string | null
  gps: GeoPoint | null
  make: string | null
  model: string | null
}

interface ProbeStream {
  codec_type?: string
  width?: number
  height?: number
  tags?: Record<string, string>
  side_data_list?: { rotation?: number }[]
}

/** Maps `ffprobe -show_format -show_streams -print_format json` output to our fields. */
export function fromProbe(probe: unknown): VideoFields {
  const p = (typeof probe === 'object' && probe ? probe : {}) as {
    streams?: ProbeStream[]
    format?: { duration?: string; tags?: Record<string, string> }
  }
  const video = p.streams?.find((s) => s.codec_type === 'video' && s.width && s.height)
  const tags: Record<string, string> = {}
  for (const [k, v] of Object.entries(p.format?.tags ?? {})) tags[k.toLowerCase()] = v
  const rotation =
    video?.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation ?? Number(video?.tags?.rotate ?? 0)
  const swap = Math.abs(Math.round(rotation)) % 180 === 90
  const duration = Number(p.format?.duration)
  return {
    width: video ? (swap ? video.height! : video.width!) : null,
    height: video ? (swap ? video.width! : video.height!) : null,
    durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) / 1000 : null,
    capturedAt:
      parseVideoCreationTime(tags['com.apple.quicktime.creationdate']) ??
      parseVideoCreationTime(tags.creation_time) ??
      parseVideoCreationTime(video?.tags?.creation_time),
    gps:
      parseIso6709(tags['com.apple.quicktime.location.iso6709']) ??
      parseIso6709(tags.location) ??
      parseIso6709(tags['location-eng']),
    make: text(tags['com.apple.quicktime.make'] ?? tags.make),
    model: text(tags['com.apple.quicktime.model'] ?? tags.model)
  }
}
