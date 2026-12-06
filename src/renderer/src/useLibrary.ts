import { useCallback, useEffect, useState } from 'react'
import type { LibraryFolder, LibraryStats, ScanProgress, TimelineEntry } from '@shared/library'

/** Live library state: folders, counts and the current scan, kept up to date by events from main. */
export function useLibrary() {
  const [folders, setFolders] = useState<LibraryFolder[]>([])
  const [stats, setStats] = useState<LibraryStats>({ photos: 0, videos: 0, folders: 0 })
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [timeline, setTimeline] = useState<TimelineEntry[]>([])

  const refresh = useCallback(async () => {
    const [f, s, t] = await Promise.all([window.mimo.library.folders(), window.mimo.library.stats(), window.mimo.library.timeline()])
    setFolders(f)
    setStats(s)
    setTimeline(t)
    setLoaded(true)
  }, [])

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

  const addFolder = useCallback(async () => {
    const f = await window.mimo.library.addFolder()
    if (f) setFolders(f)
  }, [])

  const removeFolder = useCallback(async (id: number) => {
    setFolders(await window.mimo.library.removeFolder(id))
    refresh()
  }, [refresh])

  return { folders, stats, progress, loaded, timeline, addFolder, removeFolder, cancel: window.mimo.library.cancelScan, refresh }
}

export type LibraryState = ReturnType<typeof useLibrary>
