import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AiEngine, type EngineProcess, type FoundFace } from '../../src/main/ai/engine'
import { EngineCore, type EngineReply } from '../../src/main/ai/engine-core'
import { FaceIndexer } from '../../src/main/ai/face-indexer'
import type { RawImage } from '../../src/main/ai/face-prep'
import { LibraryDb } from '../../src/main/library/db'
import { Thumbnailer, ffmpegPath, type ThumbSource } from '../../src/main/thumbs/thumbnailer'
import {
  DETECT_SIZE, FACE_SIZE, TEMPLATE, alignFace, decodeFaces, detectorInput, nms, similarity, type DetectorOutputs
} from '../../src/shared/faces'
import type { MediaMetadata } from '../../src/shared/media'
import { dequantize, dot } from '../../src/shared/vectors'

const TINY = resolve('tests/fixtures/ai')
const FACES = resolve('tests/fixtures/faces')
const expected = JSON.parse(readFileSync(join(FACES, 'expected.json'), 'utf8')) as Record<string, { person: string; x: number; y: number; size: number }[]>

/** Empty YuNet outputs for a 640 input, with one detection at grid cell (r, c) of stride s. */
function outputs(hits: { s: 8 | 16 | 32; r: number; c: number; score: number; box?: number[]; kps?: number[] }[]): DetectorOutputs {
  const out: DetectorOutputs = {}
  for (const s of [8, 16, 32]) {
    const n = (DETECT_SIZE / s) ** 2
    out[`cls_${s}`] = new Float32Array(n)
    out[`obj_${s}`] = new Float32Array(n)
    out[`bbox_${s}`] = new Float32Array(n * 4)
    out[`kps_${s}`] = new Float32Array(n * 10)
  }
  for (const h of hits) {
    const idx = h.r * (DETECT_SIZE / h.s) + h.c
    out[`cls_${h.s}`][idx] = h.score
    out[`obj_${h.s}`][idx] = h.score
    out[`bbox_${h.s}`].set(h.box ?? [0.5, 0.5, 0, 0], idx * 4)
    out[`kps_${h.s}`].set(h.kps ?? [0.3, 0.4, 0.7, 0.4, 0.5, 0.6, 0.35, 0.8, 0.65, 0.8], idx * 10)
  }
  return out
}

describe('finding faces in the detector output', () => {
  it('decodes boxes and points like OpenCV (score = sqrt(cls x obj))', () => {
    const [f] = decodeFaces(outputs([{ s: 16, r: 3, c: 5, score: 0.95, box: [0.5, 0.5, Math.log(2), Math.log(3)] }]))
    expect(f.score).toBeCloseTo(0.95)
    // centre (5.5, 3.5) cells of 16 px; 2 x 3 cells big
    expect(f.x).toBeCloseTo(88 - 16)
    expect(f.y).toBeCloseTo(56 - 24)
    expect([f.w, f.h]).toEqual([32, 48].map((v) => expect.closeTo(v, 4)))
    expect(f.points[0]).toEqual([expect.closeTo((5 + 0.3) * 16, 4), expect.closeTo((3 + 0.4) * 16, 4)])
  })

  it('drops weak detections and keeps the best of overlapping ones', () => {
    const faces = decodeFaces(outputs([
      { s: 8, r: 10, c: 10, score: 0.99 }, { s: 8, r: 10, c: 11, score: 0.9, box: [0, 0.5, Math.log(1.2), 0] }, // overlaps the first
      { s: 32, r: 2, c: 2, score: 0.5 }, // too weak
      { s: 32, r: 15, c: 15, score: 0.92 }
    ]))
    expect(faces.map((f) => Math.round(f.score * 100))).toEqual([99, 92])
    expect(nms([], 0.3)).toEqual([])
  })

  it('refuses outputs that are missing', () => {
    const out = outputs([])
    delete out.kps_32
    expect(() => decodeFaces(out)).toThrow()
  })
})

