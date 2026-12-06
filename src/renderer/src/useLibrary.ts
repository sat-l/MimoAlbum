import { useCallback, useEffect, useState } from 'react'
import type { LibraryFolder, LibraryStats, ScanProgress } from '@shared/library'

/** Live library state: folders, counts and the current scan, kept up to date by events from main. */
export function useLibrary() {
  const [folders, setFolders] = useState<LibraryFolder[]>([])
  const [stats, setStats] = useState<LibraryStats>({ photos: 0, videos: 0, folders: 0 })
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [loaded, setLoaded] = useState(false)

  const refresh = useCallback(async () => {
    const [f, s] = await Promise.all([window.mimo.library.folders(), window.mimo.library.stats()])
    setFolders(f)
    setStats(s)
    setLoaded(true)
  }, [])

  useEffect(() => {
    refresh()
    const offChanged = window.mimo.library.onChanged(refresh)
    let lastRefresh = 0
    const offProgress = window.mimo.library.onProgress((p) => {
      setProgress(p.phase === 'discovering' || p.phase === 'reading' ? p : null)
      // Show counts growing during a long import, at most once a second.
      if (p.phase === 'reading' && Date.now() - lastRefresh > 1000) {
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

  return { folders, stats, progress, loaded, addFolder, removeFolder, cancel: window.mimo.library.cancelScan, refresh }
}

export type LibraryState = ReturnType<typeof useLibrary>
