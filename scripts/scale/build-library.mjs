#!/usr/bin/env node
/**
 * Builds a large test library from a few source images by hard-linking them (no extra disk).
 *
 *   node scripts/scale/build-library.mjs <sourceDir> <libraryDir> [total=50000]
 */
import { copyFileSync, linkSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { planLibrary } from './lib.mjs'

const [src, dest, totalArg] = process.argv.slice(2)
if (!src || !dest) throw new Error('usage: build-library.mjs <sourceDir> <libraryDir> [total]')
const total = Number(totalArg ?? 50000)
const sources = readdirSync(src).filter((f) => /\.(jpe?g)$/i.test(f)).sort()

rmSync(dest, { recursive: true, force: true })
let copied = 0
for (const [i, rel] of planLibrary(sources.length, total)) {
  const to = join(dest, rel)
  mkdirSync(dirname(to), { recursive: true })
  try {
    linkSync(join(src, sources[i]), to)
  } catch {
    copyFileSync(join(src, sources[i]), to) // file systems without hard links
    copied++
  }
}
console.log(`Built ${total} items from ${sources.length} images in ${dest}${copied ? ` (${copied} copied)` : ''}`)
