// Writes tiny stand-in CLIP models to tests/fixtures/ai/, with the same inputs and outputs as the
// real ones (pixel_values -> image_embeds, input_ids -> text_embeds, 8 numbers instead of 512).
// They let tests run the whole AI path in milliseconds without downloading the real model.
// ONNX files are protobuf; this encodes the few message types needed by hand. Deterministic.
//   node scripts/generate_ai_fixtures.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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

mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'vision.onnx'), vision)
writeFileSync(join(out, 'text.onnx'), text)
console.log(`wrote ${vision.length + text.length} bytes to ${out}`)
