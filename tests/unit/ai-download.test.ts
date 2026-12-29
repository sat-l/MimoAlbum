import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChecksumError, downloadFile } from '../../src/main/ai/download'
import { EventEmitter } from 'node:events'
import { AiController } from '../../src/main/ai/controller'
import type { AiEngine } from '../../src/main/ai/engine'
import type { Indexer } from '../../src/main/ai/indexer'
import type { FaceIndexer } from '../../src/main/ai/face-indexer'
import type { BackgroundIndexer } from '../../src/main/ai/indexer'
import { ModelStore } from '../../src/main/ai/models'
import { SettingsStore } from '../../src/main/settings-store'
import { formatBytes, type ModelFile, type ModelManifest } from '../../src/shared/ai'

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

describe('AI data on disk', () => {
  const manifest = (): ModelManifest => ({ id: 'test-model', version: 1, credit: 'test', files: [file()] })

  it('says how much the model takes, partial downloads included, and deletes all of it', async () => {
    const store = new ModelStore(join(dir, 'models'), manifest())
    expect(store.diskBytes()).toBe(0)
    await store.ensure()
    expect(store.diskBytes()).toBeGreaterThanOrEqual(body.length)
    store.remove()
    expect(store.diskBytes()).toBe(0)
    expect(store.status().state).toBe('missing')
  })

  it('formats sizes for people', () => {
    expect(formatBytes(0)).toBe('0 MB')
    expect(formatBytes(20_000)).toBe('0.1 MB')
    expect(formatBytes(4_230_000)).toBe('4.2 MB')
    expect(formatBytes(153_400_000)).toBe('153 MB')
    expect(formatBytes(1_230_000_000)).toBe('1.2 GB')
  })
})

