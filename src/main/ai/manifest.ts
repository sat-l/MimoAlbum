import { readFileSync } from 'node:fs'
import { parseManifest, type ModelManifest } from '@shared/ai'
// Every URL and SHA-256 is fixed in this file, so the app only ever runs the exact files that were
// tested. CI reads it too, to cache the models by checksum (scripts/scale/fetch-models.mjs).
import MANIFESTS from './manifests.json'

const strip = (m: ModelManifest & { store: string }): ModelManifest => ({ id: m.id, version: m.version, credit: m.credit, files: m.files })

/**
 * The model this version of the app downloads: OpenAI's CLIP ViT-B/32 (MIT licence), converted to
 * ONNX and quantized to 8 bits by Xenova (Hugging Face, fixed commit). 154 MB. Its tokenizer
 * (clip-merges.txt) ships with the app. Credit also in Settings → About.
 */
export const BUILTIN_MANIFEST: ModelManifest | null = strip(MANIFESTS.clip)

/** Tests point the app at a tiny model served from this computer. */
export function activeManifest(): ModelManifest | null {
  const testFile = process.env.MIMO_TEST_AI_MANIFEST
  if (!testFile) return BUILTIN_MANIFEST
  return parseManifest(JSON.parse(readFileSync(testFile, 'utf8')))
}

/**
 * Face models from the OpenCV Zoo, downloaded when faces are first used: YuNet 2023mar finds faces
 * (MIT licence), SFace 2021dec (8-bit) tells them apart (Apache 2.0). 10 MB.
 */
export const FACE_MANIFEST: ModelManifest = strip(MANIFESTS.faces)

/** Tests point the app at tiny stand-in face models served from this computer. */
export function activeFaceManifest(): ModelManifest | null {
  const testFile = process.env.MIMO_TEST_FACE_MANIFEST
  if (!testFile) return process.env.MIMO_TEST_AI_MANIFEST ? null : FACE_MANIFEST // never download real models in tests
  return parseManifest(JSON.parse(readFileSync(testFile, 'utf8')))
}

/**
 * Text-reading models from PaddleOCR (Apache 2.0), downloaded when AI is first used: PP-OCRv5 mobile
 * finds text, the PP-OCRv5 latin recognizer reads it (English and other languages written in Latin
 * letters, accents included). 13 MB. Its characters (ocr-latin-chars.json) ship with the app.
 */
export const TEXT_MANIFEST: ModelManifest = strip(MANIFESTS.text)

/** Tests point the app at tiny stand-in text models served from this computer. */
export function activeTextManifest(): ModelManifest | null {
  const testFile = process.env.MIMO_TEST_TEXT_MANIFEST
  if (!testFile) return process.env.MIMO_TEST_AI_MANIFEST ? null : TEXT_MANIFEST // never download real models in tests
  return parseManifest(JSON.parse(readFileSync(testFile, 'utf8')))
}
