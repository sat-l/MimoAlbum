/**
 * Face finding and alignment maths, the same as OpenCV's FaceDetectorYN and FaceRecognizerSF
 * (YuNet 2023mar and SFace 2021dec from the OpenCV Zoo). Pure, so it's tested without models.
 */

/** YuNet's input: a 640 x 640 square, BGR, 0-255, channel by channel. */
export const DETECT_SIZE = 640
export const DETECT_LENGTH = 3 * DETECT_SIZE * DETECT_SIZE
/** SFace's input: a 112 x 112 aligned face, RGB, 0-255, channel by channel. */
export const FACE_SIZE = 112
export const FACE_LENGTH = 3 * FACE_SIZE * FACE_SIZE
/** Faces are found in a rendering of the photo this big (longest side). */
export const FACE_IMAGE_SIZE = 1280

/** Below this score a "face" is more often something else (OpenCV's default is 0.9). */
export const SCORE_THRESHOLD = 0.85
const NMS_THRESHOLD = 0.3
/** Faces smaller than this (in the 640 px detector input) are too small to recognize. */
export const MIN_FACE = 16
/** Most faces kept per photo (a crowd keeps its biggest). */
export const MAX_FACES = 20

const STRIDES = [8, 16, 32] as const

export interface Face {
  /** Box: left, top, width, height. */
  x: number
  y: number
  w: number
  h: number
  /** Right eye, left eye, nose tip, right and left mouth corners (the person's right). */
  points: [number, number][]
  score: number
}

/** YuNet's 12 outputs, by name (cls_8 ... kps_32), each as a flat array. */
export type DetectorOutputs = Record<string, Float32Array>

/** Turns YuNet's raw outputs into faces (in input pixels), best first, overlaps removed. */
export function decodeFaces(out: DetectorOutputs, size = DETECT_SIZE, threshold = SCORE_THRESHOLD): Face[] {
  const found: Face[] = []
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  for (const s of STRIDES) {
    const cols = size / s
    const cls = out[`cls_${s}`]
    const obj = out[`obj_${s}`]
    const box = out[`bbox_${s}`]
    const kps = out[`kps_${s}`]
    if (!cls || !obj || !box || !kps) throw new Error('bad detector output')
    for (let idx = 0; idx < cls.length; idx++) {
      const score = Math.sqrt(clamp(cls[idx]) * clamp(obj[idx]))
      if (!(score >= threshold)) continue
      const r = Math.floor(idx / cols)
      const c = idx % cols
      const cx = (c + box[idx * 4]) * s
      const cy = (r + box[idx * 4 + 1]) * s
      const w = Math.exp(box[idx * 4 + 2]) * s
      const h = Math.exp(box[idx * 4 + 3]) * s
      const points: [number, number][] = []
      for (let n = 0; n < 5; n++) points.push([(kps[idx * 10 + 2 * n] + c) * s, (kps[idx * 10 + 2 * n + 1] + r) * s])
      if (![cx, cy, w, h, ...points.flat()].every(Number.isFinite)) continue
      found.push({ x: cx - w / 2, y: cy - h / 2, w, h, points, score })
    }
  }
  return nms(found, NMS_THRESHOLD)
}

/** Keeps the best of each group of overlapping boxes (intersection over union above iou). */
export function nms(faces: Face[], iou: number): Face[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score)
  const kept: Face[] = []
  for (const f of sorted) {
    if (kept.every((k) => overlap(k, f) <= iou)) kept.push(f)
  }
  return kept
}

function overlap(a: Face, b: Face): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  const inter = w * h
  return inter / (a.w * a.h + b.w * b.h - inter)
}

/** Where SFace expects the 5 points in its 112 x 112 input (OpenCV's alignCrop). */
export const TEMPLATE: [number, number][] = [
  [38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]
]

/**
 * The rotation + scale + shift that best maps src points onto dst (least squares, no mirroring):
 * x' = a x - b y + tx, y' = b x + a y + ty. Returned as [a, b, tx, ty].
 */
