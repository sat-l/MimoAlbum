#!/usr/bin/env node
/**
 * Downloads a subset of the Unsplash Lite dataset (https://unsplash.com/data) for the nightly
 * scale test. The images are cached by CI and NEVER committed (the dataset's license forbids
 * redistribution).
 *
 *   node scripts/scale/fetch-unsplash.mjs <outDir> [count=1000]
 *
 * Skips images already in outDir, so a warm cache downloads nothing.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageUrls, sizedUrl } from './lib.mjs'

const [outDir, countArg] = process.argv.slice(2)
if (!outDir) throw new Error('usage: fetch-unsplash.mjs <outDir> [count]')
const count = Number(countArg ?? 1000)
mkdirSync(outDir, { recursive: true })

const have = readdirSync(outDir).filter((f) => f.endsWith('.jpg')).length
if (have >= count) {
  console.log(`Cache has ${have} images; nothing to download.`)
  process.exit(0)
}

// 1. The dataset is a zip of TSV files; we only need photos.tsv*.
const tmp = mkdtempSync(join(tmpdir(), 'unsplash-'))
try {
  console.log('Downloading Unsplash Lite dataset index…')
  const res = await fetch('https://unsplash.com/data/lite/latest', { redirect: 'follow' })
  if (!res.ok) throw new Error(`dataset download failed: HTTP ${res.status}`)
  const zip = join(tmp, 'lite.zip')
  writeFileSync(zip, Buffer.from(await res.arrayBuffer()))
  execFileSync('tar', ['-xf', zip, '-C', tmp]) // bsdtar reads zip on Windows and Linux runners
  const tsvFile = readdirSync(tmp, { recursive: true }).map(String).find((f) => /(^|[\\/])photos\.tsv/.test(f))
  if (!tsvFile) throw new Error('photos.tsv not found in the dataset zip')
  const urls = imageUrls(readFileSync(join(tmp, tsvFile), 'utf8'), count)
  console.log(`Downloading ${urls.length} images…`)

  // 2. Download images, a few at a time, with retries.
  let next = 0
  let done = 0
  async function worker() {
    while (next < urls.length) {
      const i = next++
      const file = join(outDir, `unsplash-${String(i).padStart(5, '0')}.jpg`)
      if (existsSync(file)) continue
      for (let attempt = 1; ; attempt++) {
        try {
          const r = await fetch(sizedUrl(urls[i]))
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          writeFileSync(file, Buffer.from(await r.arrayBuffer()))
          break
        } catch (e) {
          if (attempt >= 3) {
            console.warn(`skipping image ${i}: ${e}`)
            break
          }
          await new Promise((r) => setTimeout(r, 1000 * attempt))
        }
      }
      if (++done % 100 === 0) console.log(`  ${done}/${urls.length}`)
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))
  const total = readdirSync(outDir).filter((f) => f.endsWith('.jpg')).length
  console.log(`Have ${total} images in ${outDir}`)
  if (total < count * 0.9) throw new Error(`only ${total} of ${count} images downloaded`)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
