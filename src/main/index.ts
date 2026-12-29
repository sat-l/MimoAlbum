import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol, shell, utilityProcess } from 'electron'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import log from 'electron-log/main'
import type { AiDiskUsage } from '@shared/ai'
import { IPC, type AppInfo } from '@shared/ipc'
import { SettingsStore } from './settings-store'
import { initTelemetry } from './telemetry'
import { initCrashReporting } from './crash'
import { initAutoUpdates } from './updater'
import { LibraryDb } from './library/db'
import { Library } from './library/library'
import { Thumbnailer, ffmpegPath } from './thumbs/thumbnailer'
import { createHeicWorker } from './thumbs/heic'
import { NATIVE_IMAGE_EXTENSIONS, serveFile } from './media-server'
import { extensionOf } from '@shared/media'
import { cleanName, folderProblem, type AddFoldersResult, type LibraryFilter } from '@shared/library'
import { cleanQuery } from '@shared/query'
import { placeIndex } from './library/places'
import { AiController } from './ai/controller'
import { AiEngine } from './ai/engine'
import { Indexer } from './ai/indexer'
import { faceCrop } from './thumbs/face-crop'
import { SemanticIndex } from './ai/semantic-index'
import { ModelStore } from './ai/models'
import { activeFaceManifest, activeManifest, activeTextManifest } from './ai/manifest'
import { TextIndexer } from './ai/text-indexer'
import { FaceIndexer } from './ai/face-indexer'
import { FACE_IMAGE_SIZE } from '@shared/faces'

