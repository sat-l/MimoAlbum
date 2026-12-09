import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AiEngine, type EngineProcess } from '../../src/main/ai/engine'
import { EngineCore, type EngineReply } from '../../src/main/ai/engine-core'
import { TextIndexer } from '../../src/main/ai/text-indexer'
import { LibraryDb } from '../../src/main/library/db'
import type { MediaMetadata } from '../../src/shared/media'
import { REC_HEIGHT } from '../../src/shared/ocr'

const TINY = resolve('tests/fixtures/ai')
const TEXT = resolve('tests/fixtures/text')
const expected = JSON.parse(readFileSync(join(TEXT, 'expected.json'), 'utf8')) as Record<string, string>

/** Runs EngineCore in this process, through the same message protocol as the real AI process. */
function inProcess(core = new EngineCore()): EngineProcess {
  const handlers: Record<string, ((m: never) => void)[]> = { message: [], exit: [] }
  return {
    postMessage: (m) => void core.handle(m).then((r: EngineReply) => handlers.message.forEach((h) => h(r as never))),
    on: (event: string, cb: (m: never) => void) => handlers[event].push(cb),
    kill: () => true
  } as EngineProcess
}

const raw = async (file: string) => {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height }
}

describe('reading text in photos (stand-in models)', () => {
  it('reads each generated photo: lines top to bottom, left to right on a row, nothing in a photo without text', async () => {
    const engine = new AiEngine(() => inProcess())
    await engine.start(TINY, false)
    expect(await engine.loadText(TINY, false)).toBe('cpu')
    for (const [name, text] of Object.entries(expected)) {
      expect(await engine.readText(await raw(join(TEXT, name))), name).toBe(text)
    }
  })

  it('reads the same at another size (the app reads a 1280 px rendering)', async () => {
    const engine = new AiEngine(() => inProcess())
    await engine.start(TINY, false)
    await engine.loadText(TINY, false)
    const { data, info } = await sharp(join(TEXT, 'two-lines.png')).resize(1280).raw().toBuffer({ resolveWithObject: true })
    expect(await engine.readText({ data: new Uint8Array(data), width: info.width, height: info.height })).toBe(expected['two-lines.png'])
  })

  it('checks what reaches the AI process, and needs the text models loaded', async () => {
    const core = new EngineCore()
    const call = (req: Record<string, unknown>) => core.handle({ id: 1, ...req })
    expect(await call({ op: 'textDetect', tensor: new Float32Array(3 * 32 * 32), width: 32, height: 32 })).toMatchObject({ ok: false, error: 'the text models are not loaded' })
    await core.handle({ id: 1, op: 'loadText', dir: TINY, gpu: false })
    const bad = [
      { op: 'textDetect', tensor: new Float32Array(3 * 32 * 32), width: 33, height: 32 }, // not a multiple of 32
      { op: 'textDetect', tensor: new Float32Array(10), width: 32, height: 32 }, // wrong length
      { op: 'textDetect', tensor: new Float32Array(3 * 992 * 32), width: 992, height: 32 }, // too big
      { op: 'textRead', lines: [{ tensor: new Float32Array(3 * REC_HEIGHT * 12), width: 12 }] }, // not a multiple of 8
      { op: 'textRead', lines: Array.from({ length: 61 }, () => ({ tensor: new Float32Array(3 * REC_HEIGHT * 16), width: 16 })) }, // too many
      { op: 'textRead', lines: [{ tensor: new Float32Array(3 * REC_HEIGHT * 16).fill(NaN), width: 16 }] },
      { op: 'loadText', dir: 42, gpu: false }
    ]
    for (const req of bad) expect(await call(req), JSON.stringify(Object.keys(req))).toMatchObject({ ok: false, error: 'bad request' })
    expect(await call({ op: 'textRead', lines: [{ tensor: new Float32Array(3 * REC_HEIGHT * 16), width: 16 }] })).toMatchObject({ ok: true })
  })
})

const meta = (o: Partial<MediaMetadata> = {}): MediaMetadata => ({
  kind: 'photo', width: 640, height: 480, orientation: 1, capturedAt: '2020-01-01T00:00:00.000', capturedAtSource: 'exif',
  hasTimeZone: false, make: null, model: null, gps: null, durationSec: null, errors: [], ...o
})

