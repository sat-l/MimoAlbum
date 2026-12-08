import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import exifr from 'exifr'
import sharp, { type Sharp } from 'sharp'
import { extensionOf } from '@shared/media'
import { decodeHeicInline, type HeicDecoder } from './heic'

// libvips caches open files; on Windows that stops users deleting or renaming their photos.
// Each thumbnail is made once, so the cache brings nothing here.
sharp.cache(false)

/** Longest side of a cached thumbnail: crisp for ~240 px tiles on high-DPI screens. */
export const THUMB_SIZE = 480
/** Longest side of a full-screen preview, for formats the viewer cannot show directly (HEIC, TIFF, RAW). */
export const PREVIEW_SIZE = 2560
export type Variant = 'thumb' | 'preview'
const VARIANTS: Record<Variant, { size: number; quality: number }> = {
  thumb: { size: THUMB_SIZE, quality: 72 },
  preview: { size: PREVIEW_SIZE, quality: 85 }
}
const RAW_EXTENSIONS = new Set(['dng', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'orf', 'rw2', 'raf', 'pef', 'srw'])
const HEIC_EXTENSIONS = new Set(['heic', 'heif'])

export interface ThumbSource {
  id: number
  path: string
  kind: 'photo' | 'video'
  size: number
  mtimeMs: number
  orientation: number
  durationSec: number | null
}

export interface ThumbnailerOptions {
  ffmpeg: string
  decodeHeic?: HeicDecoder
  /** How many thumbnails are generated at once. */
  concurrency?: number
}

/** The ffmpeg binary bundled with the app (outside app.asar so it can run). */
export function ffmpegPath(): string {
  if (process.env.MIMO_FFMPEG_PATH) return process.env.MIMO_FFMPEG_PATH
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('ffmpeg-static') as string).replace('app.asar', 'app.asar.unpacked')
}

/** EXIF orientation -> the rotate/flip sharp needs to show the image upright. */
function applyOrientation(img: Sharp, orientation: number): Sharp {
  switch (orientation) {
    case 2: return img.flop()
    case 3: return img.rotate(180)
    case 4: return img.flip()
    case 5: return img.rotate(90).flop()
    case 6: return img.rotate(90)
    case 7: return img.rotate(270).flop()
    case 8: return img.rotate(270)
    default: return img
  }
}

