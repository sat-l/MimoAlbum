import { useEffect, useState } from 'react'
import type { AiStatus } from '@shared/ai'

/** The AI's live status (null until the first answer). */
export function useAiStatus() {
  const [status, setStatus] = useState<AiStatus | null>(null)
  useEffect(() => {
    window.mimo.ai.status().then(setStatus)
    return window.mimo.ai.onStatus(setStatus)
  }, [])
  return [status, setStatus] as const
}
