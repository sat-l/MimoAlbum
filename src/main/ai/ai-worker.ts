// The AI process (Electron utility process): runs the model away from the app, so heavy work
// never blocks the window and a crash in the AI runtime can't take the app down.
import { EngineCore } from './engine-core'

const core = new EngineCore()
process.on('uncaughtException', (e) => console.error('uncaught', e))
process.on('unhandledRejection', (e) => console.error('unhandled', e))
// Tests: die like a native crash in the graphics card driver when asked to load on the card (#52).
const crashOnGpu = process.env.MIMO_TEST_AI_CRASH_ON_GPU === '1'
process.parentPort.on('message', async (e) => {
  if (crashOnGpu && e.data?.op === 'load' && e.data?.gpu === true) process.abort()
  process.parentPort.postMessage(await core.handle(e.data))
})
