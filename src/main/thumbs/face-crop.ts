import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { faceSquare } from '@shared/faces'

/** Size of a face's picture in the People view. */
export const FACE_PICTURE = 160

/** A face's picture, cut from the photo's thumbnail (already upright): WebP, FACE_PICTURE square. */
export async function faceCrop(thumbnail: string, box: { x: number; y: number; w: number; h: number }): Promise<Buffer> {
  const img = sharp(await readFile(thumbnail))
  const { width, height } = await img.metadata()
  if (!width || !height) throw new Error('unreadable thumbnail')
  return img.extract(faceSquare(box, width, height)).resize(FACE_PICTURE, FACE_PICTURE).webp({ quality: 80 }).toBuffer()
}
