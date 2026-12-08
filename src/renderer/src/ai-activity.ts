let last = 0

/** Tells AI the user is busy (scrolling, viewing), at most twice a second, so indexing holds off. */
export function userActive() {
  const now = Date.now()
  if (now - last < 500) return
  last = now
  window.mimo.ai.activity()
}
