import { useEffect, useState } from 'react'
import { aiReason, type AiStatus } from '@shared/ai'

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

/** Settings → AI: on/off, why it's on or off, and the model download. */
export function AiSettings() {
  const [status, setStatus] = useState<AiStatus | null>(null)

  useEffect(() => {
    window.mimo.ai.status().then(setStatus)
    return window.mimo.ai.onStatus(setStatus)
  }, [])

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
    </>
  )
}
