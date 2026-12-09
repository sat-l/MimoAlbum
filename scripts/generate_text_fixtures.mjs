// Writes photos with made-up "text" to tests/fixtures/text/ for the stand-in text models: words written
// as rows of coloured blocks (one colour per letter, scripts/text-letters.mjs) on pale backgrounds,
// and expected.json with the text each photo should give. Never real text photos. Deterministic.
//   node scripts/generate_text_fixtures.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { LETTER_COLORS } from './text-letters.mjs'

const out = join(import.meta.dirname, '..', 'tests', 'fixtures', 'text')
const W = 640
const H = 480
const BLOCK_W = 60
const BLOCK_H = 30
const GAP = 10

/** A pale photo (every channel 200 or more: never "text"), a soft gradient so it isn't flat. */
function background(tint) {
  const px = Buffer.alloc(W * H * 3)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3
      const t = (x + y) / (W + H)
      px[i] = Math.round(tint[0] + (255 - tint[0]) * t)
      px[i + 1] = Math.round(tint[1] + (255 - tint[1]) * t)
      px[i + 2] = Math.round(tint[2] + (255 - tint[2]) * t)
    }
  }
  return px
}

function write(px, word, x0, y0) {
  ;[...word].forEach((letter, n) => {
    const color = LETTER_COLORS[letter]
    if (!color) throw new Error(`no colour for ${letter}`)
    for (let y = y0; y < y0 + BLOCK_H; y++) {
      for (let x = x0 + n * (BLOCK_W + GAP); x < x0 + n * (BLOCK_W + GAP) + BLOCK_W; x++) px.set(color, (y * W + x) * 3)
    }
  })
}

const photos = {
  // One word.
  'ocean.png': { tint: [210, 230, 250], words: [['ocean', 120, 200]] },
  // Two lines: read top to bottom.
  'two-lines.png': { tint: [250, 235, 210], words: [['sea', 200, 300], ['canoes', 100, 120]] },
  // Side by side on one row: read left to right.
  'side-by-side.png': { tint: [225, 250, 225], words: [['sea', 420, 380], ['cocoa', 10, 380]] },
  // No text, only pale things.
  'no-text.png': { tint: [235, 220, 245], words: [] }
}

mkdirSync(out, { recursive: true })
const expected = {}
for (const [name, { tint, words }] of Object.entries(photos)) {
  const px = background(tint)
  for (const [word, x, y] of words) write(px, word, x, y)
  await sharp(px, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 9 }).toFile(join(out, name))
  // Reading order: top to bottom; on one row, left to right.
  expected[name] = [...words].sort((a, b) => (a[2] === b[2] ? a[1] - b[1] : a[2] - b[2])).map((w) => w[0]).join('\n')
}
writeFileSync(join(out, 'expected.json'), `${JSON.stringify(expected, null, 2)}\n`)
console.log(`wrote ${Object.keys(photos).length} photos to ${out}`)
