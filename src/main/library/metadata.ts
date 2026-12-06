import { open, stat } from 'node:fs/promises'
import exifr from 'exifr'
import { imageSize } from 'image-size'
import {
  extensionOf,
  fromExifTags,
  fromProbe,
  mediaKindFromPath,
  orientationSwapsAxes,
  type MediaMetadata
} from '@shared/media'
import { findExifBlock } from './exif-block'
import { probe } from './ffprobe'

/** Photos keep their metadata near the start; reading 1 MB covers JPEG, HEIC, PNG, WebP and TIFF-based RAW. */
const HEAD_BYTES = 1024 * 1024

const EXIF_OPTIONS = {
  tiff: true,
  exif: true,
  gps: true,
  ifd1: false,
  interop: false,
  xmp: false,
  icc: false,
  iptc: false,
  jfif: false,
  ihdr: false,
  reviveValues: false,
  translateValues: false,
  translateKeys: true,
  mergeOutput: true,
  silentErrors: false
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function readHead(file: string): Promise<Uint8Array> {
  const handle = await open(file, 'r')
  try {
    const { size } = await handle.stat()
    const buf = new Uint8Array(Math.min(size, HEAD_BYTES))
    await handle.read(buf, 0, buf.length, 0)
    return buf
  } finally {
    await handle.close()
  }
}

/** Earliest believable file timestamp. Copies on Windows reset the creation time but keep the modified time. */
async function fileTime(file: string): Promise<string> {
  const s = await stat(file)
  const times = [s.birthtimeMs, s.mtimeMs].filter((t) => t > 0)
  return new Date(times.length ? Math.min(...times) : Date.now()).toISOString()
}

async function readExif(head: Uint8Array, ext: string): Promise<Record<string, unknown> | undefined> {
  const direct = ['jpg', 'jpeg', 'jpe', 'tif', 'tiff', 'dng', 'cr2', 'nef', 'nrw', 'arw', 'orf', 'rw2', 'pef', 'srw']
  if (direct.includes(ext)) {
    try {
      return await exifr.parse(head, EXIF_OPTIONS)
    } catch (e) {
      // Fall through: some files have EXIF that only the block scanner finds.
      const block = findExifBlock(head)
      if (!block) throw e
      return exifr.parse(block, EXIF_OPTIONS)
    }
  }
  const block = findExifBlock(head)
  return block ? exifr.parse(block, EXIF_OPTIONS) : undefined
}

async function photo(file: string, base: MediaMetadata): Promise<MediaMetadata> {
  const m = { ...base }
  const ext = extensionOf(file)
  let head: Uint8Array
  try {
    head = await readHead(file)
  } catch (e) {
    m.errors.push(`read: ${message(e)}`)
    return m
  }
  if (head.length === 0) {
    m.errors.push('empty file')
    return m
  }

  let raw: { width?: number; height?: number } = {}
  try {
    raw = imageSize(head)
  } catch (e) {
    m.errors.push(`dimensions: ${message(e)}`)
  }

  try {
    const exif = fromExifTags(await readExif(head, ext))
    m.orientation = exif.orientation
    m.make = exif.make
    m.model = exif.model
    m.gps = exif.gps
    if (exif.capturedAt) {
      m.capturedAt = exif.capturedAt.iso
      m.hasTimeZone = exif.capturedAt.hasTimeZone
      m.capturedAtSource = 'exif'
    }
  } catch (e) {
    m.errors.push(`exif: ${message(e)}`)
  }

  if (raw.width && raw.height) {
    const swap = orientationSwapsAxes(m.orientation)
    m.width = swap ? raw.height : raw.width
    m.height = swap ? raw.width : raw.height
  }
  return m
}

async function video(file: string, base: MediaMetadata, ffprobe?: string): Promise<MediaMetadata> {
  const m = { ...base }
  try {
    const v = fromProbe(await probe(file, ffprobe))
    Object.assign(m, { width: v.width, height: v.height, durationSec: v.durationSec, gps: v.gps, make: v.make, model: v.model })
    if (v.capturedAt) {
      m.capturedAt = v.capturedAt
      m.hasTimeZone = true
      m.capturedAtSource = 'video'
    }
  } catch (e) {
    m.errors.push(`probe: ${message(e).split('\n')[0]}`)
  }
  return m
}

export interface ExtractOptions {
  /** Override the ffprobe binary (tests, or a user-provided FFmpeg). */
  ffprobe?: string
}

/**
 * Reads metadata for one photo or video. Never throws for a bad file: problems are
 * reported in `errors` and the capture date falls back to the file's timestamps.
 * Returns null for files that are not photos or videos.
 */
export async function extractMetadata(file: string, opts: ExtractOptions = {}): Promise<MediaMetadata | null> {
  const kind = mediaKindFromPath(file)
  if (!kind) return null
  const base: MediaMetadata = {
    kind,
    width: null,
    height: null,
    orientation: 1,
    capturedAt: new Date(0).toISOString(),
    capturedAtSource: 'file',
    hasTimeZone: true,
    make: null,
    model: null,
    gps: null,
    durationSec: null,
    errors: []
  }
  try {
    base.capturedAt = await fileTime(file)
  } catch (e) {
    base.errors.push(`stat: ${message(e)}`)
  }
  return kind === 'photo' ? photo(file, base) : video(file, base, opts.ffprobe)
}
