import { describe, expect, it } from 'vitest'
import {
  BOX_THRESHOLD, DET_CANVASES, DET_MAX, MAX_LINES, MAX_TEXT, MIN_CONFIDENCE, REC_BATCH, REC_BATCH_MAX_WIDTH, REC_HEIGHT, REC_MAX_WIDTH, REC_WIDTHS,
  cropMap, ctcDecode, detectorCanvas, detectorInput, detectorSize, extendEdges, findTextBoxes, joinLines, padPlanes, planLines, recognizerInput, type TextBox
} from '../../src/shared/ocr'

describe('text detector input', () => {
  it('fits 960 px, both sides multiples of 32, never smaller than 32 or bigger than the photo needs', () => {
    expect(detectorSize(4000, 3000)).toEqual({ width: 960, height: 736 })
    expect(detectorSize(3000, 4000)).toEqual({ width: 736, height: 960 })
    expect(detectorSize(640, 480)).toEqual({ width: 640, height: 480 })
    expect(detectorSize(100, 10)).toEqual({ width: 96, height: 32 })
    expect(detectorSize(1280, 20)).toEqual({ width: DET_MAX, height: 32 })
  })

  it('is BGR planes normalised like ImageNet', () => {
    const t = detectorInput(Uint8Array.of(255, 0, 0, 0, 0, 255), 2, 1) // a red pixel, a blue pixel
    expect(t).toHaveLength(6)
    expect(t[0]).toBeCloseTo((0 - 0.485) / 0.229, 5) // blue plane, red pixel
    expect(t[1]).toBeCloseTo((1 - 0.485) / 0.229, 5) // blue plane, blue pixel
    expect(t[4]).toBeCloseTo((1 - 0.406) / 0.225, 5) // red plane, red pixel
  })
})

describe('text boxes', () => {
  /** A probability map with these rectangles of text (value p). */
  const map = (w: number, h: number, rects: [number, number, number, number, number?][]) => {
    const m = new Float32Array(w * h)
    for (const [x, y, rw, rh, p = 0.9] of rects) for (let j = y; j < y + rh; j++) for (let i = x; i < x + rw; i++) m[j * w + i] = p
    return m
  }

  it('finds each patch of text, grown so the box holds the whole line, biggest first', () => {
    const boxes = findTextBoxes(map(100, 50, [[10, 10, 40, 10], [60, 30, 20, 10]]), 100, 50)
    expect(boxes).toHaveLength(2)
    // 40 x 10 grown by 40 * 10 * 1.5 / (2 * 50) = 6 on each side.
    expect(boxes[0].x * 100).toBeCloseTo(4, 5)
    expect(boxes[0].y * 50).toBeCloseTo(4, 5)
    expect(boxes[0].w * 100).toBeCloseTo(52, 5)
    expect(boxes[0].h * 50).toBeCloseTo(22, 5)
    expect(boxes[0].score).toBeCloseTo(0.9, 5)
    // Kept inside the image.
    const edge = findTextBoxes(map(100, 50, [[0, 0, 40, 10]]), 100, 50)[0]
    expect([edge.x, edge.y]).toEqual([0, 0])
  })

  it('skips faint patches, specks, and keeps at most MAX_LINES', () => {
    expect(findTextBoxes(map(100, 50, [[10, 10, 40, 10, BOX_THRESHOLD - 0.05]]), 100, 50)).toEqual([])
    expect(findTextBoxes(map(100, 50, [[10, 10, 2, 10]]), 100, 50)).toEqual([])
    const many = Array.from({ length: 80 }, (_, i) => [(i % 10) * 10, Math.floor(i / 10) * 6, 5, 4] as [number, number, number, number])
    expect(findTextBoxes(map(100, 50, many), 100, 50)).toHaveLength(MAX_LINES)
  })

  it('does not join patches across the edge of a row', () => {
    // One patch at the right edge of row 0, one at the left edge of row 1: two boxes, not one.
    const m = new Float32Array(20 * 20)
    for (let y = 0; y < 5; y++) {
      for (let x = 15; x < 20; x++) m[y * 20 + x] = 0.9
      for (let x = 0; x < 5; x++) m[(y + 1) * 20 + x] = 0.9
    }
    expect(findTextBoxes(m, 20, 20)).toHaveLength(2)
  })
})

