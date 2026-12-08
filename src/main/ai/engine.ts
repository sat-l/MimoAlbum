import { EventEmitter } from 'node:events'
import type { EngineKind, EngineReply } from './engine-core'
import { imageTensor } from './preprocess'

/** The two ends of a message channel to the AI process: Electron's UtilityProcess fits it. */
export interface EngineProcess {
  postMessage(message: unknown): void
  on(event: 'message', cb: (message: EngineReply) => void): unknown
  on(event: 'exit', cb: (code: number) => void): unknown
  kill(): boolean
}

/**
 * Talks to the AI process from the main process. Emits 'exit' if the process stops by itself.
 * spawn starts a new process; tests pass one that runs EngineCore in-process.
 */
export class AiEngine extends EventEmitter {
  private proc: EngineProcess | null = null
  private nextId = 1
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  kind: EngineKind | null = null
  /** Exit code of the last unexpected stop, for the log. */
  lastExitCode: number | null = null

  constructor(private readonly spawn: () => EngineProcess) {
    super()
  }

  get running(): boolean {
    return this.proc !== null && this.kind !== null
  }

  /** Starts the AI process and loads the model from dir. Resolves to where it runs. */
  async start(dir: string, gpu: boolean): Promise<EngineKind> {
    this.stop()
    const proc = this.spawn()
    this.proc = proc
    proc.on('message', (m) => {
      const p = this.waiting.get(m.id)
      if (!p) return
      this.waiting.delete(m.id)
      if (m.ok) p.resolve(m.result)
      else p.reject(new Error(m.error))
    })
    proc.on('exit', (code) => {
      if (this.proc !== proc) return // stopped on purpose
      this.lastExitCode = code
      this.proc = null
      this.kind = null
      this.failAll(new Error('the AI process stopped'))
      this.emit('exit')
    })
    this.kind = (await this.call({ op: 'load', dir, gpu })) as EngineKind
    return this.kind
  }

  stop() {
    const proc = this.proc
    this.proc = null
    this.kind = null
    this.failAll(new Error('AI was turned off'))
    proc?.kill()
  }

  /**
   * Image file paths or image bytes; one embedding (length 1) per input. Images are prepared
   * here, in the calling process, so the AI process never loads sharp (see preprocess.ts).
   */
  async embedImages(inputs: (string | Uint8Array)[]): Promise<Float32Array[]> {
    if (!this.proc) throw new Error('the AI is not running')
    const tensors = await Promise.all(inputs.map((i) => imageTensor(typeof i === 'string' ? i : Buffer.from(i.buffer, i.byteOffset, i.byteLength))))
    return (await this.call({ op: 'images', tensors })) as Float32Array[]
  }

  embedText(text: string): Promise<Float32Array> {
    return this.call({ op: 'text', text }) as Promise<Float32Array>
  }

  private call(req: Record<string, unknown>): Promise<unknown> {
    const proc = this.proc
    if (!proc) return Promise.reject(new Error('the AI is not running'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      proc.postMessage({ ...req, id })
    })
  }

  private failAll(err: Error) {
    for (const p of this.waiting.values()) p.reject(err)
    this.waiting.clear()
  }
}
