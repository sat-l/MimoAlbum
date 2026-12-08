import { describe, expect, it } from 'vitest'
import { aiReason, hasUsableGpu, parseManifest } from '../../src/shared/ai'

const file = { name: 'vision.onnx', url: 'https://huggingface.co/x/vision.onnx', sha256: 'a'.repeat(64), size: 10 }

describe('graphics card check', () => {
  it('counts NVIDIA, AMD, Intel and Qualcomm graphics', () => {
    for (const vendorId of [0x10de, 0x1002, 0x8086, 0x5143]) expect(hasUsableGpu({ gpuDevice: [{ vendorId, deviceId: 1 }] })).toBe(true)
  })

  it('ignores software renderers, virtual machines and junk', () => {
    expect(hasUsableGpu({ gpuDevice: [{ vendorId: 0x1414, deviceId: 0x8c }] })).toBe(false) // Microsoft Basic Render Driver
    expect(hasUsableGpu({ gpuDevice: [{ vendorId: 0x1ae0, deviceId: 0xc0de }] })).toBe(false) // SwiftShader
    expect(hasUsableGpu({ gpuDevice: [{ vendorId: 0x15ad, deviceId: 0x405 }] })).toBe(false) // VMware
    expect(hasUsableGpu({ gpuDevice: [] })).toBe(false)
    expect(hasUsableGpu(null)).toBe(false)
  })

  it('explains why AI is on or off', () => {
    expect(aiReason({ enabled: false, gpuFound: false })).toMatch(/no graphics card/)
    expect(aiReason({ enabled: true, gpuFound: false })).toMatch(/processor/)
    expect(aiReason({ enabled: true, gpuFound: true })).toMatch(/never leave/)
  })
})

describe('model manifest', () => {
  it('accepts a valid manifest', () => {
    expect(parseManifest({ id: 'clip-b32', version: 1, credit: 'c', files: [file] })?.files).toHaveLength(1)
  })

  it('rejects unsafe names, http URLs, bad hashes and sizes', () => {
    const bad = [
      { ...file, name: '../evil.dll' },
      { ...file, name: 'a/b.onnx' },
      { ...file, name: 'x.part' },
      { ...file, url: 'http://example.com/x' },
      { ...file, url: 'file:///C:/x' },
      { ...file, sha256: 'xyz' },
      { ...file, size: 0 }
    ]
    for (const f of bad) expect(parseManifest({ id: 'm', version: 1, files: [f] })).toBeNull()
    expect(parseManifest({ id: '..', version: 1, files: [file] })).toBeNull()
    expect(parseManifest({ id: 'm', version: 1, files: [file, file] })).toBeNull()
    expect(parseManifest({ id: 'm', version: 1, files: [{ ...file, url: 'http://127.0.0.1:9/x' }] })).not.toBeNull()
  })
})