describe('recognizer input', () => {
  const white = (w: number, h: number) => new Uint8Array(w * h * 3).fill(255)
  const box = (x: number, y: number, w: number, h: number): TextBox => ({ x, y, w, h, score: 1 })

  it('is 48 px high, as wide as the line in proportion (a multiple of 8, at least 16, at most REC_MAX_WIDTH)', () => {
    expect(recognizerInput(white(200, 100), 200, 100, box(0, 0, 1, 0.24)).width).toBe(400) // 200 x 24 -> 400 x 48
    expect(recognizerInput(white(200, 100), 200, 100, box(0, 0, 0.05, 0.5)).width).toBe(16)
    expect(recognizerInput(white(4000, 10), 4000, 10, box(0, 0, 1, 1)).width).toBe(REC_MAX_WIDTH)
    const r = recognizerInput(white(200, 100), 200, 100, box(0, 0, 1, 0.24))
    expect(r.tensor).toHaveLength(3 * REC_HEIGHT * r.width)
    expect(r.width % 8).toBe(0)
  })

  it('is the box cut out, BGR, in -1..1', () => {
    // Left half red, right half blue; a box over the right half reads blue.
    const img = new Uint8Array(20 * 10 * 3)
    for (let i = 0; i < 200; i++) img.set(i % 20 < 10 ? [255, 0, 0] : [0, 0, 255], i * 3)
    const r = recognizerInput(img, 20, 10, box(0.6, 0, 0.4, 1))
    const n = REC_HEIGHT * r.width
    const mid = (REC_HEIGHT / 2) * r.width + r.width / 2
    expect(r.tensor[mid]).toBeCloseTo(1, 5) // blue plane first
    expect(r.tensor[2 * n + mid]).toBeCloseTo(-1, 5) // red plane last
  })
})

describe('fixed sizes for the graphics card (#55)', () => {
  it('gives every detector size a canvas it fits in, the smallest there is', () => {
    for (let width = 32; width <= DET_MAX; width += 32) {
      for (let height = 32; height <= DET_MAX; height += 32) {
        const c = detectorCanvas(width, height)
        expect(DET_CANVASES).toContain(c)
        expect(c.width >= width && c.height >= height).toBe(true)
      }
    }
    expect(detectorCanvas(960, 544)).toEqual({ width: 960, height: 544 })
    expect(detectorCanvas(544, 960)).toEqual({ width: 544, height: 960 })
    // Common photo shapes fit exactly, both ways up: padding can change what the detector finds.
    for (const [w, h] of [[4000, 3000], [6000, 4000], [3840, 2160], [3000, 3000]]) {
      expect(detectorCanvas(detectorSize(w, h).width, detectorSize(w, h).height)).toEqual(detectorSize(w, h))
      expect(detectorCanvas(detectorSize(h, w).width, detectorSize(h, w).height)).toEqual(detectorSize(h, w))
    }
    expect(detectorCanvas(960, 448)).toEqual({ width: 960, height: 544 })
  })

  it('pads each plane on the right and below with zeros, and cuts the padding off again', () => {
    const planes = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) // 3 planes of 2 x 2
    const out = new Float32Array(3 * 3 * 4)
    padPlanes(planes, 2, 2, out, 3, 4)
    expect([...out.subarray(0, 12)]).toEqual([1, 2, 0, 3, 4, 0, 0, 0, 0, 0, 0, 0])
    expect([...out.subarray(24)]).toEqual([9, 10, 0, 11, 12, 0, 0, 0, 0, 0, 0, 0])
    expect([...cropMap(out.subarray(0, 12), 3, 2, 2)]).toEqual([1, 2, 3, 4])
  })

  it('extends a detector input by repeating its right and bottom edges', () => {
    const planes = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) // 3 planes of 2 x 2
    const out = extendEdges(planes, 2, 2, 3, 4)
    expect([...out.subarray(0, 12)]).toEqual([1, 2, 2, 3, 4, 4, 3, 4, 4, 3, 4, 4])
    expect([...out.subarray(24)]).toEqual([9, 10, 10, 11, 12, 12, 11, 12, 12, 11, 12, 12])
  })

  it('plans every line once, in a width it fits, in runs of 1 or REC_BATCH', () => {
    const widths = Array.from({ length: MAX_LINES }, (_, i) => 8 + ((i * 296) % REC_MAX_WIDTH))
    const runs = planLines(widths)
    expect(runs.flatMap((r) => r.lines).sort((a, b) => a - b)).toEqual(widths.map((_, i) => i))
    for (const { width, lines } of runs) {
      expect(REC_WIDTHS).toContain(width)
      expect(lines.length === 1 || (lines.length === REC_BATCH && width <= REC_BATCH_MAX_WIDTH)).toBe(true)
      for (const i of lines) expect(REC_WIDTHS.find((w) => w >= widths[i])).toBe(width)
    }
    expect(planLines([100, 100, 100, 100, 100])).toEqual([{ width: 160, lines: [0, 1, 2, 3] }, { width: 160, lines: [4] }])
    expect(planLines([])).toEqual([])
  })
})

