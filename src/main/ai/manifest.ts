import { readFileSync } from 'node:fs'
import { parseManifest, type ModelManifest } from '@shared/ai'

/**
 * The model this version of the app downloads. Every URL and SHA-256 is fixed here, so the app
 * only ever runs the exact files that were tested. null until the runtime lands (issue #24, part 2).
 */
export const BUILTIN_MANIFEST: ModelManifest | null = null

/** Tests point the app at a tiny model served from this computer. */
export function activeManifest(): ModelManifest | null {
  const testFile = process.env.MIMO_TEST_AI_MANIFEST
  if (!testFile) return BUILTIN_MANIFEST
  return parseManifest(JSON.parse(readFileSync(testFile, 'utf8')))
}