describe('reading text in the background, and searching it', () => {
  let db: LibraryDb
  let engine: AiEngine
  let aiUp: boolean
  const M = 'text@1'
  const id: Record<string, number> = {}
  beforeEach(async () => {
    db = new LibraryDb(':memory:')
    const folder = db.addFolder(TEXT).id
    Object.keys(expected).forEach((name, i) => db.upsertMedia(folder, join(TEXT, name), statSync(join(TEXT, name)).size, 1000, meta({ capturedAt: `2020-01-0${i + 1}T00:00:00.000` })))
    db.upsertMedia(folder, join(TEXT, 'missing.png'), 1, 1000, meta())
    db.upsertMedia(folder, join(TEXT, 'clip.mp4'), 1, 1000, meta({ kind: 'video', durationSec: 2 }))
    for (const t of db.timeline()) id[db.thumbSource(t[0])!.path.split(/[\\/]/).pop()!] = t[0]
    engine = new AiEngine(() => inProcess())
    await engine.start(TINY, false)
    await engine.loadText(TINY, false)
    aiUp = true
  })
  afterEach(() => {
    engine.stop()
    db.close()
  })

  const until = async (check: () => boolean) => {
    for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
    expect(check()).toBe(true)
  }
  const indexer = () => new TextIndexer({
    db, model: M, idleMs: 0, batchSize: 2,
    image: (src) => (src.path.endsWith('missing.png') ? Promise.resolve(null) : raw(src.path)),
    read: (img) => engine.readText(img),
    ready: () => aiUp
  })
  const search = (text: string) => [...db.timelinePacked({ type: 'all' }, { text }).ids].sort()

  it('reads every photo (not videos), keeps the text, counts photos with text', async () => {
    const ix = indexer()
    ix.start()
    await until(() => ix.status().done === 5)
    ix.stop()
    expect(ix.status()).toMatchObject({ done: 5, total: 5, found: 3 })
    expect(db.textQueue(M, 10)).toEqual([])
    for (const [name, text] of Object.entries(expected)) expect(db.detail(id[name])?.text, name).toBe(text || null)
    expect(db.detail(id['missing.png'])?.text).toBeNull()
    expect(db.aiDataBytes()).toBeGreaterThan(5 * 40)
  })

  it('finds photos by the text in them, with the other words and filters', async () => {
    const ix = indexer()
    ix.start()
    await until(() => ix.status().done === 5)
    ix.stop()
    expect(search('ocean')).toEqual([id['ocean.png']])
    expect(search('SEA')).toEqual([id['two-lines.png'], id['side-by-side.png']].sort())
    expect(search('canoes sea')).toEqual([id['two-lines.png']]) // every word must match
    expect(search('cocoa beach')).toEqual([])
    expect([...db.timelinePacked({ type: 'all' }, { text: 'sea', from: '2020-01-03' }).ids]).toEqual([id['side-by-side.png']])
    // Accents and case don't matter.
    db.saveText(M, [{ src: db.thumbSource(id['no-text.png'])!, text: 'Café de Flore' }])
    expect(search('cafe flore')).toEqual([id['no-text.png']])
  })

  it('saves nothing while the AI is down, reads a changed photo again, and starts over after Clear', async () => {
    aiUp = false
    const ix = indexer()
    ix.start()
    await new Promise((r) => setTimeout(r, 50))
    expect(db.textCounts(M).done).toBe(0)
    aiUp = true
    ix.wake()
    await until(() => ix.status().done === 5)
    const src = db.thumbSource(id['ocean.png'])!
    db.saveText(M, [{ src: { ...src, size: src.size + 1 }, text: 'old' }]) // as if read in another version
    expect(db.textCounts(M).done).toBe(4)
    ix.wake()
    await until(() => ix.status().done === 5)
    expect(db.detail(id['ocean.png'])?.text).toBe('ocean')
    db.clearText()
    expect(db.textCounts(M)).toEqual({ done: 0, total: 5, withText: 0 })
    expect(search('ocean')).toEqual([])
    ix.stop()
  })
})
