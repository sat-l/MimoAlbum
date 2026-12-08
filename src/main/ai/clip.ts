import type { InferenceSession as Session } from 'onnxruntime-node'
import { ClipTokenizer } from '@shared/clip-tokenizer'

/** CLIP ViT-B/32 looks at 224 x 224 RGB images (see preprocess.ts, which prepares them). */
export const IMAGE_SIZE = 224
export const TENSOR_LENGTH = 3 * IMAGE_SIZE * IMAGE_SIZE

/** Scales a vector to length 1, so a dot product is the cosine similarity. */
export function normalize(v: Float32Array): Float32Array {
  let sum = 0
  for (const x of v) sum += x * x
  const len = Math.sqrt(sum) || 1
  return v.map((x) => x / len)
}

export interface ClipSessions {
  vision: Session
  text: Session
}

/** Embeds images and text into the same space. Sessions come from onnxruntime-node. */
export class Clip {
  constructor(
    private readonly sessions: ClipSessions,
    private readonly tokenizer: ClipTokenizer,
    private readonly ort: typeof import('onnxruntime-node')
  ) {}

  /** One embedding (length 1) per image, in order. Images come prepared by preprocess.imageTensor. */
  async embedImages(tensors: Float32Array[]): Promise<Float32Array[]> {
    if (tensors.length === 0) return []
    const batch = new Float32Array(tensors.length * TENSOR_LENGTH)
    tensors.forEach((t, i) => batch.set(t, i * TENSOR_LENGTH))
    const pixels = new this.ort.Tensor('float32', batch, [tensors.length, 3, IMAGE_SIZE, IMAGE_SIZE])
    const out = await this.sessions.vision.run({ pixel_values: pixels })
    return split(out.image_embeds.data as Float32Array, tensors.length)
  }

  async embedText(text: string): Promise<Float32Array> {
    const ids = this.tokenizer.encode(text)
    const input = new this.ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length])
    const out = await this.sessions.text.run({ input_ids: input })
    return split(out.text_embeds.data as Float32Array, 1)[0]
  }
}

function split(data: Float32Array, n: number): Float32Array[] {
  const dim = data.length / n
  return Array.from({ length: n }, (_, i) => normalize(data.slice(i * dim, (i + 1) * dim)))
}
