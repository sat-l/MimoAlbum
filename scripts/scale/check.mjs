#!/usr/bin/env node
/**
 * Compares scale-test results with thresholds. Writes a Markdown report; exits 1 on a regression.
 *
 *   node scripts/scale/check.mjs <results.json> [report.md]
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { compare } from './lib.mjs'

const [resultsFile, reportFile = 'scale-report.md'] = process.argv.slice(2)
const results = JSON.parse(readFileSync(resultsFile, 'utf8'))
const thresholds = JSON.parse(readFileSync(new URL('./thresholds.json', import.meta.url), 'utf8'))
const { failures, table } = compare(results, thresholds)
const report = [
  `## Scale test: ${failures.length ? '❌ regression' : '✅ within limits'}`,
  '',
  `${results.items?.toLocaleString?.('en-US') ?? '?'} items from ${results.sourceImages ?? '?'} Unsplash Lite images, on ${results.platform ?? '?'}.`,
  '',
  table,
  '',
  `Search timings (ms): ${(results.searchMs ?? []).join(', ')}`
].join('\n')
writeFileSync(reportFile, report + '\n')
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n')
console.log(report)
process.exit(failures.length ? 1 : 0)
