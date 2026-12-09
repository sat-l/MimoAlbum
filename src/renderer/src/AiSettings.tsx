import { useEffect, useState } from 'react'
import { useAiStatus } from './useAiStatus'
import { aiReason, formatBytes, type AiDiskUsage, type AiStatus } from '@shared/ai'

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`

function modelText(s: AiStatus): string {
  switch (s.state) {
    case 'off': return ''
    case 'unavailable': return 'AI search arrives in a coming update.'
    case 'missing': return 'The AI model will download soon.'
    case 'downloading': return `Downloading the AI model: ${mb(s.received)} of ${mb(s.total)}. Only the model is downloaded; nothing is sent.`
    case 'ready':
      if (s.engine === 'gpu') return 'AI is ready, running on your graphics card.'
      if (s.engine === 'cpu') return 'AI is ready, running on the processor.'
      return 'Starting the AI…'
    case 'error': return s.error ?? "The AI model couldn't be downloaded."
  }
}

const count = (n: number) => n.toLocaleString('en-US')

function IndexProgress({ index }: { index: NonNullable<AiStatus['index']> }) {
  const complete = index.done >= index.total
  return (
    <p className="muted" data-testid="ai-index" data-done={index.done} data-total={index.total} data-paused={index.paused ? '1' : '0'}>
      {complete
        ? `All ${count(index.total)} photos and videos are indexed for search${index.paused ? ' (new ones wait while indexing is paused)' : ''}.`
        : `${index.paused ? 'Indexing paused' : 'Indexing'}: ${count(index.done)} of ${count(index.total)} photos and videos.`}{' '}
      <button data-testid="ai-index-pause" onClick={() => window.mimo.ai.setIndexPaused(!index.paused)}>
        {index.paused ? 'Resume indexing' : 'Pause indexing'}
      </button>
      {!complete && <progress max={index.total} value={index.done} />}
    </p>
  )
}

/** Text models download and reading text in photos. */
function TextProgress({ t }: { t: NonNullable<AiStatus['textStatus']> }) {
  let text: string
  if (t.state === 'downloading') text = `Downloading the text-reading models: ${mb(t.received)} of ${mb(t.total)}.`
  else if (t.state === 'error') text = t.error ?? "Reading text in photos couldn't start."
  else if (!t.loaded || !t.index) text = 'Starting to read text in photos…'
  else {
    const { done, total, found = 0 } = t.index
    const withText = `text in ${count(found)}`
    text = done >= total
      ? `All ${count(total)} photos read for text: ${withText}.`
      : `${t.index.paused ? 'Paused' : 'Reading text in photos'}: ${count(done)} of ${count(total)}, ${withText}.`
  }
  return (
    <p className="muted" data-testid="ai-text-status" data-state={t.state} data-loaded={t.loaded ? '1' : '0'}
      data-done={t.index?.done ?? ''} data-total={t.index?.total ?? ''} data-found={t.index?.found ?? ''}>
      {text}
      {t.state === 'error' && (
        <>
          {' '}
          <button data-testid="ai-text-retry" onClick={() => window.mimo.ai.retry()}>Try again</button>
        </>
      )}
      {t.state === 'downloading' && t.total > 0 && <progress max={t.total} value={t.received} />}
      {t.index && t.index.done < t.index.total && <progress max={t.index.total} value={t.index.done} />}
    </p>
  )
}

/** Face models download and face indexing, under the faces switch. */
function FaceProgress({ f }: { f: NonNullable<AiStatus['faceStatus']> }) {
  let text: string
  if (f.state === 'downloading') text = `Downloading the face models: ${mb(f.received)} of ${mb(f.total)}.`
  else if (f.state === 'error') text = f.error ?? "Face recognition couldn't start."
  else if (!f.loaded || !f.index) text = 'Starting face recognition…'
  else {
    const { done, total, found = 0 } = f.index
    const faces = `${count(found)} face${found === 1 ? '' : 's'} found`
    text = done >= total
      ? `All ${count(total)} photos looked at for faces: ${faces}.`
      : `${f.index.paused ? 'Paused' : 'Looking for faces'}: ${count(done)} of ${count(total)} photos, ${faces}.`
  }
  return (
    <p className="muted" data-testid="ai-faces-status" data-state={f.state} data-loaded={f.loaded ? '1' : '0'}
      data-done={f.index?.done ?? ''} data-total={f.index?.total ?? ''} data-found={f.index?.found ?? ''}>
      {text}
      {f.state === 'error' && (
        <>
          {' '}
          <button data-testid="ai-faces-retry" onClick={() => window.mimo.ai.retry()}>Try again</button>
        </>
      )}
      {f.state === 'downloading' && f.total > 0 && <progress max={f.total} value={f.received} />}
      {f.index && f.index.done < f.index.total && <progress max={f.index.total} value={f.index.done} />}
    </p>
  )
}

/** Disk space used by AI, with a way to free it. */
function AiData({ status, onStatus }: { status: AiStatus; onStatus: (s: AiStatus) => void }) {
  const [usage, setUsage] = useState<AiDiskUsage | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [withModel, setWithModel] = useState(false)
  // Look again when the download or indexing moves on (cheap: a folder listing and one query).
  const f = status.faceStatus
  const t = status.textStatus
  const tick = `${status.state}|${status.index?.done ?? ''}|${Math.round(status.received / 5e6)}|${f?.state ?? ''}|${f?.index?.done ?? ''}|${status.faces}|${t?.state ?? ''}|${t?.index?.done ?? ''}`
  useEffect(() => {
    window.mimo.ai.diskUsage().then(setUsage)
  }, [tick])

  if (!usage) return null
  const total = usage.model + usage.data
  return (
    <>
      <p className="muted" data-testid="ai-disk" data-model={usage.model} data-data={usage.data}>
        {total === 0
          ? 'AI uses no disk space yet.'
          : `AI uses ${formatBytes(total)} on this computer: the model ${formatBytes(usage.model)}, what it learned about your photos ${formatBytes(usage.data)}.`}{' '}
        {!confirming && total > 0 && (
          <button data-testid="ai-clear" onClick={() => setConfirming(true)}>Clear AI data…</button>
        )}
      </p>
      {confirming && (
        <div className="confirm" data-testid="ai-clear-confirm-box">
          <p>
            Delete the search index, faces and text AI found? Your photos aren't touched.
            {status.enabled && ' AI will learn your photos again in the background.'}
          </p>
          <label>
            <input type="checkbox" data-testid="ai-clear-model" checked={withModel} onChange={(e) => setWithModel(e.target.checked)} />
            Also delete the AI model ({formatBytes(usage.model)}). AI turns off; turning it on downloads the model again.
          </label>
          <div className="confirm-actions">
            <button
              className="danger"
              data-testid="ai-clear-confirm"
              onClick={async () => {
                onStatus(await window.mimo.ai.clearData(withModel))
                setConfirming(false)
                setWithModel(false)
                setUsage(await window.mimo.ai.diskUsage())
              }}
            >
              Clear AI data
            </button>
            <button data-testid="ai-clear-cancel" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
    </>
  )
}

/** Settings → AI: on/off and why, faces, the model download, indexing, and disk space. */
export function AiSettings() {
  const [status, setStatus] = useAiStatus()

  if (!status) return null
  const text = modelText(status)
  return (
    <>
      <h2>AI</h2>
      <label>
        <input
          type="checkbox"
          data-testid="ai-enabled"
          checked={status.enabled}
          onChange={(e) => {
            const on = e.target.checked
            setStatus({ ...status, enabled: on, state: on ? status.state : 'off' }) // show the change at once
            window.mimo.ai.setEnabled(on).then(setStatus)
          }}
        />
        Use AI to search and organize photos
      </label>
      <p className="muted" data-testid="ai-reason">{aiReason(status)}</p>
      {text && (
        <p className="muted" data-testid="ai-model-status" data-state={status.state} data-engine={status.engine ?? ''}>
          {text}
          {status.state === 'error' && (
            <>
              {' '}
              <button data-testid="ai-retry" onClick={() => window.mimo.ai.retry()}>Try again</button>
            </>
          )}
        </p>
      )}
      {status.index && status.state === 'ready' && <IndexProgress index={status.index} />}
      {status.state === 'downloading' && status.total > 0 && (
        <progress data-testid="ai-download-progress" max={status.total} value={status.received} />
      )}
      <label className={status.enabled ? '' : 'muted'}>
        <input
          type="checkbox"
          data-testid="ai-faces"
          checked={status.faces}
          disabled={!status.enabled}
          onChange={(e) => {
            const on = e.target.checked
            setStatus({ ...status, faces: on }) // show the change at once
            window.mimo.ai.setFaces(on).then(setStatus)
          }}
        />
        Recognize faces, to find photos of the same person
      </label>
      <p className="muted" data-testid="ai-faces-note">
        {status.enabled ? 'Faces stay on this computer. Turning this off deletes everything about faces.' : 'Needs AI to be on.'}
      </p>
      {status.faces && status.faceStatus && <FaceProgress f={status.faceStatus} />}
      {status.textStatus && <TextProgress t={status.textStatus} />}
      <AiData status={status} onStatus={setStatus} />
    </>
  )
}
