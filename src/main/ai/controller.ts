import { EventEmitter } from 'node:events'
import log from 'electron-log/main'
import { hasUsableGpu, type AddOnStatus, type AiStatus } from '@shared/ai'
import type { SettingsStore } from '../settings-store'
import type { AiEngine, FoundFace } from './engine'
import type { EngineKind } from './engine-core'
import type { RawImage } from './face-prep'
import type { BackgroundIndexer, Indexer } from './indexer'
import type { ModelStore } from './models'

/** What an add-on (faces, text in photos) brings: its models, its background indexer, how to delete its data. */
export interface AddOnSupport {
  models: ModelStore
  indexer: BackgroundIndexer
  clear: () => void
}

type AddOnName = 'faces' | 'text'

/** An add-on's models load into the running AI process, after the main model; then its indexer runs. */
interface AddOn extends AddOnSupport {
  name: AddOnName
  load: (dir: string, gpu: boolean) => Promise<EngineKind>
  /** Whether the user wants it (faces have their own switch; text is part of AI). */
  wanted: () => boolean
  failMessage: string
  /** Its models are loaded in the running AI process. */
  loaded: boolean
  starting: boolean
  error: string | null
}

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
  /** Counts start attempts, so a failed attempt doesn't undo a newer one (the restart after a crash). */
  private startAttempt = 0
  /** Models are loading on the graphics card right now: if the AI process dies, the card crashed it. */
  private loadingOnGpu = false
  /** The graphics card crashed the AI process while loading: run on the processor until the app restarts. */
  private gpuCrashed = false
  private indexer: Indexer | null = null
  private clearIndex: (() => void) | null = null
  private downloadStarted = 0
  private addOns = new Map<AddOnName, AddOn>()
  /** The app is quitting: nothing may start again. */
  private closed = false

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
      for (const a of this.addOns.values()) {
        a.loaded = false
        a.indexer.stop()
      }
      log.warn(`AI process stopped (exit code ${this.engine.lastExitCode})`)
      if (this.loadingOnGpu) {
        // A native crash in the graphics card driver or DirectML: no error reaches us, the process just dies.
        this.loadingOnGpu = false
        this.gpuCrashed = true
        log.warn('The AI process stopped while loading on the graphics card: using the processor instead')
        this.track('ai.gpu_crashed')
        void this.startEngine()
      } else if (this.restarts++ < MAX_RESTARTS) void this.startEngine()
      else this.fail('The AI stopped unexpectedly. It will try again the next time MimoAlbum starts.')
    })
  }

  status(): AiStatus {
    const { enabled, gpuFound, faces } = this.settings.get().ai
    const model = this.models.status()
    const gpuFailed = this.gpuCrashed
    if (!enabled) return { ...model, enabled: false, gpuFound, gpuFailed, faces, state: 'off', engine: null, error: undefined, index: null, faceStatus: null, textStatus: null }
    const index = model.state === 'ready' && this.indexer ? this.indexer.status() : null
    const faceStatus = this.addOnStatus('faces')
    const textStatus = this.addOnStatus('text')
    if (this.engineError && model.state === 'ready') return { ...model, enabled: true, gpuFound, gpuFailed, faces, state: 'error', error: this.engineError, engine: null, index, faceStatus, textStatus }
    return { ...model, enabled: true, gpuFound, gpuFailed, faces, engine: this.engineState, index, faceStatus, textStatus }
  }

  private addOnStatus(name: AddOnName): AddOnStatus | null {
    const a = this.addOns.get(name)
    if (!a || !a.wanted()) return null
    const m = a.models.status()
    const error = a.error ?? m.error
    return {
      ...m, ...(error ? { state: 'error' as const, error } : {}),
      loaded: a.loaded,
      index: a.loaded ? a.indexer.status() : null
    }
  }

  /**
   * Face recognition: its models, its background indexer, and how to delete all face data.
   * Faces start once the AI process is running and faces are on.
   */
  setFaceSupport(faces: AddOnSupport) {
    this.addAddOn({
      ...faces, name: 'faces',
      load: (dir, gpu) => this.engine.loadFaces(dir, gpu),
      wanted: () => this.settings.get().ai.faces,
      failMessage: "Face recognition couldn't start on this computer. Try again, or turn it off."
    })
  }

  /** Reading text in photos: starts once the AI process is running. */
  setTextSupport(text: AddOnSupport) {
    this.addAddOn({
      ...text, name: 'text',
      load: (dir, gpu) => this.engine.loadText(dir, gpu),
      wanted: () => true,
      failMessage: "Reading text in photos couldn't start on this computer. Try again."
    })
  }

  private addAddOn(spec: Omit<AddOn, 'loaded' | 'starting' | 'error'>) {
    const a: AddOn = { ...spec, loaded: false, starting: false, error: null }
    this.addOns.set(a.name, a)
    a.indexer.setPaused(this.settings.get().ai.indexPaused)
    a.indexer.on('status', () => this.emit('status', this.status()))
    a.models.on('status', () => {
      this.emit('status', this.status())
      if (a.models.status().state === 'ready') void this.startAddOn(a)
    })
  }

  private addOnReady(name: AddOnName): boolean {
    return this.engine.running && !!this.addOns.get(name)?.loaded
  }

  get facesReady(): boolean {
    return this.addOnReady('faces')
  }

  get textReady(): boolean {
    return this.addOnReady('text')
  }

  /** Downloads the add-on's models if needed, loads them into the AI process, starts its indexer. */
  private async startAddOn(a: AddOn) {
    const ai = this.settings.get().ai
    if (!ai.enabled || !a.wanted() || !this.engine.running || a.loaded || a.starting || a.error) return
    a.starting = true
    try {
      await a.models.ensure()
      if (a.models.status().state !== 'ready' || !this.engine.running || !a.wanted()) return
      const t0 = Date.now()
      const gpu = this.useGpu()
      this.loadingOnGpu = gpu
      const kind = await a.load(a.models.dir, gpu)
      this.loadingOnGpu = false
      a.loaded = true
      this.track(`ai.${a.name}_started`, { engine: kind, ms: Date.now() - t0 })
      a.indexer.start()
    } catch (e) {
      if (this.closed) return // the app is quitting: no failure
      this.loadingOnGpu = false
      log.error(`${a.name} models could not start`, e)
      this.track(`ai.${a.name}_failed`)
      if (this.engine.running) a.error = a.failMessage
    } finally {
      a.starting = false
    }
    this.emit('status', this.status())
  }

  private startAddOns() {
    for (const a of this.addOns.values()) void this.startAddOn(a)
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

  /** Faces on: download and start the face models. Off: stop, and delete all face data. */
  setFaces(on: boolean) {
    this.settings.update({ ai: { faces: on } })
    this.track('ai.faces_changed', { on })
    const f = this.addOns.get('faces')
    if (on) {
      if (f) {
        f.error = null
        if (this.facesReady) f.indexer.start() // models still loaded: just look again
        else void this.startAddOn(f)
      }
    } else if (f) {
      f.indexer.stop()
      f.models.cancel()
      f.clear()
    }
    this.emit('status', this.status())
  }

  /**
   * Settings → Clear AI data. Indexing starts over if AI stays on.
   * With the model as well, AI turns off: otherwise the model would download again at once.
   */
  clearData(withModel: boolean) {
    const done = this.indexer?.status().done ?? 0
    this.indexer?.stop()
    for (const a of this.addOns.values()) a.indexer.stop()
    this.clearIndex?.()
    for (const a of this.addOns.values()) a.clear()
    if (withModel) {
      this.setEnabled(false)
      this.models.remove()
      for (const a of this.addOns.values()) a.models.remove()
    } else if (this.engine.running) {
      this.indexer?.start()
      for (const a of this.addOns.values()) if (a.loaded && a.wanted()) a.indexer.start()
    }
    this.track('ai.data_cleared', { items: done, model: withModel })
    this.emit('status', this.status())
  }

  setIndexPaused(paused: boolean) {
    this.settings.update({ ai: { indexPaused: paused } })
    this.indexer?.setPaused(paused)
    for (const a of this.addOns.values()) a.indexer.setPaused(paused)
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
      for (const a of this.addOns.values()) {
        a.models.cancel()
        a.indexer.stop()
        a.loaded = false
      }
      this.engine.stop()
      this.engineState = null
    }
    this.emit('status', this.status())
  }

  /**
   * Call when the app quits, before the library database closes: ends the AI process on purpose
   * (so it isn't taken for a crash) and stops the indexers for good. The user's settings stay.
   */
  close() {
    this.closed = true
    this.indexer?.close()
    for (const a of this.addOns.values()) {
      a.indexer.close()
      a.loaded = false
    }
    this.engine.stop()
    this.engineState = null
  }

  /** Tries again after an error: the download, or starting the AI. */
  retry() {
    if (!this.settings.get().ai.enabled) return
    this.restarts = 0
    this.engineError = null
    for (const a of this.addOns.values()) a.error = null
    this.emit('status', this.status()) // shows "Starting the AI…" at once
    void this.models.ensure().then(() => this.startEngine())
    this.startAddOns()
  }

  /** For indexing and search: embeddings of length 1, or an error if the AI isn't running. */
  embedImages(inputs: (string | Uint8Array)[]): Promise<Float32Array[]> {
    return this.engine.embedImages(inputs)
  }

  embedText(text: string): Promise<Float32Array> {
    return this.engine.embedText(text)
  }

  /** The faces in a photo (see AiEngine.findFaces), or an error if face recognition isn't running. */
  findFaces(img: RawImage): Promise<FoundFace[]> {
    if (!this.facesReady) return Promise.reject(new Error('face recognition is not running'))
    return this.engine.findFaces(img)
  }

  /** The text in a photo (see AiEngine.readText), or an error if the text models aren't running. */
  readText(img: RawImage): Promise<string> {
    if (!this.textReady) return Promise.reject(new Error('reading text is not running'))
    return this.engine.readText(img)
  }

  get ready(): boolean {
    return this.engine.running
  }

  private async startEngine() {
    if (this.closed) return
    const ai = this.settings.get().ai
    if (!ai.enabled || this.models.status().state !== 'ready' || this.engineState !== null || this.engineError) return
    this.engineState = 'starting'
    const attempt = ++this.startAttempt
    this.emit('status', this.status())
    try {
      const t0 = Date.now()
      const gpu = this.useGpu()
      this.loadingOnGpu = gpu
      const kind = await this.engine.start(this.models.dir, gpu)
      this.loadingOnGpu = false
      this.engineState = kind
      this.track('ai.engine_started', { engine: this.engineState, ms: Date.now() - t0 })
      log.info(`AI running on the ${this.engineState === 'gpu' ? 'graphics card' : 'processor'}`)
      this.indexer?.start()
      this.startAddOns()
    } catch (e) {
      // The process died and the exit handler already started again: leave that attempt alone.
      // Or the app is quitting, which is no failure.
      if (this.closed || attempt !== this.startAttempt) return
      this.loadingOnGpu = false
      log.error('AI could not start', e)
      this.track('ai.engine_failed')
      this.engine.stop()
      this.engineState = null
      if (this.settings.get().ai.enabled) this.engineError = "The AI couldn't start on this computer. Try again, or turn AI off."
    }
    this.emit('status', this.status())
  }

  /** Use the graphics card if one was found and it hasn't crashed the AI process. */
  private useGpu(): boolean {
    return this.settings.get().ai.gpuFound === true && !this.gpuCrashed
  }

  private fail(message: string) {
    this.engineError = message
    this.emit('status', this.status())
  }
}
