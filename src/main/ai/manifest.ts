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
