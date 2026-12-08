import { readFileSync } from 'node:fs'
import { parseManifest, type ModelManifest } from '@shared/ai'

/** Hugging Face files at a fixed commit, so the URLs always serve the same bytes. */
const CLIP_B32 = 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx'

/**
 * The model this version of the app downloads: OpenAI's CLIP ViT-B/32 (MIT licence), converted to
 * ONNX and quantized to 8 bits by Xenova. 154 MB. Every URL and SHA-256 is fixed here, so the app
 * only ever runs the exact files that were tested. Its tokenizer (clip-merges.txt) ships with the app.
 */
export const BUILTIN_MANIFEST: ModelManifest | null = {
  id: 'clip-vit-b32-q8',
  version: 1,
  credit: 'CLIP ViT-B/32 by OpenAI (MIT licence), converted to ONNX by Xenova', // also in Settings → About
  files: [
    {
      name: 'vision.onnx',
      url: `${CLIP_B32}/vision_model_quantized.onnx`,
      sha256: '583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299',
      size: 89_117_001
    },
    {
      name: 'text.onnx',
      url: `${CLIP_B32}/text_model_quantized.onnx`,
      sha256: '73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a',
      size: 64_504_507
    }
  ]
}

/** Tests point the app at a tiny model served from this computer. */
export function activeManifest(): ModelManifest | null {
  const testFile = process.env.MIMO_TEST_AI_MANIFEST
  if (!testFile) return BUILTIN_MANIFEST
  return parseManifest(JSON.parse(readFileSync(testFile, 'utf8')))
}

const YUNET = 'https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310'
const SFACE = 'https://huggingface.co/opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524'

/**
 * Face models from the OpenCV Zoo, downloaded when faces are first used: YuNet 2023mar finds faces
 * (MIT licence), SFace 2021dec (8-bit) tells them apart (Apache 2.0). 10 MB.
 */
export const FACE_MANIFEST: ModelManifest = {
  id: 'faces-yunet-sface',
  version: 1,
  credit: 'YuNet (MIT licence) and SFace (Apache 2.0 licence) face models from the OpenCV Zoo',
  files: [
    {
      name: 'detector.onnx',
      url: `${YUNET}/face_detection_yunet_2023mar.onnx`,
      sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
      size: 232_589
    },
    {
      name: 'recognizer.onnx',
      url: `${SFACE}/face_recognition_sface_2021dec_int8.onnx`,
      sha256: '2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a',
      size: 9_896_933
    }
  ]
}

/** Tests point the app at tiny stand-in face models served from this computer. */
export function activeFaceManifest(): ModelManifest | null {
  const testFile = process.env.MIMO_TEST_FACE_MANIFEST
  if (!testFile) return process.env.MIMO_TEST_AI_MANIFEST ? null : FACE_MANIFEST // never download real models in tests
  return parseManifest(JSON.parse(readFileSync(testFile, 'utf8')))
}
