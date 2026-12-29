// Writes tiny stand-in CLIP models to tests/fixtures/ai/, with the same inputs and outputs as the
// real ones (pixel_values -> image_embeds, input_ids -> text_embeds, 8 numbers instead of 512).
// They let tests run the whole AI path in milliseconds without downloading the real model.
// ONNX files are protobuf; this encodes the few message types needed by hand. Deterministic.
//   node scripts/generate_ai_fixtures.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LETTER_COLORS } from './text-letters.mjs'

const DIM = 8
const out = join(import.meta.dirname, '..', 'tests', 'fixtures', 'ai')

// ---- protobuf wire format -----------------------------------------------------------------
const varint = (n) => {
  const bytes = []
  let v = BigInt(n)
  if (v < 0n) v += 1n << 64n
  do {
    let b = Number(v & 0x7fn)
    v >>= 7n
    if (v) b |= 0x80
    bytes.push(b)
  } while (v)
  return Buffer.from(bytes)
}
const key = (field, wire) => varint((field << 3) | wire)
const int = (field, n) => Buffer.concat([key(field, 0), varint(n)])
const bytes = (field, b) => Buffer.concat([key(field, 2), varint(b.length), b])
const str = (field, s) => bytes(field, Buffer.from(s, 'utf8'))
const msg = (field, ...parts) => bytes(field, Buffer.concat(parts))

// ---- ONNX messages ------------------------------------------------------------------------
const FLOAT = 1
const INT64 = 7
const attrInts = (name, values) => msg(5, str(1, name), int(20, 7), ...values.map((v) => int(8, v)))
const attrInt = (name, v) => msg(5, str(1, name), int(20, 2), int(3, v))
const node = (op, inputs, outputs, ...attrs) =>
  msg(1, ...inputs.map((i) => str(1, i)), ...outputs.map((o) => str(2, o)), str(3, `${op}_${outputs[0]}`), str(4, op), ...attrs)
const dim = (d) => msg(1, typeof d === 'number' ? int(1, d) : str(2, d))
const valueInfo = (field, name, type, dims) => msg(field, str(1, name), msg(2, msg(1, int(1, type), msg(2, ...dims.map(dim)))))
const floats = (name, dims, values) => {
  const raw = Buffer.alloc(values.length * 4)
  values.forEach((v, i) => raw.writeFloatLE(v, i * 4))
  return msg(5, ...dims.map((d) => int(1, d)), int(2, FLOAT), str(8, name), bytes(9, raw))
}
const int64s = (name, dims, values) => {
  const raw = Buffer.alloc(values.length * 8)
  values.forEach((v, i) => raw.writeBigInt64LE(BigInt(v), i * 8))
  return msg(5, ...dims.map((d) => int(1, d)), int(2, INT64), str(8, name), bytes(9, raw))
}
const model = (name, ...graph) =>
  Buffer.concat([int(1, 7), str(2, 'mimoalbum-test'), msg(7, str(2, name), ...graph), msg(8, str(1, ''), int(2, 13))])

/** Small fixed pseudo-random numbers, so the files are the same every time. */
let seed = 42
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1

// Vision: mean colour of each channel (3 numbers) times a 3 x 8 matrix. Images of different
// colours get different embeddings; images of the same colour, the same one.
const vision = model(
  'vision',
  node('ReduceMean', ['pixel_values'], ['mean'], attrInts('axes', [2, 3]), attrInt('keepdims', 0)),
  node('MatMul', ['mean', 'w'], ['image_embeds']),
  floats('w', [3, DIM], Array.from({ length: 3 * DIM }, rand)),
  valueInfo(11, 'pixel_values', FLOAT, ['batch_size', 3, 'height', 'width']),
  valueInfo(12, 'image_embeds', FLOAT, ['batch_size', DIM])
)

// Text: each token id picks one of 64 rows (id mod 64); the embedding is their mean.
const text = model(
  'text',
  node('Mod', ['input_ids', 'buckets'], ['bucket']),
  node('Gather', ['table', 'bucket'], ['rows']),
  node('ReduceMean', ['rows'], ['text_embeds'], attrInts('axes', [1]), attrInt('keepdims', 0)),
  int64s('buckets', [], [64]),
  floats('table', [64, DIM], Array.from({ length: 64 * DIM }, rand)),
  valueInfo(11, 'input_ids', INT64, ['batch_size', 'sequence_length']),
  valueInfo(12, 'text_embeds', FLOAT, ['batch_size', DIM])
)

