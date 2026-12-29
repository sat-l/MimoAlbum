import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AiController } from '../../src/main/ai/controller'
import { AiEngine, type EngineProcess } from '../../src/main/ai/engine'
import type { EngineReply } from '../../src/main/ai/engine-core'
import { Indexer } from '../../src/main/ai/indexer'
import type { ModelStore } from '../../src/main/ai/models'
import { TextIndexer } from '../../src/main/ai/text-indexer'
import { LibraryDb } from '../../src/main/library/db'
import { SettingsStore } from '../../src/main/settings-store'

/** A stand-in AI process. Like the real one, 'exit' comes a moment after it is killed. */
class FakeProcess extends EventEmitter implements EngineProcess {
  constructor(private readonly answers: boolean) {
    super()
  }
  postMessage(m: unknown) {
    if (this.answers) setImmediate(() => this.emit('message', { id: (m as { id: number }).id, ok: true, result: 'cpu' } as EngineReply))
  }
  kill() {
    setImmediate(() => this.emit('exit', 0))
    return true
  }
}

/** Models that are already downloaded. */
class ReadyModels extends EventEmitter {
  dir = 'models'
  status() {
    return { state: 'ready' as const, total: 1 }
  }
  async ensure() {}
}

const settle = () => new Promise((r) => setTimeout(r, 30))

describe('quitting while AI is running (#58)', () => {
  let dir: string
  let db: LibraryDb
  let procs: FakeProcess[]
  let events: string[]

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mimo-quit-'))
    db = new LibraryDb(':memory:')
    procs = []
    events = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function setup(answers = true) {
    const settings = new SettingsStore(dir)
    settings.update({ ai: { enabled: true, gpuFound: false } })
    const engine = new AiEngine(() => {
      const p = new FakeProcess(answers)
      procs.push(p)
      return p
    })
    const models = () => new ReadyModels() as unknown as ModelStore
    const ai = new AiController(settings, models(), engine, (name) => events.push(name))
    const indexer = new Indexer({
      db, model: 'm@1', ready: () => ai.ready,
      thumbnail: async () => null, videoFrames: async () => [], embed: async () => []
    })
    const text = new TextIndexer({ db, model: 't@1', ready: () => ai.textReady, image: async () => null, read: async () => '' })
    ai.setIndexer(indexer)
    ai.setTextSupport({ models: models(), indexer: text, clear: () => {} })
    ai.start(null)
    return { ai, indexer, text }
  }

  it('leaves the closed library alone and does not start the AI again', async () => {
    const { ai, indexer, text } = setup()
    await settle()
    expect(ai.ready && ai.textReady).toBe(true)

    ai.close()
    db.close()
    procs[0].emit('exit', 0) // the process ends after the library closed
    // A folder scan cancelled by quitting still says the library changed.
    indexer.wake()
    text.wake()
    ai.retry()
    await settle()

    expect(procs).toHaveLength(1)
    expect(ai.ready).toBe(false)
    expect(indexer.status().running || text.status().running).toBe(false)
  })

  it('does not count quitting while the AI loads as a failure', async () => {
    const { ai } = setup(false)
    await settle()
    ai.close()
    db.close()
    await settle()
    expect(procs).toHaveLength(1)
    expect(events).not.toContain('ai.engine_failed')
    expect(ai.status().state).not.toBe('error')
  })

  it('still starts the AI again when its process crashes while the app is open', async () => {
    const { ai } = setup()
    await settle()
    procs[0].emit('exit', 1)
    await settle()
    expect(procs).toHaveLength(2)
    expect(ai.ready).toBe(true)
    ai.close()
    db.close()
  })
})
