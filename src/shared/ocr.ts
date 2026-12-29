/**
 * Reading text in photos (#29) with PaddleOCR's PP-OCRv5 models: a detector that marks where text
 * is (DB: a probability per pixel), and a recognizer that reads one line at a time (CTC).
 * Pure logic, shared by the main process (preparing images) and the AI process (decoding).
 */

/** The detector's input: longest side at most this, both sides multiples of 32. */
export const DET_MAX = 960
/** The recognizer reads lines scaled to this height. */
export const REC_HEIGHT = 48
/** Longest line the recognizer is given (wider lines are squeezed). Multiple of 8. */
export const REC_MAX_WIDTH = 1600
/**
 * On the graphics card the models only get these sizes (#55): DirectML prepares a model for each input
 * shape, which takes far longer than running it. Detector inputs, smallest first: 16:9, 3:2 and 4:3
 * photos fit exactly, as padding can change which boxes the detector finds. Others are padded.
 */
export const DET_CANVASES: readonly { width: number; height: number }[] = [
  { width: 960, height: 544 },
  { width: 544, height: 960 },
  { width: 960, height: 640 },
  { width: 640, height: 960 },
  { width: 960, height: 736 },
  { width: 736, height: 960 },
  { width: 960, height: 960 }
]
/** Line widths for the recognizer on the graphics card. */
export const REC_WIDTHS: readonly number[] = [160, 320, 640, 1280, REC_MAX_WIDTH]
/** Lines read in one run on the graphics card, up to this width: longer ones gain little and take a lot of memory. */
export const REC_BATCH = 4
export const REC_BATCH_MAX_WIDTH = 640
/** Most lines read in one photo (the biggest). */
export const MAX_LINES = 60
/** A pixel is text above this probability; a box is kept if its pixels average this. */
export const BIN_THRESHOLD = 0.3
export const BOX_THRESHOLD = 0.6
/** Boxes are grown by this (DB's "unclip"): the detector marks the middle of the text. */
export const UNCLIP_RATIO = 1.5
/** Lines read with less confidence than this, or without a letter or digit, are dropped. */
export const MIN_CONFIDENCE = 0.6

/** Text found in a photo is kept up to this many characters. */
export const MAX_TEXT = 4000

export interface TextBox {
  /** As fractions of the photo. */
  x: number
  y: number
  w: number
  h: number
  score: number
}

export interface ReadLine {
  text: string
  confidence: number
}

/** The detector input's size for a photo: fits DET_MAX, both sides rounded to multiples of 32. */
export function detectorSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, DET_MAX / Math.max(width, height))
  const round = (v: number) => Math.max(32, Math.min(DET_MAX, Math.round((v * scale) / 32) * 32))
  return { width: round(width), height: round(height) }
}

const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

/** Packed RGB (already detectorSize) -> the detector's input: BGR planes, normalised like ImageNet. */
export function detectorInput(rgb: Uint8Array, width: number, height: number): Float32Array {
  const n = width * height
  const out = new Float32Array(3 * n)
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) out[c * n + i] = (rgb[i * 3 + (2 - c)] / 255 - MEAN[c]) / STD[c]
  }
  return out
}

/**
 * Text boxes in the detector's output (one probability per pixel of its input): each patch of
 * text pixels, if confident enough, grown by UNCLIP_RATIO. Upright boxes: slanted text gets a
 * box around it. Biggest first, at most MAX_LINES.
 */
export function findTextBoxes(prob: Float32Array, width: number, height: number): TextBox[] {
  const seen = new Uint8Array(width * height)
  const stack: number[] = []
  const boxes: TextBox[] = []
  for (let start = 0; start < prob.length; start++) {
    if (seen[start] || !(prob[start] > BIN_THRESHOLD)) continue
    seen[start] = 1
    stack.push(start)
    let x0 = width, y0 = height, x1 = -1, y1 = -1, sum = 0, n = 0
    while (stack.length) {
      const i = stack.pop()!
      const x = i % width
      const y = (i - x) / width
      sum += prob[i]
      n++
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      if (x > 0) visit(i - 1)
      if (x < width - 1) visit(i + 1)
      if (y > 0) visit(i - width)
      if (y < height - 1) visit(i + width)
    }
    const w = x1 - x0 + 1
    const h = y1 - y0 + 1
    if (Math.min(w, h) < 3 || sum / n < BOX_THRESHOLD) continue
    const d = (w * h * UNCLIP_RATIO) / (2 * (w + h))
    const left = Math.max(0, x0 - d)
    const top = Math.max(0, y0 - d)
    const right = Math.min(width, x1 + 1 + d)
    const bottom = Math.min(height, y1 + 1 + d)
    boxes.push({ x: left / width, y: top / height, w: (right - left) / width, h: (bottom - top) / height, score: sum / n })
  }
  return boxes.sort((a, b) => b.w * b.h - a.w * a.h).slice(0, MAX_LINES)

  function visit(j: number) {
    if (!seen[j] && prob[j] > BIN_THRESHOLD) {
      seen[j] = 1
      stack.push(j)
    }
  }
}

/**
 * One line for the recognizer: the box cut out of the photo (packed RGB), scaled to REC_HEIGHT
 * high (bilinear), as BGR planes in -1..1. Width: in proportion, a multiple of 8, at most REC_MAX_WIDTH.
 */
