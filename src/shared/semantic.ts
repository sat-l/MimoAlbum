/**
 * Ranking for search by meaning. Scores are cosine similarities between the search text and each
 * item (CLIP ViT-B/32: good matches are usually 0.25-0.33, unrelated photos 0.15-0.22).
 */

/** Never show an item scoring below this, however good the rest are. */
export const MIN_SCORE = 0.2
/** Show items scoring within this of the best match: weaker ones are cut off. */
export const MARGIN = 0.06
/** Items whose place, camera, tag or album matches the words rank this much higher. */
export const WORD_BONUS = 0.05

/**
 * Positions of the items to show, best first.
 * - ids: items that pass the other filters, newest first (ties keep this order).
 * - score: the item's similarity to the search, or undefined if it isn't indexed yet.
 * - words: items that match the search words the classic way; they always stay in.
 */
export function rankResults(ids: ArrayLike<number>, score: (id: number) => number | undefined, words: Set<number>): number[] {
  const scores = new Float64Array(ids.length).fill(NaN)
  let best = -Infinity
  for (let i = 0; i < ids.length; i++) {
    const s = score(ids[i])
    if (s === undefined) continue
    scores[i] = s
    if (s > best) best = s
  }
  const threshold = Math.max(MIN_SCORE, best - MARGIN)
  const keep: number[] = []
  for (let i = 0; i < ids.length; i++) {
    if (words.has(ids[i]) || scores[i] >= threshold) keep.push(i)
  }
  const rank = (i: number) => (Number.isNaN(scores[i]) ? 0 : scores[i]) + (words.has(ids[i]) ? WORD_BONUS : 0)
  return keep.sort((a, b) => rank(b) - rank(a) || a - b)
}
