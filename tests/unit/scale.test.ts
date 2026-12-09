import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { aiProgress, compare, imageUrls, manifestsOf, modelReady, planLibrary, readyRecord, sizedUrl } from '../../scripts/scale/lib.mjs'
import { spawnSync } from 'node:child_process'

describe('nightly scale helpers', () => {
  it('reads image URLs from the Unsplash Lite TSV by column name', () => {
    const tsv = [
      'photo_id\tphoto_url\tphoto_image_url\tphoto_width',
      'a\thttps://unsplash.com/photos/a\thttps://images.unsplash.com/photo-1\t4000',
      'b\thttps://unsplash.com/photos/b\tnot-a-url\t4000',
      'c\thttps://unsplash.com/photos/c\thttps://images.unsplash.com/photo-3\t4000',
      'd\thttps://unsplash.com/photos/d\thttps://images.unsplash.com/photo-4\t4000'
    ].join('\r\n')
    expect(imageUrls(tsv, 2)).toEqual(['https://images.unsplash.com/photo-1', 'https://images.unsplash.com/photo-3'])
    expect(() => imageUrls('x\ty\n1\t2', 1)).toThrow(/photo_image_url/)
  })

  it('asks for a 2000 px JPEG', () => {
    expect(sizedUrl('https://images.unsplash.com/photo-1?ixid=abc')).toBe('https://images.unsplash.com/photo-1?ixid=abc&w=2000&q=80&fm=jpg')
  })

  it('spreads items over folders, reusing the sources', () => {
    const plan = planLibrary(3, 1001)
    expect(plan).toHaveLength(1001)
    expect(plan[0]).toEqual([0, 'set-000/img-000000.jpg'])
    expect(plan[4]).toEqual([1, 'set-000/img-000004.jpg'])
    expect(plan[1000]).toEqual([1, 'set-002/img-001000.jpg'])
    expect(new Set(plan.map((p: [number, string]) => p[1])).size).toBe(1001)
    expect(() => planLibrary(0, 5)).toThrow()
  })

  it('flags metrics over their limit or missing', () => {
    const thresholds = { a: { label: 'A', max: 10, unit: 'ms' }, b: { label: 'B', max: 5, unit: 'MB' }, c: { label: 'C', max: 1, unit: 'min' } }
    const { failures, table } = compare({ a: 9.94, b: 6 }, thresholds)
    expect(failures.map((f: { key: string }) => f.key)).toEqual(['b', 'c'])
    expect(table).toContain('| A | 9.9 ms | 10 ms | ✅ |')
    expect(table).toContain('| B | 6 MB | 5 MB | ❌ |')
    expect(table).toContain('| C | missing | 1 min | ❌ |')
  })

  it('knows when AI has finished with a library: search index, faces (if on) and text', () => {
    const status = (o: Record<string, unknown> = {}) => ({
      enabled: true, faces: true,
      index: { done: 10, total: 10 },
      faceStatus: { index: { done: 10, total: 10 } },
      textStatus: { index: { done: 10, total: 10 } },
      ...o
    })
    expect(aiProgress(status()).done).toBe(true)
    expect(aiProgress(status({ textStatus: { index: { done: 9, total: 10 } } })).done).toBe(false)
    expect(aiProgress(status({ faceStatus: null })).done).toBe(false) // faces on but not started
    expect(aiProgress(status({ faces: false, faceStatus: null })).done).toBe(true) // faces off: not waited for
    expect(aiProgress(status({ index: { done: 0, total: 0 } })).done).toBe(false) // nothing imported yet
    expect(aiProgress(status({ enabled: false })).done).toBe(false)
    expect(aiProgress(null).done).toBe(false)
    expect(aiProgress(status()).parts).toEqual({ search: { done: 10, total: 10 }, faces: { done: 10, total: 10 }, text: { done: 10, total: 10 } })
  })

  it("checks cached models by the app's own rule (ready.json, sizes)", () => {
    const [clip] = manifestsOf(JSON.parse(readFileSync('src/main/ai/manifests.json', 'utf8')))
    expect(clip.store).toBe('models')
    const dir = mkdtempSync(join(tmpdir(), 'mimo-models-'))
    const m = { ...clip, files: [{ ...clip.files[0], size: 3 }] }
    expect(modelReady(dir, m)).toBe(false)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, m.files[0].name), 'abc')
    expect(modelReady(dir, m)).toBe(false) // checked files are recorded in ready.json
    writeFileSync(join(dir, 'ready.json'), JSON.stringify(readyRecord(m)))
    expect(modelReady(dir, m)).toBe(true)
    writeFileSync(join(dir, m.files[0].name), 'abcd')
    expect(modelReady(dir, m)).toBe(false) // size changed
    rmSync(dir, { recursive: true, force: true })
  })

  it('reports import and AI results together, and fails on what is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimo-check-'))
    const main = { items: 50000, importMinutes: 9, peakMemoryMB: 600, firstRenderMs: 400, searchMsMax: 70 }
    const ai = { aiItems: 1000, aiIndexMinutes: 20, aiPeakMemoryMB: 1200, descSearchMsMax: 120, similarMsMax: 40, aiItemsPerMinute: 50 }
    writeFileSync(join(dir, 'a.json'), JSON.stringify(main))
    writeFileSync(join(dir, 'b.json'), JSON.stringify(ai))
    const run = (...files: string[]) => spawnSync(process.execPath, ['scripts/scale/check.mjs', ...files.map((f) => join(dir, f)), join(dir, 'r.md')], { encoding: 'utf8' })
    expect(run('a.json', 'b.json').status).toBe(0)
    expect(readFileSync(join(dir, 'r.md'), 'utf8')).toContain('50 photos/min')
    const onlyImport = run('a.json', 'missing.json')
    expect(onlyImport.status).toBe(1)
    expect(readFileSync(join(dir, 'r.md'), 'utf8')).toContain('| Slowest search by description (end to end) | missing | 300 ms | ❌ |')
    rmSync(dir, { recursive: true, force: true })
  })
})
