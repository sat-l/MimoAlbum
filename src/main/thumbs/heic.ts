import { readFile } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'

export interface RawImage {
  width: number
  height: number
  /** RGBA pixels. */
  data: Uint8Array
}
export type HeicDecoder = (path: string) => Promise<RawImage>

/** Decodes in the calling thread. Used by tests; the app uses the worker version. */
export const decodeHeicInline: HeicDecoder = async (path) => {
  const { default: decode } = await import('heic-decode')
  const { width, height, data } = await decode({ buffer: await readFile(path) })
  return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
}

/** Runs HEIC decoding in a worker thread so large phone photos never block the app. */
export function createHeicWorker(workerFile: string): { decode: HeicDecoder; close: () => Promise<number> } {
  let worker: Worker | null = null
  let nextId = 1
  const waiting = new Map<number, { resolve: (r: RawImage) => void; reject: (e: Error) => void }>()

  const start = () => {
    const w = new Worker(workerFile)
    w.on('message', (m: { id: number; error?: string } & RawImage) => {
      const p = waiting.get(m.id)
      waiting.delete(m.id)
      if (m.error) p?.reject(new Error(m.error))
      else p?.resolve({ width: m.width, height: m.height, data: m.data })
    })
    w.on('error', (e: Error) => {
      for (const p of waiting.values()) p.reject(e)
      waiting.clear()
      worker = null // restart on next use
    })
    w.unref()
    return w
  }

  return {
    decode: (path) =>
      new Promise((resolve, reject) => {
        worker ??= start()
        const id = nextId++
        waiting.set(id, { resolve, reject })
        worker.postMessage({ id, path })
      }),
    close: async () => (worker ? worker.terminate() : 0)
  }
}
