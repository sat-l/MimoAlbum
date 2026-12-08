// Writes tests/fixtures/faces/: photos of made-up "people" for the face tests (never real faces).
// The stand-in face models (scripts/generate_ai_fixtures.mjs) see a face in any red 32 x 32 square on
// the 32 px grid of a 640 x 640 photo; a magenta patch in one quarter of it is who the person is.
//   node scripts/generate_face_fixtures.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'

const SIZE = 640
const CELL = 32
const out = join(import.meta.dirname, '..', 'tests', 'fixtures', 'faces')

/** Where each person's patch sits in their face: [column, row] of the quarter. */
const PEOPLE = { A: [0, 0], B: [1, 0], C: [0, 1] }

/** Photo name -> faces as [person, grid row, grid column]. */
const PHOTOS = {
  'family.png': [['A', 3, 4], ['B', 3, 10]],
  'a-alone.png': [['A', 5, 8]],
  'b-alone.png': [['B', 8, 3]],
  'c-and-a.png': [['C', 4, 4], ['A', 4, 14]],
  'c-alone.png': [['C', 10, 10]],
  'landscape.png': []
}

mkdirSync(out, { recursive: true })
const expected = {}
for (const [name, faces] of Object.entries(PHOTOS)) {
  const px = Buffer.alloc(SIZE * SIZE * 3)
  for (let i = 0; i < SIZE * SIZE; i++) {
    // A plain scene: sky over grass, nothing red.
    const sky = Math.floor(i / SIZE) < SIZE / 2
    px.set(sky ? [110, 150, 200] : [70, 130, 60], i * 3)
  }
  const paint = (x0, y0, w, h, rgb) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) px.set(rgb, (y * SIZE + x) * 3)
  }
  for (const [who, row, col] of faces) {
    const [qx, qy] = PEOPLE[who]
    paint(col * CELL, row * CELL, CELL, CELL, [255, 0, 0])
    paint(col * CELL + qx * 16, row * CELL + qy * 16, 16, 16, [255, 0, 255])
  }
  writeFileSync(join(out, name), await sharp(px, { raw: { width: SIZE, height: SIZE, channels: 3 } }).png().toBuffer())
  expected[name] = faces.map(([who, row, col]) => ({ person: who, x: (col * CELL) / SIZE, y: (row * CELL) / SIZE, size: CELL / SIZE }))
}
writeFileSync(join(out, 'expected.json'), JSON.stringify(expected, null, 2) + '\n')
console.log(`wrote ${Object.keys(PHOTOS).length} photos to ${out}`)
