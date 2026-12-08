/**
 * CLIP's byte-level BPE tokenizer (the same rules as OpenAI's simple_tokenizer.py), built from the
 * merges list alone: the vocabulary is the 256 byte symbols, the same with an end-of-word marker,
 * then one entry per merge, then the start and end tokens.
 */

export const CONTEXT_LENGTH = 77

/**
 * Maps each byte to a printable character, so byte strings can be handled as text.
 * Returns the map (indexed by byte) and the symbols in vocabulary order: printable bytes first.
 */
function byteSymbols(): { byByte: string[]; inOrder: string[] } {
  const order: number[] = []
  for (let b = 0x21; b <= 0x7e; b++) order.push(b)
  for (let b = 0xa1; b <= 0xac; b++) order.push(b)
  for (let b = 0xae; b <= 0xff; b++) order.push(b)
  const byByte = new Array<string>(256)
  for (const b of order) byByte[b] = String.fromCharCode(b)
  let n = 0
  for (let b = 0; b < 256; b++) {
    if (byByte[b] === undefined) {
      byByte[b] = String.fromCharCode(256 + n++)
      order.push(b)
    }
  }
  return { byByte, inOrder: order.map((b) => byByte[b]) }
}

// Words, single digits, and runs of other symbols; common English contractions stay whole.
const PATTERN = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/giu

export class ClipTokenizer {
  readonly bos: number
  readonly eos: number
  private readonly bytes: string[]
  private readonly ids = new Map<string, number>()
  private readonly ranks = new Map<string, number>()
  private readonly cache = new Map<string, number[]>()

  /** merges: the merges.txt lines ("i n", "t h", ...), without the "#version" header. */
  constructor(merges: string) {
    const symbols = byteSymbols()
    this.bytes = symbols.byByte
    const pairs = merges.split(/\r?\n/).filter((l) => l && !l.startsWith('#version')).map((l) => l.split(' '))
    const vocab = [...symbols.inOrder, ...symbols.inOrder.map((s) => `${s}</w>`), ...pairs.map(([a, b]) => a + b), '<|startoftext|>', '<|endoftext|>']
    vocab.forEach((t, i) => this.ids.set(t, i))
    pairs.forEach(([a, b], i) => this.ranks.set(`${a} ${b}`, i))
    this.bos = vocab.length - 2
    this.eos = vocab.length - 1
  }

  get vocabSize(): number {
    return this.ids.size
  }

  /** Token ids for a text, with start and end tokens, cut to CONTEXT_LENGTH. */
  encode(text: string): number[] {
    const clean = text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
    const out: number[] = []
    for (const [word] of clean.matchAll(PATTERN)) {
      const symbols = [...new TextEncoder().encode(word)].map((b) => this.bytes[b]).join('')
      out.push(...this.bpe(symbols))
      if (out.length >= CONTEXT_LENGTH - 2) break
    }
    return [this.bos, ...out.slice(0, CONTEXT_LENGTH - 2), this.eos]
  }

  private bpe(token: string): number[] {
    const cached = this.cache.get(token)
    if (cached) return cached
    const chars = [...token]
    let word = [...chars.slice(0, -1), `${chars[chars.length - 1]}</w>`]
    while (word.length > 1) {
      let best = -1
      let bestRank = Infinity
      for (let i = 0; i < word.length - 1; i++) {
        const r = this.ranks.get(`${word[i]} ${word[i + 1]}`)
        if (r !== undefined && r < bestRank) {
          bestRank = r
          best = i
        }
      }
      if (best < 0) break
      const [a, b] = [word[best], word[best + 1]]
      const next: string[] = []
      for (let i = 0; i < word.length; i++) {
        if (i < word.length - 1 && word[i] === a && word[i + 1] === b) {
          next.push(a + b)
          i++
        } else next.push(word[i])
      }
      word = next
    }
    const ids = word.map((t) => this.ids.get(t)!)
    if (this.cache.size < 10_000) this.cache.set(token, ids)
    return ids
  }
}
