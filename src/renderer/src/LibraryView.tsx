import type { LibraryState } from './useLibrary'
import { useState } from 'react'
import { PhotoGrid } from './PhotoGrid'
import { Viewer } from './Viewer'

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

export function LibraryView({ lib }: { lib: LibraryState }) {
  const { stats, progress, loaded, timeline } = lib
  const total = stats.photos + stats.videos
  const [open, setOpen] = useState<number | null>(null)

  return (
    <section className="library">
      {progress && <ScanBar lib={lib} />}
      {!loaded ? null : total === 0 && !progress ? (
        <div className="empty" data-testid="library-empty">
          <h1>Your library is empty</h1>
          <p>Import a folder of photos and videos to get started. Your files stay where they are.</p>
          <button className="primary" onClick={lib.addFolder} data-testid="import-folder">
            Import folder…
          </button>
        </div>
      ) : (
        <>
          <header className="library-header">
            <h1>Library</h1>
            <span className="muted" data-testid="library-count" data-total={total}>
              {plural(stats.photos, 'photo')} · {plural(stats.videos, 'video')}
            </span>
            <button onClick={lib.addFolder} data-testid="import-folder">
              Import folder…
            </button>
          </header>
          <PhotoGrid items={timeline} onOpen={setOpen} />
          {open !== null && timeline[open] && (
            <Viewer items={timeline} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />
          )}
        </>
      )}
    </section>
  )
}

function ScanBar({ lib }: { lib: LibraryState }) {
  const p = lib.progress!
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0
  return (
    <div className="scanbar" role="status" data-testid="scan-progress">
      <span>
        {p.phase === 'discovering' ? 'Looking for photos and videos…' : `Reading ${p.done.toLocaleString()} of ${p.total.toLocaleString()}`}
      </span>
      <progress max={100} value={p.phase === 'discovering' ? undefined : pct} />
      <button onClick={() => lib.cancel()} data-testid="scan-cancel">
        Cancel
      </button>
    </div>
  )
}
