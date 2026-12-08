/**
 * Pure helpers for the nightly scale test (#9). Unit-tested in tests/unit/scale.test.ts.
 */

/** Reads image URLs from the Unsplash Lite photos TSV (column `photo_image_url`), in file order. */
export function imageUrls(tsv, count) {
  const lines = tsv.split(/\r?\n/).filter(Boolean)
  const header = lines.shift()?.split('\t') ?? []
  const col = header.indexOf('photo_image_url')
  if (col < 0) throw new Error(`photo_image_url column not found; columns: ${header.slice(0, 12).join(', ')}`)
  const urls = []
  for (const line of lines) {
    const url = line.split('\t')[col]
    if (url?.startsWith('https://images.unsplash.com/')) urls.push(url)
    if (urls.length >= count) break
  }
  return urls
}

/** A phone-sized JPEG of the photo (long edge 2000 px). */
export function sizedUrl(url, width = 2000) {
  const u = new URL(url)
  u.searchParams.set('w', String(width))
  u.searchParams.set('q', '80')
  u.searchParams.set('fm', 'jpg')
  return u.toString()
}

/**
 * Where each of `total` library items comes from: `sources` repeated, spread over folders of
 * `perFolder` items (like year/month folders). Returns [sourceIndex, relativePath][].
 */
export function planLibrary(sourceCount, total, perFolder = 500) {
  if (sourceCount < 1) throw new Error('no source images')
  const plan = []
  for (let i = 0; i < total; i++) {
    const folder = `set-${String(Math.floor(i / perFolder)).padStart(3, '0')}`
    plan.push([i % sourceCount, `${folder}/img-${String(i).padStart(6, '0')}.jpg`])
  }
  return plan
}

/**
 * Compares measured metrics with their limits. `thresholds`: { metric: { max, unit, label } }.
 * Returns the failures and a Markdown table for the job summary / issue.
 */
export function compare(results, thresholds) {
  const failures = []
  const rows = ['| Metric | Result | Limit | |', '| --- | ---: | ---: | --- |']
  for (const [key, t] of Object.entries(thresholds)) {
    const value = results[key]
    const ok = typeof value === 'number' && Number.isFinite(value) && value <= t.max
    if (!ok) failures.push({ key, value, max: t.max })
    rows.push(`| ${t.label} | ${typeof value === 'number' ? `${round(value)} ${t.unit}` : 'missing'} | ${t.max} ${t.unit} | ${ok ? '✅' : '❌'} |`)
  }
  return { failures, table: rows.join('\n') }
}

const round = (n) => (Math.abs(n) >= 100 ? Math.round(n) : Math.abs(n) >= 1 ? Math.round(n * 10) / 10 : Math.round(n * 100) / 100)
