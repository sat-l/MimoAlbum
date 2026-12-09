#!/usr/bin/env node
/**
 * Compares scale-test results with thresholds. Writes a Markdown report; exits 1 on a regression.
 * Several results files (the import run, the AI run) are read as one.
 *
 *   node scripts/scale/check.mjs <results.json>... [report.md]
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { compare } from './lib.mjs'

const args = process.argv.slice(2)
const reportFile = args.find((a) => a.endsWith('.md')) ?? 'scale-report.md'
const results = {}
for (const file of args.filter((a) => a.endsWith('.json'))) {
  try {
    Object.assign(results, JSON.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    console.log(`no results in ${file}: ${e.message}`) // its metrics show as missing
  }
}
const thresholds = JSON.parse(readFileSync(new URL('./thresholds.json', import.meta.url), 'utf8'))
const { failures, table } = compare(results, thresholds)
const n = (v) => v?.toLocaleString?.('en-US') ?? '?'
const report = [
  `## Scale test: ${failures.length ? '❌ regression' : '✅ within limits'}`,
  '',
  `${n(results.items)} items from ${results.sourceImages ?? '?'} Unsplash Lite images, on ${results.platform ?? '?'}.`,
  `AI: ${n(results.aiItems)} different photos, processor only (no graphics card): ${results.aiItemsPerMinute ? `${Math.round(results.aiItemsPerMinute)} photos/min` : '?'}` +
    `; search index ${fmt(results.aiSearchIndexMinutes)}, faces ${fmt(results.aiFacesMinutes)}, text ${fmt(results.aiTextMinutes)} min;` +
    ` ${n(results.facesFound)} faces, text in ${n(results.photosWithText)} photos.`,
  '',
  table,
  '',
  `Search timings (ms): ${(results.searchMs ?? []).join(', ')}`,
  `Description search (ms): ${(results.descSearchMs ?? []).join(', ')}`,
  `Find similar (ms): ${(results.similarMs ?? []).join(', ')}`
].join('\n')
writeFileSync(reportFile, report + '\n')
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n')
console.log(report)
process.exit(failures.length ? 1 : 0)

function fmt(v) {
  return typeof v === 'number' ? (Math.round(v * 10) / 10).toString() : '?'
}
