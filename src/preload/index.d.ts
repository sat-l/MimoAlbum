import type { MimoApi } from '../shared/ipc'

declare global {
  interface Window {
    mimo: MimoApi
  }
}
