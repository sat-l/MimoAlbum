import { describe, expect, it } from 'vitest'
import { cameraLabel, cleanQuery, foldText, isEmptyQuery, likePattern, searchWords } from '../../src/shared/query'

describe('search text', () => {
  it('folds case and accents', () => {
    expect(foldText('Zürich Île-de-France ÅNGSTRÖM')).toBe('zurich ile-de-france angstrom')
  })
  it('splits into unique words, capped', () => {
    expect(searchWords('  Paris  paris  Beach ')).toEqual(['paris', 'beach'])
    expect(searchWords('a b c d e f g h i j')).toHaveLength(8)
    expect(searchWords('x'.repeat(80))[0]).toHaveLength(50)
    expect(searchWords(undefined)).toEqual([])
  })
  it('escapes LIKE wildcards so "%" or "_" match literally', () => {
    expect(likePattern('50%_off\\')).toBe('%50\\%\\_off\\\\%')
  })
})

describe('cameraLabel', () => {
  it.each([
    ['Canon', 'EOS R6', 'Canon EOS R6'],
    ['NIKON CORPORATION', 'NIKON D750', 'NIKON D750'],
    ['Apple', 'iPhone 15', 'Apple iPhone 15'],
    ['samsung', 'SM-G991B', 'samsung SM-G991B'],
    [null, 'X100V', 'X100V'],
    ['Sony', null, 'Sony'],
    ['  ', '', null]
  ])('%s + %s -> %s', (make, model, label) => {
    expect(cameraLabel(make, model)).toBe(label)
  })
})

describe('cleanQuery (untrusted input from the UI)', () => {
  it('keeps valid fields', () => {
    const q = { text: 'beach', from: '2023-01-01', to: '2023-12-31', kind: 'video', favorites: true, albumId: 3, tagId: 4, camera: 'Canon EOS R6' }
    expect(cleanQuery(q)).toEqual(q)
  })
  it('drops bad fields', () => {
    expect(cleanQuery({ text: '   ', from: '2023-13-01', to: "2023-01-01'; DROP TABLE media", kind: 'raw', favorites: 'yes', albumId: -1, tagId: 1.5, camera: 7, extra: 1 })).toEqual({})
    expect(cleanQuery(null)).toEqual({})
    expect(cleanQuery('text')).toEqual({})
  })
  it('caps long text', () => {
    expect(cleanQuery({ text: 'a'.repeat(2000) }).text).toHaveLength(500)
  })
  it('knows an empty query', () => {
    expect(isEmptyQuery({})).toBe(true)
    expect(isEmptyQuery({ text: ' ' })).toBe(true)
    expect(isEmptyQuery({ kind: 'photo' })).toBe(false)
  })
})
