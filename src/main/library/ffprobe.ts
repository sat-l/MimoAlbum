import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Path to the bundled ffprobe. Packaged apps keep it outside app.asar so it can run. */
export function ffprobePath(): string {
  if (process.env.MIMO_FFPROBE_PATH) return process.env.MIMO_FFPROBE_PATH
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const installer = require('@ffprobe-installer/ffprobe') as { path: string }
  return installer.path.replace('app.asar', 'app.asar.unpacked')
}

export async function probe(file: string, binary = ffprobePath()): Promise<unknown> {
  const { stdout } = await run(
    binary,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
  )
  return JSON.parse(stdout)
}
