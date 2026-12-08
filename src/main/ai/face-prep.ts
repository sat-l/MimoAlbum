import sharp from 'sharp'
import { DETECT_SIZE, MAX_FACES, MIN_FACE, alignFace, detectorInput, type Face } from '@shared/faces'

// Runs in the main process, like preprocess.ts: the AI process never loads sharp.

export interface RawImage {
  data: Uint8Array
  width: number
  height: number
}

/** The photo scaled to fit the detector (longest side 640), and how much smaller that is. */
export async function detectorImage(img: RawImage): Promise<{ tensor: Float32Array; scale: number }> {
  const { data, info } = await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 3 } })
    .resize(DETECT_SIZE, DETECT_SIZE, { fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { tensor: detectorInput(new Uint8Array(data.buffer, data.byteOffset, data.length), info.width, info.height), scale: img.width / info.width }
}

/**
 * Faces worth recognizing, in photo pixels: big enough, at most MAX_FACES (the biggest), each with
 * its aligned 112 x 112 crop from the full-size photo.
 */
export function prepareFaces(img: RawImage, found: Face[], scale: number): { face: Face; crop: Float32Array }[] {
  return found
    .filter((f) => Math.min(f.w, f.h) >= MIN_FACE)
    .sort((a, b) => b.w * b.h - a.w * a.h)
    .slice(0, MAX_FACES)
    .map((f) => {
      const face: Face = {
        x: f.x * scale, y: f.y * scale, w: f.w * scale, h: f.h * scale, score: f.score,
        points: f.points.map(([x, y]) => [x * scale, y * scale] as [number, number])
      }
      return { face, crop: alignFace(img.data, img.width, img.height, face.points) }
    })
}
