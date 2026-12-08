import { join } from 'node:path'
import { ClipTokenizer } from '@shared/clip-tokenizer'
import { Clip, TENSOR_LENGTH } from './clip'

/** Messages to the AI process. Everything arriving here is checked before use. */
export type EngineRequest =
  | { id: number; op: 'load'; dir: string; gpu: boolean }
  /** Images already prepared by preprocess.imageTensor (3 x 224 x 224 numbers each). */
  | { id: number; op: 'images'; tensors: Float32Array[] }
  | { id: number; op: 'text'; text: string }

export type EngineReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }

export type EngineKind = 'gpu' | 'cpu'

/** Most images in one request, and the longest text, path and search allowed. */
export const MAX_BATCH = 32
const MAX_PATH = 4096
const validTensor = (v: unknown) => v instanceof Float32Array && v.length === TENSOR_LENGTH && v.every(Number.isFinite)
const MAX_TEXT = 1000

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/**
 * The AI process's logic, apart from the process itself so tests can run it directly.
 * Model files are vision.onnx and text.onnx in the given folder.
 */
export class EngineCore {
  private clip: Clip | null = null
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

  /** Loads the model on the graphics card if asked and possible (DirectML, Windows), else the processor. */
  private async load(dir: string, gpu: boolean): Promise<EngineKind> {
    const ort = await import('onnxruntime-node')
    const merges = (await import('./clip-merges.txt?raw')).default
    const tokenizer = new ClipTokenizer(merges)
    const open = async (kind: EngineKind) => {
      const options = { executionProviders: kind === 'gpu' ? ['dml', 'cpu'] : ['cpu'] }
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
