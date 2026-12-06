/**
 * Finds the raw TIFF/EXIF block inside containers that exifr cannot always read on its own
 * (PNG eXIf chunks, WebP EXIF chunks, and some HEIC files).
 */
const isTiffHeader = (b: Uint8Array, i: number) =>
  (b[i] === 0x49 && b[i + 1] === 0x49 && b[i + 2] === 0x2a && b[i + 3] === 0x00) ||
  (b[i] === 0x4d && b[i + 1] === 0x4d && b[i + 2] === 0x00 && b[i + 3] === 0x2a)

const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n))

function stripExifPrefix(b: Uint8Array): Uint8Array | null {
  if (b.length >= 4 && isTiffHeader(b, 0)) return b
  if (b.length >= 10 && ascii(b, 0, 6) === 'Exif\0\0' && isTiffHeader(b, 6)) return b.subarray(6)
  return null
}

function fromPng(b: Uint8Array): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let i = 8; i + 8 <= b.length; ) {
    const len = view.getUint32(i)
    const type = ascii(b, i + 4, 4)
    if (type === 'eXIf') return stripExifPrefix(b.subarray(i + 8, i + 8 + len))
    if (type === 'IDAT' || type === 'IEND') return null
    i += 12 + len
  }
  return null
}

function fromWebp(b: Uint8Array): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let i = 12; i + 8 <= b.length; ) {
    const type = ascii(b, i, 4)
    const len = view.getUint32(i + 4, true)
    if (type === 'EXIF') return stripExifPrefix(b.subarray(i + 8, i + 8 + len))
    i += 8 + len + (len % 2)
  }
  return null
}

/** HEIC/AVIF and others: the EXIF item holds "Exif\0\0" followed by a TIFF header. */
function scan(b: Uint8Array): Uint8Array | null {
  for (let i = 0; i + 10 <= b.length; i++) {
    if (b[i] === 0x45 && ascii(b, i, 6) === 'Exif\0\0' && isTiffHeader(b, i + 6)) return b.subarray(i + 6)
  }
  return null
}

export function findExifBlock(b: Uint8Array): Uint8Array | null {
  if (b.length < 12) return null
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') return fromPng(b)
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return fromWebp(b)
  return scan(b)
}
