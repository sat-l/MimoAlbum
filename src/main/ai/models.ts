import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AiStatus, ModelManifest, ModelState } from '@shared/ai'
import { ChecksumError, downloadFile, type DownloadOptions } from './download'

type ModelStatus = Pick<AiStatus, 'state' | 'received' | 'total' | 'error'>

/**
 * The AI model on disk: downloads it when asked, checks every file, and reports progress.
 * Emits 'status' with a ModelStatus whenever something changes.
 */
export class ModelStore extends EventEmitter {
  private current: ModelStatus
  private abort: AbortController | null = null

  constructor(
    private readonly root: string,
    readonly manifest: ModelManifest | null,
    private readonly options: Pick<DownloadOptions, 'fetch' | 'retries' | 'retryDelayMs'> = {}
  ) {
    super()
    const total = manifest?.files.reduce((n, f) => n + f.size, 0) ?? 0
    this.current = { state: !manifest ? 'unavailable' : this.isReady() ? 'ready' : 'missing', received: 0, total }
    if (this.current.state === 'ready') this.current.received = total
  }

  get dir(): string {
    return join(this.root, this.manifest?.id ?? 'none')
  }

  status(): ModelStatus {
    return { ...this.current }
  }

  /** Files are ready when a record of their checked hashes matches the manifest and sizes still match. */
  isReady(): boolean {
    const m = this.manifest
    if (!m) return false
    try {
      const record = JSON.parse(readFileSync(join(this.dir, 'ready.json'), 'utf8')) as { version: number; sha256: string[] }
      return record.version === m.version
        && m.files.every((f, i) => record.sha256[i] === f.sha256 && statSync(join(this.dir, f.name)).size === f.size)
    } catch {
      return false
    }
  }

  /** Downloads whatever is missing. Safe to call again while it runs. */
  async ensure(): Promise<void> {
    const m = this.manifest
    if (!m || this.abort || this.isReady()) {
      if (m && !this.abort && this.current.state !== 'ready') this.set('ready', { received: this.current.total })
      return
    }
    const abort = (this.abort = new AbortController())
    this.set('downloading', { received: 0, error: undefined })
    try {
      mkdirSync(this.dir, { recursive: true })
      rmSync(join(this.dir, 'ready.json'), { force: true })
      let done = 0
      for (const f of m.files) {
        await downloadFile(f, this.dir, {
          ...this.options,
          signal: abort.signal,
          onProgress: (n) => this.progress(done + n)
        })
        done += f.size
      }
      writeFileSync(join(this.dir, 'ready.json'), JSON.stringify({ version: m.version, sha256: m.files.map((f) => f.sha256) }))
      this.set('ready', { received: this.current.total })
    } catch (err) {
      if (abort.signal.aborted) this.set('missing', {})
      else this.set('error', { error: describe(err) })
    } finally {
      if (this.abort === abort) this.abort = null
    }
  }

  /** Stops a download. The part already downloaded is kept, so it resumes later. */
  cancel() {
    this.abort?.abort(new Error('cancelled'))
  }

  /** Bytes the model takes on disk, including a partial download. */
  diskBytes(): number {
    return folderBytes(this.root)
  }

  /** Deletes the model files. */
  remove() {
    this.cancel()
    rmSync(this.root, { recursive: true, force: true })
    this.set(this.manifest ? 'missing' : 'unavailable', { received: 0 })
  }

  private lastProgress = 0
  private progress(received: number) {
    this.current.received = received
    const now = Date.now()
    if (now - this.lastProgress >= 250) {
      this.lastProgress = now
      this.emit('status', this.status())
    }
  }

  private set(state: ModelState, patch: Partial<ModelStatus>) {
    this.current = { ...this.current, ...patch, state }
    if (state !== 'error') delete this.current.error
    this.emit('status', this.status())
  }
}

function folderBytes(dir: string): number {
  let n = 0
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      n += e.isDirectory() ? folderBytes(p) : e.isFile() ? statSync(p).size : 0
    }
  } catch {
    // missing folder: nothing used
  }
  return n
}

function describe(err: unknown): string {
  if (err instanceof ChecksumError) return 'The AI model was damaged while downloading. Try again.'
  const status = (err as { status?: unknown })?.status
  if (typeof status === 'number') return `The AI model couldn't be downloaded (server error ${status}). Try again later.`
  return "The AI model couldn't be downloaded. Check your internet connection and try again."
}
