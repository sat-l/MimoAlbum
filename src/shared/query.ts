/**
 * Search and filters for the library (issue #6). Pure logic shared by main and the UI.
 * Everything here is validated in main before it reaches SQL.
 */
export interface LibraryQuery {
  /** Words to match against tags, album names, places and cameras. Every word must match. */
  text?: string
  /** Inclusive capture-date range, 'YYYY-MM-DD' (the date on the photo's own clock). */
  from?: string
  to?: string
  kind?: 'photo' | 'video'
  favorites?: boolean
  albumId?: number
  tagId?: number
  /** Exact camera label, as listed by `cameras()`. */
  camera?: string
  /** Photos with this person in them. */
  personId?: number
  /** Set in main only, never from the UI: people named in the search text (see withPeople). */
  personIds?: number[]
  /** Photos that look like this item (needs AI), best first. Other filters still apply; text is ignored. */
  similarTo?: number
}

export interface Camera {
  name: string
  count: number
}

const MAX_WORDS = 8
const MAX_WORD = 50
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

/** Lower-case, accents removed: "Zürich" and "zurich" match. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/** Search words: folded, de-duplicated, capped so a pasted essay can't make a huge query. */
export function searchWords(text: string | undefined): string[] {
  if (!text) return []
  const words = foldText(text).split(/\s+/).filter(Boolean).map((w) => w.slice(0, MAX_WORD))
  return [...new Set(words)].slice(0, MAX_WORDS)
}

/** One readable camera name: "Canon EOS R6", without repeating the maker ("NIKON CORPORATION" + "NIKON D750" -> "NIKON D750"). */
export function cameraLabel(make: string | null | undefined, model: string | null | undefined): string | null {
  const mk = (make ?? '').replace(/\s+/g, ' ').trim()
  const md = (model ?? '').replace(/\s+/g, ' ').trim()
  if (!mk && !md) return null
  if (!md) return mk
  const brand = mk.split(' ')[0]?.toLowerCase() ?? ''
  if (!mk || (brand && md.toLowerCase().startsWith(brand))) return md
  return `${mk} ${md}`
}

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0

/** Validates untrusted input (from IPC) into a clean query. Unknown or bad fields are dropped. */
export function cleanQuery(input: unknown): LibraryQuery {
  if (!input || typeof input !== 'object') return {}
  const q = input as Record<string, unknown>
  const out: LibraryQuery = {}
  if (typeof q.text === 'string' && q.text.trim()) out.text = q.text.slice(0, 500)
  if (typeof q.from === 'string' && DATE.test(q.from)) out.from = q.from
  if (typeof q.to === 'string' && DATE.test(q.to)) out.to = q.to
  if (q.kind === 'photo' || q.kind === 'video') out.kind = q.kind
  if (q.favorites === true) out.favorites = true
  if (isId(q.albumId)) out.albumId = q.albumId
  if (isId(q.tagId)) out.tagId = q.tagId
  if (isId(q.personId)) out.personId = q.personId
  if (typeof q.camera === 'string' && q.camera.trim()) out.camera = q.camera.slice(0, 200)
  if (isId(q.similarTo)) {
    out.similarTo = q.similarTo
    delete out.text
  }
  return out
}

export function isEmptyQuery(q: LibraryQuery): boolean {
  return Object.keys(cleanQuery(q)).length === 0
}

/** Escapes a word for a SQL LIKE pattern with ESCAPE '\'. */
export function likePattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}
