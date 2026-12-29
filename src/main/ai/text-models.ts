import type { InferenceSession as Session } from 'onnxruntime-node'
import {
  DET_MAX, REC_HEIGHT, REC_WIDTHS, cropMap, ctcDecode, detectorCanvas, extendEdges, findTextBoxes, padPlanes, planLines, type ReadLine, type TextBox
} from '@shared/ocr'
// The recognizer's characters, from the model's own inference.yml (PP-OCRv5 latin, Apache 2.0).
import CHARS from './ocr-latin-chars.json'

/** detector: PP-OCRv5 mobile, where text is. recognizer: PP-OCRv5 latin, reads lines. */
export type TextModel = 'detector' | 'recognizer'

/** Opens a model, for inputs of any shape or (on the graphics card) of just this one. */
export type OpenTextSession = (model: TextModel, dims?: number[]) => Promise<Session>

/**
 * Detector shapes kept open on the graphics card: each takes 150-300 MB of its memory. Most libraries
 * need two (one camera, both ways up).
 */
export const MAX_DETECTORS = 3

interface Line {
  tensor: Float32Array
  width: number
}

/**
 * Runs the text models. Inputs come prepared by the main process (see AiEngine.readText).
 *
 * On the processor: one session per model, inputs at their own size.
 * On the graphics card (openCpu given): inputs are padded to a few fixed shapes, with one session per
 * shape. One session for all of them isn't enough: DirectML is only fast at the first shape a session
 * sees, and prepares the model again for the others, even ones it has seen before (#55). Sessions open
 * when first needed, and only the last MAX_DETECTORS detectors used stay open, to save graphics memory.
 */
export class TextModels {
  private sessions = new Map<string, Promise<Session>>()

  constructor(
    private open: OpenTextSession,
    private readonly ort: typeof import('onnxruntime-node'),
    /** Given when `open` uses the graphics card: opens the models on the processor if the card fails. */
    private openCpu: OpenTextSession | null = null
  ) {}

  /** Runs both models once. Unlike detect and read, fails if the graphics card does. */
  async warmUp(): Promise<void> {
    const { width, height } = this.openCpu ? detectorCanvas(DET_MAX, 736) : { width: 32, height: 32 } // a 4:3 photo
    await this.runDetector(new Float32Array(3 * width * height), width, height)
    const line = this.openCpu ? REC_WIDTHS[1] : 16
    await this.runRecognizer([{ tensor: new Float32Array(3 * REC_HEIGHT * line), width: line }])
  }

  /** Text boxes in a detector input (shared/ocr detectorInput) of this size. */
  detect(input: Float32Array, width: number, height: number): Promise<TextBox[]> {
    return this.orOnCpu(() => this.runDetector(input, width, height))
  }

  /** Reads lines (shared/ocr recognizerInput). */
  read(lines: Line[]): Promise<ReadLine[]> {
    return this.orOnCpu(() => this.runRecognizer(lines))
  }

  /** If the graphics card fails (out of memory, for example), does it again on the processor and stays there. */
  private async orOnCpu<T>(work: () => Promise<T>): Promise<T> {
    const openCpu = this.openCpu
    if (!openCpu) return work()
    try {
      return await work()
    } catch (e) {
      console.warn('reading text failed on the graphics card, using the processor', e)
      const old = [...this.sessions.values()]
      this.sessions = new Map()
      this.open = openCpu
      this.openCpu = null
      for (const s of old) await s.then((s) => s.release()).catch(() => {}) // frees its memory; already failed is fine
      return work()
    }
  }

  private async runDetector(input: Float32Array, width: number, height: number): Promise<TextBox[]> {
    if (!this.openCpu) return findTextBoxes((await this.run('detector', input, [1, 3, height, width])).data as Float32Array, width, height)
    const canvas = detectorCanvas(width, height)
    const fits = canvas.width === width && canvas.height === height
    const out = await this.run('detector', fits ? input : extendEdges(input, width, height, canvas.width, canvas.height), [1, 3, canvas.height, canvas.width])
    return findTextBoxes(cropMap(out.data as Float32Array, canvas.width, width, height), width, height)
  }

  private async runRecognizer(lines: Line[]): Promise<ReadLine[]> {
    const out: ReadLine[] = []
    if (!this.openCpu) {
      // One at a time: their widths differ.
      for (const { tensor, width } of lines) out.push(...await this.decode(tensor, width, [width]))
      return out
    }
    for (const run of planLines(lines.map((l) => l.width))) {
      const size = 3 * REC_HEIGHT * run.width
      const padded = new Float32Array(run.lines.length * size)
      run.lines.forEach((i, n) => padPlanes(lines[i].tensor, lines[i].width, REC_HEIGHT, padded, run.width, REC_HEIGHT, n * size))
      const read = await this.decode(padded, run.width, run.lines.map((i) => lines[i].width))
      run.lines.forEach((i, n) => { out[i] = read[n] })
    }
    return out
  }

  /** Reads lines padded to `width`; `widths` are their own widths: what is read in the padding is dropped. */
  private async decode(input: Float32Array, width: number, widths: number[]): Promise<ReadLine[]> {
    const r = await this.run('recognizer', input, [widths.length, 3, REC_HEIGHT, width])
    const [, steps, classes] = r.dims as number[]
    if (classes !== CHARS.length + 2) throw new Error('the text model does not match its characters')
    const data = r.data as Float32Array
    return widths.map((w, n) => {
      const from = n * steps * classes
      const own = Math.ceil((steps * w) / width)
      return ctcDecode(data.subarray(from, from + own * classes), own, classes, CHARS)
    })
  }

  private async run(model: TextModel, input: Float32Array, dims: number[]) {
    const s = await this.session(model, this.openCpu ? dims : undefined)
    return (await s.run({ [s.inputNames[0]]: new this.ort.Tensor('float32', input, dims) }))[s.outputNames[0]]
  }

  private async session(model: TextModel, dims?: number[]): Promise<Session> {
    const key = `${model} ${dims ?? 'any'}`
    const open = this.sessions.get(key)
    if (open) {
      // Last in the map: last used.
      this.sessions.delete(key)
      this.sessions.set(key, open)
      return open
    }
    const detectors = [...this.sessions.keys()].filter((k) => k.startsWith('detector'))
    if (model === 'detector' && detectors.length >= MAX_DETECTORS) {
      const oldest = this.sessions.get(detectors[0])!
      this.sessions.delete(detectors[0])
      await oldest.then((s) => s.release())
    }
    const s = this.open(model, dims)
    this.sessions.set(key, s)
    return s
  }
}