export function similarity(src: [number, number][], dst: [number, number][]): [number, number, number, number] {
  const n = src.length
  const mean = (p: [number, number][], i: 0 | 1) => p.reduce((t, q) => t + q[i], 0) / n
  const [sx, sy, dx, dy] = [mean(src, 0), mean(src, 1), mean(dst, 0), mean(dst, 1)]
  let num1 = 0
  let num2 = 0
  let den = 0
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - sx
    const y = src[i][1] - sy
    const u = dst[i][0] - dx
    const v = dst[i][1] - dy
    num1 += x * u + y * v
    num2 += x * v - y * u
    den += x * x + y * y
  }
  if (den === 0) throw new Error('face points are all in one place')
  const a = num1 / den
  const b = num2 / den
  return [a, b, dx - (a * sx - b * sy), dy - (b * sx + a * sy)]
}

/**
 * The face, aligned like SFace's training data: 112 x 112, RGB, 0-255, channel by channel.
 * rgb: the photo as packed RGB bytes (width x height); points: the face's 5 points in that photo.
 * Bilinear, outside the photo is black (OpenCV's warpAffine defaults).
 */
export function alignFace(rgb: Uint8Array, width: number, height: number, points: [number, number][]): Float32Array {
  const [a, b, tx, ty] = similarity(points, TEMPLATE)
  // Output pixel (u, v) comes from the photo at the inverse transform of (u, v).
  const k = a * a + b * b
  const out = new Float32Array(FACE_LENGTH)
  const plane = FACE_SIZE * FACE_SIZE
  const px = (x: number, y: number, c: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : rgb[(y * width + x) * 3 + c])
  for (let v = 0; v < FACE_SIZE; v++) {
    for (let u = 0; u < FACE_SIZE; u++) {
      const du = u - tx
      const dv = v - ty
      const x = (a * du + b * dv) / k
      const y = (-b * du + a * dv) / k
      const x0 = Math.floor(x)
      const y0 = Math.floor(y)
      const fx = x - x0
      const fy = y - y0
      for (let c = 0; c < 3; c++) {
        const top = px(x0, y0, c) * (1 - fx) + px(x0 + 1, y0, c) * fx
        const bottom = px(x0, y0 + 1, c) * (1 - fx) + px(x0 + 1, y0 + 1, c) * fx
        out[c * plane + v * FACE_SIZE + u] = top * (1 - fy) + bottom * fy
      }
    }
  }
  return out
}

/**
 * The detector's input: the photo (packed RGB, width x height, longest side <= DETECT_SIZE)
 * at the top left of a black 640 x 640 square, BGR, 0-255, channel by channel.
 */
export function detectorInput(rgb: Uint8Array, width: number, height: number): Float32Array {
  if (width > DETECT_SIZE || height > DETECT_SIZE) throw new Error('image too big for the detector')
  const out = new Float32Array(DETECT_LENGTH)
  const plane = DETECT_SIZE * DETECT_SIZE
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3
      const o = y * DETECT_SIZE + x
      out[o] = rgb[i + 2]
      out[plane + o] = rgb[i + 1]
      out[2 * plane + o] = rgb[i]
    }
  }
  return out
}

/**
 * The square to cut for a face's picture, in pixels of an image width x height: the face box
 * (fractions) with some room around it, moved (not cut) to stay inside the image.
 */
export function faceSquare(box: { x: number; y: number; w: number; h: number }, width: number, height: number, room = 1.8) {
  const side = Math.max(1, Math.min(width, height, Math.round(Math.max(box.w * width, box.h * height) * room)))
  const cx = (box.x + box.w / 2) * width
  const cy = (box.y + box.h / 2) * height
  const left = Math.round(Math.min(Math.max(cx - side / 2, 0), width - side))
  const top = Math.round(Math.min(Math.max(cy - side / 2, 0), height - side))
  return { left, top, width: side, height: side }
}