// Thumbnails are served to the UI from this custom scheme (must be registered before ready).
protocol.registerSchemesAsPrivileged([
  { scheme: 'mimo-thumb', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'mimo-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

// Tests point the app at a throwaway profile.
if (process.env.MIMO_USER_DATA_DIR) app.setPath('userData', process.env.MIMO_USER_DATA_DIR)

log.initialize()
const settings = new SettingsStore(app.getPath('userData'))
initCrashReporting(settings)
const telemetry = initTelemetry(settings, app.getVersion())
const library = new Library(new LibraryDb(join(app.getPath('userData'), 'library.db')), {
  watchDelayMs: Number(process.env.MIMO_WATCH_DELAY_MS) || undefined
})
// Place names from GPS, offline. Loaded after start-up so the window isn't kept waiting.
placeIndex()
  .then((places) => {
    const filled = library.db.setGeocoder((lat, lon) => places.nearest(lat, lon)?.label ?? null)
    if (filled) broadcast(IPC.libraryChanged)
  })
  .catch((e) => log.error('place names unavailable', e))

// AI: on by default only with a graphics card; the model downloads the first time AI is on.
const aiWorker = join(__dirname, 'ai-worker.js').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`)
const aiModels = new ModelStore(join(app.getPath('userData'), 'models'), activeManifest(), { fetch: (url, init) => net.fetch(String(url), init) })
const ai = new AiController(
  settings,
  aiModels,
  new AiEngine(() => {
    const proc = utilityProcess.fork(aiWorker, [], { serviceName: 'MimoAlbum AI', stdio: 'pipe' })
    // The AI process's own error output goes to the app log, so a crash leaves a trace.
    proc.stderr?.on('data', (d: Buffer) => log.warn(`[AI] ${d.toString().trimEnd()}`))
    proc.stdout?.on('data', (d: Buffer) => log.info(`[AI] ${d.toString().trimEnd()}`))
    return proc
  }),
  (name, props) => telemetry.track(name, props)
)
ai.on('status', (s) => broadcast(IPC.aiStatusChanged, s))

// The HEIC worker file sits next to this one; packaged apps keep it outside app.asar.
const heic = createHeicWorker(join(__dirname, 'heic-worker.js').replace(`app.asar${sep}`, `app.asar.unpacked${sep}`))
const thumbnailer = new Thumbnailer(join(app.getPath('userData'), 'thumbnails'), {
  ffmpeg: ffmpegPath(),
  decodeHeic: heic.decode
})

async function serveThumbnail(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const id = Number(url.pathname.slice(1))
  if (url.hostname === 'face') return serveFace(id)
  const src = Number.isInteger(id) ? library.db.thumbSource(id) : null
  const file = src ? await thumbnailer.get(src) : null
  if (!file) return new Response(null, { status: 404 })
  const res = await net.fetch(pathToFileURL(file).toString())
  return new Response(res.body, { headers: { 'content-type': 'image/webp', 'cache-control': 'max-age=31536000, immutable' } })
}

/** A face's picture: a square around it, cut from the photo's thumbnail. Only faces in the library, by id. */
async function serveFace(faceId: number): Promise<Response> {
  const face = Number.isInteger(faceId) ? library.db.faceBox(faceId) : null
  const file = face ? await thumbnailer.get(face.src) : null
  if (!face || !file) return new Response(null, { status: 404 })
  try {
    return new Response(await faceCrop(file, face), { headers: { 'content-type': 'image/webp', 'cache-control': 'no-cache' } })
  } catch {
    return new Response(null, { status: 404 })
  }
}

/** Full-size media for the viewer. Only items in the library can be served, by id. */
async function serveMedia(req: Request): Promise<Response> {
  const id = Number(new URL(req.url).pathname.slice(1))
  const src = Number.isInteger(id) ? library.db.thumbSource(id) : null
  if (!src) return new Response(null, { status: 404 })
  try {
    if (src.kind === 'video' || NATIVE_IMAGE_EXTENSIONS.has(extensionOf(src.path))) {
      return await serveFile(src.path, req.headers.get('range'))
    }
    const preview = await thumbnailer.get(src, 'preview')
    return preview ? await serveFile(preview, req.headers.get('range'), 'image/webp') : new Response(null, { status: 415 })
  } catch {
    return new Response(null, { status: 404 })
  }
}

const broadcast = (channel: string, ...args: unknown[]) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, ...args)
}
library.on('progress', (p) => broadcast(IPC.libraryProgress, p))
library.on('changed', () => broadcast(IPC.libraryChanged))

// AI index: embeds every item's thumbnail (videos: a few frames) in the background.
const manifest = activeManifest()
const semantic = manifest ? new SemanticIndex(library.db, `${manifest.id}@${manifest.version}`, (t) => ai.embedText(t)) : null
const indexer = manifest
  ? new Indexer({
    db: library.db,
    model: `${manifest.id}@${manifest.version}`,
    thumbnail: (src) => thumbnailer.get(src),
    videoFrames: (src, n) => thumbnailer.videoFrames(src, n),
    embed: (inputs) => ai.embedImages(inputs),
    ready: () => ai.ready,
    onSaved: (rows) => semantic?.add(rows),
    log
  })
  : null
// Load the search index once AI is ready, so the first search doesn't wait for it.
let warmed = false
let warmTimer: NodeJS.Timeout | undefined
ai.on('status', () => {
  if (warmed || !semantic || !ai.ready) return
  warmed = true
  warmTimer = setTimeout(() => semantic.size, 2000)
})
ai.setDataClearer(() => {
  library.db.clearEmbeddings()
  semantic?.reset()
})
if (indexer) {
  ai.setIndexer(indexer)
  library.on('changed', () => indexer.wake())
}

// Faces: found in a 1280 px rendering of each photo (kept in memory only), with their own models.
const faceManifest = activeFaceManifest()
const faceModels = faceManifest
  ? new ModelStore(join(app.getPath('userData'), 'face-models'), faceManifest, { fetch: (url, init) => net.fetch(String(url), init) })
  : null
const faceIndexer = faceModels && faceManifest
  ? new FaceIndexer({
    db: library.db,
    model: `${faceManifest.id}@${faceManifest.version}`,
    image: (src) => thumbnailer.rawImage(src, FACE_IMAGE_SIZE),
    find: (img) => ai.findFaces(img),
    ready: () => ai.facesReady,
    group: () => {
      if (library.db.groupFaces() > 0) broadcast(IPC.peopleChanged)
    },
    log
  })
  : null
if (faceModels && faceIndexer) {
  ai.setFaceSupport({
    models: faceModels,
    indexer: faceIndexer,
    clear: () => {
      library.db.clearFaces()
      broadcast(IPC.peopleChanged)
    }
  })
  library.on('changed', () => faceIndexer.wake())
}

// Text in photos: read from the same 1280 px rendering (kept in memory only), with its own models.
const textManifest = activeTextManifest()
const textModels = textManifest
  ? new ModelStore(join(app.getPath('userData'), 'text-models'), textManifest, { fetch: (url, init) => net.fetch(String(url), init) })
  : null
const textIndexer = textModels && textManifest
  ? new TextIndexer({
    db: library.db,
    model: `${textManifest.id}@${textManifest.version}`,
    image: (src) => thumbnailer.rawImage(src, FACE_IMAGE_SIZE),
    read: (img) => ai.readText(img),
    ready: () => ai.textReady,
    log
  })
  : null
if (textModels && textIndexer) {
  ai.setTextSupport({ models: textModels, indexer: textIndexer, clear: () => library.db.clearText() })
  library.on('changed', () => textIndexer.wake())
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 560,
    title: 'MimoAlbum',
    show: false,
    backgroundColor: '#111317',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win.show())
  // Open external links in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

ipcMain.handle(IPC.getSettings, () => settings.get())
ipcMain.handle(IPC.updateSettings, (_e, patch: unknown) => {
  // AI on/off goes through ai:set-enabled, which also starts or stops the download.
  const rest = typeof patch === 'object' && patch ? { ...(patch as Record<string, unknown>) } : {}
  delete rest.ai
  return settings.update(rest)
})
ipcMain.handle(IPC.aiStatus, () => ai.status())
ipcMain.handle(IPC.aiSetEnabled, (_e, on: unknown) => {
  if (typeof on === 'boolean') ai.setEnabled(on)
  return ai.status()
})
ipcMain.handle(IPC.aiRetry, () => ai.retry())
ipcMain.handle(IPC.aiSetIndexPaused, (_e, paused: unknown) => {
  if (typeof paused === 'boolean') ai.setIndexPaused(paused)
})
ipcMain.handle(IPC.aiSetFaces, (_e, on: unknown) => {
  if (typeof on === 'boolean') ai.setFaces(on)
  return ai.status()
})
ipcMain.handle(IPC.aiDiskUsage, (): AiDiskUsage => ({
  model: aiModels.diskBytes() + (faceModels?.diskBytes() ?? 0) + (textModels?.diskBytes() ?? 0),
  data: library.db.aiDataBytes()
}))
ipcMain.handle(IPC.copyText, (_e, text: unknown) => {
  if (typeof text === 'string' && text.length <= 100_000) clipboard.writeText(text)
})
ipcMain.handle(IPC.aiClearData, (_e, withModel: unknown) => {
  if (typeof withModel === 'boolean') ai.clearData(withModel)
  return ai.status()
})
ipcMain.handle(IPC.peopleList, () => library.db.people())
const personName = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, 200) : null)
ipcMain.handle(IPC.peopleRename, (_e, id: unknown, name: unknown) =>
  isId(id) && (name === null || typeof name === 'string') ? change(() => library.db.renamePerson(id, personName(name))) : null
)
ipcMain.handle(IPC.peopleMerge, (_e, into: unknown, from: unknown) => {
  if (isId(into)) change(() => library.db.mergePeople(into, toIds(from)))
})
ipcMain.handle(IPC.peopleRemove, (_e, personId: unknown, ids: unknown) => {
  if (isId(personId)) change(() => library.db.removeFromPerson(personId, toIds(ids)))
})
ipcMain.handle(IPC.peopleMove, (_e, personId: unknown, ids: unknown, name: unknown) => {
  const n = personName(name)
  return isId(personId) && n ? change(() => library.db.moveToPerson(personId, toIds(ids), n)) : null
})
ipcMain.on(IPC.aiActivity, () => {
  indexer?.activity()
  faceIndexer?.activity()
  textIndexer?.activity()
})
ipcMain.handle(IPC.getAppInfo, (): AppInfo => ({
  name: app.getName(),
  version: app.getVersion(),
  platform: process.platform
}))
ipcMain.on(IPC.trackEvent, (_e, name: unknown, props: unknown) => {
  if (typeof name === 'string') telemetry.track(name, typeof props === 'object' && props ? (props as Record<string, unknown>) : {})
})

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0
const clampInt = (v: unknown, min: number, max: number, fallback: number) =>
  Number.isInteger(v) ? Math.min(max, Math.max(min, v as number)) : fallback

ipcMain.handle(IPC.libraryFolders, () => library.folders())
ipcMain.handle(IPC.libraryAddFolder, async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  const opts: Electron.OpenDialogOptions = {
    title: 'Import folders of photos and videos',
    properties: ['openDirectory', 'multiSelections']
  }
  const res = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
  if (res.canceled || res.filePaths.length === 0) return null
  // Import each pick on its own: one bad folder must not stop the others.
  const failed: AddFoldersResult['failed'] = []
  for (const p of res.filePaths) {
    try {
      await library.addFolder(p)
    } catch (err) {
      log.warn('import failed', folderProblem(err))
      failed.push({ path: p, problem: folderProblem(err) })
    }
  }
  telemetry.track('library.folder_added', { count: res.filePaths.length - failed.length, failed: failed.length })
  return { folders: library.folders(), failed } satisfies AddFoldersResult
})
ipcMain.handle(IPC.libraryRemoveFolder, (_e, id: unknown) => {
  if (isId(id)) library.removeFolder(id)
  return library.folders()
})
ipcMain.handle(IPC.libraryStats, () => library.db.stats())
ipcMain.handle(IPC.libraryList, (_e, offset: unknown, limit: unknown) =>
  library.db.listMedia(clampInt(offset, 0, Number.MAX_SAFE_INTEGER, 0), clampInt(limit, 1, 1000, 200))
)
/** Validates a list of item ids from the UI (integers, no more than the library could hold). */
const toIds = (v: unknown): number[] => (Array.isArray(v) && v.length <= 1_000_000 ? v.filter(isId) : [])
const toFilter = (v: unknown): LibraryFilter => {
  const f = (typeof v === 'object' && v ? v : {}) as { type?: unknown; id?: unknown }
  if (f.type === 'favorites') return { type: 'favorites' }
  if ((f.type === 'album' || f.type === 'tag' || f.type === 'person') && isId(f.id)) return { type: f.type, id: f.id }
  return { type: 'all' }
}
/** Runs a change to albums/tags/favorites, then tells every window to refresh. */
const change = <T>(fn: () => T): T => {
  const result = fn()
  broadcast(IPC.libraryChanged)
  return result
}

ipcMain.handle(IPC.libraryTimeline, async (_e, filter: unknown, query: unknown) => {
  const f = toFilter(filter)
  // Named people in the text filter by person; the rest of the text is searched as usual.
  const q = library.db.withPeople(cleanQuery(query))
  // Search by meaning when AI is ready; otherwise (or if it fails) the classic word search.
  let score: ((id: number) => number | undefined) | null = null
  if (q.similarTo !== undefined) {
    score = semantic?.similarTo(q.similarTo) ?? null
  } else if (q.text && semantic && ai.ready) {
    score = await semantic.scorer(q.text).catch((err) => {
      log.warn('search by meaning failed', err)
      return null
    })
  }
  return library.db.searchPacked(f, q, score)
})
ipcMain.handle(IPC.libraryCameras, () => library.db.cameras())
ipcMain.handle(IPC.itemsFavorite, (_e, ids: unknown, fav: unknown) => change(() => library.db.setFavorite(toIds(ids), fav === true)))
ipcMain.handle(IPC.albumsList, () => library.db.albums())
ipcMain.handle(IPC.albumsCreate, (_e, name: unknown) => {
  const n = cleanName(name)
  return n ? change(() => library.db.createAlbum(n)) : null
})
ipcMain.handle(IPC.albumsRename, (_e, id: unknown, name: unknown) => {
  const n = cleanName(name)
  return isId(id) && n ? change(() => library.db.renameAlbum(id, n)) : false
})
ipcMain.handle(IPC.albumsDelete, (_e, id: unknown) => {
  if (isId(id)) change(() => library.db.deleteAlbum(id))
})
ipcMain.handle(IPC.albumsAdd, (_e, albumId: unknown, ids: unknown) => {
  if (isId(albumId)) change(() => library.db.addToAlbum(albumId, toIds(ids)))
})
ipcMain.handle(IPC.albumsRemove, (_e, albumId: unknown, ids: unknown) => {
  if (isId(albumId)) change(() => library.db.removeFromAlbum(albumId, toIds(ids)))
})
ipcMain.handle(IPC.tagsList, () => library.db.tags())
ipcMain.handle(IPC.tagsAdd, (_e, ids: unknown, name: unknown) => {
  const n = cleanName(name, 50)
  return n ? change(() => library.db.addTag(toIds(ids), n)) : null
})
ipcMain.handle(IPC.tagsRemove, (_e, ids: unknown, tagId: unknown) => {
  if (isId(tagId)) change(() => library.db.removeTag(toIds(ids), tagId))
})
ipcMain.handle(IPC.libraryItem, (_e, id: unknown) => (isId(id) ? library.db.detail(id) : null))
ipcMain.handle(IPC.libraryShowInFolder, (_e, id: unknown) => {
  const src = isId(id) ? library.db.thumbSource(id) : null
  if (src) shell.showItemInFolder(src.path)
})
ipcMain.handle(IPC.libraryCancel, () => library.cancel())
ipcMain.handle(IPC.libraryRescan, () => library.rescan())

app.whenReady().then(() => {
  protocol.handle('mimo-thumb', serveThumbnail)
  protocol.handle('mimo-media', serveMedia)
  createWindow()
  library.start()
  telemetry.track('app.started')
  initAutoUpdates(settings)
  // Tests can pretend there is (1) or isn't (0) a graphics card.
  const fakeGpu = process.env.MIMO_TEST_GPU
  const gpuInfo = fakeGpu ? Promise.resolve({ gpuDevice: fakeGpu === '1' ? [{ vendorId: 0x10de, deviceId: 1 }] : [] }) : app.getGPUInfo('basic')
  gpuInfo.then((info) => ai.start(info)).catch((e) => {
    log.warn('graphics card check failed', e)
    ai.start(null)
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  // Everything that reads the library stops before its database closes.
  clearTimeout(warmTimer)
  ai.close()
  heic.close()
  library.close()
  library.db.close()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
