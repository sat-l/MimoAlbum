import sharp from 'sharp'
import { IMAGE_SIZE, TENSOR_LENGTH } from './clip'

// Images are prepared here, in the main process, and sent to the AI process as numbers: the AI
// process must not load sharp, whose libraries crash next to ONNX Runtime's on Linux (exit 139).

/** Colour normalisation of CLIP ViT-B/32 (from its preprocessor_config.json). */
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
  const out = new Float32Array(TENSOR_LENGTH)
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) out[c * plane + i] = (data[i * 3 + c] / 255 - MEAN[c]) / STD[c]
  }
  return out
}

