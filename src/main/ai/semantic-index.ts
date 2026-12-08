import type { LibraryDb } from '../library/db'

interface Stored {
  q: Int8Array
  scale: number
}

/**
 * Every item's embedding, in memory, for search by meaning (about 520 bytes per item, 8-bit).
 * Loaded from the library database on first use; the indexer adds new ones as it saves them.
 */
export class SemanticIndex {
  private vecs: Map<number, Stored> | null = null
  private textCache = new Map<string, Float32Array>()

  constructor(
    private readonly db: Pick<LibraryDb, 'embeddings'>,
    private readonly model: string,
    private readonly embedText: (text: string) => Promise<Float32Array>
  ) {}

  /** New or changed embeddings, as saved by the indexer (null vec = unreadable). */
  add(rows: { id: number; vec: Uint8Array | null }[]) {
    if (!this.vecs) return // loaded in full on first use
    for (const { id, vec } of rows) {
      if (vec) this.vecs.set(id, unpack(vec))
      else this.vecs.delete(id)
    }
  }

  /** Forget everything (AI data cleared, model changed). */
  reset() {
    this.vecs = null
    this.textCache.clear()
  }

  get size(): number {
    return this.load().size
  }

  /** A scoring function for this search text: similarity of each item, or undefined if not indexed. */
  async scorer(text: string): Promise<(id: number) => number | undefined> {
    const key = text.trim().toLowerCase()
    let t = this.textCache.get(key)
    if (!t) {
      t = await this.embedText(key)
      if (this.textCache.size >= 50) this.textCache.delete(this.textCache.keys().next().value!)
      this.textCache.set(key, t)
    }
    const vecs = this.load()
    const text32 = t
    return (id) => {
      const v = vecs.get(id)
      if (!v) return undefined
      let s = 0
      for (let i = 0; i < v.q.length; i++) s += v.q[i] * text32[i]
      return s * v.scale
    }
  }

  /** A scoring function for photos that look like item `id`, or null if it isn't indexed yet. */
  similarTo(id: number): ((other: number) => number | undefined) | null {
    const vecs = this.load()
    const src = vecs.get(id)
    if (!src) return null
    const a = src.q
    return (other) => {
      const v = vecs.get(other)
      if (!v) return undefined
      let s = 0
      for (let i = 0; i < a.length; i++) s += a[i] * v.q[i]
      return s * src.scale * v.scale
    }
  }

  private load(): Map<number, Stored> {
    if (!this.vecs) {
      this.vecs = new Map()
      for (const { id, vec } of this.db.embeddings(this.model)) this.vecs.set(id, unpack(vec))
    }
    return this.vecs
  }
}

/** Same layout as shared/vectors.ts quantize: float32 scale, then one signed byte per dimension. */
function unpack(blob: Uint8Array): Stored {
  const scale = new DataView(blob.buffer, blob.byteOffset, blob.byteLength).getFloat32(0, true)
  return { scale, q: new Int8Array(blob.buffer.slice(blob.byteOffset + 4, blob.byteOffset + blob.byteLength)) }
}