const resize = (img: Sharp, variant: Variant = 'thumb') => {
  const { size, quality } = VARIANTS[variant]
  return img.resize(size, size, { fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer()
}

/**
 * Makes and caches small WebP thumbnails. Each one is generated once and reused until the
 * original file changes. Requests are served newest-first, so what is on screen comes first.
 */
export class Thumbnailer {
  private inflight = new Map<string, Promise<string | null>>()
  private failed = new Set<string>()
  private queue: (() => void)[] = []
  private active = 0
  private readonly decodeHeic: HeicDecoder
  private readonly concurrency: number
  generated = 0

  constructor(private readonly cacheDir: string, private readonly opts: ThumbnailerOptions) {
    this.decodeHeic = opts.decodeHeic ?? decodeHeicInline
    this.concurrency = opts.concurrency ?? 3
  }

  /** Cache file for this version of the item. A changed original gets a new file name. */
  cachePath(src: ThumbSource, variant: Variant = 'thumb'): string {
    const hash = createHash('sha1').update(`${src.path}|${src.size}|${Math.round(src.mtimeMs)}|${src.orientation}`).digest('hex').slice(0, 12)
    const suffix = variant === 'thumb' ? '' : `-${variant}`
    return join(this.cacheDir, (src.id % 256).toString(16).padStart(2, '0'), `${src.id}-${hash}${suffix}.webp`)
  }

  /** Path to the thumbnail, generating it if needed. Null if the file cannot be read. */
  async get(src: ThumbSource, variant: Variant = 'thumb'): Promise<string | null> {
    const file = this.cachePath(src, variant)
    if (this.failed.has(file)) return null
    try {
      await stat(file)
      return file
    } catch {
      // not cached yet
    }
    let job = this.inflight.get(file)
    if (!job) {
      job = this.schedule(() => this.generate(src, file, variant)).finally(() => this.inflight.delete(file))
      this.inflight.set(file, job)
    }
    return job
  }

  private schedule<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.active++
        fn().then(resolve, reject).finally(() => {
          this.active--
          this.queue.pop()?.() // newest request first
        })
      }
      if (this.active < this.concurrency) run()
      else this.queue.push(run)
    })
  }

  private async generate(src: ThumbSource, file: string, variant: Variant): Promise<string | null> {
    try {
      const webp = await this.render(src, variant)
      await mkdir(join(file, '..'), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      await writeFile(tmp, webp)
      await rename(tmp, file)
      this.generated++
      return file
    } catch {
      this.failed.add(file)
      return null
    }
  }

  private async render(src: ThumbSource, variant: Variant): Promise<Buffer> {
    return resize(await this.decode(src), variant)
  }

  /** The item, upright, ready for sharp: decoded from HEIC, a RAW file's preview, or a video frame. */
  private async decode(src: ThumbSource): Promise<Sharp> {
    if (src.kind === 'video') return sharp(await this.videoFrame(src))
    const ext = extensionOf(src.path)
    if (HEIC_EXTENSIONS.has(ext)) {
      const raw = await this.decodeHeic(src.path)
      return applyOrientation(sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } }), src.orientation)
    }
    if (RAW_EXTENSIONS.has(ext)) {
      // Use the preview JPEG the camera embedded; it does not carry the orientation itself.
      const preview = await exifr.thumbnail(await readFile(src.path))
      if (!preview) throw new Error('no embedded preview')
      return applyOrientation(sharp(Buffer.from(preview)), src.orientation)
    }
    // Read the file ourselves so no handle stays open. sharp applies EXIF orientation with rotate().
    return sharp(await readFile(src.path), { failOn: 'none', animated: false }).rotate()
  }

  /**
   * A photo for finding faces: upright, at most `size` px on its longest side, packed RGB bytes.
   * Bigger than a thumbnail (faces in group photos are small), and kept in memory only, never cached.
   */
  async rawImage(src: ThumbSource, size: number): Promise<{ data: Uint8Array; width: number; height: number }> {
    return this.schedule(async () => {
      // The same chain as thumbnails (decode, then resize), which the orientation tests cover.
      const { data, info } = await (await this.decode(src))
        .resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .removeAlpha()
        .toColourspace('srgb')
        .raw()
        .toBuffer({ resolveWithObject: true })
      return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height }
    })
  }

  /**
   * Frames spread through a video (for AI indexing), as PNG at thumbnail size. Runs in the same
   * queue as thumbnails. Frames that can't be read are left out.
   */
  async videoFrames(src: ThumbSource, count: number): Promise<Buffer[]> {
    const duration = src.durationSec ?? 0
    const times = duration > 0 ? Array.from({ length: count }, (_, i) => (duration * (i + 0.5)) / count) : [0]
    const frames = await Promise.all(times.map((t) => this.schedule(() => this.videoFrame(src, t)).catch(() => null)))
    return frames.filter((f): f is Buffer => f !== null)
  }

  /** One frame, by default about 10% in (at most 1 s), already rotated by ffmpeg. */
  private videoFrame(src: ThumbSource, at = Math.min(1, (src.durationSec ?? 0) * 0.1)): Promise<Buffer> {
    const args = [
      '-v', 'error', '-ss', at.toFixed(2), '-i', src.path, '-frames:v', '1',
      '-vf', `scale='min(${THUMB_SIZE},iw)':'min(${THUMB_SIZE},ih)':force_original_aspect_ratio=decrease`,
      '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'
    ]
    return new Promise((resolve, reject) => {
      execFile(this.opts.ffmpeg, args, { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 20_000, windowsHide: true }, (err, stdout) => {
        if (err) reject(err)
        else if (!stdout.length) reject(new Error('no frame'))
        else resolve(stdout)
      })
    })
  }
}
