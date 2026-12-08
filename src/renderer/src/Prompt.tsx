import { useEffect, useRef, useState } from 'react'

export interface PromptRequest {
  title: string
  label: string
  initial?: string
  confirm: string
  /** Return an error message to keep the dialog open, or null when done. */
  onSubmit: (value: string) => Promise<string | null>
}

/** Small modal text input (Electron has no window.prompt). Enter confirms, Esc cancels. */
export function Prompt({ request, onClose }: { request: PromptRequest; onClose: () => void }) {
  const [value, setValue] = useState(request.initial ?? '')
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.select()
  }, [])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const err = await request.onSubmit(value)
    if (err) setError(err)
    else onClose()
  }
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="modal"
        role="dialog"
        aria-label={request.title}
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            onClose()
          }
        }}
        data-testid="prompt"
      >
        <h2>{request.title}</h2>
        <label>
          {request.label}
          <input ref={input} autoFocus value={value} maxLength={100} onChange={(e) => setValue(e.target.value)} data-testid="prompt-input" />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" data-testid="prompt-confirm">{request.confirm}</button>
        </div>
      </form>
    </div>
  )
}