describe('AI settings controls', () => {
  /** A stand-in AI process that starts at once. */
  class FakeEngine extends EventEmitter {
    running = false
    lastExitCode: number | null = null
    /** Starts asked for, as [gpu]. */
    starts: boolean[] = []
    /** Crash (like a native crash: the process just dies) while loading on the graphics card. */
    crashOnGpu = false
    /** Crash while loading this many more times, wherever it loads. */
    crashes = 0
    start(_dir: string, gpu: boolean) {
      this.starts.push(gpu)
      if ((gpu && this.crashOnGpu) || this.crashes > 0) {
        if (!gpu || !this.crashOnGpu) this.crashes--
        // What AiEngine does when the process dies mid-load: the load fails, then 'exit'.
        return new Promise<'gpu' | 'cpu'>((_, reject) => setTimeout(() => {
          this.running = false
          this.lastExitCode = 3221225477
          reject(new Error('the AI process stopped'))
          this.emit('exit')
        }, 1))
      }
      this.running = true
      return Promise.resolve(gpu ? 'gpu' as const : 'cpu' as const)
    }
    stop() {
      this.running = false
    }
    faceLoads = 0
    async loadFaces() {
      this.faceLoads++
      return 'cpu' as const
    }
    textLoads = 0
    textFails = false
    async loadText() {
      this.textLoads++
      if (this.textFails) throw new Error('no')
      return 'cpu' as const
    }
  }
  class FakeIndexer extends EventEmitter {
    log: string[] = []
    status() {
      return { done: 7, total: 9, paused: false, running: true }
    }
    setPaused() {}
    start() {
      this.log.push('start')
    }
    stop() {
      this.log.push('stop')
    }
  }

  async function setup(gpuFound = false, prepare: (e: FakeEngine) => void = () => {}) {
    const settings = new SettingsStore(dir)
    settings.update({ ai: { enabled: true, gpuFound } })
    const models = new ModelStore(join(dir, 'models'), { id: 'test-model', version: 1, credit: 'test', files: [file()] })
    const engine = new FakeEngine()
    prepare(engine)
    const events: [string, unknown][] = []
    const ai = new AiController(settings, models, engine as unknown as AiEngine, (name, props) => events.push([name, props]))
    const indexer = new FakeIndexer()
    ai.setIndexer(indexer as unknown as Indexer)
    let cleared = 0
    ai.setDataClearer(() => cleared++)
    ai.start(null)
    await new Promise<void>((resolve) => ai.on('status', (s) => (s.engine === 'cpu' || s.engine === 'gpu') && resolve()))
    return { settings, models, engine, ai, indexer, events, cleared: () => cleared }
  }

  it('runs on the graphics card when one was found', async () => {
    const { ai, engine } = await setup(true)
    expect(engine.starts).toEqual([true])
    expect(ai.status()).toMatchObject({ state: 'ready', engine: 'gpu', gpuFailed: false })
  })

  it('falls back to the processor when the graphics card crashes the AI process while loading (#52)', async () => {
    const { ai, engine, events, indexer } = await setup(true, (e) => { e.crashOnGpu = true })
    await new Promise((r) => setTimeout(r, 20))
    expect(engine.starts).toEqual([true, false])
    expect(ai.ready).toBe(true)
    expect(ai.status()).toMatchObject({ state: 'ready', engine: 'cpu', gpuFailed: true })
    expect(indexer.log).toContain('start')
    expect(events.map((e) => e[0])).toEqual(expect.arrayContaining(['ai.gpu_crashed', 'ai.engine_started']))
    expect(events.map((e) => e[0])).not.toContain('ai.engine_failed')
    // Try again doesn't go back to the card that crashed.
    ai.retry()
    await new Promise((r) => setTimeout(r, 20))
    expect(engine.starts.at(-1)).not.toBe(true)
  })

  it('a crash while starting does not undo the automatic restart (#52)', async () => {
    const { ai, engine } = await setup(false, (e) => { e.crashes = 1 })
    await new Promise((r) => setTimeout(r, 20))
    expect(engine.starts).toEqual([false, false])
    expect(ai.ready).toBe(true)
    expect(ai.status()).toMatchObject({ state: 'ready', engine: 'cpu' })
  })

  it('says so when the AI keeps crashing, and Try again starts it', async () => {
    const statuses: string[] = []
    const settings = new SettingsStore(dir)
    settings.update({ ai: { enabled: true, gpuFound: false } })
    const models = new ModelStore(join(dir, 'models'), { id: 'test-model', version: 1, credit: 'test', files: [file()] })
    const engine = new FakeEngine()
    engine.crashes = 10
    const ai = new AiController(settings, models, engine as unknown as AiEngine)
    ai.on('status', (s) => statuses.push(s.state === 'error' ? 'error' : String(s.engine)))
    ai.start(null)
    // Wait for the status, not a fixed time: the download and three crashes take longer on a busy PC (#56).
    await vi.waitFor(() => expect(ai.status().state).toBe('error'), { timeout: 4000, interval: 5 })
    engine.crashes = 0
    statuses.length = 0
    ai.retry()
    expect(statuses[0]).not.toBe('error') // shows it's starting at once
    await vi.waitFor(() => expect(ai.status()).toMatchObject({ state: 'ready', engine: 'cpu' }), { timeout: 4000, interval: 5 })
  })

  async function withFaces() {
    const s = await setup()
    const faceModels = new ModelStore(join(dir, 'face-models'), { id: 'faces', version: 1, credit: 'test', files: [file({ name: 'detector.onnx' })] })
    const faceIndexer = new FakeIndexer()
    let facesCleared = 0
    s.ai.setFaceSupport({ models: faceModels, indexer: faceIndexer as unknown as FaceIndexer, clear: () => facesCleared++ })
    s.ai.retry() // what a restart does: picks up faces
    await new Promise<void>((resolve) => {
      const check = () => s.ai.status().faceStatus?.loaded && resolve()
      s.ai.on('status', check)
      check()
    })
    return { ...s, faceModels, faceIndexer, facesCleared: () => facesCleared }
  }

  async function withText(fails = false) {
    const s = await setup()
    s.engine.textFails = fails
    const textModels = new ModelStore(join(dir, 'text-models'), { id: 'text', version: 1, credit: 'test', files: [file({ name: 'textdet.onnx' })] })
    const textIndexer = new FakeIndexer()
    let textCleared = 0
    s.ai.setTextSupport({ models: textModels, indexer: textIndexer as unknown as BackgroundIndexer, clear: () => textCleared++ })
    s.ai.retry()
    await new Promise<void>((resolve) => {
      const check = () => {
        const t = s.ai.status().textStatus
        if (t?.loaded || t?.state === 'error') resolve()
      }
      s.ai.on('status', check)
      check()
    })
    return { ...s, textModels, textIndexer, textCleared: () => textCleared }
  }

  it('starts reading text after the AI: downloads the text models, loads them, reads photos', async () => {
    const { ai, engine, textModels, textIndexer, events } = await withText()
    expect(textModels.status().state).toBe('ready')
    expect(engine.textLoads).toBe(1)
    expect(textIndexer.log).toContain('start')
    expect(ai.textReady).toBe(true)
    expect(ai.status().textStatus).toMatchObject({ state: 'ready', loaded: true, index: { done: 7, total: 9 } })
    expect(events.map((e) => e[0])).toContain('ai.text_started')
  })

  it('reading text has no switch of its own: faces off leaves it; AI off stops it; Clear deletes its data', async () => {
    const { ai, textIndexer, textModels, textCleared } = await withText()
    ai.setFaces(false)
    expect(ai.status().textStatus).toMatchObject({ loaded: true })
    textIndexer.log = []
    ai.clearData(false)
    expect(textCleared()).toBe(1)
    expect(textIndexer.log).toEqual(['stop', 'start'])
    ai.setEnabled(false)
    expect(textIndexer.log.at(-1)).toBe('stop')
    expect(ai.status().textStatus).toBeNull()
    expect(ai.textReady).toBe(false)
    ai.clearData(true)
    expect(textCleared()).toBe(2)
    expect(textModels.diskBytes()).toBe(0)
  })

  it("says so when reading text can't start, and Try again loads it again", async () => {
    const { ai, engine, events } = await withText(true)
    expect(ai.status().textStatus).toMatchObject({ state: 'error', loaded: false, error: expect.stringContaining('Reading text') })
    expect(ai.status().state).not.toBe('error') // the rest of AI keeps working
    expect(events.map((e) => e[0])).toContain('ai.text_failed')
    await expect(ai.readText({ data: new Uint8Array(3), width: 1, height: 1 })).rejects.toThrow('not running')
    engine.textFails = false
    ai.retry()
    await new Promise((r) => setTimeout(r, 20))
    expect(engine.textLoads).toBe(2)
    expect(ai.status().textStatus).toMatchObject({ state: 'ready', loaded: true })
  })

  it('starts face recognition after the AI: downloads the face models, loads them, looks for faces', async () => {
    const { ai, engine, faceModels, faceIndexer } = await withFaces()
    expect(faceModels.status().state).toBe('ready')
    expect(engine.faceLoads).toBe(1)
    expect(faceIndexer.log).toContain('start')
    expect(ai.facesReady).toBe(true)
    expect(ai.status().faceStatus).toMatchObject({ state: 'ready', loaded: true })
  })

  it('turning faces off stops looking and deletes all face data; on again starts over', async () => {
    const { ai, faceIndexer, facesCleared, engine } = await withFaces()
    faceIndexer.log = []
    ai.setFaces(false)
    expect(facesCleared()).toBe(1)
    expect(faceIndexer.log).toEqual(['stop'])
    expect(ai.status().faceStatus).toBeNull()
    ai.setFaces(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(faceIndexer.log).toEqual(['stop', 'start'])
    expect(engine.faceLoads).toBe(1) // still loaded in the AI process
  })

  it('Clear AI data deletes face data too; with the models, the face models go as well', async () => {
    const { ai, faceModels, facesCleared } = await withFaces()
    ai.clearData(false)
    expect(facesCleared()).toBe(1)
    expect(faceModels.status().state).toBe('ready')
    ai.clearData(true)
    expect(facesCleared()).toBe(2)
    expect(faceModels.diskBytes()).toBe(0)
  })

  it('turns face recognition on and off, and remembers it', async () => {
    const { ai } = await setup()
    expect(ai.status().faces).toBe(true)
    ai.setFaces(false)
    expect(ai.status().faces).toBe(false)
    expect(new SettingsStore(dir).get().ai.faces).toBe(false)
  })

  it('clears AI data and starts indexing again, keeping the model', async () => {
    const { ai, indexer, models, cleared } = await setup()
    indexer.log = []
    ai.clearData(false)
    expect(cleared()).toBe(1)
    expect(indexer.log).toEqual(['stop', 'start'])
    expect(models.status().state).toBe('ready')
    expect(ai.status().enabled).toBe(true)
  })

  it('with the model too, deletes it and turns AI off so it does not download again', async () => {
    const { ai, models, engine, cleared } = await setup()
    ai.clearData(true)
    expect(cleared()).toBe(1)
    expect(models.diskBytes()).toBe(0)
    expect(engine.running).toBe(false)
    expect(ai.status()).toMatchObject({ enabled: false, state: 'off' })
    expect(requests.filter((r) => r.path === '/model.onnx')).toHaveLength(1) // no second download
  })

  it('records counts and timings only, never names or paths', async () => {
    const { ai, events } = await setup()
    ai.setFaces(false)
    ai.clearData(true)
    expect(events.map((e) => e[0])).toEqual([
      'ai.model_downloaded', 'ai.engine_started', 'ai.faces_changed', 'ai.enabled_changed', 'ai.data_cleared'
    ])
    for (const [, props] of events) {
      for (const v of Object.values((props ?? {}) as Record<string, unknown>)) {
        expect(typeof v === 'number' || typeof v === 'boolean' || v === 'cpu' || v === 'gpu').toBe(true)
      }
    }
    expect(events.find((e) => e[0] === 'ai.data_cleared')![1]).toEqual({ items: 7, model: true })
  })
})
