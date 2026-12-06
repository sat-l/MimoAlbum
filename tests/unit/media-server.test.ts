import { join } from 'node:path'
import { readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { contentTypeFor, parseRange, serveFile } from '../../src/main/media-server'

const VIDEO = join(__dirname, '..', 'fixtures', 'media', 'video-phone.mov')

describe('parseRange', () => {
  it('handles open, closed and suffix ranges', () => {
    expect(parseRange('bytes=0-', 1000)).toEqual({ start: 0, end: 999 })
    expect(parseRange('bytes=100-199', 1000)).toEqual({ start: 100, end: 199 })
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
  })

  it('serves the whole file for missing or unsupported ranges', () => {
    expect(parseRange(null, 1000)).toBeNull()
    expect(parseRange('bytes=0-1,5-9', 1000)).toBeNull()
    expect(parseRange('items=1-2', 1000)).toBeNull()
  })

  it('rejects ranges outside the file', () => {
    expect(parseRange('bytes=1000-', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=50-10', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=-0', 1000)).toBe('unsatisfiable')
  })
})

describe('serveFile', () => {
  const size = statSync(VIDEO).size
  const bytes = readFileSync(VIDEO)

  it('serves the whole file with its type', async () => {
    const res = await serveFile(VIDEO, null)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('video/quicktime')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true)
  })

  it('serves exactly the requested bytes for seeking', async () => {
    const res = await serveFile(VIDEO, 'bytes=100-299')
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe(`bytes 100-299/${size}`)
    expect(res.headers.get('content-length')).toBe('200')
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes.subarray(100, 300))).toBe(true)
  })

  it('answers 416 for impossible ranges', async () => {
    const res = await serveFile(VIDEO, `bytes=${size}-`)
    expect(res.status).toBe(416)
  })

  it('knows common content types', () => {
    expect(contentTypeFor('a/B.JPG')).toBe('image/jpeg')
    expect(contentTypeFor('clip.mp4')).toBe('video/mp4')
    expect(contentTypeFor('x.unknown')).toBe('application/octet-stream')
  })
})