describe('aligning a face', () => {
  it('finds the rotation, scale and shift between two sets of points', () => {
    const [a, b, tx, ty] = [0.8, 0.3, 12, -7]
    const src = TEMPLATE.map(([x, y]) => [x * 1.7 + 40, y * 1.7 + 90] as [number, number])
    const dst = src.map(([x, y]) => [a * x - b * y + tx, b * x + a * y + ty] as [number, number])
    const m = similarity(src, dst)
    ;[a, b, tx, ty].forEach((v, i) => expect(m[i]).toBeCloseTo(v, 6))
    expect(() => similarity([[1, 1], [1, 1]], [[0, 0], [2, 2]])).toThrow()
  })

  it('crops the face to 112 x 112 with eyes, nose and mouth where the recognizer wants them', () => {
    // A 400 x 300 picture that is the template, twice as big, shifted by (100, 50): a gradient
    // in red across x and green down y, so each output pixel says where it came from.
    const w = 400
    const h = 300
    const rgb = new Uint8Array(w * h * 3)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set([(x - 100) / 2 + 20, (y - 50) / 2 + 20, 7], (y * w + x) * 3)
    const crop = alignFace(rgb, w, h, TEMPLATE.map(([x, y]) => [x * 2 + 100, y * 2 + 50]))
    expect(crop).toHaveLength(3 * FACE_SIZE * FACE_SIZE)
    const at = (c: number, u: number, v: number) => crop[c * FACE_SIZE * FACE_SIZE + v * FACE_SIZE + u]
    for (const [u, v] of [[10, 10], [56, 56], [100, 30]]) {
      expect(at(0, u, v)).toBeCloseTo(u + 20, 0)
      expect(at(1, u, v)).toBeCloseTo(v + 20, 0)
      expect(at(2, u, v)).toBeCloseTo(7, 4)
    }
  })

  it('is black outside the photo', () => {
    const rgb = new Uint8Array(50 * 50 * 3).fill(200)
    const crop = alignFace(rgb, 50, 50, TEMPLATE.map(([x, y]) => [x / 4 + 40, y / 4 + 40]))
    expect(crop[FACE_SIZE * FACE_SIZE - 1]).toBe(0) // bottom right of the red plane: off the photo
    expect(crop[0]).toBeGreaterThan(150)
  })

  it('lays the detector input out as BGR planes, the photo at the top left', () => {
    const t = detectorInput(Uint8Array.from([10, 20, 30, 40, 50, 60]), 2, 1)
    const plane = DETECT_SIZE * DETECT_SIZE
    expect([t[0], t[plane], t[2 * plane]]).toEqual([30, 20, 10])
    expect([t[1], t[plane + 1], t[2 * plane + 1]]).toEqual([60, 50, 40])
    expect(t[DETECT_SIZE]).toBe(0)
    expect(() => detectorInput(new Uint8Array(3 * 700), 700, 1)).toThrow()
  })
})

/** Runs EngineCore in this process, through the same messages as the real AI process. */
const inProcess = (): EngineProcess => {
  const core = new EngineCore()
  const handlers: Record<string, ((m: never) => void)[]> = { message: [], exit: [] }
  return {
    postMessage: (m) => void core.handle(m).then((r: EngineReply) => handlers.message.forEach((h) => h(r as never))),
    on: (event: string, cb: (m: never) => void) => handlers[event].push(cb),
    kill: () => true
  } as EngineProcess
}

async function raw(file: string): Promise<RawImage> {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data), width: info.width, height: info.height }
}

describe('face recognition (tiny test models, generated faces)', () => {
  let engine: AiEngine
  beforeEach(async () => {
    engine = new AiEngine(inProcess)
    await engine.start(TINY, false)
    expect(await engine.loadFaces(TINY, false)).toBe('cpu')
  })
  afterEach(() => engine.stop())

  it('finds each face where it is, and tells people apart', async () => {
    const found: Record<string, FoundFace[]> = {}
    for (const name of Object.keys(expected)) {
      found[name] = await engine.findFaces(await raw(join(FACES, name)))
      const want = expected[name]
      expect(found[name], name).toHaveLength(want.length)
      for (const w of want) {
        const f = found[name].find((g) => Math.abs(g.x - w.x) < 0.01 && Math.abs(g.y - w.y) < 0.01)
        expect(f, `${name} ${w.person}`).toBeDefined()
        expect(f!.w).toBeCloseTo(w.size, 3)
        expect(Math.hypot(...f!.vec)).toBeCloseTo(1, 4)
      }
    }
    // Same person: near-identical. Different people: far apart.
    const face = (name: string, person: string) => {
      const w = expected[name].find((e) => e.person === person)!
      return found[name].find((g) => Math.abs(g.x - w.x) < 0.01 && Math.abs(g.y - w.y) < 0.01)!.vec
    }
    const sim = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * b[i], 0)
    expect(sim(face('family.png', 'A'), face('a-alone.png', 'A'))).toBeGreaterThan(0.95)
    expect(sim(face('c-and-a.png', 'C'), face('c-alone.png', 'C'))).toBeGreaterThan(0.95)
    expect(sim(face('family.png', 'A'), face('family.png', 'B'))).toBeLessThan(0.6)
    expect(sim(face('a-alone.png', 'A'), face('c-alone.png', 'C'))).toBeLessThan(0.6)
  })

  it('refuses requests that are not what the face models take', async () => {
    const core = new EngineCore()
    await core.handle({ id: 1, op: 'load', dir: TINY, gpu: false })
    expect(await core.handle({ id: 2, op: 'detect', tensor: new Float32Array(3) })).toMatchObject({ ok: false, error: 'the face models are not loaded' })
    await core.handle({ id: 3, op: 'loadFaces', dir: TINY, gpu: false })
    for (const bad of [
      { op: 'detect', tensor: new Float32Array(3) },
      { op: 'detect', tensor: new Float32Array(3 * DETECT_SIZE * DETECT_SIZE).fill(NaN) },
      { op: 'faceEmbed', faces: [new Float32Array(10)] },
      { op: 'faceEmbed', faces: Array.from({ length: 33 }, () => new Float32Array(3 * FACE_SIZE * FACE_SIZE)) },
      { op: 'loadFaces', dir: 5, gpu: false }
    ]) {
      expect(await core.handle({ id: 4, ...bad })).toMatchObject({ ok: false, error: 'bad request' })
    }
  })

  it('finds nothing in a photo without faces, and nothing too small', async () => {
    expect(await engine.findFaces(await raw(join(FACES, 'landscape.png')))).toEqual([])
    // The family photo at 1/4 size: faces are 8 px, below the smallest worth recognizing.
    const small = await sharp(join(FACES, 'family.png')).resize(160).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    expect(await engine.findFaces({ data: new Uint8Array(small.data), width: 160, height: 160 })).toEqual([])
  })
})