// ---- face models -----------------------------------------------------------------------
// Stand-ins for YuNet (detector) and SFace (recognizer), same inputs and outputs. The test "faces"
// (tests/fixtures/faces, scripts/generate_face_fixtures.mjs) are red 32 x 32 squares on the 32 px grid
// of a 640 x 640 photo, with a magenta patch in one quarter that tells the "people" apart.
const FACE_INPUT = 640
const cells = (stride) => (FACE_INPUT / stride) ** 2
const shape = (name, dims) => int64s(name, [dims.length], dims)
const zeros = (out, dims) => [
  node('Expand', ['zero', `${out}_shape`], [out]),
  shape(`${out}_shape`, dims)
]
// Detector: on the 32 px grid, a cell's score is how red it is ((R - G) / 255, input is BGR 0-255);
// its box is the cell, and its 5 points sit where eyes, nose and mouth are on the recognizer's template.
// The 8 and 16 px grids find nothing.
const KPS_IN_CELL = [0.342, 0.462, 0.657, 0.46, 0.5, 0.641, 0.371, 0.825, 0.632, 0.823]
const detector = model(
  'detector',
  node('Slice', ['input', 'r_start', 'r_end', 'axis1'], ['red']),
  node('Slice', ['input', 'g_start', 'g_end', 'axis1'], ['green']),
  node('Sub', ['red', 'green'], ['diff']),
  node('Div', ['diff', 'max'], ['redness']),
  node('AveragePool', ['redness'], ['pooled'], attrInts('kernel_shape', [32, 32]), attrInts('strides', [32, 32])),
  node('Reshape', ['pooled', 'score_shape'], ['cls_32']),
  node('Identity', ['cls_32'], ['obj_32']),
  node('Expand', ['cell_box', 'box_shape'], ['bbox_32']),
  node('Expand', ['cell_kps', 'kps_shape'], ['kps_32']),
  ...[8, 16].flatMap((s) => [
    ...zeros(`cls_${s}`, [1, cells(s), 1]).slice(0, 1), ...zeros(`obj_${s}`, [1, cells(s), 1]).slice(0, 1),
    ...zeros(`bbox_${s}`, [1, cells(s), 4]).slice(0, 1), ...zeros(`kps_${s}`, [1, cells(s), 10]).slice(0, 1)
  ]),
  floats('zero', [], [0]),
  ...[8, 16].flatMap((s) => [
    shape(`cls_${s}_shape`, [1, cells(s), 1]), shape(`obj_${s}_shape`, [1, cells(s), 1]),
    shape(`bbox_${s}_shape`, [1, cells(s), 4]), shape(`kps_${s}_shape`, [1, cells(s), 10])
  ]),
  int64s('r_start', [1], [2]), int64s('r_end', [1], [3]), int64s('g_start', [1], [1]), int64s('g_end', [1], [2]), int64s('axis1', [1], [1]),
  floats('max', [], [255]),
  shape('score_shape', [1, cells(32), 1]),
  shape('box_shape', [1, cells(32), 4]),
  shape('kps_shape', [1, cells(32), 10]),
  floats('cell_box', [4], [0.5, 0.5, 0, 0]),
  floats('cell_kps', [10], KPS_IN_CELL),
  valueInfo(11, 'input', FLOAT, [1, 3, FACE_INPUT, FACE_INPUT]),
  ...['cls', 'obj', 'bbox', 'kps'].flatMap((k) =>
    [8, 16, 32].map((s) => valueInfo(12, `${k}_${s}`, FLOAT, [1, cells(s), k === 'bbox' ? 4 : k === 'kps' ? 10 : 1]))
  )
)
// Recognizer: how far each quarter of the face is from plain red, times a 12 x 128 matrix. A patch
// in a different quarter gives a very different embedding; the same quarter, the same one.
const recognizer = model(
  'recognizer',
  node('Sub', ['data', 'red'], ['off_red']),
  node('AveragePool', ['off_red'], ['quarters'], attrInts('kernel_shape', [56, 56]), attrInts('strides', [56, 56])),
  node('Reshape', ['quarters', 'flat'], ['features']),
  node('MatMul', ['features', 'w'], ['fc1']),
  floats('red', [1, 3, 1, 1], [255, 0, 0]),
  int64s('flat', [2], [1, 12]),
  floats('w', [12, 128], Array.from({ length: 12 * 128 }, rand)),
  valueInfo(11, 'data', FLOAT, [1, 3, 112, 112]),
  valueInfo(12, 'fc1', FLOAT, [1, 128])
)

