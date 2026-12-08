/**
 * Grouping faces into people. Each person is the running sum of their faces' embeddings (SFace,
 * length 1 each); a new face joins the person whose average face it is most like, if it is like
 * them enough, else it starts a new person. One pass, newest photos first, no matter how big the
 * library: grouping 100,000 faces is 100,000 comparisons with each person, not with each face.
 */

/**
 * How alike a face and a person's average face must be to join (cosine). SFace's own cut-off for
 * one face against another is 0.363; an average of several faces is steadier, and different
 * people reached 0.49 in a real group photo, so this is stricter.
 */
export const JOIN_THRESHOLD = 0.5

/** People with fewer faces are not shown (most are strangers in the background), unless named. */
export const MIN_FACES_SHOWN = 2

export interface PersonSum {
  id: number
  /** Sum of the person's face embeddings (not normalised). */
  sum: Float32Array
  count: number
}

export interface Grouping {
  /** Faces that joined an existing person: [face id, person id]. */
  joined: [number, number][]
  /** New people, each with the faces that made it. */
  created: { faces: number[]; sum: Float32Array }[]
  /** The updated sums of the existing people that gained faces. */
  updated: PersonSum[]
}

/**
 * Puts each face with a person, in order. people is not changed.
 * A face's `not` is a person the user said it isn't: it never joins them.
 */
export function groupFaces(people: PersonSum[], faces: { id: number; vec: Float32Array; not?: number | null }[], threshold = JOIN_THRESHOLD): Grouping {
  type Group = { existing: PersonSum | null; sum: Float32Array; count: number; faces: number[] }
  const groups: Group[] = people.map((p) => ({ existing: p, sum: Float32Array.from(p.sum), count: p.count, faces: [] }))
  for (const f of faces) {
    let best: Group | null = null
    let bestScore = threshold
    for (const g of groups) {
      if (f.not != null && g.existing?.id === f.not) continue
      const s = cosine(g.sum, f.vec)
      if (s >= bestScore) {
        best = g
        bestScore = s
      }
    }
    if (!best) {
      best = { existing: null, sum: new Float32Array(f.vec.length), count: 0, faces: [] }
      groups.push(best)
    }
    for (let i = 0; i < f.vec.length; i++) best.sum[i] += f.vec[i]
    best.count++
    best.faces.push(f.id)
  }
  const result: Grouping = { joined: [], created: [], updated: [] }
  for (const g of groups) {
    if (!g.faces.length) continue
    if (g.existing) {
      for (const id of g.faces) result.joined.push([id, g.existing.id])
      result.updated.push({ id: g.existing.id, sum: g.sum, count: g.count })
    } else {
      result.created.push({ faces: g.faces, sum: g.sum })
    }
  }
  return result
}

/** Cosine of a (any length) and b (length 1). */
function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0
  let len = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    len += a[i] * a[i]
  }
  return len > 0 ? dot / Math.sqrt(len) : 0
}

/** Stored person sums: raw float32 bytes. */
export const packSum = (v: Float32Array): Uint8Array => new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))
export const unpackSum = (b: Uint8Array): Float32Array => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))

/** Words left after taking names out that say nothing about what is in the photo: "Mom and Dad", "photos of Mom". */
const FILLER = new Set(['a', 'an', 'the', 'and', '&', '+', 'with', 'of', 'or', 'me', 'my', 'photo', 'photos', 'picture', 'pictures', 'pic', 'pics', ','])

/**
 * Finds named people in search text, whole words, any case and accents ("mom", "MÓM's").
 * Returns their ids and the rest of the text (folded), empty if only filler words are left:
 * "Mom at the beach" -> Mom, "at the beach".
 */
export function findPeople(text: string, people: { id: number; name: string }[]): { ids: number[]; rest: string } {
  let rest = ` ${fold(text)} `
  const ids: number[] = []
  // Longest names first: "Anna Maria" before "Anna".
  for (const p of [...people].sort((a, b) => b.name.length - a.name.length)) {
    const name = fold(p.name).trim()
    if (!name) continue
    const re = new RegExp(`(?<=[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?:'s|’s)?(?=[^\\p{L}\\p{N}])`, 'gu')
    if (!re.test(rest)) continue
    if (!ids.includes(p.id)) ids.push(p.id)
    rest = rest.replace(re, ' ')
  }
  const words = rest.split(/\s+/).filter(Boolean)
  return { ids, rest: ids.length && words.every((w) => FILLER.has(w)) ? '' : words.join(' ') }
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

type Box = { x: number; y: number; w: number; h: number }

/**
 * The face, among those found in the same photo before, that this one is (the boxes overlap by at
 * least half), so it keeps who it was. Boxes, not embeddings: a newer face model changes those.
 */
export function sameFace<T extends Box>(face: Box, before: T[]): T | null {
  let best: T | null = null
  let bestIou = 0.5
  for (const b of before) {
    const iw = Math.min(face.x + face.w, b.x + b.w) - Math.max(face.x, b.x)
    const ih = Math.min(face.y + face.h, b.y + b.h) - Math.max(face.y, b.y)
    if (iw <= 0 || ih <= 0) continue
    const inter = iw * ih
    const iou = inter / (face.w * face.h + b.w * b.h - inter)
    if (iou >= bestIou) {
      best = b
      bestIou = iou
    }
  }
  return best
}
