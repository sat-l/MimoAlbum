import { EventEmitter } from 'node:events'
import type { IndexStatus } from '@shared/ai'
import { meanVector, quantize } from '@shared/vectors'
import type { LibraryDb } from '../library/db'
import type { ThumbSource } from '../thumbs/thumbnailer'

export interface IndexerDeps extends BackgroundOptions {
  db: Pick<LibraryDb, 'embeddingQueue' | 'saveEmbeddings' | 'embeddingCounts'>
  /** The item's thumbnail file (null if it can't be read). */
  thumbnail(src: ThumbSource): Promise<string | null>
  /** Frames spread through a video. */
  videoFrames(src: ThumbSource, count: number): Promise<Uint8Array[]>
  embed(inputs: (string | Uint8Array)[]): Promise<Float32Array[]>
  /** Which model makes the embeddings (manifest id and version). */
  model: string
  /** After each batch is saved (null vec = unreadable). */
  onSaved?(rows: { id: number; vec: Uint8Array | null }[]): void
}

const VIDEO_FRAMES = 3

/** What a background indexer needs besides its own work. */
export interface BackgroundOptions {
  /** False once the AI process has stopped: then failures say nothing about the files. */
  ready(): boolean
  /** Wait this long after the user scrolls or views something before working again. */
  idleMs?: number
  batchSize?: number
  log?: { info(...a: unknown[]): void; warn(...a: unknown[]): void }
}

/**
 * Works through the library in the background, newest first, in small batches. Emits 'status'.
 * - Picks up where it left off: what's done is in the database.
 * - Pauses while the user is busy (activity()), and when asked (setPaused).
 * - New or changed files are found the next time it looks (wake()).
 * Subclasses say what's left (queue), how far along it is (counts), and do the work (process).
 */
export abstract class BackgroundIndexer extends EventEmitter {
  private paused = false
  protected stopped = true
  /** The library database is closed, or about to be: never read it again. */
  private closed = false
  private looping = false
  private lastActivity = 0
  private counted: { done: number; total: number; found?: number } = { done: 0, total: 0 }
  private wakeUp: (() => void) | null = null
  /** A wake() that came while the loop wasn't asleep: the next sleep returns at once. */
  private woken = false

  constructor(private readonly opts: BackgroundOptions, private readonly name: string) {
    super()
  }

  protected abstract counts(): { done: number; total: number; found?: number }
  protected abstract queue(limit: number): ThumbSource[]
  protected abstract process(batch: ThumbSource[]): Promise<void>

  status(): IndexStatus {
    return { ...this.counted, paused: this.paused, running: this.looping && !this.paused && !this.stopped }
  }

  start() {
    this.opts.log?.info(`${this.name} started`)
    this.stopped = false
    this.refreshCounts()
    void this.loop()
  }

  stop() {
    this.stopped = true
    this.wake()
  }

  /** The app is quitting: stop for good. Call before the library database closes. */
  close() {
    this.closed = true
    this.stop()
  }

  setPaused(paused: boolean) {
    this.paused = paused
    this.emit('status', this.status())
    this.wake()
  }

  /** The user is scrolling or viewing: hold off for a moment. */
  activity() {
    this.lastActivity = Date.now()
  }

  /** Something changed (new files, a restart): look for work again. */
  wake() {
    this.refreshCounts()
    if (this.wakeUp) this.wakeUp()
    else this.woken = true
  }

  protected refreshCounts() {
    if (this.closed) return
    this.counted = this.counts()
    this.emit('status', this.status())
  }

  private sleep(ms: number) {
    if (this.woken) {
      this.woken = false
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t)
        if (this.wakeUp === done) this.wakeUp = null
        resolve()
      }
      const t = setTimeout(done, ms)
      this.wakeUp = done
    })
  }

  private async loop() {
    if (this.looping) return
    this.looping = true
    const idleMs = this.opts.idleMs ?? 1500
    try {
      while (!this.stopped) {
        if (this.paused) {
          await this.sleep(60_000)
          continue
        }
        const quietFor = Date.now() - this.lastActivity
        if (quietFor < idleMs) {
          await this.sleep(idleMs - quietFor)
          continue
        }
        this.woken = false // about to look at the queue, which sees everything that came before
        const batch = this.queue(this.opts.batchSize ?? 8)
        if (batch.length === 0) {
          this.refreshCounts()
          await this.sleep(60_000) // nothing to do until something changes
          continue
        }
        const t0 = Date.now()
        try {
          await this.process(batch)
        } catch (e) {
          // Never let one bad batch end indexing for good: note it and carry on after a pause.
          this.opts.log?.warn(`${this.name}: batch failed`, e)
          await this.sleep(5_000)
          continue
        }
        this.opts.log?.info(`${this.name}: ${batch.length} items in ${Date.now() - t0} ms`)
        if (!this.opts.ready()) {
          await this.sleep(60_000) // the AI is restarting: wait to be woken
          continue
        }
        this.refreshCounts()
        await new Promise((r) => setImmediate(r)) // let other work in
      }
    } finally {
      this.looping = false
      this.emit('status', this.status())
    }
  }
}

/** Embeds every item for search by meaning (photos from their thumbnail, videos from a few frames). */
export class Indexer extends BackgroundIndexer {
  constructor(private readonly deps: IndexerDeps) {
    super(deps, 'indexing')
  }

  protected counts() {
    return this.deps.db.embeddingCounts(this.deps.model)
  }

  protected queue(limit: number) {
    return this.deps.db.embeddingQueue(this.deps.model, limit)
  }

  protected async process(batch: ThumbSource[]) {
    const photos: { src: ThumbSource; file: string }[] = []
    const rows: { src: ThumbSource; vec: Uint8Array | null }[] = []
    for (const src of batch) {
      if (src.kind === 'video') {
        const frames = await this.deps.videoFrames(src, VIDEO_FRAMES).catch(() => [])
        const vecs = frames.length ? await this.deps.embed(frames).catch(() => null) : null
        rows.push({ src, vec: vecs?.length ? quantize(meanVector(vecs)) : null })
      } else {
        const file = await this.deps.thumbnail(src).catch(() => null)
        if (file) photos.push({ src, file })
        else rows.push({ src, vec: null })
      }
    }
    if (photos.length) {
      try {
        const vecs = await this.deps.embed(photos.map((p) => p.file))
        photos.forEach((p, i) => rows.push({ src: p.src, vec: quantize(vecs[i]) }))
      } catch {
        // One bad image fails the batch: try them one by one so the rest still get indexed.
        for (const p of photos) {
          const v = await this.deps.embed([p.file]).catch(() => null)
          rows.push({ src: p.src, vec: v ? quantize(v[0]) : null })
        }
      }
    }
    // If the AI stopped mid-batch, the failures are its, not the files': save nothing, retry later.
    if (this.stopped || !this.deps.ready()) return
    this.deps.db.saveEmbeddings(this.deps.model, rows)
    this.deps.onSaved?.(rows.map((r) => ({ id: r.src.id, vec: r.vec })))
  }
}
