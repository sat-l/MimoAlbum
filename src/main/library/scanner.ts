import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { mediaKindFromPath, type MediaMetadata } from '@shared/media'
import { FolderError, folderProblem, type ScanProgress, type ScanSummary } from '@shared/library'
import type { FileStamp, LibraryDb } from './db'
import { extractMetadata } from './metadata'

/** Folders we never descend into: hidden folders and Windows system folders. */
const SKIP_DIRS = new Set(['$recycle.bin', 'system volume information', 'node_modules'])

export interface FoundFile {
  path: string
  size: number
  mtimeMs: number
}

/** Recursively lists media files. Unreadable folders are skipped; symlinks are not followed. */
export async function findMediaFiles(root: string, signal?: AbortSignal): Promise<FoundFile[]> {
  const out: FoundFile[] = []
  const dirs = [root]
  while (dirs.length) {
    signal?.throwIfAborted()
    const dir = dirs.pop()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && !SKIP_DIRS.has(e.name.toLowerCase())) dirs.push(full)
      } else if (e.isFile() && !e.name.startsWith('.') && mediaKindFromPath(e.name)) {
        try {
          const s = await stat(full)
          out.push({ path: full, size: s.size, mtimeMs: Math.round(s.mtimeMs) })
        } catch {
          // Deleted between readdir and stat.
        }
      }
    }
  }
  return out
}

export interface ScanPlan {
  added: FoundFile[]
  changed: FoundFile[]
  removed: FileStamp[]
  /** Same size and modified time, new path: a rename or move. */
  moved: { from: FileStamp; to: FoundFile }[]
  unchanged: number
}

/** Compares what is on disk with what the library knows. Pure, so it is unit-tested. */
export function planScan(known: FileStamp[], found: FoundFile[]): ScanPlan {
  const byPath = new Map(known.map((k) => [k.path, k]))
  const seen = new Set<string>()
  const added: FoundFile[] = []
  const changed: FoundFile[] = []
  let unchanged = 0
  for (const f of found) {
    seen.add(f.path)
    const k = byPath.get(f.path)
    if (!k) added.push(f)
    else if (k.size !== f.size || Math.round(k.mtimeMs) !== f.mtimeMs) changed.push(f)
    else unchanged++
  }
  const removed = known.filter((k) => !seen.has(k.path))

  // Pair removed and added files with a unique size+mtime match.
  const key = (size: number, mtime: number) => `${size}:${Math.round(mtime)}`
  const count = (items: { size: number; mtimeMs: number }[]) => {
    const m = new Map<string, number>()
    for (const i of items) m.set(key(i.size, i.mtimeMs), (m.get(key(i.size, i.mtimeMs)) ?? 0) + 1)
    return m
  }
  const removedCounts = count(removed)
  const addedCounts = count(added)
  const moved: ScanPlan['moved'] = []
  for (const r of [...removed]) {
    const k = key(r.size, r.mtimeMs)
    if (removedCounts.get(k) !== 1 || addedCounts.get(k) !== 1) continue
    const to = added.find((a) => key(a.size, a.mtimeMs) === k)!
    moved.push({ from: r, to })
    removed.splice(removed.indexOf(r), 1)
    added.splice(added.indexOf(to), 1)
  }
  return { added, changed, removed, moved, unchanged }
}

/** Runs `fn` over items with limited parallelism, stopping early when aborted. */
async function eachLimited<T>(items: T[], limit: number, signal: AbortSignal | undefined, fn: (item: T) => Promise<void>) {
  let next = 0
  const worker = async () => {
    while (next < items.length && !signal?.aborted) await fn(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

export interface ScanOptions {
  signal?: AbortSignal
  onProgress?: (p: Omit<ScanProgress, 'folderId' | 'folderPath'>) => void
  extract?: (path: string) => Promise<MediaMetadata | null>
  concurrency?: number
}

/**
 * Brings the library in line with one folder on disk. Only new or changed files are read.
 * Work done before a cancel is kept; the next scan continues from there.
 */
export async function scanFolder(db: LibraryDb, folderId: number, root: string, opts: ScanOptions = {}): Promise<ScanSummary> {
  const { signal, onProgress } = opts
  const extract = opts.extract ?? ((p: string) => extractMetadata(p))
  const report = (phase: ScanProgress['phase'], done: number, total: number, s: ScanSummary) =>
    onProgress?.({ phase, done, total, added: s.added, updated: s.updated, removed: s.removed, moved: s.moved })

  const summary: ScanSummary = { added: 0, updated: 0, removed: 0, moved: 0, unchanged: 0 }
  // An unplugged drive or offline share looks like an empty folder. Never treat that as
  // "every file was deleted": keep the library (and its albums/tags) until it comes back.
  // Reading the folder itself (not just checking it exists) also catches "no permission".
  try {
    if (!(await stat(root)).isDirectory()) throw new FolderError('not-a-folder', root)
    await readdir(root)
  } catch (e) {
    throw new FolderError(folderProblem(e), root)
  }
  report('discovering', 0, 0, summary)
  const found = await findMediaFiles(root, signal)
  const plan = planScan(db.stamps(folderId), found)
  summary.unchanged = plan.unchanged

  db.transaction(() => {
    db.removeMedia(plan.removed.map((r) => r.id))
    for (const m of plan.moved) db.moveMedia(m.from.id, m.to.path, m.to.mtimeMs)
  })
  summary.removed = plan.removed.length
  summary.moved = plan.moved.length

  const toRead = [...plan.added.map((f) => ({ f, isNew: true })), ...plan.changed.map((f) => ({ f, isNew: false }))]
  let done = 0
  report('reading', 0, toRead.length, summary)
  await eachLimited(toRead, opts.concurrency ?? 4, signal, async ({ f, isNew }) => {
    const meta = await extract(f.path)
    if (meta && !signal?.aborted) {
      db.upsertMedia(folderId, f.path, f.size, f.mtimeMs, meta)
      if (isNew) summary.added++
      else summary.updated++
    }
    done++
    report('reading', done, toRead.length, summary)
  })
  report(signal?.aborted ? 'cancelled' : 'done', done, toRead.length, summary)
  return summary
}
