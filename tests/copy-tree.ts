import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Recursive copy for tests. Not fs.cpSync: on Windows, Node's cpSync mangles non-ASCII paths
 * (e.g. "Fotos ünïcode 写真"), so the copy lands under a garbled name. Plain mkdir/copyFile are fine.
 */
export function copyTree(src: string, dest: string) {
  mkdirSync(dest, { recursive: true })
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, e.name)
    const to = join(dest, e.name)
    if (e.isDirectory()) copyTree(from, to)
    else if (e.isFile()) copyFileSync(from, to)
  }
  if (!existsSync(dest)) throw new Error(`copy failed: ${dest}`)
}
