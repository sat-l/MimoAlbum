import sharp from 'sharp'
import type { InferenceSession as Session } from 'onnxruntime-node'
import { ClipTokenizer } from '@shared/clip-tokenizer'

/** Input size and colour normalisation of CLIP ViT-B/32 (from its preprocessor_config.json). */
export const IMAGE_SIZE = 224
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

/**
 * An image as the model expects it: shortest side scaled to 224 (bicubic), centre-cropped to
 * 224 x 224, RGB, normalised, laid out channel by channel. Input is any image sharp reads; the
 * app passes the item's thumbnail, which is already upright and decoded from HEIC, RAW or video.
 */
export async function imageTensor(input: string | Buffer): Promise<Float32Array> {
  const { data } = await sharp(input)
    .resize(IMAGE_SIZE, IMAGE_SIZE, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  const plane = IMAGE_SIZE * IMAGE_SIZE
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (data[i * 3 + c] / 255 - MEAN[c]) / STD[c]
  }
  return out
}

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

  /** One embedding (length 1) per image, in order. */
  async embedImages(inputs: (string | Buffer)[]): Promise<Float32Array[]> {
    if (inputs.length === 0) return []
    const tensors = await Promise.all(inputs.map(imageTensor))
    const batch = new Float32Array(tensors.length * tensors[0].length)
    tensors.forEach((t, i) => batch.set(t, i * t.length))
    const pixels = new this.ort.Tensor('float32', batch, [inputs.length, 3, IMAGE_SIZE, IMAGE_SIZE])
    const out = await this.sessions.vision.run({ pixel_values: pixels })
    return split(out.image_embeds.data as Float32Array, inputs.length)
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
