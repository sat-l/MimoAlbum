/** AI model files and status, shared by the main process and the UI. */

/** One file of a model, downloaded from a fixed URL and checked against a fixed SHA-256. */
export interface ModelFile {
  /** Plain file name inside the model's folder. */
  name: string
  url: string
  sha256: string
  size: number
}

export interface ModelManifest {
  /** Folder name for the model, e.g. "clip-vit-b32-q8". */
  id: string
  /** Bump when the files change, so old embeddings get rebuilt. */
  version: number
  files: ModelFile[]
  /** Shown in Settings → About. */
  credit: string
}

export type ModelState =
  | 'off' // AI is turned off
  | 'unavailable' // this version of the app has no model yet
  | 'missing' // not downloaded yet
  | 'downloading'
  | 'ready'
  | 'error'

export interface AiStatus {
  enabled: boolean
  /** null if the graphics card check hasn't run. */
  gpuFound: boolean | null
  /** The graphics card crashed the AI while loading, so it runs on the processor (until the app restarts). */
  gpuFailed?: boolean
  state: ModelState
  /** Download progress in bytes. */
  received: number
  total: number
  /** Plain-language reason, when state is 'error'. */
  error?: string
  /** Where the model runs once it's loaded: the graphics card or the processor. */
  engine: 'gpu' | 'cpu' | 'starting' | null
  /** Indexing progress, once AI is on and the model is installed. */
  index: IndexStatus | null
  /** The face recognition switch (only has an effect while AI is on). */
  faces: boolean
  /** The face models and face indexing, while AI and faces are on (null otherwise). */
  faceStatus: AddOnStatus | null
  /** The text-reading models and reading text in photos, while AI is on (null otherwise). */
  textStatus: AddOnStatus | null
}

/** An add-on's models (faces, text in photos) and its background work. */
export interface AddOnStatus {
  /** The models' download, like the main model's. */
  state: ModelState
  received: number
  total: number
  error?: string
  /** True once the models are running in the AI process. */
  loaded: boolean
  index: IndexStatus | null
}

/** Disk space AI uses, in bytes. */
export interface AiDiskUsage {
  /** The downloaded model (including a partial download). */
  model: number
  /** What AI learned about the library: search index, faces, text found. */
  data: number
}

/** "0 MB", "4.2 MB", "153 MB", "1.2 GB". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  const mb = bytes / 1e6
  if (bytes > 0 && mb < 10) return `${Math.max(0.1, Math.round(mb * 10) / 10)} MB`
  return `${Math.round(mb)} MB`
}

export interface IndexStatus {
  /** Items done (up to date), out of all items. */
  done: number
  total: number
  /** Faces found so far (face indexing only). */
  found?: number
  paused: boolean
  /** True while items are being processed right now. */
  running: boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Checks an untrusted manifest. File names must be plain names (no folders), URLs must be https
 * (or http on this computer, for tests), and every file needs a SHA-256 and a size.
 */
export function parseManifest(raw: unknown): ModelManifest | null {
  if (!isRecord(raw) || !Array.isArray(raw.files) || raw.files.length === 0) return null
  const plainName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
  if (typeof raw.id !== 'string' || !plainName.test(raw.id)) return null
  if (!Number.isInteger(raw.version) || (raw.version as number) < 1) return null
  const files: ModelFile[] = []
  for (const f of raw.files) {
    if (!isRecord(f)) return null
    const { name, url, sha256, size } = f
    if (typeof name !== 'string' || !plainName.test(name) || name.endsWith('.part')) return null
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null
    if (!Number.isSafeInteger(size) || (size as number) <= 0) return null
    if (typeof url !== 'string' || !allowedUrl(url)) return null
    if (files.some((x) => x.name === name)) return null
    files.push({ name, url, sha256, size: size as number })
  }
  return { id: raw.id, version: raw.version as number, files, credit: typeof raw.credit === 'string' ? raw.credit : '' }
}

function allowedUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'))
  } catch {
    return false
  }
}

/** PCI vendor ids of real graphics hardware that DirectML can use. */
const GPU_VENDORS = new Set([
  0x10de, // NVIDIA
  0x1002, // AMD
  0x1022, // AMD
  0x8086, // Intel
  0x5143, // Qualcomm
  0x4d4f4351 // Qualcomm (ACPI id on Windows on Arm)
])

/**
 * Whether Electron's app.getGPUInfo('basic') reports a real graphics card. Software renderers
 * (Microsoft Basic Render Driver, SwiftShader) and virtual machine adapters don't count.
 */
export function hasUsableGpu(info: unknown): boolean {
  if (!isRecord(info) || !Array.isArray(info.gpuDevice)) return false
  return info.gpuDevice.some((d) => isRecord(d) && typeof d.vendorId === 'number' && GPU_VENDORS.has(d.vendorId))
}

/** Explains the AI setting in Settings. */
export function aiReason(s: Pick<AiStatus, 'enabled' | 'gpuFound' | 'gpuFailed'>): string {
  if (s.enabled && s.gpuFailed) return "Your graphics card couldn't run the AI, so it runs on the processor. It works, but indexing is slower."
  if (s.gpuFound === false) {
    return s.enabled
      ? 'No graphics card was found, so AI runs on the processor. It works, but indexing is slower.'
      : 'AI is off because no graphics card was found. You can turn it on: it runs on the processor, more slowly.'
  }
  return s.enabled ? 'AI runs on your graphics card, on this computer. Your photos never leave it.' : 'AI is off.'
}
