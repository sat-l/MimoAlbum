import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { IMAGE_SIZE } from '../../src/main/ai/clip'
import { imageTensor } from '../../src/main/ai/preprocess'
import { AiEngine, type EngineProcess } from '../../src/main/ai/engine'
import { EngineCore, type EngineReply } from '../../src/main/ai/engine-core'
import { ClipTokenizer, CONTEXT_LENGTH } from '../../src/shared/clip-tokenizer'

const TINY = resolve('tests/fixtures/ai')
const MEDIA = resolve('tests/fixtures/media')
const tokenizer = new ClipTokenizer(readFileSync('src/main/ai/clip-merges.txt', 'utf8'))

describe('CLIP tokenizer', () => {
  it('builds the full 49,408-token vocabulary from the merges', () => {
    expect(tokenizer.vocabSize).toBe(49_408)
    expect([tokenizer.bos, tokenizer.eos]).toEqual([49_406, 49_407])
  })

  it('gives the same ids as OpenAI CLIP', () => {
    expect(tokenizer.encode('a photo of a cat')).toEqual([49406, 320, 1125, 539, 320, 2368, 49407])
    expect(tokenizer.encode('  A   PHOTO of a Cat ')).toEqual(tokenizer.encode('a photo of a cat'))
    expect(tokenizer.encode('dog')).toEqual([49406, 1929, 49407])
  })

  it('reads merges with Windows line endings (CRLF) the same way', () => {
    const crlf = new ClipTokenizer(readFileSync('src/main/ai/clip-merges.txt', 'utf8').replace(/\n/g, '\r\n'))
    expect(crlf.encode('a photo of a cat')).toEqual([49406, 320, 1125, 539, 320, 2368, 49407])
  })

  it('handles any text: accents, other scripts, emoji, empty', () => {
    for (const text of ['Zürich café', '東京タワー', 'beach 🏖️ 2023!', "dog's bday", '']) {
      const ids = tokenizer.encode(text)
      expect(ids[0]).toBe(49406)
      expect(ids.at(-1)).toBe(49407)
      expect(ids.every((id) => Number.isInteger(id) && id >= 0 && id < 49_408)).toBe(true)
    }
    expect(tokenizer.encode('')).toEqual([49406, 49407])
  })

  it('cuts long text to 77 tokens', () => {
    const ids = tokenizer.encode('word '.repeat(500))
    expect(ids).toHaveLength(CONTEXT_LENGTH)
    expect(ids.at(-1)).toBe(49407)
  })
})

describe('image preparation', () => {
  it('makes a 3 x 224 x 224 tensor with CLIP normalisation', async () => {
    const red = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer()
    const t = await imageTensor(red)
    expect(t).toHaveLength(3 * IMAGE_SIZE * IMAGE_SIZE)
    const plane = IMAGE_SIZE * IMAGE_SIZE
    expect(t[0]).toBeCloseTo((1 - 0.48145466) / 0.26862954, 2) // red channel
    expect(t[plane]).toBeCloseTo((0 - 0.4578275) / 0.26130258, 2) // green
    expect(t[2 * plane]).toBeCloseTo((0 - 0.40821073) / 0.27577711, 2) // blue
  })
})

describe('AI engine (tiny test model)', () => {
  /** Runs EngineCore in this process, through the same message protocol as the real AI process. */
  const inProcess = (): EngineProcess => {
    const core = new EngineCore()
    const handlers: Record<string, ((m: never) => void)[]> = { message: [], exit: [] }
    return {
      postMessage: (m) => void core.handle(m).then((r: EngineReply) => handlers.message.forEach((h) => h(r as never))),
      on: (event: string, cb: (m: never) => void) => handlers[event].push(cb),
      kill: () => true
    } as EngineProcess
  }

  it('loads, embeds text and images, and normalises them', async () => {
    const engine = new AiEngine(inProcess)
    expect(await engine.start(TINY, false)).toBe('cpu')
    const text = await engine.embedText('a dog on the beach')
    expect(text).toHaveLength(8)
    expect(Math.hypot(...text)).toBeCloseTo(1, 5)
    const images = await engine.embedImages([join(MEDIA, 'photo-full.jpg'), join(MEDIA, 'photo-exif.png')])
    expect(images).toHaveLength(2)
    for (const e of images) expect(Math.hypot(...e)).toBeCloseTo(1, 5)
    expect(await engine.embedText('a dog on the beach')).toEqual(text) // deterministic
    expect(await engine.embedText('fireworks at night')).not.toEqual(text)
  })

  it('rejects bad requests and reports missing models', async () => {
    const core = new EngineCore()
    expect(await core.handle({ id: 1, op: 'text', text: 'x' })).toMatchObject({ ok: false, error: /not loaded/ })
    expect(await core.handle({ id: 2, op: 'load', dir: resolve('no-such-folder'), gpu: false })).toMatchObject({ ok: false })
    expect(await core.handle({ id: 3, op: 'load', dir: TINY, gpu: false })).toMatchObject({ ok: true, result: 'cpu' })
    const bad = [
      { id: 4, op: 'text', text: 'x'.repeat(5000) },
      { id: 5, op: 'images', tensors: 'not-a-list' },
      { id: 6, op: 'images', tensors: Array(100).fill(new Float32Array(3 * 224 * 224)) },
      { id: 7, op: 'images', tensors: [new Float32Array(10)] },
      { id: 10, op: 'images', tensors: [new Float32Array(3 * 224 * 224).fill(NaN)] },
      { id: 11, op: 'images', tensors: ['/etc/passwd'] },
      { id: 8, op: 'delete-everything' },
      'junk'
    ]
    for (const req of bad) expect(await core.handle(req)).toMatchObject({ ok: false, error: 'bad request' })
    expect(await core.handle({ id: 9, op: 'images', tensors: [new Float32Array(3 * 224 * 224)] })).toMatchObject({ ok: true })
  })

  it('fails a batch with a corrupt image without stopping', async () => {
    const engine = new AiEngine(inProcess)
    await engine.start(TINY, false)
    await expect(engine.embedImages([join(MEDIA, 'corrupt.jpg')])).rejects.toThrow()
    expect(await engine.embedImages([join(MEDIA, 'photo-full.jpg')])).toHaveLength(1)
  })

  it('fails pending calls when the process stops, and refuses calls when not running', async () => {
    const engine = new AiEngine(inProcess)
    await expect(engine.embedText('x')).rejects.toThrow('not running')
    await engine.start(TINY, false)
    engine.stop()
    expect(engine.running).toBe(false)
    await expect(engine.embedText('x')).rejects.toThrow('not running')
  })
})
