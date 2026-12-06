/** Worker thread: decodes HEIC (WebAssembly, CPU-heavy) off the main process event loop. */
import { parentPort } from 'node:worker_threads'
import { readFile } from 'node:fs/promises'
import decode from 'heic-decode'

parentPort?.on('message', async (msg: { id: number; path: string }) => {
  try {
    const { width, height, data } = await decode({ buffer: await readFile(msg.path) })
    const pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    parentPort!.postMessage({ id: msg.id, width, height, data: pixels }, [pixels.buffer as ArrayBuffer])
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, error: e instanceof Error ? e.message : String(e) })
  }
})