describe('CTC decoding', () => {
  const CHARS = ['a', 'b', 'c']
  /** One step per entry: the class that wins, with this probability (the rest share what's left). */
  const steps = (best: [number, number][]) => {
    const C = CHARS.length + 2
    const out = new Float32Array(best.length * C)
    best.forEach(([c, p], t) => {
      for (let k = 0; k < C; k++) out[t * C + k] = k === c ? p : (1 - p) / (C - 1)
    })
    return out
  }

  it('merges repeats, drops blanks, keeps a letter twice when a blank is between', () => {
    const p = steps([[0, 0.9], [1, 0.9], [1, 0.9], [0, 0.9], [1, 0.8], [2, 1], [4, 1], [3, 0.7], [0, 1]])
    const r = ctcDecode(p, 9, 5, CHARS)
    expect(r.text).toBe('aab c') // class 4 (after the chars) is a space
    expect(r.confidence).toBeCloseTo((0.9 + 0.8 + 1 + 1 + 0.7) / 5, 5)
  })

  it('reads nothing from blanks only', () => {
    expect(ctcDecode(steps([[0, 1], [0, 1]]), 2, 5, CHARS)).toEqual({ text: '', confidence: 0 })
  })
})

describe('the text of a photo', () => {
  const at = (x: number, y: number, text: string, confidence = 0.9) => ({ box: { x, y, w: 0.2, h: 0.1, score: 1 }, line: { text, confidence } })

  it('reads top to bottom, left to right on a row', () => {
    expect(joinLines([at(0.5, 0.5, 'right'), at(0.1, 0.52, 'left'), at(0.3, 0.1, 'title'), at(0.1, 0.8, 'last')])).toBe('title\nleft\nright\nlast')
  })

  it('drops unsure lines and lines without letters or digits', () => {
    expect(joinLines([at(0, 0, 'keep'), at(0, 0.2, 'unsure', MIN_CONFIDENCE - 0.01), at(0, 0.4, '-- ..'), at(0, 0.6, '42')])).toBe('keep\n42')
    expect(joinLines([])).toBe('')
  })

  it('keeps at most MAX_TEXT characters', () => {
    const long = Array.from({ length: 200 }, (_, i) => at(0, i / 200, 'x'.repeat(50)))
    expect(joinLines(long)).toHaveLength(MAX_TEXT)
  })
})
