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

const PPOCR_DET = 'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d'
const PPOCR_REC = 'https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/resolve/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f'

/**
 * Text-reading models from PaddleOCR (Apache 2.0), downloaded when AI is first used: PP-OCRv5 mobile
 * finds text, the PP-OCRv5 latin recognizer reads it (English and other languages written in Latin
 * letters, accents included). 13 MB. Its characters (ocr-latin-chars.json) ship with the app.
 */
export const TEXT_MANIFEST: ModelManifest = {
  id: 'text-ppocrv5-latin',
  version: 1,
  credit: 'PP-OCRv5 text detection and Latin recognition models from PaddleOCR (Apache 2.0 licence)',
  files: [
    {
      name: 'textdet.onnx',
      url: `${PPOCR_DET}/inference.onnx`,
      sha256: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d',
      size: 4_826_518
    },
    {
      name: 'textrec.onnx',
      url: `${PPOCR_REC}/inference.onnx`,
      sha256: '7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498',
      size: 8_042_023
    }
  ]
}

/** Tests point the app at tiny stand-in text models served from this computer. */
export function activeTextManifest(): ModelManifest | null {
  const testFile = process.env.MIMO_TEST_TEXT_MANIFEST
  if (!testFile) return process.env.MIMO_TEST_AI_MANIFEST ? null : TEXT_MANIFEST // never download real models in tests
  return parseManifest(JSON.parse(readFileSync(testFile, 'utf8')))
}
