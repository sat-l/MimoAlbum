import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { mediaKindFromPath } from '@shared/media'
import { EventEmitter } from 'node:events'
import { FolderError, folderProblem, type FolderProblem, type LibraryFolder, type ScanProgress } from '@shared/library'
import type { MediaMetadata } from '@shared/media'
import { LibraryDb } from './db'
import { scanFolder } from './scanner'

export interface LibraryEvents {
  progress: [ScanProgress]
  changed: []
}

export interface LibraryOptions {
  /** Debounce for file-system change events before rescanning. */
  watchDelayMs?: number
  extract?: (path: string) => Promise<MediaMetadata | null>
}

/**
 * Owns the database, runs scans one at a time, and watches imported folders so that
 * new, changed, renamed and deleted files show up while the app runs.
 */
export class Library extends EventEmitter<LibraryEvents> {
  private watchers = new Map<number, FSWatcher>()
  private timers = new Map<number, NodeJS.Timeout>()
  /** Watcher events since the last check, per folder: name -> saw a create/delete/rename. Null = unknown, rescan. */
  private pending = new Map<number, Map<string, boolean> | null>()
  private queue: number[] = []
  private running: { folderId: number; abort: AbortController } | null = null
  private idle: Promise<void> = Promise.resolve()
  private closed = false
  /** Folders the last scan couldn't read (unplugged drive, no permission). */
  private problems = new Map<number, FolderProblem>()

  constructor(readonly db: LibraryDb, private readonly opts: LibraryOptions = {}) {
    super()
  }

  /** Call once at startup: catches up on changes made while the app was closed, then watches. */
  start() {
    for (const f of this.db.listFolders()) {
      this.watchFolder(f)
      this.enqueue(f.id)
    }
  }

  folders(): LibraryFolder[] {
    return this.db.listFolders().map((f) => (this.problems.has(f.id) ? { ...f, problem: this.problems.get(f.id) } : f))
  }

  async addFolder(path: string): Promise<LibraryFolder> {
    const full = resolve(path)
    let isDir: boolean
    try {
      isDir = (await stat(full)).isDirectory()
    } catch (e) {
      throw new FolderError(folderProblem(e), full)
    }
    if (!isDir) throw new FolderError('not-a-folder', full)
    const existing = this.db.listFolders()
    const inside = existing.find((f) => isInside(full, f.path))
    if (inside) return inside // already covered by an imported parent folder
    // A new parent folder replaces imported sub-folders, so files are never listed twice.
    for (const child of existing.filter((f) => isInside(f.path, full))) this.removeFolder(child.id)
    const folder = this.db.addFolder(full)
    this.watchFolder(folder)
    this.enqueue(folder.id)
    this.emit('changed')
    return folder
  }

  removeFolder(id: number) {
    if (this.running?.folderId === id) this.running.abort.abort()
    this.queue = this.queue.filter((q) => q !== id)
    this.unwatch(id)
    this.problems.delete(id)
    this.db.removeFolder(id)
    this.emit('changed')
  }

  rescan(id?: number) {
    for (const f of this.db.listFolders()) if (id === undefined || f.id === id) this.enqueue(f.id)
  }

  /** Cancels the running scan and anything queued. Already-read files stay in the library. */
  cancel() {
    this.queue = []
    this.running?.abort.abort()
  }

  /** Resolves when no scan is running or queued (used by tests). */
  async whenIdle() {
    while (this.running || this.queue.length) await this.idle
  }

  close() {
    this.closed = true
    this.cancel()
    for (const id of [...this.watchers.keys()]) this.unwatch(id)
  }

  private enqueue(id: number) {
    if (this.closed || this.queue.includes(id)) return
    this.queue.push(id)
    if (!this.running) this.idle = this.drain()
  }

  private async drain() {
    while (this.queue.length && !this.closed) {
      const folderId = this.queue.shift()!
      const folder = this.db.listFolders().find((f) => f.id === folderId)
      if (!folder) continue
      const abort = new AbortController()
      this.running = { folderId, abort }
      const base = { folderId, folderPath: folder.path }
      let last = 0
      try {
        await scanFolder(this.db, folderId, folder.path, {
          signal: abort.signal,
          extract: this.opts.extract,
          onProgress: (p) => {
            // Throttle UI updates to ~10 per second, but always send phase changes.
            const now = Date.now()
            if (p.phase === 'reading' && p.done !== 0 && p.done !== p.total && now - last < 100) return
            last = now
            this.emit('progress', { ...base, ...p })
          }
        })
        this.problems.delete(folderId)
      } catch (e) {
        if (e instanceof FolderError) this.problems.set(folderId, e.problem)
        if (!abort.signal.aborted) {
          this.emit('progress', { ...base, phase: 'error', done: 0, total: 0, added: 0, updated: 0, removed: 0, moved: 0, error: String(e) })
        } else {
          this.emit('progress', { ...base, phase: 'cancelled', done: 0, total: 0, added: 0, updated: 0, removed: 0, moved: 0 })
        }
      } finally {
        this.running = null
      }
      this.emit('changed')
    }
  }

  private watchFolder(folder: LibraryFolder) {
    if (this.watchers.has(folder.id)) return
    try {
      const w = watch(folder.path, { recursive: true }, (event, name) => this.onWatchEvent(folder.id, event, name))
      w.on('error', () => this.unwatch(folder.id)) // e.g. the folder or drive went away
      this.watchers.set(folder.id, w)
    } catch {
      // Folder missing (e.g. unplugged drive): it is rescanned at next start.
    }
  }

  private onWatchEvent(id: number, event: string, name: string | Buffer | null) {
    const names = this.pending.has(id) ? this.pending.get(id)! : new Map<string, boolean>()
    if (names === null || !name) this.pending.set(id, null)
    else {
      const key = name.toString()
      this.pending.set(id, names.set(key, names.get(key) || event === 'rename'))
    }
    clearTimeout(this.timers.get(id))
    this.timers.set(id, setTimeout(() => this.checkPending(id), this.opts.watchDelayMs ?? 1500))
  }

  /**
   * Rescans only when something relevant changed. Reading files can itself raise watch events
   * (Windows updates "last access" times), which must not trigger endless rescans.
   */
  private async checkPending(id: number) {
    const names = this.pending.get(id)
    this.pending.delete(id)
    const folder = this.db.listFolders().find((f) => f.id === id)
    if (!folder || names === undefined) return
    if (names === null || (await Promise.all([...names].map(([n, renamed]) => this.isRelevant(join(folder.path, n), renamed)))).some(Boolean)) {
      this.enqueue(id)
    }
  }

  private async isRelevant(path: string, createdOrRenamed: boolean): Promise<boolean> {
    let s
    try {
      s = await stat(path)
    } catch {
      return true // deleted or renamed away
    }
    // Folder contents report their own events; only a new or renamed folder needs a rescan.
    if (s.isDirectory()) return createdOrRenamed
    if (!mediaKindFromPath(path)) return false
    const known = this.db.stampByPath(path)
    return !known || known.size !== s.size || Math.round(known.mtimeMs) !== Math.round(s.mtimeMs)
  }

  private unwatch(id: number) {
    this.watchers.get(id)?.close()
    this.watchers.delete(id)
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    this.pending.delete(id)
  }
}

/** True if `child` is `parent` or inside it. Case-insensitive on Windows. */
export function isInside(child: string, parent: string): boolean {
  const norm = (p: string) => {
    const r = resolve(p)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  const c = norm(child)
  const p = norm(parent)
  const sep = process.platform === 'win32' ? '\\' : '/'
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep)
}
