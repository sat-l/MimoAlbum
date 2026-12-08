import { useCallback, useEffect, useRef, useState } from 'react'
import type { AddFoldersResult, Album, LibraryFilter, LibraryFolder, LibraryStats, Person, ScanProgress, Tag, TimelineEntry } from '@shared/library'
import { unpackTimeline } from '@shared/library'
import type { Camera, LibraryQuery } from '@shared/query'

/** Live library state for the current view, kept up to date by events from main. */
export function useLibrary(filter: LibraryFilter, query: LibraryQuery = {}) {
  const [folders, setFolders] = useState<LibraryFolder[]>([])
  const [stats, setStats] = useState<LibraryStats>({ photos: 0, videos: 0, folders: 0 })
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [timeline, setTimeline] = useState<TimelineEntry[]>([])
  /** The results are a search by meaning, best match first. */
  const [ranked, setRanked] = useState(false)
  const [albums, setAlbums] = useState<Album[]>([])
  const [tags, setTags] = useState<Tag[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [cameras, setCameras] = useState<Camera[]>([])
  /** How long the last timeline query took, end to end (for the speed test and diagnostics). */
  const [queryMs, setQueryMs] = useState<{ ms: number; seq: number } | null>(null)
  const filterKey = JSON.stringify([filter, query])
  const seq = useRef(0)

  const refresh = useCallback(async () => {
    const [f, q] = JSON.parse(filterKey) as [LibraryFilter, LibraryQuery]
    const mine = ++seq.current
    const t0 = performance.now()
    // The timeline goes first: main answers requests in order, so it doesn't wait behind the others.
    const [t, fo, s, a, tg, c] = await Promise.all([
      window.mimo.library.timeline(f, q).then((packed) => {
        const r = { items: unpackTimeline(packed), ranked: !!packed.ranked }
        setQueryMs({ ms: Math.round(performance.now() - t0), seq: mine })
        return r
      }),
      window.mimo.library.folders(),
      window.mimo.library.stats(),
      window.mimo.albums.list(),
      window.mimo.tags.list(),
      window.mimo.library.cameras()
    ])
    if (mine !== seq.current) return // a newer search is on its way: don't show stale results
    setCameras(c)
    setFolders(fo)
    setStats(s)
    setTimeline(t.items)
    setRanked(t.ranked)
    setAlbums(a)
    setTags(tg)
    setLoaded(true)
  }, [filterKey])

  // People change as faces are found in the background: reload them (and a person's photos) then.
  useEffect(() => {
    const load = () => window.mimo.people.list().then(setPeople)
    load()
    const offLibrary = window.mimo.library.onChanged(load)
    const offPeople = window.mimo.people.onChanged(() => {
      load()
      if (filterKey.includes('"person"')) refresh()
    })
    return () => {
      offLibrary()
      offPeople()
    }
  }, [refresh, filterKey])

  useEffect(() => {
    refresh()
    const offChanged = window.mimo.library.onChanged(refresh)
    let lastRefresh = 0
    const offProgress = window.mimo.library.onProgress((p) => {
      setProgress(p.phase === 'discovering' || p.phase === 'reading' ? p : null)
      // Show the library growing during a long import, at most every 2 seconds.
      if (p.phase === 'reading' && Date.now() - lastRefresh > 2000) {
        lastRefresh = Date.now()
        refresh()
      }
    })
    return () => {
      offChanged()
      offProgress()
    }
  }, [refresh])

  /** Folders from the last "Import folder…" that couldn't be imported, until dismissed. */
  const [importFailures, setImportFailures] = useState<AddFoldersResult['failed']>([])
  const addFolder = useCallback(async () => {
    const r = await window.mimo.library.addFolder()
    if (!r) return
    setFolders(r.folders)
    setImportFailures(r.failed)
  }, [])
  const dismissImportFailures = useCallback(() => setImportFailures([]), [])

  const removeFolder = useCallback(async (id: number) => {
    setFolders(await window.mimo.library.removeFolder(id))
    refresh()
  }, [refresh])

  return { folders, stats, progress, loaded, timeline, ranked, albums, tags, people, cameras, queryMs, importFailures, dismissImportFailures, addFolder, removeFolder, cancel: window.mimo.library.cancelScan, refresh }
}

export type LibraryState = ReturnType<typeof useLibrary>
