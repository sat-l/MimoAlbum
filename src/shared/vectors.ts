/**
 * Embeddings are stored as 8-bit numbers with one scale per vector: 4 bytes (float32 scale) +
 * one signed byte per dimension, about 4x smaller than float32 and close enough for ranking.
 */

export function quantize(v: Float32Array): Uint8Array {
  let max = 0
  for (const x of v) max = Math.max(max, Math.abs(x))
  const scale = max / 127 || 1
  const out = new Uint8Array(4 + v.length)
  new DataView(out.buffer).setFloat32(0, scale, true)
  const q = new Int8Array(out.buffer, 4)
  for (let i = 0; i < v.length; i++) q[i] = Math.round(v[i] / scale)
  return out
}

export function dequantize(blob: Uint8Array): Float32Array {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  const scale = view.getFloat32(0, true)
  const q = new Int8Array(blob.buffer, blob.byteOffset + 4, blob.byteLength - 4)
  return Float32Array.from(q, (x) => x * scale)
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

/** The mean of several embeddings, scaled back to length 1 (used for a video's frames). */
export function meanVector(vs: Float32Array[]): Float32Array {
  const out = new Float32Array(vs[0].length)
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i] += v[i]
  const len = Math.hypot(...out) || 1
  return out.map((x) => x / len)
}
