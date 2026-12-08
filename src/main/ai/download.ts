import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ModelFile } from '@shared/ai'

export class ChecksumError extends Error {
  constructor(name: string) {
    super(`${name} was damaged while downloading`)
  }
}

export interface DownloadOptions {
  fetch?: typeof fetch
  signal?: AbortSignal
  /** Bytes of this file received so far (including any earlier, resumed part). */
  onProgress?: (received: number) => void
  /** Attempts after a network error (offline, dropped connection) before giving up. */
  retries?: number
  retryDelayMs?: number
}

const sizeOf = (file: string) => {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

const removeFile = (file: string) => {
  try {
    unlinkSync(file)
  } catch {
    // already gone
  }
}

export async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true })
  })

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`the download server answered ${status}`)
  }
}

/**
 * Downloads one model file into dir, resuming a partial download (name.part) where it stopped.
 * The file is only moved into place once its SHA-256 matches; a mismatch deletes it.
 */
export async function downloadFile(file: ModelFile, dir: string, opts: DownloadOptions = {}): Promise<string> {
  const { fetch: get = fetch, signal, onProgress, retries = 5, retryDelayMs = 2000 } = opts
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, file.name)
  const part = `${dest}.part`
  for (let attempt = 0; ; attempt++) {
    let have = sizeOf(part)
    if (have > file.size) {
      removeFile(part)
      have = 0
    }
    onProgress?.(have)
    if (have === file.size) break
    try {
      const res = await get(file.url, { signal, headers: have ? { range: `bytes=${have}-` } : {} })
      if (res.status === 416) {
        removeFile(part) // the part doesn't fit the file on the server: start again
        continue
      }
      if (!res.ok || !res.body) throw new HttpError(res.status)
      const resumed = res.status === 206
      let received = resumed ? have : 0
      const counted = Readable.fromWeb(res.body as never).on('data', (chunk: Buffer) => {
        received += chunk.length
        onProgress?.(received)
      })
      await pipeline(counted, createWriteStream(part, { flags: resumed ? 'a' : 'w' }), { signal })
      if (sizeOf(part) < file.size) throw new Error('the connection closed early')
    } catch (err) {
      if (signal?.aborted) throw signal.reason
      // Server refusals (404, 403...) won't fix themselves; network trouble might.
      if (err instanceof HttpError && err.status >= 400 && err.status < 500) throw err
      if (attempt >= retries) throw err
      await wait(retryDelayMs * Math.min(2 ** attempt, 15), signal)
    }
  }
  if ((await sha256Of(part)) !== file.sha256) {
    removeFile(part)
    throw new ChecksumError(file.name)
  }
  renameSync(part, dest)
  return dest
}
