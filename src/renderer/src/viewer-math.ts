/** Zoom/pan state for the photo viewer. Scale 1 = fit to screen; x/y offset from center in px. */
export interface ZoomState {
  scale: number
  x: number
  y: number
}

export const FIT: ZoomState = { scale: 1, x: 0, y: 0 }
export const MAX_SCALE = 8

/** Keeps the zoomed image covering the screen: it can't be dragged away from the edges. */
export function clampPan(z: ZoomState, width: number, height: number): ZoomState {
  if (z.scale <= 1) return FIT
  const maxX = ((z.scale - 1) * width) / 2
  const maxY = ((z.scale - 1) * height) / 2
  return { scale: z.scale, x: Math.max(-maxX, Math.min(maxX, z.x)), y: Math.max(-maxY, Math.min(maxY, z.y)) }
}

/**
 * Zooms by `factor`, keeping the point under the cursor in place.
 * (px, py) is the cursor position relative to the center of the viewer.
 */
export function zoomAt(z: ZoomState, factor: number, px: number, py: number, width: number, height: number): ZoomState {
  const scale = Math.max(1, Math.min(MAX_SCALE, z.scale * factor))
  const k = scale / z.scale
  return clampPan({ scale, x: px - (px - z.x) * k, y: py - (py - z.y) * k }, width, height)
}

export function panBy(z: ZoomState, dx: number, dy: number, width: number, height: number): ZoomState {
  return clampPan({ ...z, x: z.x + dx, y: z.y + dy }, width, height)
}

/** Horizontal swipe direction, or 0 if the gesture was too short or mostly vertical. */
export function swipeDirection(dx: number, dy: number, threshold = 60): -1 | 0 | 1 {
  if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.5) return 0
  return dx < 0 ? 1 : -1 // swipe left = next
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n
  let i = -1
  do {
    v /= 1024
    i++
  } while (v >= 1024 && i < units.length - 1)
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}

export function formatCoords(lat: number, lon: number): string {
  const f = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(4)}° ${v >= 0 ? pos : neg}`
  return `${f(lat, 'N', 'S')}, ${f(lon, 'E', 'W')}`
}

/**
 * Shows the capture time as the clock read where it was taken (not converted to this
 * computer's time zone), with the offset when known: "Fri, 14 Jul 2023, 18:32 (UTC+02:00)".
 */
export function formatCaptured(capturedAt: string, hasTimeZone: boolean): string {
  const m = capturedAt.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/)
  if (!m) return capturedAt
  const wall = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)))
  const text = new Intl.DateTimeFormat(undefined, {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC'
  }).format(wall)
  if (!hasTimeZone || !m[7]) return text
  return `${text} (UTC${m[7] === 'Z' ? '' : m[7]})`
}
