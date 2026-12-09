import { EventEmitter } from 'node:events'
import type { EngineKind, EngineReply } from './engine-core'
import type { Face } from '@shared/faces'
import { detectorImage, prepareFaces, type RawImage } from './face-prep'
import { imageTensor } from './preprocess'
import { detectorSize, detectorInput as textDetectorInput, joinLines, recognizerInput, type ReadLine, type TextBox } from '@shared/ocr'
import sharp from 'sharp'

/** A face found by findFaces: box as fractions of the photo, detector score, embedding. */
export interface FoundFace {
  x: number
  y: number
  w: number
  h: number
  score: number
  vec: Float32Array
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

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

  /** Loads the face models (after start). Resolves to where they run. */
  async loadFaces(dir: string, gpu: boolean): Promise<EngineKind> {
    return (await this.call({ op: 'loadFaces', dir, gpu })) as EngineKind
  }

  /**
   * The faces in a photo (packed RGB, up to FACE_IMAGE_SIZE), each with its box as fractions of the
   * photo and an embedding of length 1. Biggest first.
   */
  async findFaces(img: RawImage): Promise<FoundFace[]> {
    const { tensor, scale } = await detectorImage(img)
    const found = (await this.call({ op: 'detect', tensor })) as Face[]
    const faces = prepareFaces(img, found, scale)
    if (!faces.length) return []
    const vecs = (await this.call({ op: 'faceEmbed', faces: faces.map((f) => f.crop) })) as Float32Array[]
    return faces.map(({ face }, i) => ({
      x: clamp01(face.x / img.width), y: clamp01(face.y / img.height),
      w: clamp01(face.w / img.width), h: clamp01(face.h / img.height),
      score: face.score, vec: vecs[i]
    }))
  }

  /** Loads the text models (after start). Resolves to where they run. */
  async loadText(dir: string, gpu: boolean): Promise<EngineKind> {
    return (await this.call({ op: 'loadText', dir, gpu })) as EngineKind
  }

  /** The text in a photo (packed RGB, upright), one line per row; '' if none. */
  async readText(img: RawImage): Promise<string> {
    const size = detectorSize(img.width, img.height)
    const small = await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 3 } })
      .resize(size.width, size.height, { fit: 'fill' })
      .raw()
      .toBuffer()
    const tensor = textDetectorInput(new Uint8Array(small.buffer, small.byteOffset, small.length), size.width, size.height)
    const boxes = (await this.call({ op: 'textDetect', tensor, ...size })) as TextBox[]
    if (!boxes.length) return ''
    // At most MAX_LINES boxes: one request.
    const lines = (await this.call({ op: 'textRead', lines: boxes.map((b) => recognizerInput(img.data, img.width, img.height, b)) })) as ReadLine[]
    return joinLines(boxes.map((box, i) => ({ box, line: lines[i] })))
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