const meta = (o: Partial<MediaMetadata> = {}): MediaMetadata => ({
  kind: 'photo', width: 640, height: 640, orientation: 1, capturedAt: '2020-01-01T00:00:00.000', capturedAtSource: 'exif',
  hasTimeZone: false, make: null, model: null, gps: null, durationSec: null, errors: [], ...o
})

describe('face indexing', () => {
  let db: LibraryDb
  let engine: AiEngine
  let aiUp: boolean
  const M = 'faces@1'
  beforeEach(async () => {
    db = new LibraryDb(':memory:')
    const folder = db.addFolder(FACES).id
    for (const name of Object.keys(expected)) db.upsertMedia(folder, join(FACES, name), statSync(join(FACES, name)).size, 1000, meta())
    db.upsertMedia(folder, join(FACES, 'missing.png'), 1, 1000, meta())
    db.upsertMedia(folder, join(FACES, 'clip.mp4'), 1, 1000, meta({ kind: 'video', durationSec: 2 }))
    engine = new AiEngine(inProcess)
    await engine.start(TINY, false)
    await engine.loadFaces(TINY, false)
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
  const indexer = () => new FaceIndexer({
    db, model: M, idleMs: 0, batchSize: 3,
    image: (src) => (src.path.endsWith('missing.png') ? Promise.resolve(null) : raw(src.path)),
    find: (img) => engine.findFaces(img),
    ready: () => aiUp
  })

  it('looks at every photo (not videos), saves each face, and counts them', async () => {
    const ix = indexer()
    ix.start()
    await until(() => ix.status().done === 7)
    ix.stop()
    expect(ix.status()).toMatchObject({ done: 7, total: 7, found: 7 })
    expect(db.faceQueue(M, 10)).toEqual([])
    const family = db.timeline().find((t) => db.thumbSource(t[0])!.path.endsWith('family.png'))![0]
    const faces = db.facesIn(family)
    expect(faces).toHaveLength(2)
    expect(faces.map((f) => [f.x, f.y])).toEqual(expect.arrayContaining([[expect.closeTo(0.2, 2), expect.closeTo(0.15, 2)], [expect.closeTo(0.5, 2), expect.closeTo(0.15, 2)]]))
    expect(dot(dequantize(faces[0].vec), dequantize(faces[0].vec))).toBeCloseTo(1, 1)
    expect(db.aiDataBytes()).toBeGreaterThan(7 * 128)
  })

  it('saves nothing while the AI is down, and starts over after Clear', async () => {
    aiUp = false
    const ix = indexer()
    ix.start()
    await new Promise((r) => setTimeout(r, 50))
    expect(db.faceCounts(M).done).toBe(0)
    aiUp = true
    ix.wake()
    await until(() => ix.status().done === 7)
    db.clearFaces()
    expect(db.faceCounts(M)).toEqual({ done: 0, total: 7, faces: 0 })
    ix.wake()
    await until(() => ix.status().done === 7)
    ix.stop()
  })

  it('looks again at a photo that changed, replacing its faces', async () => {
    const ix = indexer()
    ix.start()
    await until(() => ix.status().done === 7)
    const src = db.faceQueue('other@1', 1)[0] // any photo
    db.saveFaces(M, [{ src: { ...src, size: src.size + 1 }, faces: [] }]) // as if it was looked at in another version
    expect(db.faceCounts(M).done).toBe(6)
    ix.wake()
    await until(() => ix.status().done === 7)
    ix.stop()
    expect(db.faceCounts(M).faces).toBe(7)
  })
})

describe('the photo for faces', () => {
  let cache: string
  beforeEach(() => {
    cache = mkdtempSync(join(tmpdir(), 'mimo-faceimg-'))
  })
  afterEach(() => rmSync(cache, { recursive: true, force: true }))

  it('is upright, at most the size asked, and never cached', async () => {
    const thumbs = new Thumbnailer(cache, { ffmpeg: ffmpegPath() })
    const file = resolve('tests/fixtures/media/photo-full.jpg') // stored 64 x 48, EXIF orientation 6
    const src: ThumbSource = { id: 1, path: file, kind: 'photo', size: statSync(file).size, mtimeMs: 1, orientation: 6, durationSec: null }
    const img = await thumbs.rawImage(src, 1280)
    expect([img.width, img.height]).toEqual([48, 64])
    expect(img.data).toHaveLength(48 * 64 * 3)
    const big: ThumbSource = { ...src, path: join(FACES, 'family.png'), orientation: 1 }
    expect((await thumbs.rawImage(big, 320)).width).toBe(320)
    expect(readdirSync(cache)).toEqual([])
  })
})
