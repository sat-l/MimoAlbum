import { join } from 'node:path'
import { ClipTokenizer } from '@shared/clip-tokenizer'
import { DETECT_LENGTH, FACE_LENGTH } from '@shared/faces'
import { Clip, TENSOR_LENGTH } from './clip'
import { FaceModels } from './face-models'
import { TextModels, type OpenTextSession } from './text-models'
import { DET_MAX, MAX_LINES, REC_HEIGHT, REC_MAX_WIDTH } from '@shared/ocr'

/** Messages to the AI process. Everything arriving here is checked before use. */
export type EngineRequest =
  | { id: number; op: 'load'; dir: string; gpu: boolean }
  /** Images already prepared by preprocess.imageTensor (3 x 224 x 224 numbers each). */
  | { id: number; op: 'images'; tensors: Float32Array[] }
  | { id: number; op: 'text'; text: string }
  /** Face models (detector.onnx, recognizer.onnx), loaded after CLIP when faces are on. */
  | { id: number; op: 'loadFaces'; dir: string; gpu: boolean }
  /** A detector input (shared/faces detectorInput). */
  | { id: number; op: 'detect'; tensor: Float32Array }
  /** Aligned faces (shared/faces alignFace). */
  | { id: number; op: 'faceEmbed'; faces: Float32Array[] }
  /** Text models (textdet.onnx, textrec.onnx), loaded after CLIP. */
  | { id: number; op: 'loadText'; dir: string; gpu: boolean }
  /** A text detector input (shared/ocr detectorInput) and its size. */
  | { id: number; op: 'textDetect'; tensor: Float32Array; width: number; height: number }
  /** Lines to read (shared/ocr recognizerInput). */
  | { id: number; op: 'textRead'; lines: { tensor: Float32Array; width: number }[] }

export type EngineReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }

export type EngineKind = 'gpu' | 'cpu'

/**
 * ONNX Runtime session options for the graphics card (DirectML) or the processor.
 * On DirectML, only 'basic' graph optimizations: the default ('all', which includes 'extended')
 * crashes the process natively while loading the quantized CLIP vision model on some cards
 * (NVIDIA T400, ORT 1.31.1 / DirectML 1.15.4; #52). A native crash can't be caught here.
 */
export function sessionOptions(kind: EngineKind): { executionProviders: string[]; graphOptimizationLevel?: 'basic' } {
  return kind === 'gpu' ? { executionProviders: ['dml', 'cpu'], graphOptimizationLevel: 'basic' } : { executionProviders: ['cpu'] }
}

/**
 * Session options that fix a model's input to one shape: each named (free) dimension with its size.
 * The names are read from the model, as they differ between conversions and unknown ones are ignored.
 */
async function fixedDims(ort: typeof import('onnxruntime-node'), file: string, dims: number[]): Promise<Record<string, number>> {
  const s = await ort.InferenceSession.create(file, { executionProviders: ['cpu'], graphOptimizationLevel: 'disabled', logSeverityLevel: 3 })
  try {
    const input = s.inputMetadata[0]
    if (!input.isTensor) throw new Error('the text model has an unexpected input')
    return Object.fromEntries(input.shape.flatMap((d, i) => (typeof d === 'string' ? [[d, dims[i]]] : [])))
  } finally {
    await s.release()
  }
}