export function recognizerInput(rgb: Uint8Array, width: number, height: number, box: TextBox): { tensor: Float32Array; width: number } {
  const bx = box.x * width
  const by = box.y * height
  const bw = Math.max(1, box.w * width)
  const bh = Math.max(1, box.h * height)
  const outW = Math.min(REC_MAX_WIDTH, Math.max(16, Math.round((bw * REC_HEIGHT) / bh / 8) * 8))
  const n = outW * REC_HEIGHT
  const tensor = new Float32Array(3 * n)
  const sx = bw / outW
  const sy = bh / REC_HEIGHT
  for (let oy = 0; oy < REC_HEIGHT; oy++) {
    const fy = Math.min(height - 1, Math.max(0, by + (oy + 0.5) * sy - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(height - 1, y0 + 1)
    const ty = fy - y0
    for (let ox = 0; ox < outW; ox++) {
      const fx = Math.min(width - 1, Math.max(0, bx + (ox + 0.5) * sx - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(width - 1, x0 + 1)
      const tx = fx - x0
      for (let c = 0; c < 3; c++) {
        const ch = 2 - c // BGR
        const top = rgb[(y0 * width + x0) * 3 + ch] * (1 - tx) + rgb[(y0 * width + x1) * 3 + ch] * tx
        const bottom = rgb[(y1 * width + x0) * 3 + ch] * (1 - tx) + rgb[(y1 * width + x1) * 3 + ch] * tx
        tensor[c * n + oy * outW + ox] = (top * (1 - ty) + bottom * ty) / 127.5 - 1
      }
    }
  }
  return { tensor, width: outW }
}

/** The smallest fixed detector size (DET_CANVASES) that a detectorSize fits in. */
export function detectorCanvas(width: number, height: number): { width: number; height: number } {
  const c = DET_CANVASES.find((c) => c.width >= width && c.height >= height)
  if (!c) throw new Error(`no detector size fits ${width} x ${height}`)
  return c
}

/** Copies 3 planes into the top left of bigger ones (outWidth x outHeight, zeros) at `offset` in out. */
export function padPlanes(planes: Float32Array, width: number, height: number, out: Float32Array, outWidth: number, outHeight: number, offset = 0) {
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < height; y++) {
      const from = (c * height + y) * width
      out.set(planes.subarray(from, from + width), offset + (c * outHeight + y) * outWidth)
    }
  }
}

/**
 * A detector input made bigger by repeating its right and bottom edges. Not zeros: with those, the real
 * detector often splits lines into words.
 */
export function extendEdges(planes: Float32Array, width: number, height: number, outWidth: number, outHeight: number): Float32Array {
  const out = new Float32Array(3 * outWidth * outHeight)
  padPlanes(planes, width, height, out, outWidth, outHeight)
  for (let c = 0; c < 3; c++) {
    const plane = out.subarray(c * outWidth * outHeight, (c + 1) * outWidth * outHeight)
    for (let y = 0; y < height; y++) plane.fill(plane[y * outWidth + width - 1], y * outWidth + width, (y + 1) * outWidth)
    for (let y = height; y < outHeight; y++) plane.copyWithin(y * outWidth, (height - 1) * outWidth, height * outWidth)
  }
  return out
}

/** The top left width x height of a map that is mapWidth wide: the part that isn't padding. */
export function cropMap(map: Float32Array, mapWidth: number, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height)
  for (let y = 0; y < height; y++) out.set(map.subarray(y * mapWidth, y * mapWidth + width), y * width)
  return out
}

/** Lines to read in one run on the graphics card: their places in the list, and the width to pad them to. */
export interface LineRun {
  width: number
  lines: number[]
}

/** Splits lines of these widths into runs of 1 or REC_BATCH lines padded to the same REC_WIDTHS width. */
export function planLines(widths: number[]): LineRun[] {
  const runs: LineRun[] = []
  let above = 0
  for (const width of REC_WIDTHS) {
    const lines = widths.flatMap((w, i) => (w > above && w <= width ? [i] : []))
    above = width
    let at = 0
    if (width <= REC_BATCH_MAX_WIDTH) for (; at + REC_BATCH <= lines.length; at += REC_BATCH) runs.push({ width, lines: lines.slice(at, at + REC_BATCH) })
    for (; at < lines.length; at++) runs.push({ width, lines: [lines[at]] })
  }
  return runs
}

/**
 * Greedy CTC decoding of the recognizer's output (steps x classes probabilities): the best class at
 * each step, repeats merged, blanks (class 0) dropped. Classes 1..chars.length are chars; the one
 * after is a space. Confidence: the average probability of the characters kept.
 */
export function ctcDecode(probs: Float32Array, steps: number, classes: number, chars: string[]): ReadLine {
  let text = ''
  let last = 0
  let sum = 0
  let kept = 0
  for (let t = 0; t < steps; t++) {
    let best = 0
    let bestP = -Infinity
    const row = t * classes
    for (let c = 0; c < classes; c++) {
      if (probs[row + c] > bestP) {
        bestP = probs[row + c]
        best = c
      }
    }
    if (best !== 0 && best !== last) {
      text += best <= chars.length ? chars[best - 1] : ' '
      sum += bestP
      kept++
    }
    last = best
  }
  return { text: text.trim(), confidence: kept ? sum / kept : 0 }
}

/**
 * The text of a photo from its lines: confident lines with a letter or digit, in reading order
 * (top to bottom; lines side by side, left to right), one per row.
 */
export function joinLines(lines: { box: TextBox; line: ReadLine }[]): string {
  const good = lines.filter(({ line }) => line.confidence >= MIN_CONFIDENCE && /[\p{L}\p{N}]/u.test(line.text))
  good.sort((a, b) => {
    const sameRow = Math.abs(a.box.y + a.box.h / 2 - (b.box.y + b.box.h / 2)) < Math.min(a.box.h, b.box.h) / 2
    return sameRow ? a.box.x - b.box.x : a.box.y - b.box.y
  })
  return good.map(({ line }) => line.text).join('\n').slice(0, MAX_TEXT)
}
