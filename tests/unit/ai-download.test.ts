import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ChecksumError, downloadFile } from '../../src/main/ai/download'
import { ModelStore } from '../../src/main/ai/models'
import type { ModelFile, ModelManifest } from '../../src/shared/ai'

const body = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 251))
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

let server: Server
let base: string
let dir: string
/** Every request the server saw, with its Range header. */
let requests: { path: string; range?: string }[]
/** Requests to answer with an error (by count) before behaving. */
let failNext = 0
/** Cut the connection after this many bytes on the next request. */
let cutAfter: number | null = null

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mimo-dl-'))
  requests = []
  failNext = 0
  cutAfter = null
  server = createServer((req, res) => {
    requests.push({ path: req.url ?? '', range: req.headers.range })
    if (failNext > 0) {
      failNext--
      req.socket.destroy() // looks like being offline
      return
    }
    if (req.url === '/missing') return void res.writeHead(404).end()
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '')
    const start = m ? Number(m[1]) : 0
    if (start >= body.length) return void res.writeHead(416).end()
    const chunk = body.subarray(start)
    res.writeHead(m ? 206 : 200, { 'content-length': chunk.length })
    if (cutAfter !== null) {
      const n = cutAfter
      cutAfter = null
      res.write(chunk.subarray(0, n), () => setTimeout(() => res.socket?.destroy(), 100)) // let the bytes arrive first
      return
    }
    res.end(chunk)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise((r) => server.close(r))
  rmSync(dir, { recursive: true, force: true })
})

const file = (over: Partial<ModelFile> = {}): ModelFile => ({ name: 'model.onnx', url: `${base}/model.onnx`, sha256: sha(body), size: body.length, ...over })

describe('model download', () => {
  it('downloads, checks the SHA-256 and moves the file into place', async () => {
    const seen: number[] = []
    const path = await downloadFile(file(), dir, { onProgress: (n) => seen.push(n) })
    expect(readFileSync(path).equals(body)).toBe(true)
    expect(existsSync(`${path}.part`)).toBe(false)
    expect(seen.at(-1)).toBe(body.length)
  })

  it('resumes a partial download with a Range request', async () => {
    writeFileSync(join(dir, 'model.onnx.part'), body.subarray(0, 100_000))
    const path = await downloadFile(file(), dir)
    expect(requests).toEqual([{ path: '/model.onnx', range: 'bytes=100000-' }])
    expect(readFileSync(path).equals(body)).toBe(true)
  })

  it('picks up again after the connection drops mid-file', async () => {
    cutAfter = 50_000
    const path = await downloadFile(file(), dir, { retryDelayMs: 1 })
    expect(requests).toHaveLength(2)
    expect(requests[1].range).toMatch(/^bytes=\d+-$/)
    expect(readFileSync(path).equals(body)).toBe(true)
  })

  it('retries while offline, then gives up', async () => {
    failNext = 2
    await expect(downloadFile(file(), dir, { retryDelayMs: 1 })).resolves.toContain('model.onnx')
    failNext = 99
    rmSync(join(dir, 'model.onnx'))
    await expect(downloadFile(file(), dir, { retries: 2, retryDelayMs: 1 })).rejects.toThrow()
    expect(existsSync(join(dir, 'model.onnx'))).toBe(false)
  })

  it('rejects and deletes a file whose SHA-256 does not match', async () => {
    await expect(downloadFile(file({ sha256: 'a'.repeat(64) }), dir)).rejects.toBeInstanceOf(ChecksumError)
    expect(existsSync(join(dir, 'model.onnx'))).toBe(false)
    expect(existsSync(join(dir, 'model.onnx.part'))).toBe(false)
  })

  it('does not retry when the server refuses (404)', async () => {
    await expect(downloadFile(file({ url: `${base}/missing` }), dir, { retryDelayMs: 1 })).rejects.toThrow('404')
    expect(requests).toHaveLength(1)
  })

  it('stops when cancelled and keeps the part for later', async () => {
    const abort = new AbortController()
    cutAfter = 0 // the first request stalls after the headers, then drops
    const p = downloadFile(file(), dir, { signal: abort.signal, retryDelayMs: 10_000 })
    setTimeout(() => abort.abort(new Error('cancelled')), 50)
    await expect(p).rejects.toThrow('cancelled')
    expect(existsSync(join(dir, 'model.onnx'))).toBe(false)
  })
})

describe('model store', () => {
  const manifest = (): ModelManifest => ({
    id: 'test-model', version: 1, credit: 'test',
    files: [file(), file({ name: 'second.bin' })]
  })

  it('downloads every file, reports progress, and is ready after a restart', async () => {
    const store = new ModelStore(dir, manifest())
    expect(store.status().state).toBe('missing')
    const states: string[] = []
    store.on('status', (s) => states.push(s.state))
    await store.ensure()
    expect(store.status()).toMatchObject({ state: 'ready', received: body.length * 2, total: body.length * 2 })
    expect(states[0]).toBe('downloading')
    expect(new ModelStore(dir, manifest()).status().state).toBe('ready')
  })

  it('downloads again when a file is damaged on disk or the model version changes', async () => {
    await new ModelStore(dir, manifest()).ensure()
    writeFileSync(join(dir, 'test-model', 'second.bin'), 'oops')
    expect(new ModelStore(dir, manifest()).status().state).toBe('missing')
    await new ModelStore(dir, manifest()).ensure()
    expect(new ModelStore(dir, { ...manifest(), version: 2 }).status().state).toBe('missing')
  })

  it('reports a plain-language error', async () => {
    const store = new ModelStore(dir, { ...manifest(), files: [file({ sha256: 'b'.repeat(64) })] })
    await store.ensure()
    expect(store.status()).toMatchObject({ state: 'error', error: expect.stringContaining('damaged') })
  })

  it('says there is no model when the app has none yet', () => {
    expect(new ModelStore(dir, null).status().state).toBe('unavailable')
  })
})