/** Most images in one request, and the longest text, path and search allowed. */
export const MAX_BATCH = 32
const MAX_PATH = 4096
const tensorOf = (length: number) => (v: unknown) => v instanceof Float32Array && v.length === length && v.every(Number.isFinite)
const validTensor = tensorOf(TENSOR_LENGTH)
const validFace = tensorOf(FACE_LENGTH)
const validDetectInput = tensorOf(DETECT_LENGTH)
const MAX_TEXT = 1000
const detSide = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 32 && (v as number) <= DET_MAX && (v as number) % 32 === 0
const validLine = (v: unknown) => {
  if (!isRecord(v)) return false
  const w = v.width
  return Number.isInteger(w) && (w as number) >= 8 && (w as number) <= REC_MAX_WIDTH && (w as number) % 8 === 0 && tensorOf(3 * REC_HEIGHT * (w as number))(v.tensor)
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/**
 * The AI process's logic, apart from the process itself so tests can run it directly.
 * Model files are vision.onnx and text.onnx in the given folder.
 */
export class EngineCore {
  private clip: Clip | null = null
  private faces: FaceModels | null = null
  private text: TextModels | null = null
  kind: EngineKind | null = null

  async handle(req: unknown): Promise<EngineReply> {
    const id = isRecord(req) && Number.isInteger(req.id) ? (req.id as number) : -1
    try {
      return { id, ok: true, result: await this.run(req) }
    } catch (e) {
      return { id, ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  private async run(req: unknown): Promise<unknown> {
    if (!isRecord(req)) throw new Error('bad request')
    if (req.op === 'load') {
      if (typeof req.dir !== 'string' || req.dir.length > MAX_PATH || typeof req.gpu !== 'boolean') throw new Error('bad request')
      return this.load(req.dir, req.gpu)
    }
    if (req.op === 'loadFaces') {
      if (typeof req.dir !== 'string' || req.dir.length > MAX_PATH || typeof req.gpu !== 'boolean') throw new Error('bad request')
      return this.loadFaces(req.dir, req.gpu)
    }
    if (req.op === 'detect' || req.op === 'faceEmbed') {
      if (!this.faces) throw new Error('the face models are not loaded')
      if (req.op === 'detect') {
        if (!validDetectInput(req.tensor)) throw new Error('bad request')
        return this.faces.detect(req.tensor as Float32Array)
      }
      const faces = req.faces
      if (!Array.isArray(faces) || faces.length > MAX_BATCH || !faces.every(validFace)) throw new Error('bad request')
      return this.faces.embed(faces as Float32Array[])
    }
    if (req.op === 'loadText') {
      if (typeof req.dir !== 'string' || req.dir.length > MAX_PATH || typeof req.gpu !== 'boolean') throw new Error('bad request')
      return this.loadText(req.dir, req.gpu)
    }
    if (req.op === 'textDetect' || req.op === 'textRead') {
      if (!this.text) throw new Error('the text models are not loaded')
      if (req.op === 'textDetect') {
        const { width, height } = req
        if (!detSide(width) || !detSide(height) || !tensorOf(3 * width * height)(req.tensor)) throw new Error('bad request')
        return this.text.detect(req.tensor as Float32Array, width, height)
      }
      const lines = req.lines
      if (!Array.isArray(lines) || lines.length > MAX_LINES || !lines.every(validLine)) throw new Error('bad request')
      return this.text.read(lines as { tensor: Float32Array; width: number }[])
    }
    if (!this.clip) throw new Error('the AI model is not loaded')
    if (req.op === 'images') {
      const tensors = req.tensors
      if (!Array.isArray(tensors) || tensors.length > MAX_BATCH || !tensors.every(validTensor)) throw new Error('bad request')
      return this.clip.embedImages(tensors as Float32Array[])
    }
    if (req.op === 'text') {
      if (typeof req.text !== 'string' || req.text.length > MAX_TEXT) throw new Error('bad request')
      return this.clip.embedText(req.text)
    }
    throw new Error('bad request')
  }

  /** Loads the text models, on the graphics card when CLIP got it. */
  private async loadText(dir: string, gpu: boolean): Promise<EngineKind> {
    const ort = await import('onnxruntime-node')
    const opener = (kind: EngineKind): OpenTextSession => async (model, dims) => {
      const file = join(dir, model === 'detector' ? 'textdet.onnx' : 'textrec.onnx')
      // Errors only: the PaddleOCR conversions log a warning for every unused weight.
      const options = { ...sessionOptions(kind), logSeverityLevel: 3 as const }
      return ort.InferenceSession.create(file, dims ? { ...options, freeDimensionOverrides: await fixedDims(ort, file, dims) } : options)
    }
    const open = async (kind: EngineKind) => {
      const models = kind === 'gpu' ? new TextModels(opener('gpu'), ort, opener('cpu')) : new TextModels(opener('cpu'), ort)
      await models.warmUp() // fails now rather than on the first photo
      return models
    }
    const wantGpu = gpu && this.kind === 'gpu'
    try {
      this.text = await open(wantGpu ? 'gpu' : 'cpu')
      return wantGpu ? 'gpu' : 'cpu'
    } catch (e) {
      if (!wantGpu) throw e
      this.text = await open('cpu')
      return 'cpu'
    }
  }

  /** Loads the face models, on the graphics card when CLIP got it. */
  private async loadFaces(dir: string, gpu: boolean): Promise<EngineKind> {
    const ort = await import('onnxruntime-node')
    const open = async (kind: EngineKind) => {
      const options = sessionOptions(kind)
      const models = new FaceModels({
        detector: await ort.InferenceSession.create(join(dir, 'detector.onnx'), options),
        recognizer: await ort.InferenceSession.create(join(dir, 'recognizer.onnx'), options)
      }, ort)
      await models.embed([new Float32Array(FACE_LENGTH)]) // fails now rather than on the first photo
      return models
    }
    const wantGpu = gpu && this.kind === 'gpu'
    try {
      this.faces = await open(wantGpu ? 'gpu' : 'cpu')
      return wantGpu ? 'gpu' : 'cpu'
    } catch (e) {
      if (!wantGpu) throw e
      this.faces = await open('cpu')
      return 'cpu'
    }
  }

  /** Loads the model on the graphics card if asked and possible (DirectML, Windows), else the processor. */
  private async load(dir: string, gpu: boolean): Promise<EngineKind> {
    const ort = await import('onnxruntime-node')
    const merges = (await import('./clip-merges.txt?raw')).default
    const tokenizer = new ClipTokenizer(merges)
    const open = async (kind: EngineKind) => {
      const options = sessionOptions(kind)
      const vision = await ort.InferenceSession.create(join(dir, 'vision.onnx'), options)
      const text = await ort.InferenceSession.create(join(dir, 'text.onnx'), options)
      const clip = new Clip({ vision, text }, tokenizer, ort)
      await clip.embedText('a photo') // fails now rather than on the first search
      return clip
    }
    const wantGpu = gpu && process.platform === 'win32'
    try {
      this.clip = await open(wantGpu ? 'gpu' : 'cpu')
      this.kind = wantGpu ? 'gpu' : 'cpu'
    } catch (e) {
      if (!wantGpu) throw e
      this.clip = await open('cpu') // the graphics card couldn't run it: use the processor
      this.kind = 'cpu'
    }
    return this.kind
  }
}
