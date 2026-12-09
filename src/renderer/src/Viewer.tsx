import { useCallback, useEffect, useRef, useState } from 'react'
import { userActive } from './ai-activity'
import { mediaUrl } from '@shared/ipc'
import type { MediaDetail, TimelineEntry } from '@shared/library'
import { formatDuration } from './grid-layout'
import { FIT, formatBytes, formatCaptured, formatCoords, panBy, swipeDirection, zoomAt, type ZoomState } from './viewer-math'

interface Props {
  items: TimelineEntry[]
  index: number
  onIndex: (i: number) => void
  onClose: () => void
  /** Shows photos that look like this one (only when AI is on). */
  onFindSimilar?: (id: number) => void
}

/** Full-window viewer: arrows/swipe to move, Esc to close, wheel/double-click to zoom, drag to pan. */
export function Viewer({ items, index, onIndex, onClose, onFindSimilar }: Props) {
  useEffect(userActive, [index])
  const item = items[index]
  const [id, kind] = item ?? [0, 'p']
  const [detail, setDetail] = useState<MediaDetail | null>(null)
  const [showInfo, setShowInfo] = useState(false)
  const [zoom, setZoom] = useState<ZoomState>(FIT)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const stage = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const drag = useRef<{ x: number; y: number; startX: number; startY: number; type: string } | null>(null)

  const go = useCallback((delta: number) => {
    const next = index + delta
    if (next >= 0 && next < items.length) onIndex(next)
  }, [index, items.length, onIndex])

  // Reset per item and load its details.
  useEffect(() => {
    setZoom(FIT)
    setStatus('loading')
    setDetail(null)
    let live = true
    const load = () => window.mimo.library.item(id).then((d) => live && setDetail(d))
    load()
    const off = window.mimo.library.onChanged(load) // favorite/tag/album edits
    // Warm up the neighbours so arrow keys feel instant.
    for (const n of [items[index + 1], items[index - 1]]) if (n && n[1] === 'p') new Image().src = mediaUrl(n[0])
    return () => {
      live = false
      off()
    }
  }, [id, index, items])

  const toggleFavorite = useCallback(() => {
    // Ignore until this item's details are loaded, so F never acts on the previous item.
    if (detail && detail.id === id) window.mimo.library.setFavorite([detail.id], !detail.favorite)
  }, [detail, id])

  const size = () => ({ w: stage.current?.clientWidth ?? 1, h: stage.current?.clientHeight ?? 1 })
  const zoomBy = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const el = stage.current
    if (!el || kind !== 'p') return
    const r = el.getBoundingClientRect()
    const px = clientX === undefined ? 0 : clientX - r.left - r.width / 2
    const py = clientY === undefined ? 0 : clientY - r.top - r.height / 2
    setZoom((z) => zoomAt(z, factor, px, py, r.width, r.height))
  }, [kind])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
      else if (e.target instanceof HTMLInputElement) return // typing a tag
      else if (e.key === 'i') setShowInfo((v) => !v)
      else if (e.key === 'f') toggleFavorite()
      else if (e.key === '+' || e.key === '=') zoomBy(1.5)
      else if (e.key === '-') zoomBy(1 / 1.5)
      else if (e.key === '0') setZoom(FIT)
      else if (e.key === ' ' && video.current) {
        e.preventDefault()
        if (video.current.paused) video.current.play()
        else video.current.pause()
      } else return
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, onClose, zoomBy, toggleFavorite])

  // Wheel zoom needs a non-passive listener to stop the page scrolling.
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (kind !== 'p') return
      e.preventDefault()
      zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX, e.clientY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [kind, zoomBy])

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button, video')) return
    drag.current = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, type: e.pointerType }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || zoom.scale <= 1) return
    const { w, h } = size()
    setZoom((z) => panBy(z, e.clientX - d.x, e.clientY - d.y, w, h))
    d.x = e.clientX
    d.y = e.clientY
  }
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    if (!d || zoom.scale > 1) return
    const dir = swipeDirection(e.clientX - d.startX, e.clientY - d.startY)
    if (dir) go(dir)
  }

  if (!item) return null
  const transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`

  return (
    <div className="viewer" role="dialog" aria-label="Viewer" data-testid="viewer" data-id={id}>
      <div className="viewer-top">
        <span className="viewer-count" data-testid="viewer-position">{index + 1} / {items.length}</span>
        <span className="viewer-name">{detail?.name}</span>
        <button
          onClick={toggleFavorite}
          disabled={detail?.id !== id}
          aria-pressed={!!detail?.favorite}
          className={detail?.favorite ? 'fav-on' : ''}
          title={detail?.favorite ? 'Remove from favorites (F)' : 'Add to favorites (F)'}
          data-testid="viewer-favorite"
        >
          {detail?.favorite ? '♥' : '♡'}
        </button>
        {onFindSimilar && (
          <button onClick={() => onFindSimilar(id)} title="Find photos that look like this one" data-testid="viewer-find-similar">Find similar</button>
        )}
        <button onClick={() => setShowInfo((v) => !v)} aria-pressed={showInfo} title="Info (I)" data-testid="viewer-info-toggle">ⓘ</button>
        <button onClick={onClose} title="Close (Esc)" aria-label="Close" data-testid="viewer-close">✕</button>
      </div>
      <div className="viewer-body">
        <div
          className={`viewer-stage ${zoom.scale > 1 ? 'zoomed' : ''}`}
          ref={stage}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onDoubleClick={(e) => (zoom.scale > 1 ? setZoom(FIT) : zoomBy(2.5, e.clientX, e.clientY))}
          data-testid="viewer-stage"
          data-scale={zoom.scale.toFixed(2)}
        >
          {kind === 'p' ? (
            <img
              key={id}
              src={mediaUrl(id)}
              alt={detail?.name ?? ''}
              draggable={false}
              style={{ transform }}
              onLoad={() => setStatus('ready')}
              onError={() => setStatus('error')}
              data-testid="viewer-image"
            />
          ) : (
            <video
              key={id}
              ref={video}
              src={mediaUrl(id)}
              controls
              autoPlay
              onLoadedMetadata={() => setStatus('ready')}
              onError={() => setStatus('error')}
              data-testid="viewer-video"
            />
          )}
          {status === 'loading' && <div className="viewer-msg">Loading…</div>}
          {status === 'error' && (
            <div className="viewer-msg" data-testid="viewer-error">
              {kind === 'v' ? "This video's format can't be played yet." : "This photo can't be displayed."}
            </div>
          )}
          {index > 0 && <button className="viewer-nav prev" onClick={() => go(-1)} aria-label="Previous" data-testid="viewer-prev">‹</button>}
          {index < items.length - 1 && <button className="viewer-nav next" onClick={() => go(1)} aria-label="Next" data-testid="viewer-next">›</button>}
        </div>
        {showInfo && detail && <InfoPanel detail={detail} />}
      </div>
    </div>
  )
}

function InfoPanel({ detail: d }: { detail: MediaDetail }) {
  const camera = [d.make, d.model && d.make && d.model.startsWith(d.make) ? d.model.slice(d.make.length).trim() : d.model]
    .filter(Boolean)
    .join(' ')
  return (
    <aside className="viewer-info" data-testid="viewer-info">
      <h2>Info</h2>
      <dl>
        <dt>Taken</dt>
        <dd data-testid="info-date">
          {formatCaptured(d.capturedAt, d.hasTimeZone)}
          {d.capturedAtSource === 'file' && <span className="muted"> (file date; no capture date in this file)</span>}
        </dd>
        {camera && (<><dt>Camera</dt><dd data-testid="info-camera">{camera}</dd></>)}
        {d.place && (<><dt>Near</dt><dd data-testid="info-place-name">{d.place}</dd></>)}
        {d.gps && (<><dt>Place</dt><dd data-testid="info-place">{formatCoords(d.gps.lat, d.gps.lon)}</dd></>)}
        {d.width && d.height && (<><dt>Size</dt><dd data-testid="info-size">{d.width} × {d.height} · {formatBytes(d.size)}</dd></>)}
        {d.durationSec !== null && (<><dt>Length</dt><dd>{formatDuration(d.durationSec)}</dd></>)}
        <dt>File</dt>
        <dd className="info-file" title={d.folder} data-testid="info-file">{d.name}</dd>
      </dl>
      <h3>Tags</h3>
      <div className="tag-chips" data-testid="info-tags">
        {d.tags.map((t) => (
          <span key={t.id} className="chip" data-testid="info-tag">
            {t.name}
            <button onClick={() => window.mimo.tags.remove([d.id], t.id)} aria-label={`Remove tag ${t.name}`}>×</button>
          </span>
        ))}
        <TagInput id={d.id} />
      </div>
      {d.text && <PhotoText text={d.text} />}
      {d.albums.length > 0 && (
        <>
          <h3>In albums</h3>
          <ul className="info-albums" data-testid="info-albums">
            {d.albums.map((a) => <li key={a.id}>{a.name}</li>)}
          </ul>
        </>
      )}
      <button onClick={() => window.mimo.library.showInFolder(d.id)} data-testid="info-show-in-folder">Show in folder</button>
    </aside>
  )
}

/** Text AI read in the photo, with a button to copy it. */
function PhotoText({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => setCopied(false), [text])
  return (
    <>
      <h3>Text in photo</h3>
      <p className="info-text" data-testid="info-text">{text}</p>
      <button
        onClick={async () => {
          await window.mimo.copyText(text)
          setCopied(true)
        }}
        data-testid="info-text-copy"
      >
        {copied ? 'Copied' : 'Copy text'}
      </button>
    </>
  )
}

function TagInput({ id }: { id: number }) {
  const [value, setValue] = useState('')
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        if (await window.mimo.tags.add([id], value)) setValue('')
      }}
    >
      <input
        className="tag-input"
        placeholder="Add tag…"
        value={value}
        maxLength={50}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && (e.currentTarget.blur(), e.stopPropagation())}
        data-testid="info-tag-input"
      />
    </form>
  )
}
