import { EventEmitter } from 'node:events'
import log from 'electron-log/main'
import { hasUsableGpu, type AiStatus } from '@shared/ai'
import type { SettingsStore } from '../settings-store'
import type { AiEngine } from './engine'
import type { Indexer } from './indexer'
import type { ModelStore } from './models'

/** Restarts allowed after the AI process stops by itself, before giving up until the next launch. */
const MAX_RESTARTS = 2

/**
 * Owns the AI on/off decision, the model download and the AI process. Emits 'status' (AiStatus).
 * - First launch: AI is on if a usable graphics card is found, otherwise off.
 * - After that, the user's choice always wins.
 * - Once the model is downloaded and AI is on, the AI process loads it.
 */
export class AiController extends EventEmitter {
  private engineState: AiStatus['engine'] = null
  private engineError: string | null = null
  private restarts = 0
  private indexer: Indexer | null = null
  private clearIndex: (() => void) | null = null
  private downloadStarted = 0

  constructor(
    private readonly settings: SettingsStore,
    private readonly models: ModelStore,
    private readonly engine: AiEngine,
    /** Opt-in usage telemetry: counts and timings only. */
    private readonly track: (name: string, props?: Record<string, number | boolean | string>) => void = () => {}
  ) {
    super()
    let lastModelState = models.status().state
    models.on('status', () => {
      const state = models.status().state
      if (state === lastModelState) return
      if (state === 'downloading') this.downloadStarted = Date.now()
      if (lastModelState === 'downloading' && state === 'ready') {
        this.track('ai.model_downloaded', { seconds: Math.round((Date.now() - this.downloadStarted) / 1000), mb: Math.round(models.status().total / 1e6) })
      }
      if (lastModelState === 'downloading' && state === 'error') this.track('ai.model_download_failed')
      lastModelState = state
    })
    models.on('status', () => {
      this.emit('status', this.status())
      if (models.status().state === 'ready') void this.startEngine()
    })
    engine.on('exit', () => {
      this.engineState = null
      this.indexer?.stop()
      log.warn(`AI process stopped (exit code ${this.engine.lastExitCode})`)
      if (this.restarts++ < MAX_RESTARTS) void this.startEngine()
      else this.fail('The AI stopped unexpectedly. It will try again the next time MimoAlbum starts.')
    })
  }

  status(): AiStatus {
    const { enabled, gpuFound, faces } = this.settings.get().ai
    const model = this.models.status()
    if (!enabled) return { ...model, enabled: false, gpuFound, faces, state: 'off', engine: null, error: undefined, index: null }
    const index = model.state === 'ready' && this.indexer ? this.indexer.status() : null
    if (this.engineError && model.state === 'ready') return { ...model, enabled: true, gpuFound, faces, state: 'error', error: this.engineError, engine: null, index }
    return { ...model, enabled: true, gpuFound, faces, engine: this.engineState, index }
  }

  /** The background indexer, started whenever the AI is running. */
  setIndexer(indexer: Indexer) {
    this.indexer = indexer
    indexer.setPaused(this.settings.get().ai.indexPaused)
    indexer.on('status', () => this.emit('status', this.status()))
  }

  /** How to delete what AI stored about the library (search index, faces, text found). */
  setDataClearer(clear: () => void) {
    this.clearIndex = clear
  }

  setFaces(on: boolean) {
    this.settings.update({ ai: { faces: on } })
    this.track('ai.faces_changed', { on })
    this.emit('status', this.status())
  }

  /**
   * Settings → Clear AI data. Indexing starts over if AI stays on.
   * With the model as well, AI turns off: otherwise the model would download again at once.
   */
  clearData(withModel: boolean) {
    const done = this.indexer?.status().done ?? 0
    this.indexer?.stop()
    this.clearIndex?.()
    if (withModel) {
      this.setEnabled(false)
      this.models.remove()
    } else if (this.engine.running) {
      this.indexer?.start()
    }
    this.track('ai.data_cleared', { items: done, model: withModel })
    this.emit('status', this.status())
  }

  setIndexPaused(paused: boolean) {
    this.settings.update({ ai: { indexPaused: paused } })
    this.indexer?.setPaused(paused)
  }

  /** Call once the app is ready, with app.getGPUInfo('basic'). */
  start(gpuInfo: unknown) {
    const ai = this.settings.get().ai
    if (ai.enabled === null) {
      const gpu = hasUsableGpu(gpuInfo)
      this.settings.update({ ai: { enabled: gpu, gpuFound: gpu } })
    }
    this.emit('status', this.status())
    if (this.settings.get().ai.enabled) void this.models.ensure().then(() => this.startEngine())
  }

  setEnabled(on: boolean) {
    if (on !== this.settings.get().ai.enabled) this.track('ai.enabled_changed', { on, gpu: this.settings.get().ai.gpuFound === true })
    this.settings.update({ ai: { enabled: on } })
    if (on) {
      this.restarts = 0
      this.engineError = null
      void this.models.ensure().then(() => this.startEngine())
    } else {
      this.models.cancel()
      this.indexer?.stop()
      this.engine.stop()
      this.engineState = null
    }
    this.emit('status', this.status())
  }

  /** Tries again after an error: the download, or starting the AI. */
  retry() {
    if (!this.settings.get().ai.enabled) return
    this.restarts = 0
    this.engineError = null
    void this.models.ensure().then(() => this.startEngine())
  }

  /** For indexing and search: embeddings of length 1, or an error if the AI isn't running. */
  embedImages(inputs: (string | Uint8Array)[]): Promise<Float32Array[]> {
    return this.engine.embedImages(inputs)
  }

  embedText(text: string): Promise<Float32Array> {
    return this.engine.embedText(text)
  }

  get ready(): boolean {
    return this.engine.running
  }

  private async startEngine() {
    const ai = this.settings.get().ai
    if (!ai.enabled || this.models.status().state !== 'ready' || this.engineState !== null || this.engineError) return
    this.engineState = 'starting'
    this.emit('status', this.status())
    try {
      const t0 = Date.now()
      this.engineState = await this.engine.start(this.models.dir, ai.gpuFound === true)
      this.track('ai.engine_started', { engine: this.engineState, ms: Date.now() - t0 })
      log.info(`AI running on the ${this.engineState === 'gpu' ? 'graphics card' : 'processor'}`)
      this.indexer?.start()
    } catch (e) {
      log.error('AI could not start', e)
      this.track('ai.engine_failed')
      this.engine.stop()
      this.engineState = null
      if (this.settings.get().ai.enabled) this.engineError = "The AI couldn't start on this computer. Try again, or turn AI off."
    }
    this.emit('status', this.status())
  }

  private fail(message: string) {
    this.engineError = message
    this.emit('status', this.status())
  }
}
