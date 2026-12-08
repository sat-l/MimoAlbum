import { quantize } from '@shared/vectors'
import type { LibraryDb, StoredFace } from '../library/db'
import type { ThumbSource } from '../thumbs/thumbnailer'
import type { FoundFace } from './engine'
import type { RawImage } from './face-prep'
import { BackgroundIndexer, type BackgroundOptions } from './indexer'

export interface FaceIndexerDeps extends BackgroundOptions {
  db: Pick<LibraryDb, 'faceQueue' | 'saveFaces' | 'faceCounts'>
  /** The photo, upright, up to FACE_IMAGE_SIZE (null if it can't be read). */
  image(src: ThumbSource): Promise<RawImage | null>
  find(img: RawImage): Promise<FoundFace[]>
  /** Which face models found them (manifest id and version). */
  model: string
  /** After faces are saved, and at start: put new faces with people. */
  group?(): void
}

/** Finds the faces in every photo (not videos) in the background, newest first. */
export class FaceIndexer extends BackgroundIndexer {
  constructor(private readonly deps: FaceIndexerDeps) {
    super(deps, 'face indexing')
  }

  start() {
    this.group()
    super.start()
  }

  private group() {
    try {
      this.deps.group?.()
    } catch (e) {
      this.deps.log?.warn('faces: grouping failed', e)
    }
  }

  protected counts() {
    const { done, total, faces } = this.deps.db.faceCounts(this.deps.model)
    return { done, total, found: faces }
  }

  protected queue(limit: number) {
    return this.deps.db.faceQueue(this.deps.model, limit)
  }

  protected async process(batch: ThumbSource[]) {
    const rows: { src: ThumbSource; faces: StoredFace[] }[] = []
    for (const src of batch) {
      const img = await this.deps.image(src).catch(() => null)
      let found: FoundFace[] = []
      if (img) {
        try {
          found = await this.deps.find(img)
        } catch (e) {
          // If the AI stopped, it's not the photo's fault: save nothing, try again later.
          if (this.stopped || !this.deps.ready()) return
          this.deps.log?.warn('faces: a photo failed', e)
        }
      }
      rows.push({ src, faces: found.map(({ vec, ...box }) => ({ ...box, vec: quantize(vec) })) })
    }
    if (this.stopped || !this.deps.ready()) return
    this.deps.db.saveFaces(this.deps.model, rows)
    this.group()
  }
}
