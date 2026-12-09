#!/usr/bin/env node
/**
 * Downloads the real AI models (src/main/ai/manifests.json) for the nightly AI scale test (#31), into
 * <dir>/<store>/<id>/ with a ready.json, exactly as the app keeps them, so the test copies them into
 * its profile and the app doesn't download anything. Every file's SHA-256 is checked. Files already
 * there and complete are kept: CI caches <dir> by the checksum of manifests.json.
 *
 *   node scripts/scale/fetch-models.mjs <dir>
 */
import { createHash } from 'node:crypto'
import { createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { manifestsOf, modelReady, readyRecord } from './lib.mjs'

const [dir] = process.argv.slice(2)
if (!dir) throw new Error('usage: fetch-models.mjs <dir>')
const manifests = manifestsOf(JSON.parse(readFileSync(new URL('../../src/main/ai/manifests.json', import.meta.url), 'utf8')))

async function download(file, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(file.url)
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const hash = createHash('sha256')
      const part = `${to}.part`
      await pipeline(Readable.fromWeb(res.body), async function* (chunks) {
        for await (const c of chunks) {
          hash.update(c)
          yield c
        }
      }, createWriteStream(part))
      const sha = hash.digest('hex')
      if (sha !== file.sha256) throw new Error(`checksum mismatch: ${sha}`)
      renameSync(part, to)
      return
    } catch (e) {
      if (attempt >= 3) throw new Error(`${file.name}: ${e.message}`, { cause: e })
      console.log(`${file.name}: ${e.message}, trying again`)
      await new Promise((r) => setTimeout(r, 5000 * attempt))
    }
  }
}

for (const m of manifests) {
  const folder = join(dir, m.store, m.id)
  if (modelReady(folder, m)) {
    console.log(`${m.store}/${m.id}: cached`)
    continue
  }
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  for (const f of m.files) {
    const t0 = Date.now()
    await download(f, join(folder, f.name))
    console.log(`${m.store}/${m.id}/${f.name}: ${(f.size / 1e6).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(0)} s`)
  }
  writeFileSync(join(folder, 'ready.json'), JSON.stringify(readyRecord(m)))
}
