#!/usr/bin/env node
/**
 * Builds the offline place-name table used to turn GPS coordinates into "City, Region, Country".
 * Source: GeoNames (https://www.geonames.org, CC BY 4.0) via the all-the-cities (cities, population)
 * and cities.json (region names) npm packages; country names from i18n-iso-countries.
 *
 *   node scripts/build-places.mjs
 *
 * Output: src/main/library/places.tsv (committed). One line per place with population >= MIN_POP:
 *   lat \t lon \t name \t region \t country
 * Deterministic: same inputs, same bytes.
 */
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const MIN_POP = 5000
const OUT = 'src/main/library/places.tsv'

const cities = require('all-the-cities')
const admin1 = new Map(require('cities.json/admin1.json').map((a) => [a.code, a.name]))
const countries = require('i18n-iso-countries')
countries.registerLocale(require('i18n-iso-countries/langs/en.json'))

const clean = (s) => String(s ?? '').replace(/[\t\r\n]/g, ' ').trim()
const rows = cities
  .filter((c) => c.population >= MIN_POP && c.name)
  .map((c) => {
    const [lon, lat] = c.loc.coordinates
    const country = countries.getName(c.country, 'en', { select: 'alias' }) ?? c.country
    const name = clean(c.name)
    const region = clean(admin1.get(`${c.country}.${c.adminCode}`))
    return [lat.toFixed(4), lon.toFixed(4), name, region === name ? '' : region, clean(country)]
  })
  .sort((a, b) => Number(a[0]) - Number(b[0]) || Number(a[1]) - Number(b[1]) || a[2].localeCompare(b[2]))

writeFileSync(OUT, rows.map((r) => r.join('\t')).join('\n') + '\n')
console.log(`Wrote ${rows.length} places to ${OUT}`)
