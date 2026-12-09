// Types for lib.mjs (plain JS: the workflow runs it with node directly).
export interface Threshold { label: string; max: number; unit: string }
export function imageUrls(tsv: string, count: number): string[]
export function sizedUrl(url: string, width?: number): string
export function planLibrary(sourceCount: number, total: number, perFolder?: number): [number, string][]
export function compare(
  results: Record<string, unknown>,
  thresholds: Record<string, Threshold>
): { failures: { key: string; value: unknown; max: number }[]; table: string }
export interface ModelFile { name: string; url: string; sha256: string; size: number }
export interface StoredManifest { store: string; id: string; version: number; credit: string; files: ModelFile[] }
export function manifestsOf(json: Record<string, unknown>): StoredManifest[]
export function readyRecord(m: StoredManifest): { version: number; sha256: string[] }
export function modelReady(folder: string, m: StoredManifest): boolean
export interface PartProgress { done: number; total: number }
export function aiProgress(status: unknown): {
  parts: { search: PartProgress | null; faces: PartProgress | null | undefined; text: PartProgress | null }
  done: boolean
}
