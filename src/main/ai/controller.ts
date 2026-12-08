import { EventEmitter } from 'node:events'
import { hasUsableGpu, type AiStatus } from '@shared/ai'
import type { SettingsStore } from '../settings-store'
import type { ModelStore } from './models'

/**
 * Owns the AI on/off decision and the model download. Emits 'status' with an AiStatus.
 * - First launch: AI is on if a usable graphics card is found, otherwise off.
 * - After that, the user's choice always wins.
 */
export class AiController extends EventEmitter {
  constructor(
    private readonly settings: SettingsStore,
    private readonly models: ModelStore
  ) {
    super()
    models.on('status', () => this.emit('status', this.status()))
  }

  status(): AiStatus {
    const { enabled, gpuFound } = this.settings.get().ai
    const model = this.models.status()
    return { ...model, enabled: enabled === true, gpuFound, state: enabled ? model.state : 'off' }
  }

  /** Call once the app is ready, with app.getGPUInfo('basic'). */
  start(gpuInfo: unknown) {
    const ai = this.settings.get().ai
    if (ai.enabled === null) {
      const gpu = hasUsableGpu(gpuInfo)
      this.settings.update({ ai: { enabled: gpu, gpuFound: gpu } })
    }
    this.emit('status', this.status())
    if (this.settings.get().ai.enabled) void this.models.ensure()
  }

  setEnabled(on: boolean) {
    this.settings.update({ ai: { enabled: on } })
    if (on) void this.models.ensure()
    else this.models.cancel()
    this.emit('status', this.status())
  }

  /** Tries the download again after an error. */
  retry() {
    if (this.settings.get().ai.enabled) void this.models.ensure()
  }
}