// ---- text models -----------------------------------------------------------------------
// Stand-ins for PP-OCRv5's detector and recognizer, same inputs and outputs. The test "text"
// (tests/fixtures/text, scripts/generate_text_fixtures.mjs) is words written as rows of coloured
// blocks, one colour per letter (scripts/text-letters.mjs), on pale photos.
// Detector: a pixel is text if it is strongly coloured, i.e. its lowest channel is dark (input is
// BGR, normalised like ImageNet: dark is below 0, pale above 1); grown by 9 px so a word's blocks
// make one line, at 640 px and when the photo is scaled up.
const textdet = model(
  'textdet',
  node('ReduceMin', ['x'], ['lowest'], attrInts('axes', [1]), attrInt('keepdims', 1)),
  node('Mul', ['lowest', 'minus4'], ['logit']),
  node('Sigmoid', ['logit'], ['dots']),
  node('MaxPool', ['dots'], ['fetch_name_0'], attrInts('kernel_shape', [19, 19]), attrInts('strides', [1, 1]), attrInts('pads', [9, 9, 9, 9])),
  floats('minus4', [], [-4]),
  valueInfo(11, 'x', FLOAT, [1, 3, 'height', 'width']),
  valueInfo(12, 'fetch_name_0', FLOAT, [1, 1, 'height', 'width'])
)
// Recognizer: one step per 8 px column strip: the average colour (BGR in -1..1) of its middle 8 rows,
// where the blocks are (the line's box has room above and below). A letter's score is
// 4 x (2 x its colour - 1) . colour: 12 for its own colour, at most 4 for any other; "blank" (class 0)
// scores 6 everywhere, so pale strips and strips across two blocks are blanks. Other classes never win.
const CHARS = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'src', 'main', 'ai', 'ocr-latin-chars.json'), 'utf8'))
const CLASSES = CHARS.length + 2
const recW = new Array(3 * CLASSES).fill(0)
const recB = new Array(CLASSES).fill(-40)
recB[0] = 6
for (const [letter, rgb] of Object.entries(LETTER_COLORS)) {
  const k = CHARS.indexOf(letter) + 1
  const bgr = [...rgb].reverse()
  bgr.forEach((v, ch) => { recW[ch * CLASSES + k] = 4 * (2 * (v / 255) - 1) })
  recB[k] = 0
}
const textrec = model(
  'textrec',
  node('Slice', ['x', 'mid_start', 'mid_end', 'axis2'], ['middle']),
  node('AveragePool', ['middle'], ['strips'], attrInts('kernel_shape', [8, 8]), attrInts('strides', [8, 8])),
  node('Reshape', ['strips', 'flat3'], ['planes']),
  node('Transpose', ['planes'], ['steps'], attrInts('perm', [0, 2, 1])),
  node('MatMul', ['steps', 'w'], ['scores']),
  node('Add', ['scores', 'b'], ['logits']),
  node('Softmax', ['logits'], ['fetch_name_0'], attrInt('axis', 2)),
  int64s('mid_start', [1], [20]), int64s('mid_end', [1], [28]), int64s('axis2', [1], [2]),
  int64s('flat3', [3], [0, 3, -1]), // 0: as many lines as came in
  floats('w', [3, CLASSES], recW),
  floats('b', [CLASSES], recB),
  valueInfo(11, 'x', FLOAT, ['batch', 3, 48, 'width']),
  valueInfo(12, 'fetch_name_0', FLOAT, ['batch', 'steps', CLASSES])
)

mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'vision.onnx'), vision)
writeFileSync(join(out, 'text.onnx'), text)
writeFileSync(join(out, 'detector.onnx'), detector)
writeFileSync(join(out, 'recognizer.onnx'), recognizer)
writeFileSync(join(out, 'textdet.onnx'), textdet)
writeFileSync(join(out, 'textrec.onnx'), textrec)
console.log(`wrote ${[vision, text, detector, recognizer, textdet, textrec].reduce((n, b) => n + b.length, 0)} bytes to ${out}`)
