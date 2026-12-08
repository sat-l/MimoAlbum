// The AI process (Electron utility process): runs the model away from the app, so heavy work
// never blocks the window and a crash in the AI runtime can't take the app down.
import { EngineCore } from './engine-core'

const core = new EngineCore()
process.on('uncaughtException', (e) => console.error('uncaught', e))
process.on('unhandledRejection', (e) => console.error('unhandled', e))
process.parentPort.on('message', async (e) => {
  process.parentPort.postMessage(await core.handle(e.data))
})
