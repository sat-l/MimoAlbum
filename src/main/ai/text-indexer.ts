import type { LibraryDb } from '../library/db'
import type { ThumbSource } from '../thumbs/thumbnailer'
import type { RawImage } from './face-prep'
import { BackgroundIndexer, type BackgroundOptions } from './indexer'

export interface TextIndexerDeps extends BackgroundOptions {
  db: Pick<LibraryDb, 'textQueue' | 'saveText' | 'textCounts'>
  /** The photo, upright, up to FACE_IMAGE_SIZE (null if it can't be read). */
  image(src: ThumbSource): Promise<RawImage | null>
  read(img: RawImage): Promise<string>
  /** Which text models read it (manifest id and version). */
  model: string
}

/** Reads the text in every photo (not videos) in the background, newest first. */
export class TextIndexer extends BackgroundIndexer {
  constructor(private readonly deps: TextIndexerDeps) {
    super(deps, 'text reading')
  }

  protected counts() {
    const { done, total, withText } = this.deps.db.textCounts(this.deps.model)
    return { done, total, found: withText }
  }

  protected queue(limit: number) {
    return this.deps.db.textQueue(this.deps.model, limit)
  }

  protected async process(batch: ThumbSource[]) {
    const rows: { src: ThumbSource; text: string }[] = []
    for (const src of batch) {
      const img = await this.deps.image(src).catch(() => null)
      let text = ''
      if (img) {
        try {
          text = await this.deps.read(img)
        } catch (e) {
          // If the AI stopped, it's not the photo's fault: save nothing, try again later.
          if (this.stopped || !this.deps.ready()) return
          this.deps.log?.warn('text: a photo failed', e)
        }
      }
      rows.push({ src, text })
    }
    if (this.stopped || !this.deps.ready()) return
    this.deps.db.saveText(this.deps.model, rows)
  }
}
